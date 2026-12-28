import JSZip from 'jszip';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export function reversePageOrder(pages) {
  if (!Array.isArray(pages)) return [];
  return [...pages].reverse();
}

export function computeNUpGrid(perSheet) {
  const allowed = {
    2: { cols: 2, rows: 1 },
    4: { cols: 2, rows: 2 },
    6: { cols: 3, rows: 2 },
    9: { cols: 3, rows: 3 },
    16: { cols: 4, rows: 4 }
  };
  return allowed[perSheet] || allowed[4];
}

export function computeNUpLayout(perSheet = 4, sheetWidth = 612, sheetHeight = 792, margin = 24, gap = 12) {
  const { cols, rows } = computeNUpGrid(Number(perSheet));
  const usableW = Math.max(20, sheetWidth - margin * 2 - gap * (cols - 1));
  const usableH = Math.max(20, sheetHeight - margin * 2 - gap * (rows - 1));
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const slots = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      slots.push({
        col,
        row,
        x: margin + col * (cellW + gap),
        y: sheetHeight - margin - (row + 1) * cellH - row * gap,
        width: cellW,
        height: cellH
      });
    }
  }
  return { cols, rows, cellW, cellH, slots };
}

export function partitionByPageCount(totalPages, perFile) {
  const count = Math.max(0, Math.floor(Number(totalPages) || 0));
  const size = Math.max(1, Math.floor(Number(perFile) || 1));
  const chunks = [];
  for (let start = 0; start < count; start += size) {
    const end = Math.min(count, start + size);
    const indices = [];
    for (let i = start; i < end; i++) indices.push(i);
    chunks.push(indices);
  }
  return chunks;
}

export function formatBatesNumber(index, opts = {}) {
  const prefix = String(opts.prefix ?? 'DOC-');
  const suffix = String(opts.suffix ?? '');
  const startNumber = Math.max(0, Math.floor(Number(opts.startNumber ?? 1)));
  const digits = Math.max(1, Math.min(12, Math.floor(Number(opts.digits ?? 6))));
  const num = String(startNumber + Math.max(0, index)).padStart(digits, '0');
  return `${prefix}${num}${suffix}`;
}

export function computeCanvasWhitenessRatio(rgbaData, pixelThreshold = 248) {
  if (!rgbaData || rgbaData.length < 4) return 1;
  let total = 0;
  let white = 0;
  for (let i = 0; i < rgbaData.length; i += 4) {
    const alpha = rgbaData[i + 3];
    if (alpha < 12) {
      white++;
      total++;
      continue;
    }
    const lum = 0.2126 * rgbaData[i] + 0.7152 * rgbaData[i + 1] + 0.0722 * rgbaData[i + 2];
    if (lum >= pixelThreshold) white++;
    total++;
  }
  return total ? white / total : 1;
}

export function isBlankByThreshold(whitenessRatio, blankThresholdPercent = 99.2) {
  return whitenessRatio * 100 >= Number(blankThresholdPercent);
}

function getSheetDimensions(pageSize = 'letter', orientation = 'landscape') {
  const sizes = {
    letter: [612, 792],
    a4: [595.28, 841.89],
    legal: [612, 1008]
  };
  const [w, h] = sizes[pageSize] || sizes.letter;
  return orientation === 'landscape' ? [Math.max(w, h), Math.min(w, h)] : [Math.min(w, h), Math.max(w, h)];
}

