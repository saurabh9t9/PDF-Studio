import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

function sanitizeWinAnsi(text) {
  return String(text ?? '')
    .replace(/\u2018|\u2019/g, "'")
    .replace(/\u201C|\u201D/g, '"')
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/\u2022/g, '- ')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '?');
}

export function parseMarkdownToBlocks(markdown = '') {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let inCode = false;
  let codeLines = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      if (inCode) {
        blocks.push({ type: 'code', text: codeLines.join('\n') });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    if (!trimmed) {
      blocks.push({ type: 'spacer' });
      continue;
    }
    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      blocks.push({ type: 'rule' });
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].replace(/\*\*/g, '') });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      blocks.push({ type: 'list', ordered: false, text: trimmed.replace(/^[-*+]\s+/, '').replace(/\*\*/g, '') });
      continue;
    }
    const orderedMatch = /^(\d+)\.\s+(.*)$/.exec(trimmed);
    if (orderedMatch) {
      blocks.push({ type: 'list', ordered: true, marker: orderedMatch[1], text: orderedMatch[2].replace(/\*\*/g, '') });
      continue;
    }
    if (trimmed.startsWith('> ')) {
      blocks.push({ type: 'quote', text: trimmed.slice(2).replace(/\*\*/g, '') });
      continue;
    }
    if (trimmed.includes('|') && /^\|.*\|$/.test(trimmed)) {
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
      const cells = trimmed.slice(1, -1).split('|').map(c => c.trim());
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'table') last.rows.push(cells);
      else blocks.push({ type: 'table', rows: [cells] });
      continue;
    }
    blocks.push({ type: 'paragraph', text: trimmed.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/`([^`]+)`/g, '$1') });
  }
  if (inCode && codeLines.length) {
    blocks.push({ type: 'code', text: codeLines.join('\n') });
  }
  return blocks;
}

export function clusterTextItemsToRows(items = [], yTolerance = 4) {
  const positioned = items
    .map(item => {
      const text = String(item.str ?? '').trim();
      if (!text) return null;
      const x = item.transform ? item.transform[4] : (item.x ?? 0);
      const y = item.transform ? item.transform[5] : (item.y ?? 0);
      return { text, x, y };
    })
    .filter(Boolean)
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const rows = [];
  for (const item of positioned) {
    let target = null;
    for (const row of rows) {
      if (Math.abs(row.y - item.y) <= yTolerance) {
        target = row;
        break;
      }
    }
    if (!target) {
      target = { y: item.y, cells: [] };
      rows.push(target);
    }
    target.cells.push(item);
  }

  return rows.map(row => row.cells.sort((a, b) => a.x - b.x).map(c => c.text));
}

export function rowsToCsv(rows = []) {
  const escape = cell => {
    const s = String(cell ?? '');
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  return rows.map(row => row.map(escape).join(',')).join('\n');
}

function wrapText(text, font, size, maxWidth) {
  const safe = sanitizeWinAnsi(text);
  const out = [];
  for (const rawLine of safe.split('\n')) {
    if (!rawLine.trim()) {
      out.push('');
      continue;
    }
    const words = rawLine.split(/\s+/);
    let current = '';
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(next, size) > maxWidth) {
        out.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) out.push(current);
  }
  return out;
}

function resolvePageSize(pageSize = 'letter', orientation = 'portrait') {
  const map = { letter: [612, 792], a4: [595.28, 841.89], legal: [612, 1008] };
  const [w, h] = map[pageSize] || map.letter;
  return orientation === 'landscape' ? [Math.max(w, h), Math.min(w, h)] : [Math.min(w, h), Math.max(w, h)];
}

async function renderBlocksToPdf(blocks, opts = {}) {
  const out = await PDFDocument.create();
  const regular = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const italic = await out.embedFont(StandardFonts.HelveticaOblique);
  const mono = await out.embedFont(StandardFonts.Courier);

  const [pageW, pageH] = resolvePageSize(opts.pageSize || 'letter', opts.orientation || 'portrait');
  const margin = Math.max(24, Number(opts.margin ?? 50));
  const baseSize = Math.max(8, Math.min(20, Number(opts.fontSize ?? 11)));
  const maxWidth = pageW - margin * 2;
  const ink = rgb(0.18, 0.16, 0.15);
  const muted = rgb(0.45, 0.41, 0.38);
  const border = rgb(0.84, 0.80, 0.76);
  const subtle = rgb(0.97, 0.94, 0.91);

  let page = out.addPage([pageW, pageH]);
  let cursorY = pageH - margin;
  const ensure = needed => {
    if (cursorY - needed < margin) {
      page = out.addPage([pageW, pageH]);
      cursorY = pageH - margin;
    }
  };

  for (const block of blocks) {
    if (block.type === 'spacer') {
      cursorY -= baseSize * 0.8;
      continue;
    }
    if (block.type === 'rule') {
      ensure(16);
      cursorY -= 6;
      page.drawLine({
        start: { x: margin, y: cursorY },
        end: { x: pageW - margin, y: cursorY },
        thickness: 0.75,
        color: border
      });
      cursorY -= 10;
      continue;
    }
    if (block.type === 'heading') {
      const size = Math.max(baseSize + 1, 24 - (block.level - 1) * 2.5);
      const lineH = size * 1.32;
      const lines = wrapText(block.text, bold, size, maxWidth);
      cursorY -= 6;
      for (const line of lines) {
        ensure(lineH);
        page.drawText(line, { x: margin, y: cursorY - size, size, font: bold, color: ink });
        cursorY -= lineH;
      }
      cursorY -= 5;
      continue;
    }
    if (block.type === 'list') {
      const indent = 16;
      const marker = block.ordered ? `${block.marker}.` : '-';
      const lines = wrapText(block.text, regular, baseSize, maxWidth - indent);
      const lineH = baseSize * 1.45;
      lines.forEach((line, idx) => {
        ensure(lineH);
        if (idx === 0) page.drawText(marker, { x: margin + 2, y: cursorY - baseSize, size: baseSize, font: bold, color: muted });
        page.drawText(line, { x: margin + indent, y: cursorY - baseSize, size: baseSize, font: regular, color: ink });
        cursorY -= lineH;
      });
      cursorY -= 2;
      continue;
    }
    if (block.type === 'quote') {
      const lines = wrapText(block.text, italic, baseSize, maxWidth - 20);
      const lineH = baseSize * 1.45;
      const boxH = lines.length * lineH + 10;
      ensure(boxH + 4);
      page.drawRectangle({ x: margin, y: cursorY - boxH, width: maxWidth, height: boxH, color: subtle });
      lines.forEach((line, idx) => {
        page.drawText(line, { x: margin + 12, y: cursorY - 5 - baseSize - idx * lineH, size: baseSize, font: italic, color: muted });
      });
      cursorY -= boxH + 8;
      continue;
    }
    if (block.type === 'code') {
      const size = Math.max(8, baseSize - 1.5);
      const lineH = size * 1.4;
      const lines = wrapText(block.text, mono, size, maxWidth - 18);
      const boxH = Math.max(lineH + 12, lines.length * lineH + 12);
      ensure(boxH + 4);
      page.drawRectangle({ x: margin, y: cursorY - boxH, width: maxWidth, height: boxH, color: subtle, borderColor: border, borderWidth: 0.5 });
      lines.forEach((line, idx) => {
        page.drawText(line, { x: margin + 9, y: cursorY - 6 - size - idx * lineH, size, font: mono, color: ink });
      });
      cursorY -= boxH + 8;
      continue;
    }
    if (block.type === 'table' && block.rows.length) {
      const cols = Math.max(...block.rows.map(r => r.length));
      const colW = maxWidth / Math.max(1, cols);
      const size = Math.max(8.5, baseSize - 1);
      const lineH = size * 1.35;
      block.rows.forEach((row, rIdx) => {
        const font = rIdx === 0 ? bold : regular;
        const wrapped = row.map(c => wrapText(c, font, size, Math.max(16, colW - 10)));
        const maxL = Math.max(1, ...wrapped.map(w => w.length));
        const rowH = maxL * lineH + 10;
        ensure(rowH + 2);
        for (let c = 0; c < cols; c++) {
          const x = margin + c * colW;
          page.drawRectangle({
            x,
            y: cursorY - rowH,
            width: colW,
            height: rowH,
            color: rIdx === 0 ? subtle : undefined,
            borderColor: border,
            borderWidth: 0.5
          });
          (wrapped[c] || []).forEach((line, lIdx) => {
            page.drawText(line, { x: x + 5, y: cursorY - 5 - size - lIdx * lineH, size, font, color: ink });
          });
        }
        cursorY -= rowH;
      });
      cursorY -= 8;
      continue;
    }

    const lines = wrapText(block.text, regular, baseSize, maxWidth);
    const lineH = baseSize * 1.48;
    for (const line of lines) {
      ensure(lineH);
      page.drawText(line, { x: margin, y: cursorY - baseSize, size: baseSize, font: regular, color: ink });
      cursorY -= lineH;
    }
    cursorY -= 4;
  }

  return out.save({ useObjectStreams: true });
}

export async function textToPdfBytes(text, opts = {}) {
  const paragraphs = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = paragraphs.map(p => (p.trim() ? { type: 'paragraph', text: p } : { type: 'spacer' }));
  return renderBlocksToPdf(blocks.length ? blocks : [{ type: 'paragraph', text: '' }], opts);
}

export async function markdownToPdfBytes(markdown, opts = {}) {
  const blocks = parseMarkdownToBlocks(markdown);
  return renderBlocksToPdf(blocks.length ? blocks : [{ type: 'paragraph', text: '' }], opts);
}

export function sanitizeHtmlToBlocks(html = '') {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  // Strip unsafe or non-content tags before extracting readable document blocks
  doc.querySelectorAll('script, style, iframe, object, embed, noscript, svg').forEach(el => el.remove());
  const blocks = [];
  const walk = node => {
    for (const child of node.childNodes || []) {
      if (child.nodeType === 3) {
        const text = (child.textContent || '').trim();
        if (text) blocks.push({ type: 'paragraph', text });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const text = (child.textContent || '').trim();
        if (text) blocks.push({ type: 'heading', level: Number(tag[1]), text });
      } else if (tag === 'hr') {
        blocks.push({ type: 'rule' });
      } else if (tag === 'pre') {
        const text = child.textContent || '';
        if (text.trim()) blocks.push({ type: 'code', text });
      } else if (tag === 'blockquote') {
        const text = (child.textContent || '').trim();
        if (text) blocks.push({ type: 'quote', text });
      } else if (tag === 'li') {
        const text = (child.textContent || '').trim();
        const ordered = child.parentElement?.tagName?.toLowerCase() === 'ol';
        if (text) blocks.push({ type: 'list', ordered, marker: '•', text });
      } else if (tag === 'table') {
        const rows = [...child.querySelectorAll('tr')].map(tr =>
          [...tr.querySelectorAll('th, td')].map(cell => (cell.textContent || '').trim())
        ).filter(r => r.length);
        if (rows.length) blocks.push({ type: 'table', rows });
      } else if (tag === 'p') {
        const text = (child.textContent || '').trim();
        if (text) blocks.push({ type: 'paragraph', text });
      } else if (tag === 'br') {
        blocks.push({ type: 'spacer' });
      } else {
        walk(child);
      }
    }
  };
  walk(doc.body || doc);
  return blocks;
}

export async function htmlToPdfBytes(html, opts = {}) {
  const blocks = sanitizeHtmlToBlocks(html);
  return renderBlocksToPdf(blocks.length ? blocks : [{ type: 'paragraph', text: '' }], opts);
}

export async function imagesToPdfBytes(imageFiles, opts = {}) {
  const out = await PDFDocument.create();
  const [pageW, pageH] = resolvePageSize(opts.pageSize || 'letter', opts.orientation || 'portrait');
  const margin = Math.max(0, Number(opts.margin ?? 20));
  const fitMode = opts.fitMode || 'fit'; // 'fit' | 'fill' | 'match-image'

  for (const file of imageFiles) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const type = (file.type || '').toLowerCase();
    let embedded = null;
    if (type.includes('png')) {
      embedded = await out.embedPng(raw);
    } else if (type.includes('jpeg') || type.includes('jpg')) {
      embedded = await out.embedJpg(raw);
    } else {
      const bitmap = await createImageBitmap(new Blob([raw]));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const pngBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      embedded = await out.embedPng(new Uint8Array(await pngBlob.arrayBuffer()));
    }

    if (fitMode === 'match-image') {
      const page = out.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, { x: 0, y: 0, width: embedded.width, height: embedded.height });
      continue;
    }

    const page = out.addPage([pageW, pageH]);
    const availW = Math.max(10, pageW - margin * 2);
    const availH = Math.max(10, pageH - margin * 2);
    const scale = fitMode === 'fill'
      ? Math.max(availW / embedded.width, availH / embedded.height)
      : Math.min(availW / embedded.width, availH / embedded.height);
    const drawW = embedded.width * scale;
    const drawH = embedded.height * scale;
    page.drawImage(embedded, {
      x: margin + (availW - drawW) / 2,
      y: margin + (availH - drawH) / 2,
      width: drawW,
      height: drawH
    });
  }

  return out.save({ useObjectStreams: true });
}

export async function pdfToCsv(sourceBytes, pdfjsLib) {
  const loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
  const pdfJsDoc = await loadingTask.promise;
  const allRows = [];

  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    const page = await pdfJsDoc.getPage(i);
    const textContent = await page.getTextContent();
    const rows = clusterTextItemsToRows(textContent.items);
    if (pdfJsDoc.numPages > 1) {
      allRows.push([`Page ${i}`]);
    }
    allRows.push(...rows);
  }

  return { rows: allRows, csv: rowsToCsv(allRows) };
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function buildDocxBlobFromPages(pageTexts, title = 'Document') {
  const zip = new JSZip();
  const paragraphs = [];

  pageTexts.forEach((lines, pageIndex) => {
    if (pageIndex > 0) {
      paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    const entries = Array.isArray(lines) ? lines : String(lines || '').split('\n');
    for (const raw of entries) {
      const line = String(raw || '').trim();
      if (!line) {
        paragraphs.push('<w:p/>');
        continue;
      }
      paragraphs.push(
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r></w:p>`
      );
    }
  });

  if (!paragraphs.length) {
    paragraphs.push('<w:p><w:r><w:t></w:t></w:r></w:p>');
  }

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`
  );

  zip.file(
    'docProps/core.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>${escapeXml(title)}</dc:title>
  <dc:creator>PDF Studio</dc:creator>
</cp:coreProperties>`
  );

  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>
  </w:body>
</w:document>`
  );

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  });
}

export async function pdfToDocxBytes(sourceBytes, pdfjsLib, title = 'Document') {
  const loadingTask = pdfjsLib.getDocument({ data: sourceBytes.slice() });
  const pdfJsDoc = await loadingTask.promise;
  const pageTexts = [];
  for (let i = 1; i <= pdfJsDoc.numPages; i++) {
    const page = await pdfJsDoc.getPage(i);
    const content = await page.getTextContent();
    const rows = clusterTextItemsToRows(content.items, 4);
    pageTexts.push(rows.map(cells => cells.join(' ')));
  }
  return buildDocxBlobFromPages(pageTexts, title);
}
