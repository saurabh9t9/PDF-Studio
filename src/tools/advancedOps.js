import JSZip from 'jszip';
import QRCode from 'qrcode';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { createWorker } from 'tesseract.js';
import { readPdfBookmarks } from './diagnostics.js';
import {
  applyBatesNumbering,
  convertPdfToGrayscale
} from './pageOps.js';
import {
  flattenPdfBytes,
  protectPdfBytes,
  sanitizePdfBytes
} from './security.js';

// ==================== Shared Helpers ====================
const PAGE_SIZES = {
  a3: [841.89, 1190.55],
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  letter: [612, 792],
  legal: [612, 1008],
  tabloid: [792, 1224]
};

function cleanBaseName(name = 'document') {
  return String(name || 'document').replace(/\.[^.]+$/i, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
}

function hexToRgb(hex = '#2f2926') {
  const clean = String(hex).replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return rgb(0.18, 0.16, 0.15);
  return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255);
}

function sanitizeFilenameSegment(text = 'part') {
  return String(text || 'part')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42) || 'part';
}

function parseSingleRange(token, totalPages) {
  const t = token.trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) {
    const p = Math.max(1, Math.min(totalPages, Number(t)));
    return [p - 1];
  }
  const match = /^(\d*)\s*-\s*(\d*)$/.exec(t);
  if (!match) return null;
  const startRaw = match[1] ? Number(match[1]) : 1;
  const endRaw = match[2] ? Number(match[2]) : totalPages;
  const start = Math.max(1, Math.min(totalPages, startRaw));
  const end = Math.max(1, Math.min(totalPages, endRaw));
  const indices = [];
  if (start <= end) {
    for (let p = start; p <= end; p++) indices.push(p - 1);
  } else {
    for (let p = start; p >= end; p--) indices.push(p - 1);
  }
  return indices;
}

export function parsePageRangeGroups(rangeStr, totalPages) {
  const total = Math.max(1, Number(totalPages) || 1);
  const rawTokens = String(rangeStr || '').split(/[,;]+/).map(s => s.trim()).filter(Boolean);
  if (!rawTokens.length) return [];
  const groups = [];
  for (const token of rawTokens) {
    const indices = parseSingleRange(token, total);
    if (indices && indices.length) {
      groups.push({ label: token, indices });
    }
  }
  return groups;
}

export function parsePageSelectionSet(rangeStr, totalPages) {
  const set = new Set();
  for (const group of parsePageRangeGroups(rangeStr, totalPages)) {
    for (const idx of group.indices) set.add(idx);
  }
  return set;
}

function resolveScopedPages(totalPages, scope = 'all', customRange = '') {
  if (scope === 'first') return [0];
  if (scope === 'last') return [Math.max(0, totalPages - 1)];
  if (scope === 'odd') return Array.from({ length: totalPages }, (_, i) => i).filter(i => i % 2 === 0);
  if (scope === 'even') return Array.from({ length: totalPages }, (_, i) => i).filter(i => i % 2 === 1);
  if (scope === 'custom' && customRange.trim()) {
    const set = parsePageSelectionSet(customRange, totalPages);
    return [...set].sort((a, b) => a - b);
  }
  return Array.from({ length: totalPages }, (_, i) => i);
}

// ==================== 1. Split by Custom Ranges & Bookmarks ====================
export async function splitPdfByCustomRanges(sourceBytes, rangeStr, baseName = 'document') {
  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const groups = parsePageRangeGroups(rangeStr, total);
  if (!groups.length) {
    throw new Error('Enter at least one valid page range (for example: 1-3, 5, 8-12).');
  }
  const zip = new JSZip();
  const parts = [];
  const base = cleanBaseName(baseName);

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const out = await PDFDocument.create();
    const copied = await out.copyPages(srcDoc, g.indices);
    copied.forEach(p => out.addPage(p));
    const bytes = await out.save({ useObjectStreams: true });
    const name = `${base}-range-${String(i + 1).padStart(2, '0')}-p${sanitizeFilenameSegment(g.label)}.pdf`;
    zip.file(name, bytes);
    parts.push({ name, label: `Pages ${g.label}`, pages: g.indices.length, bytes: bytes.byteLength });
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  return { zipBlob, parts, filename: `${base}-ranges.zip` };
}