export async function buildNUpPdf(sourceBytes, opts = {}) {
  const perSheet = Number(opts.perSheet || 4);
  const orientation = opts.orientation || (perSheet === 2 || perSheet === 6 ? 'landscape' : 'portrait');
  const pageSize = opts.pageSize || 'letter';
  const margin = Number(opts.margin ?? 24);
  const gap = Number(opts.gap ?? 12);
  const drawBorder = opts.drawBorder !== false;

  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const [sheetW, sheetH] = getSheetDimensions(pageSize, orientation);
  const layout = computeNUpLayout(perSheet, sheetW, sheetH, margin, gap);

  const srcPages = srcDoc.getPages();
  const embeddedPages = await outDoc.embedPages(srcPages);

  for (let i = 0; i < embeddedPages.length; i += layout.slots.length) {
    const outPage = outDoc.addPage([sheetW, sheetH]);
    const slice = embeddedPages.slice(i, i + layout.slots.length);
    slice.forEach((emb, idx) => {
      const slot = layout.slots[idx];
      const scale = Math.min(slot.width / emb.width, slot.height / emb.height);
      const drawW = emb.width * scale;
      const drawH = emb.height * scale;
      const x = slot.x + (slot.width - drawW) / 2;
      const y = slot.y + (slot.height - drawH) / 2;
      outPage.drawPage(emb, { x, y, width: drawW, height: drawH });
      if (drawBorder) {
        outPage.drawRectangle({
          x,
          y,
          width: drawW,
          height: drawH,
          borderColor: rgb(0.75, 0.72, 0.69),
          borderWidth: 0.6
        });
      }
    });
  }

  return outDoc.save({ useObjectStreams: true });
}