export async function splitPdfByBookmarks(sourceBytes, pdfjsLib, baseName = 'document', topLevelOnly = true) {
  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const rawBookmarks = await readPdfBookmarks(sourceBytes, pdfjsLib);
  if (!rawBookmarks.length) {
    throw new Error('This PDF has no outline bookmarks to split by. Use Custom Ranges instead.');
  }

  const filtered = topLevelOnly
    ? rawBookmarks.filter(b => b.level === 0)
    : rawBookmarks;
  const usable = (filtered.length ? filtered : rawBookmarks)
    .map(b => ({ title: b.title, startPage: Math.max(1, Math.min(total, b.pageNumber)) }))
    .sort((a, b) => a.startPage - b.startPage);

  // Deduplicate entries pointing to the same start page
  const chapters = [];
  for (const item of usable) {
    if (!chapters.length || chapters[chapters.length - 1].startPage !== item.startPage) {
      chapters.push(item);
    }
  }
  if (!chapters.length) {
    throw new Error('No usable chapter bookmarks were found.');
  }

  const zip = new JSZip();
  const parts = [];
  const base = cleanBaseName(baseName);

  // Include leading front-matter if first bookmark starts after page 1
  const segments = [];
  if (chapters[0].startPage > 1) {
    segments.push({ title: 'front-matter', start: 1, end: chapters[0].startPage - 1 });
  }
  for (let i = 0; i < chapters.length; i++) {
    const start = chapters[i].startPage;
    const end = i + 1 < chapters.length ? chapters[i + 1].startPage - 1 : total;
    if (end >= start) {
      segments.push({ title: chapters[i].title, start, end });
    }
  }

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const indices = [];
    for (let p = seg.start; p <= seg.end; p++) indices.push(p - 1);
    const out = await PDFDocument.create();
    const copied = await out.copyPages(srcDoc, indices);
    copied.forEach(p => out.addPage(p));
    const bytes = await out.save({ useObjectStreams: true });
    const name = `${base}-${String(i + 1).padStart(2, '0')}-${sanitizeFilenameSegment(seg.title)}.pdf`;
    zip.file(name, bytes);
    parts.push({ name, label: `${seg.title} (p${seg.start}-${seg.end})`, pages: indices.length, bytes: bytes.byteLength });
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  return { zipBlob, parts, filename: `${base}-bookmarks.zip` };
}

// ==================== 2. Resize / Standardize Page Size ====================
export async function resizePdfPages(sourceBytes, opts = {}) {
  const sizeKey = opts.pageSize || 'a4';
  const orientation = opts.orientation || 'auto'; // 'auto' | 'portrait' | 'landscape'
  const fitMode = opts.fitMode || 'fit'; // 'fit' | 'fill'
  const margin = Math.max(0, Math.min(144, Number(opts.margin ?? 0)));
  const customW = Math.max(72, Number(opts.customWidthPt ?? 595.28));
  const customH = Math.max(72, Number(opts.customHeightPt ?? 841.89));

  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const srcPages = srcDoc.getPages();
  const embeddedPages = await outDoc.embedPages(srcPages);

  for (const emb of embeddedPages) {
    const [rawW, rawH] = sizeKey === 'custom' ? [customW, customH] : (PAGE_SIZES[sizeKey] || PAGE_SIZES.a4);
    const isSrcLandscape = emb.width > emb.height;
    let targetW = rawW;
    let targetH = rawH;

    if (orientation === 'portrait') {
      targetW = Math.min(rawW, rawH);
      targetH = Math.max(rawW, rawH);
    } else if (orientation === 'landscape') {
      targetW = Math.max(rawW, rawH);
      targetH = Math.min(rawW, rawH);
    } else {
      targetW = isSrcLandscape ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
      targetH = isSrcLandscape ? Math.min(rawW, rawH) : Math.max(rawW, rawH);
    }

    const outPage = outDoc.addPage([targetW, targetH]);
    const usableW = Math.max(10, targetW - margin * 2);
    const usableH = Math.max(10, targetH - margin * 2);
    const scale = fitMode === 'fill'
      ? Math.max(usableW / emb.width, usableH / emb.height)
      : Math.min(usableW / emb.width, usableH / emb.height);

    const drawW = emb.width * scale;
    const drawH = emb.height * scale;
    const x = margin + (usableW - drawW) / 2;
    const y = margin + (usableH - drawH) / 2;
    outPage.drawPage(emb, { x, y, width: drawW, height: drawH });
  }

  return outDoc.save({ useObjectStreams: true });
}

// ==================== 3. Booklet Imposition (Fold & Staple) ====================
export function computeBookletSpreads(totalPages, rtl = false) {
  const count = Math.max(0, Math.floor(Number(totalPages) || 0));
  if (!count) return [];
  const padded = Math.ceil(count / 4) * 4;
  const spreads = [];
  const sheetCount = padded / 4;

  for (let s = 0; s < sheetCount; s++) {
    const outerLeft = padded - 1 - 2 * s;
    const outerRight = 2 * s;
    const innerLeft = 2 * s + 1;
    const innerRight = padded - 2 - 2 * s;

    const frontPair = rtl
      ? [outerRight < count ? outerRight : -1, outerLeft < count ? outerLeft : -1]
      : [outerLeft < count ? outerLeft : -1, outerRight < count ? outerRight : -1];
    const backPair = rtl
      ? [innerRight < count ? innerRight : -1, innerLeft < count ? innerLeft : -1]
      : [innerLeft < count ? innerLeft : -1, innerRight < count ? innerRight : -1];

    spreads.push({ sheet: s + 1, side: 'front', left: frontPair[0], right: frontPair[1] });
    spreads.push({ sheet: s + 1, side: 'back', left: backPair[0], right: backPair[1] });
  }
  return spreads;
}

export async function buildBookletPdf(sourceBytes, opts = {}) {
  const pageSize = opts.pageSize || 'letter';
  const margin = Math.max(0, Math.min(72, Number(opts.margin ?? 16)));
  const drawFoldGuide = opts.drawFoldGuide !== false;
  const drawBorder = Boolean(opts.drawBorder);
  const rtl = Boolean(opts.rtl);

  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const srcPages = srcDoc.getPages();
  const embedded = await outDoc.embedPages(srcPages);

  const [rawW, rawH] = PAGE_SIZES[pageSize] || PAGE_SIZES.letter;
  const sheetW = Math.max(rawW, rawH);
  const sheetH = Math.min(rawW, rawH);
  const halfW = sheetW / 2;
  const slotW = Math.max(20, halfW - margin * 1.5);
  const slotH = Math.max(20, sheetH - margin * 2);

  const spreads = computeBookletSpreads(embedded.length, rtl);

  for (const spread of spreads) {
    const outPage = outDoc.addPage([sheetW, sheetH]);
    const drawHalf = (pageIdx, sideIdx) => {
      if (pageIdx < 0 || !embedded[pageIdx]) return;
      const emb = embedded[pageIdx];
      const scale = Math.min(slotW / emb.width, slotH / emb.height);
      const drawW = emb.width * scale;
      const drawH = emb.height * scale;
      const baseX = sideIdx === 0 ? margin : halfW + margin * 0.5;
      const x = baseX + (slotW - drawW) / 2;
      const y = margin + (slotH - drawH) / 2;
      outPage.drawPage(emb, { x, y, width: drawW, height: drawH });
      if (drawBorder) {
        outPage.drawRectangle({
          x, y, width: drawW, height: drawH,
          borderColor: rgb(0.75, 0.72, 0.69),
          borderWidth: 0.5
        });
      }
    };

    drawHalf(spread.left, 0);
    drawHalf(spread.right, 1);

    if (drawFoldGuide) {
      outPage.drawLine({
        start: { x: halfW, y: 12 },
        end: { x: halfW, y: sheetH - 12 },
        thickness: 0.6,
        color: rgb(0.68, 0.66, 0.64),
        dashArray: [4, 4]
      });
    }
  }

  return {
    bytes: await outDoc.save({ useObjectStreams: true }),
    sheets: spreads.length / 2,
    paddedPages: Math.ceil(embedded.length / 4) * 4
  };
}