export async function splitPdfByCount(sourceBytes, perFile = 1, baseName = 'document') {
  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const chunks = partitionByPageCount(total, perFile);
  const zip = new JSZip();
  const parts = [];
  const cleanBase = baseName.replace(/\.pdf$/i, '') || 'document';

  for (let i = 0; i < chunks.length; i++) {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(srcDoc, chunks[i]);
    copied.forEach(p => out.addPage(p));
    const bytes = await out.save({ useObjectStreams: true });
    const startP = chunks[i][0] + 1;
    const endP = chunks[i][chunks[i].length - 1] + 1;
    const name = `${cleanBase}-part-${String(i + 1).padStart(2, '0')}-p${startP}${endP > startP ? `-${endP}` : ''}.pdf`;
    zip.file(name, bytes);
    parts.push({ name, pages: chunks[i].length, bytes: bytes.byteLength });
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  return { zipBlob, parts, filename: `${cleanBase}-split.zip` };
}

export async function splitPdfBySize(sourceBytes, targetBytes = 500_000, baseName = 'document') {
  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const maxBytes = Math.max(50_000, Number(targetBytes) || 500_000);
  const zip = new JSZip();
  const parts = [];
  const cleanBase = baseName.replace(/\.pdf$/i, '') || 'document';

  let currentIndices = [];
  let partIdx = 1;

  const flush = async indices => {
    const out = await PDFDocument.create();
    const copied = await out.copyPages(srcDoc, indices);
    copied.forEach(p => out.addPage(p));
    const bytes = await out.save({ useObjectStreams: true });
    const startP = indices[0] + 1;
    const endP = indices[indices.length - 1] + 1;
    const name = `${cleanBase}-part-${String(partIdx++).padStart(2, '0')}-p${startP}${endP > startP ? `-${endP}` : ''}.pdf`;
    zip.file(name, bytes);
    parts.push({ name, pages: indices.length, bytes: bytes.byteLength });
  };

  for (let i = 0; i < total; i++) {
    const candidate = [...currentIndices, i];
    const probe = await PDFDocument.create();
    const copied = await probe.copyPages(srcDoc, candidate);
    copied.forEach(p => probe.addPage(p));
    const probeBytes = await probe.save({ useObjectStreams: true });

    if (currentIndices.length > 0 && probeBytes.byteLength > maxBytes) {
      await flush(currentIndices);
      currentIndices = [i];
    } else {
      currentIndices = candidate;
    }
  }
  if (currentIndices.length > 0) {
    await flush(currentIndices);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  return { zipBlob, parts, filename: `${cleanBase}-split-by-size.zip` };
}

function hexToRgbColor(hex = '#2f2926') {
  const clean = String(hex).replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return rgb(0.18, 0.16, 0.15);
  return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255);
}

export async function applyBatesNumbering(sourceBytes, opts = {}) {
  const doc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const size = Math.max(6, Math.min(48, Number(opts.fontSize ?? 11)));
  const opacity = Math.max(0.1, Math.min(1, Number(opts.opacity ?? 0.92)));
  const color = hexToRgbColor(opts.color || '#2f2926');
  const position = opts.position || 'bottom-right';
  const margin = Math.max(8, Number(opts.margin ?? 22));
  const pages = doc.getPages();

  pages.forEach((page, idx) => {
    const label = formatBatesNumber(idx, opts);
    const { width, height } = page.getSize();
    const textW = font.widthOfTextAtSize(label, size);
    let x = width - textW - margin;
    let y = margin;
    if (position === 'bottom-left') { x = margin; y = margin; }
    else if (position === 'bottom-center') { x = (width - textW) / 2; y = margin; }
    else if (position === 'top-left') { x = margin; y = height - margin - size; }
    else if (position === 'top-center') { x = (width - textW) / 2; y = height - margin - size; }
    else if (position === 'top-right') { x = width - textW - margin; y = height - margin - size; }

    page.drawText(label, { x, y, size, font, color, opacity });
  });

  return doc.save({ useObjectStreams: true });
}

export async function applyOverlayPdf(baseBytes, overlayBytes, opts = {}) {
  const mode = opts.mode || 'overlay'; // 'overlay' | 'underlay'
  const repeat = opts.repeat || 'repeat-last'; // 'repeat-last' | 'cycle' | 'first-only'
  const opacity = Math.max(0.05, Math.min(1, Number(opts.opacity ?? 1)));

  const baseDoc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
  const overlayDoc = await PDFDocument.load(overlayBytes, { ignoreEncryption: true });
  const baseCount = baseDoc.getPageCount();
  const overlayCount = overlayDoc.getPageCount();
  if (!overlayCount) throw new Error('The overlay PDF has no pages.');

  const outDoc = await PDFDocument.create();
  const basePages = baseDoc.getPages();
  const overlayPages = overlayDoc.getPages();
  const embeddedBase = await outDoc.embedPages(basePages);
  const embeddedOverlay = await outDoc.embedPages(overlayPages);

  for (let i = 0; i < baseCount; i++) {
    const bp = embeddedBase[i];
    const outPage = outDoc.addPage([bp.width, bp.height]);

    let overlayIdx = -1;
    if (repeat === 'first-only') overlayIdx = i === 0 ? 0 : -1;
    else if (repeat === 'cycle') overlayIdx = i % overlayCount;
    else overlayIdx = Math.min(i, overlayCount - 1);

    const drawOverlay = () => {
      if (overlayIdx < 0) return;
      const op = embeddedOverlay[overlayIdx];
      const scale = Math.min(bp.width / op.width, bp.height / op.height);
      const drawW = op.width * scale;
      const drawH = op.height * scale;
      outPage.drawPage(op, {
        x: (bp.width - drawW) / 2,
        y: (bp.height - drawH) / 2,
        width: drawW,
        height: drawH,
        opacity
      });
    };

    const drawBase = () => {
      outPage.drawPage(bp, { x: 0, y: 0, width: bp.width, height: bp.height });
    };

    if (mode === 'underlay') {
      drawOverlay();
      drawBase();
    } else {
      drawBase();
      drawOverlay();
    }
  }

  return outDoc.save({ useObjectStreams: true });
}

export async function convertPdfToGrayscale(sourceBytes, pdfjsLib, opts = {}, onProgress = null) {
  const scale = Math.max(1, Math.min(2.5, Number(opts.scale ?? 1.5)));
  const quality = Math.max(0.5, Math.min(0.95, Number(opts.quality ?? 0.88)));
  const loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
  const pdfJsDoc = await loadingTask.promise;
  const outDoc = await PDFDocument.create();

  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    onProgress?.(i, pdfJsDoc.numPages);
    const pdfJsPage = await pdfJsDoc.getPage(i);
    const baseVp = pdfJsPage.getViewport({ scale: 1 });
    const vp = pdfJsPage.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfJsPage.render({ canvasContext: ctx, viewport: vp }).promise;

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = imgData.data;
    for (let p = 0; p < d.length; p += 4) {
      const gray = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
      d[p] = gray;
      d[p + 1] = gray;
      d[p + 2] = gray;
    }
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    const imgBytes = new Uint8Array(await blob.arrayBuffer());
    const embedded = await outDoc.embedJpg(imgBytes);
    const outPage = outDoc.addPage([baseVp.width, baseVp.height]);
    outPage.drawImage(embedded, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
    if (pdfJsPage.rotate) outPage.setRotation(degrees(0));
  }

  return outDoc.save({ useObjectStreams: true });
}

export async function detectBlankPages(sourceBytes, pdfjsLib, thresholdPercent = 99.2, onProgress = null) {
  const loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
  const pdfJsDoc = await loadingTask.promise;
  const results = [];

  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    onProgress?.(i, pdfJsDoc.numPages);
    const page = await pdfJsDoc.getPage(i);
    const vp = page.getViewport({ scale: 0.25 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const whiteness = computeCanvasWhitenessRatio(pixels);
    const textContent = await page.getTextContent();
    const hasText = textContent.items.some(item => (item.str || '').trim().length > 0);
    results.push({
      pageIndex: i - 1,
      pageNumber: i,
      whiteness,
      whitenessPercent: Number((whiteness * 100).toFixed(2)),
      hasText,
      isBlank: !hasText && isBlankByThreshold(whiteness, thresholdPercent)
    });
  }

  return results;
}

function pdfImageObjToBlob(imgObj) {
  if (!imgObj || !imgObj.data || !imgObj.width || !imgObj.height) return Promise.resolve(null);
  const { width, height, data, kind } = imgObj;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const out = ctx.createImageData(width, height);
  const dest = out.data;

  if (kind === 1 || data.length === width * height) {
    // Grayscale 1-bit/8-bit
    for (let i = 0; i < width * height; i++) {
      const v = data[i];
      dest[i * 4] = v;
      dest[i * 4 + 1] = v;
      dest[i * 4 + 2] = v;
      dest[i * 4 + 3] = 255;
    }
  } else if (data.length === width * height * 3) {
    // RGB
    for (let i = 0; i < width * height; i++) {
      dest[i * 4] = data[i * 3];
      dest[i * 4 + 1] = data[i * 3 + 1];
      dest[i * 4 + 2] = data[i * 3 + 2];
      dest[i * 4 + 3] = 255;
    }
  } else if (data.length === width * height * 4) {
    // RGBA
    dest.set(data);
  } else {
    return Promise.resolve(null);
  }

  ctx.putImageData(out, 0, 0);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
}

export async function extractImagesFromPdf(sourceBytes, pdfjsLib, onProgress = null) {
  const loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
  const pdfJsDoc = await loadingTask.promise;
  const extracted = [];
  const seen = new Set();
  const OPS = pdfjsLib.OPS || {};
  const paintImageOps = new Set(
    [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].filter(Boolean)
  );

  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    onProgress?.(i, pdfJsDoc.numPages);
    const page = await pdfJsDoc.getPage(i);
    const opList = await page.getOperatorList();
    // Ensure page resources are parsed by touching viewport metadata
    page.getViewport({ scale: 1 });

    for (let k = 0; k < opList.fnArray.length; k++) {
      if (!paintImageOps.has(opList.fnArray[k])) continue;
      const arg = opList.argsArray[k]?.[0];
      if (!arg) continue;
      const key = typeof arg === 'string' ? `p${i}:${arg}` : `p${i}:inline-${k}`;
      if (seen.has(key)) continue;
      seen.add(key);

      let imgObj = null;
      if (typeof arg === 'string') {
        imgObj = await new Promise(resolve => {
          try {
            page.objs.get(arg, obj => resolve(obj || null));
            setTimeout(() => resolve(null), 150);
          } catch {
            resolve(null);
          }
        });
      } else if (arg && arg.data && arg.width && arg.height) {
        imgObj = arg;
      }

      if (!imgObj || imgObj.width < 8 || imgObj.height < 8) continue;
      const blob = await pdfImageObjToBlob(imgObj);
      if (!blob) continue;
      extracted.push({
        name: `page-${i}-img-${extracted.length + 1}.png`,
        pageNumber: i,
        width: imgObj.width,
        height: imgObj.height,
        blob,
        url: URL.createObjectURL(blob)
      });
    }
  }

  return extracted;
}

export async function buildImagesZip(images, baseName = 'document') {
  const zip = new JSZip();
  for (const img of images) {
    zip.file(img.name, img.blob);
  }
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const cleanBase = baseName.replace(/\.pdf$/i, '') || 'document';
  return { zipBlob, filename: `${cleanBase}-images.zip` };
}