// ==================== 4. Image Watermark & QR Code Stamp ====================
async function fileOrDataToPngBytes(input) {
  if (typeof input === 'string' && input.startsWith('data:image/')) {
    const res = await fetch(input);
    return { bytes: new Uint8Array(await res.arrayBuffer()), isJpg: input.startsWith('data:image/jpeg') };
  }
  const blob = input instanceof Blob ? input : new Blob([input]);
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode watermark image.'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return { bytes: new Uint8Array(await pngBlob.arrayBuffer()), isJpg: false };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function generateQrCodeDataUrl(payload, opts = {}) {
  const text = String(payload || '').trim();
  if (!text) throw new Error('Enter text or a URL for the QR code.');
  return QRCode.toDataURL(text, {
    width: Math.max(180, Math.min(800, Number(opts.pxSize ?? 420))),
    margin: 2,
    color: {
      dark: opts.fgColor || '#111111',
      light: opts.bgColor || '#ffffff'
    }
  });
}

export async function applyImageOrQrWatermark(sourceBytes, opts = {}) {
  const doc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const mode = opts.mode || 'image'; // 'image' | 'qr'
  const position = opts.position || (mode === 'qr' ? 'bottom-right' : 'center');
  const sizePt = Math.max(24, Math.min(480, Number(opts.sizePt ?? (mode === 'qr' ? 88 : 180))));
  const opacity = Math.max(0.05, Math.min(1, Number(opts.opacity ?? (mode === 'qr' ? 1 : 0.25))));
  const rotation = Number(opts.rotation ?? 0);
  const margin = Math.max(8, Number(opts.margin ?? 24));
  const scope = opts.scope || 'all';
  const customRange = opts.customRange || '';
  const tiled = Boolean(opts.tiled);

  let embeddedImg;
  if (mode === 'qr') {
    const dataUrl = await generateQrCodeDataUrl(opts.qrText, {
      fgColor: opts.qrFg || '#111111',
      bgColor: opts.qrBg || '#ffffff'
    });
    const { bytes } = await fileOrDataToPngBytes(dataUrl);
    embeddedImg = await doc.embedPng(bytes);
  } else {
    if (!opts.imageFile) throw new Error('Select a logo or image file (PNG, JPEG, or WebP).');
    const { bytes, isJpg } = await fileOrDataToPngBytes(opts.imageFile);
    embeddedImg = isJpg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  }

  const aspect = embeddedImg.height / Math.max(1, embeddedImg.width);
  const drawW = sizePt;
  const drawH = sizePt * aspect;
  const targets = resolveScopedPages(pages.length, scope, customRange);

  const labelFont = opts.qrLabel ? await doc.embedFont(StandardFonts.Helvetica) : null;

  for (const idx of targets) {
    const page = pages[idx];
    const { width, height } = page.getSize();

    if (tiled) {
      const stepX = drawW + Math.max(48, drawW * 0.6);
      const stepY = drawH + Math.max(48, drawH * 0.6);
      for (let y = margin; y < height - margin; y += stepY) {
        for (let x = margin; x < width - margin; x += stepX) {
          page.drawImage(embeddedImg, {
            x, y, width: drawW, height: drawH,
            opacity,
            rotate: degrees(rotation)
          });
        }
      }
      continue;
    }

    let x = (width - drawW) / 2;
    let y = (height - drawH) / 2;
    if (position === 'top-left') { x = margin; y = height - margin - drawH; }
    else if (position === 'top-center') { x = (width - drawW) / 2; y = height - margin - drawH; }
    else if (position === 'top-right') { x = width - margin - drawW; y = height - margin - drawH; }
    else if (position === 'bottom-left') { x = margin; y = margin; }
    else if (position === 'bottom-center') { x = (width - drawW) / 2; y = margin; }
    else if (position === 'bottom-right') { x = width - margin - drawW; y = margin; }

    page.drawImage(embeddedImg, {
      x, y, width: drawW, height: drawH,
      opacity,
      rotate: degrees(rotation)
    });

    if (mode === 'qr' && opts.qrLabel && labelFont) {
      const text = String(opts.qrLabel).slice(0, 48);
      const fs = Math.max(6.5, Math.min(11, drawW * 0.095));
      const tw = labelFont.widthOfTextAtSize(text, fs);
      page.drawText(text, {
        x: x + (drawW - tw) / 2,
        y: Math.max(4, y - fs - 2),
        size: fs,
        font: labelFont,
        color: hexToRgb(opts.qrFg || '#111111'),
        opacity
      });
    }
  }

  return doc.save({ useObjectStreams: true });
}

// ==================== 5. Standalone OCR Tool ====================
export async function runStandaloneOcr(sourceBytes, pdfjsLib, opts = {}, onProgress = null) {
  const mode = opts.outputMode || 'searchable-pdf'; // 'searchable-pdf' | 'text'
  const lang = opts.language || 'eng';
  const scale = Math.max(1.2, Math.min(2.6, Number(opts.scale ?? 1.8)));

  const pdfJsDoc = await pdfjsLib.getDocument({ data: sourceBytes.slice() }).promise;
  const totalPages = pdfJsDoc.numPages;
  const worker = await createWorker(lang, 1);

  try {
    const outDoc = mode === 'searchable-pdf' ? await PDFDocument.create() : null;
    const invisibleFont = outDoc ? await outDoc.embedFont(StandardFonts.Helvetica) : null;
    const pageTexts = [];

    for (let i = 1; i <= totalPages; i++) {
      onProgress?.(i, totalPages, `Recognizing text on page ${i} of ${totalPages}...`);
      const page = await pdfJsDoc.getPage(i);
      const baseVp = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      const { data } = await worker.recognize(canvas);
      const rawText = String(data?.text || '').trim();
      pageTexts.push({ pageNumber: i, text: rawText });

      if (mode === 'searchable-pdf' && outDoc && invisibleFont) {
        const jpgBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.88));
        const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
        const embeddedImg = await outDoc.embedJpg(jpgBytes);
        const outPage = outDoc.addPage([baseVp.width, baseVp.height]);
        outPage.drawImage(embeddedImg, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });

        // Place invisible selectable text aligned to recognized words
        const words = data?.words || [];
        const sx = baseVp.width / canvas.width;
        const sy = baseVp.height / canvas.height;
        for (const w of words) {
          const cleanWord = String(w.text || '').replace(/[^\x20-\x7E\xA0-\xFF]/g, '').trim();
          if (!cleanWord || !w.bbox) continue;
          const bw = Math.max(1, (w.bbox.x1 - w.bbox.x0) * sx);
          const bh = Math.max(4, (w.bbox.y1 - w.bbox.y0) * sy);
          const fontSize = Math.max(4, Math.min(72, bh * 0.92));
          const x = w.bbox.x0 * sx;
          const y = Math.max(0, baseVp.height - w.bbox.y1 * sy);
          try {
            outPage.drawText(cleanWord, {
              x,
              y,
              size: fontSize,
              font: invisibleFont,
              color: rgb(0, 0, 0),
              opacity: 0.001,
              maxWidth: bw * 1.4
            });
          } catch {
            // Skip rare unencodable glyphs
          }
        }
      }
    }

    const fullText = pageTexts
      .map(p => `===== Page ${p.pageNumber} =====\n${p.text || '(No text detected)'}`)
      .join('\n\n');

    if (mode === 'text') {
      return { text: fullText, pageCount: totalPages, pdfBytes: null };
    }
    return {
      text: fullText,
      pageCount: totalPages,
      pdfBytes: await outDoc.save({ useObjectStreams: true })
    };
  } finally {
    await worker.terminate();
  }
}

// ==================== 6. Page Deskew & Scan Enhancement ====================
export function detectCanvasSkewAngle(canvas) {
  const sampleW = Math.min(480, canvas.width);
  const ratio = sampleW / Math.max(1, canvas.width);
  const sampleH = Math.max(40, Math.floor(canvas.height * ratio));
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  tctx.fillStyle = '#fff';
  tctx.fillRect(0, 0, sampleW, sampleH);
  tctx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const data = tctx.getImageData(0, 0, sampleW, sampleH).data;

  // Build list of dark ink pixel coordinates (stride 2 for speed)
  const pts = [];
  for (let y = 0; y < sampleH; y += 2) {
    for (let x = 0; x < sampleW; x += 2) {
      const idx = (y * sampleW + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < 185) pts.push([x, y]);
    }
  }
  if (pts.length < 40) return 0;

  const scoreAngle = deg => {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const hist = new Int32Array(sampleH + 40);
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = pts[i];
      const yr = Math.round(y * cosA - x * sinA) + 20;
      if (yr >= 0 && yr < hist.length) hist[yr]++;
    }
    let variance = 0;
    for (let i = 1; i < hist.length; i++) {
      const diff = hist[i] - hist[i - 1];
      variance += diff * diff;
    }
    return variance;
  };

  let bestAngle = 0;
  let bestScore = -1;
  // Coarse sweep -10° to +10° step 1°
  for (let a = -10; a <= 10; a += 1) {
    const s = scoreAngle(a);
    if (s > bestScore) { bestScore = s; bestAngle = a; }
  }
  // Fine sweep around best ±1.2° step 0.2°
  for (let a = bestAngle - 1.2; a <= bestAngle + 1.2; a += 0.2) {
    const s = scoreAngle(a);
    if (s > bestScore) { bestScore = s; bestAngle = a; }
  }
  return Number(bestAngle.toFixed(2));
}

export function applyScanEnhancementToCanvas(sourceCanvas, angleDeg = 0, preset = 'clean-scan', strength = 1) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((angleDeg * Math.PI) / 180);
  ctx.drawImage(sourceCanvas, -w / 2, -h / 2);
  ctx.restore();

  if (preset === 'none') return out;

  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const s = Math.max(0.4, Math.min(1.6, Number(strength) || 1));

  if (preset === 'bw-crisp') {
    const thresh = Math.round(168 - (s - 1) * 30);
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const v = lum > thresh ? 255 : 0;
      d[i] = v; d[i + 1] = v; d[i + 2] = v;
    }
  } else if (preset === 'grayscale-boost') {
    const contrast = 1.22 * s;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const c = Math.max(0, Math.min(255, (lum - 128) * contrast + 138));
      d[i] = c; d[i + 1] = c; d[i + 2] = c;
    }
  } else {
    // 'clean-scan': whiten gray backgrounds while preserving crisp colored/dark ink
    const contrast = 1.18 * s;
    const whiteClip = Math.round(238 - (s - 1) * 24);
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum >= whiteClip) {
        d[i] = 255; d[i + 1] = 255; d[i + 2] = 255;
      } else {
        d[i] = Math.max(0, Math.min(255, (r - 128) * contrast + 132));
        d[i + 1] = Math.max(0, Math.min(255, (g - 128) * contrast + 132));
        d[i + 2] = Math.max(0, Math.min(255, (b - 128) * contrast + 132));
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return out;
}

export async function enhanceAndDeskewPdf(sourceBytes, pdfjsLib, opts = {}, onProgress = null) {
  const autoDeskew = opts.autoDeskew !== false;
  const manualAngle = Number(opts.manualAngle ?? 0);
  const preset = opts.preset || 'clean-scan';
  const strength = Number(opts.strength ?? 1);
  const scale = Math.max(1.2, Math.min(2.2, Number(opts.scale ?? 1.6)));

  const pdfJsDoc = await pdfjsLib.getDocument({ data: sourceBytes.slice() }).promise;
  const outDoc = await PDFDocument.create();
  const angles = [];

  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    onProgress?.(i, pdfJsDoc.numPages);
    const page = await pdfJsDoc.getPage(i);
    const baseVp = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    const detected = autoDeskew ? detectCanvasSkewAngle(canvas) : 0;
    const angle = autoDeskew ? detected : manualAngle;
    angles.push({ pageNumber: i, angle });

    const enhanced = applyScanEnhancementToCanvas(canvas, -angle, preset, strength);
    const blob = await new Promise(resolve => enhanced.toBlob(resolve, 'image/jpeg', 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const embedded = await outDoc.embedJpg(bytes);
    const outPage = outDoc.addPage([baseVp.width, baseVp.height]);
    outPage.drawImage(embedded, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
  }

  return {
    bytes: await outDoc.save({ useObjectStreams: true }),
    angles
  };
}

// ==================== 7. Side-by-Side Visual Compare ====================
export async function renderVisualComparePage(pdfABytes, pdfBBytes, pageNumber, pdfjsLib, scale = 1.25) {
  const [docA, docB] = await Promise.all([
    pdfjsLib.getDocument({ data: pdfABytes.slice() }).promise,
    pdfjsLib.getDocument({ data: pdfBBytes.slice() }).promise
  ]);
  const maxPages = Math.max(docA.numPages, docB.numPages);
  const p = Math.max(1, Math.min(maxPages, Number(pageNumber) || 1));

  const renderPageToCanvas = async (doc, num) => {
    if (num > doc.numPages) {
      const blank = document.createElement('canvas');
      blank.width = 480;
      blank.height = 620;
      const bctx = blank.getContext('2d');
      bctx.fillStyle = '#f8f5f2';
      bctx.fillRect(0, 0, blank.width, blank.height);
      bctx.fillStyle = '#8b8079';
      bctx.font = 'bold 16px sans-serif';
      bctx.textAlign = 'center';
      bctx.fillText(`Page ${num} missing`, blank.width / 2, blank.height / 2);
      return blank;
    }
    const page = await doc.getPage(num);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas;
  };

  try {
    const [canvasA, canvasB] = await Promise.all([
      renderPageToCanvas(docA, p),
      renderPageToCanvas(docB, p)
    ]);

    const diffW = Math.max(canvasA.width, canvasB.width);
    const diffH = Math.max(canvasA.height, canvasB.height);
    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = diffW;
    diffCanvas.height = diffH;
    const dctx = diffCanvas.getContext('2d', { willReadFrequently: true });

    const normA = document.createElement('canvas');
    normA.width = diffW; normA.height = diffH;
    const ctxA = normA.getContext('2d', { willReadFrequently: true });
    ctxA.fillStyle = '#ffffff'; ctxA.fillRect(0, 0, diffW, diffH);
    ctxA.drawImage(canvasA, 0, 0);

    const normB = document.createElement('canvas');
    normB.width = diffW; normB.height = diffH;
    const ctxB = normB.getContext('2d', { willReadFrequently: true });
    ctxB.fillStyle = '#ffffff'; ctxB.fillRect(0, 0, diffW, diffH);
    ctxB.drawImage(canvasB, 0, 0);

    const dataA = ctxA.getImageData(0, 0, diffW, diffH).data;
    const dataB = ctxB.getImageData(0, 0, diffW, diffH).data;
    const outImg = dctx.createImageData(diffW, diffH);
    const out = outImg.data;

    let changedPixels = 0;
    const totalPixels = diffW * diffH;
    for (let i = 0; i < out.length; i += 4) {
      const dr = Math.abs(dataA[i] - dataB[i]);
      const dg = Math.abs(dataA[i + 1] - dataB[i + 1]);
      const db = Math.abs(dataA[i + 2] - dataB[i + 2]);
      const delta = (dr + dg + db) / 3;
      if (delta > 18) {
        changedPixels++;
        out[i] = 237;
        out[i + 1] = 74;
        out[i + 2] = 44;
        out[i + 3] = 230;
      } else {
        const lum = Math.round(0.299 * dataB[i] + 0.587 * dataB[i + 1] + 0.114 * dataB[i + 2]);
        const faded = Math.round(lum * 0.4 + 153);
        out[i] = faded;
        out[i + 1] = faded;
        out[i + 2] = faded;
        out[i + 3] = 255;
      }
    }
    dctx.putImageData(outImg, 0, 0);

    return {
      pageNumber: p,
      pagesA: docA.numPages,
      pagesB: docB.numPages,
      maxPages,
      diffPercent: Number(((changedPixels / Math.max(1, totalPixels)) * 100).toFixed(2)),
      urlA: canvasA.toDataURL('image/png'),
      urlB: canvasB.toDataURL('image/png'),
      urlDiff: diffCanvas.toDataURL('image/png')
    };
  } finally {
    await Promise.allSettled([docA.destroy(), docB.destroy()]);
  }
}

export async function extractPdfCompareText(pdfABytes, pdfBBytes, pdfjsLib) {
  const [docA, docB] = await Promise.all([
    pdfjsLib.getDocument({ data: pdfABytes.slice() }).promise,
    pdfjsLib.getDocument({ data: pdfBBytes.slice() }).promise
  ]);
  try {
    const extract = async doc => {
      const parts = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const tc = await page.getTextContent();
        const line = tc.items.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();
        parts.push(`--- Page ${i} ---\n${line}`);
      }
      return parts.join('\n\n');
    };
    const [textA, textB] = await Promise.all([extract(docA), extract(docB)]);
    const wordsListA = textA.replace(/--- Page \d+ ---/g, '').split(/\s+/).filter(Boolean);
    const wordsListB = textB.replace(/--- Page \d+ ---/g, '').split(/\s+/).filter(Boolean);
    const wA = new Set(wordsListA);
    const wB = new Set(wordsListB);
    let shared = 0;
    for (const w of wB) {
      if (wA.has(w)) shared++;
    }
    const unionSize = new Set([...wA, ...wB]).size;
    const similarity = unionSize === 0 ? 100 : Math.round((shared / unionSize) * 100);
    return {
      textA,
      textB,
      pagesA: docA.numPages,
      pagesB: docB.numPages,
      wordsA: wordsListA.length,
      wordsB: wordsListB.length,
      similarity
    };
  } finally {
    await Promise.allSettled([docA.destroy(), docB.destroy()]);
  }
}

// ==================== 8. Batch Processing Mode ====================
export async function runBatchProcess(files, operation, opts, pdfjsLib, onFileUpdate) {
  const zip = new JSZip();
  const results = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const base = cleanBaseName(file.name);
    onFileUpdate?.(i, { status: 'running', message: 'Processing...' });

    try {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      let outBytes;
      let outName = `${base}-${operation}.pdf`;
      let mime = 'application/pdf';

      if (operation === 'grayscale') {
        outBytes = await convertPdfToGrayscale(rawBytes, pdfjsLib, { scale: 1.5, quality: 0.88 });
      } else if (operation === 'sanitize') {
        const res = await sanitizePdfBytes(rawBytes);
        outBytes = res.bytes || res;
      } else if (operation === 'flatten') {
        const res = await flattenPdfBytes(rawBytes);
        outBytes = res.bytes || res;
      } else if (operation === 'bates') {
        outBytes = await applyBatesNumbering(rawBytes, {
          prefix: opts.batesPrefix || 'DOC-',
          startNumber: Number(opts.batesStart ?? 1) + i * 100,
          digits: 6,
          position: 'bottom-right'
        });
      } else if (operation === 'resize') {
        outBytes = await resizePdfPages(rawBytes, {
          pageSize: opts.pageSize || 'a4',
          orientation: opts.orientation || 'auto',
          fitMode: 'fit'
        });
      } else if (operation === 'protect') {
        if (!opts.password) throw new Error('Enter a password for batch encryption.');
        outBytes = await protectPdfBytes(rawBytes, {
          userPassword: opts.password,
          allowPrinting: true,
          allowCopying: false,
          allowModifying: false,
          allowAnnotating: false,
          allowFillingForms: true
        });
      } else if (operation === 'deskew') {
        const res = await enhanceAndDeskewPdf(rawBytes, pdfjsLib, {
          autoDeskew: true,
          preset: opts.deskewPreset || 'clean-scan'
        });
        outBytes = res.bytes;
      } else if (operation === 'booklet') {
        const res = await buildBookletPdf(rawBytes, { pageSize: opts.pageSize || 'letter' });
        outBytes = res.bytes;
      } else if (operation === 'qr-stamp') {
        outBytes = await applyImageOrQrWatermark(rawBytes, {
          mode: 'qr',
          qrText: opts.qrText || file.name,
          position: 'bottom-right',
          sizePt: 76,
          opacity: 1
        });
      } else if (operation === 'reverse') {
        const srcDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
        const rev = await PDFDocument.create();
        const indices = srcDoc.getPageIndices().reverse();
        const copied = await rev.copyPages(srcDoc, indices);
        copied.forEach(p => rev.addPage(p));
        outBytes = await rev.save({ useObjectStreams: true });
      } else if (operation === 'ocr-text') {
        const res = await runStandaloneOcr(rawBytes, pdfjsLib, { outputMode: 'text' });
        outBytes = res.text;
        outName = `${base}-ocr.txt`;
        mime = 'text/plain';
      } else {
        // Default: lightweight object-stream optimize / compress
        const srcDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
        outBytes = await srcDoc.save({ useObjectStreams: true });
        outName = `${base}-optimized.pdf`;
      }

      const outSize = typeof outBytes === 'string' ? new Blob([outBytes]).size : outBytes.byteLength;
      zip.file(outName, outBytes);
      results.push({ name: file.name, outName, status: 'done', sizeIn: rawBytes.byteLength, sizeOut: outSize, mime });
      onFileUpdate?.(i, { status: 'done', outName, sizeOut: outSize });
    } catch (err) {
      results.push({ name: file.name, status: 'error', error: err.message || 'Failed' });
      onFileUpdate?.(i, { status: 'error', message: err.message || 'Failed' });
    }
  }

  const succeeded = results.filter(r => r.status === 'done').length;
  const zipBlob = succeeded ? await zip.generateAsync({ type: 'blob' }) : null;
  return { zipBlob, results, succeeded, filename: `pdf-studio-batch-${operation}.zip` };
}
