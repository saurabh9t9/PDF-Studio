import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { sanitizePdfText } from '../editor/pdfCache.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function localName(node) {
  return node.localName || node.nodeName.replace(/^.*:/, '');
}

function getAttr(element, name, ns = null) {
  if (!element || !element.getAttribute) return '';
  return (
    (ns && element.getAttributeNS?.(ns, name)) ||
    element.getAttribute(`r:${name}`) ||
    element.getAttribute(`w:${name}`) ||
    element.getAttribute(name) ||
    ''
  );
}

function findChild(node, name) {
  for (const child of node.childNodes) {
    if (child.nodeType === 1 && localName(child) === name) return child;
  }
  return null;
}

function findChildren(node, name) {
  const result = [];
  for (const child of node.childNodes) {
    if (child.nodeType === 1 && localName(child) === name) result.push(child);
  }
  return result;
}

function findAllByLocalName(root, name) {
  const out = [];
  const walk = node => {
    for (const child of node.childNodes || []) {
      if (child.nodeType !== 1) continue;
      if (localName(child) === name) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function parseRelationships(xmlText) {
  const map = new Map();
  if (!xmlText) return map;
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  for (const rel of findAllByLocalName(doc, 'Relationship')) {
    const id = getAttr(rel, 'Id');
    const target = getAttr(rel, 'Target');
    const type = getAttr(rel, 'Type');
    if (id && target) {
      map.set(id, {
        target: target.replace(/^\/+/, ''),
        type: type || ''
      });
    }
  }
  return map;
}

function resolveZipPath(target) {
  const clean = target.replace(/^\/+/, '');
  if (clean.startsWith('word/')) return clean;
  if (clean.startsWith('../')) return clean.replace(/^\.\.\//, '');
  return `word/${clean}`;
}

function resolveAlternateContent(node) {
  const choice = findChild(node, 'Choice');
  if (choice) return choice;
  const fallback = findChild(node, 'Fallback');
  return fallback || node;
}

function getEffectiveChildren(node) {
  const result = [];
  for (const child of node.childNodes || []) {
    if (child.nodeType !== 1) continue;
    if (localName(child) === 'AlternateContent') {
      const picked = resolveAlternateContent(child);
      result.push(...getEffectiveChildren(picked));
    } else {
      result.push(child);
    }
  }
  return result;
}

function findAllEffectiveByLocalName(root, name) {
  const out = [];
  const walk = node => {
    for (const child of getEffectiveChildren(node)) {
      if (localName(child) === name) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function parseDrawingOrPict(node, rels) {
  const items = [];

  // 1. Embedded raster images (<a:blip r:embed="rId..."> and legacy <v:imagedata r:id="rId...">)
  for (const blip of findAllEffectiveByLocalName(node, 'blip')) {
    const rId = getAttr(blip, 'embed', R_NS) || getAttr(blip, 'link', R_NS);
    if (rId && rels.has(rId)) {
      const extent = findAllEffectiveByLocalName(node, 'extent')[0];
      const cxEmu = extent ? Number(getAttr(extent, 'cx')) || 0 : 0;
      const cyEmu = extent ? Number(getAttr(extent, 'cy')) || 0 : 0;
      // 1 inch = 914400 EMU = 72 pt
      items.push({
        type: 'image',
        target: resolveZipPath(rels.get(rId).target),
        widthPt: cxEmu > 0 ? cxEmu / 12700 : 0,
        heightPt: cyEmu > 0 ? cyEmu / 12700 : 0
      });
    }
  }

  for (const imgData of findAllEffectiveByLocalName(node, 'imagedata')) {
    const rId = getAttr(imgData, 'id', R_NS);
    if (rId && rels.has(rId)) {
      items.push({
        type: 'image',
        target: resolveZipPath(rels.get(rId).target),
        widthPt: 0,
        heightPt: 0
      });
    }
  }

  // 2. Embedded charts (<c:chart r:id="rId...">)
  for (const chartRef of findAllEffectiveByLocalName(node, 'chart')) {
    const rId = getAttr(chartRef, 'id', R_NS);
    if (rId && rels.has(rId)) {
      items.push({
        type: 'chart',
        target: resolveZipPath(rels.get(rId).target)
      });
    }
  }

  // 3. Vector shape / SmartArt / textbox text fallback (only if no image/chart matched)
  if (!items.length) {
    const tNodes = findAllEffectiveByLocalName(node, 't');
    const shapeText = tNodes.map(t => sanitizePdfText(t.textContent || '')).join(' ').replace(/\s+/g, ' ').trim();
    if (shapeText) {
      items.push({ type: 'callout', text: shapeText });
    } else {
      items.push({ type: 'unsupported' });
    }
  }

  return items;
}

function parseChartXml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const titleNode = findAllByLocalName(doc, 'title')[0];
  const title = titleNode
    ? findAllByLocalName(titleNode, 't').map(t => sanitizePdfText(t.textContent || '')).join(' ').trim()
    : 'Embedded Chart';

  const seriesNodes = findAllByLocalName(doc, 'ser');
  const series = [];
  for (const ser of seriesNodes) {
    const txNode = findChild(ser, 'tx');
    const name = txNode
      ? findAllByLocalName(txNode, 'v').map(v => sanitizePdfText(v.textContent || '')).join(' ').trim()
      : '';
    const catNode = findChild(ser, 'cat');
    const valNode = findChild(ser, 'val');
    const categories = catNode
      ? findAllByLocalName(catNode, 'pt')
          .sort((a, b) => Number(getAttr(a, 'idx')) - Number(getAttr(b, 'idx')))
          .map(pt => sanitizePdfText(findChild(pt, 'v')?.textContent || ''))
      : [];
    const values = valNode
      ? findAllByLocalName(valNode, 'pt')
          .sort((a, b) => Number(getAttr(a, 'idx')) - Number(getAttr(b, 'idx')))
          .map(pt => {
            const parsed = Number(findChild(pt, 'v')?.textContent ?? 0);
            return Number.isFinite(parsed) ? parsed : 0;
          })
      : [];
    if (values.length) {
      series.push({ name: name || `Series ${series.length + 1}`, categories, values });
    }
  }
  return { title, series };
}

function isTogglePropOn(rPr, tag) {
  if (!rPr) return false;
  const el = findChild(rPr, tag);
  if (!el) return false;
  const val = getAttr(el, 'val').toLowerCase();
  return val !== '0' && val !== 'false' && val !== 'none';
}

function extractParagraphContent(paragraphNode, rels) {
  const runs = [];
  const embedded = [];
  const visit = (node, inheritedStyle) => {
    for (const child of getEffectiveChildren(node)) {
      const tag = localName(child);
      if (tag === 'r') {
        const rPr = findChild(child, 'rPr');
        const bold = inheritedStyle.bold || isTogglePropOn(rPr, 'b');
        const italic = inheritedStyle.italic || isTogglePropOn(rPr, 'i');
        const szNode = rPr ? findChild(rPr, 'sz') : null;
        const sizeHalfPt = szNode ? Number(getAttr(szNode, 'val')) : 0;
        const size = sizeHalfPt > 0 ? Math.max(7, Math.min(40, sizeHalfPt / 2)) : inheritedStyle.size;
        let text = '';
        for (const runChild of getEffectiveChildren(child)) {
          const rTag = localName(runChild);
          if (rTag === 't') text += runChild.textContent || '';
          else if (rTag === 'tab') text += '    ';
          else if (rTag === 'br') text += '\n';
          else if (rTag === 'drawing' || rTag === 'pict') {
            if (text) {
              runs.push({ text: sanitizePdfText(text), bold, italic, size });
              text = '';
            }
            embedded.push(...parseDrawingOrPict(runChild, rels));
          }
        }
        if (text) runs.push({ text: sanitizePdfText(text), bold, italic, size });
      } else if (tag === 'hyperlink' || tag === 'ins' || tag === 'smartTag') {
        visit(child, inheritedStyle);
      } else if (tag === 'drawing' || tag === 'pict') {
        embedded.push(...parseDrawingOrPict(child, rels));
      }
    }
  };
  visit(paragraphNode, { bold: false, italic: false, size: null });
  return { runs, embedded };
}

function parseParagraph(paragraphNode, rels) {
  const pPr = findChild(paragraphNode, 'pPr');
  const pStyle = pPr ? findChild(pPr, 'pStyle') : null;
  const styleName = pStyle ? getAttr(pStyle, 'val') : '';
  const numPr = pPr ? findChild(pPr, 'numPr') : null;
  const headingMatch = /Heading([1-6])/i.exec(styleName);
  const isTitle = /^Title$/i.test(styleName);
  const isSubtitle = /^Subtitle$/i.test(styleName);
  const isListItem = Boolean(numPr);
  const ilvlNode = numPr ? findChild(numPr, 'ilvl') : null;
  const listLevel = ilvlNode ? Number(getAttr(ilvlNode, 'val')) || 0 : 0;

  let kind = 'paragraph';
  let baseSize = 10.5;
  let defaultBold = false;
  let defaultItalic = false;

  if (isTitle) {
    kind = 'heading';
    baseSize = 22;
    defaultBold = true;
  } else if (isSubtitle) {
    kind = 'subtitle';
    baseSize = 13;
    defaultItalic = true;
  } else if (headingMatch) {
    const level = Number(headingMatch[1]);
    kind = 'heading';
    baseSize = Math.max(11.5, 20 - (level - 1) * 2);
    defaultBold = true;
  } else if (isListItem) {
    kind = 'list';
  }

  const { runs: rawRuns, embedded } = extractParagraphContent(paragraphNode, rels);
  const runs = rawRuns.map(run => ({
    ...run,
    bold: run.bold || defaultBold,
    italic: run.italic || defaultItalic,
    size: run.size || baseSize
  }));

  return {
    type: 'paragraph',
    kind,
    baseSize,
    listLevel,
    runs,
    embedded,
    text: runs.map(run => run.text).join('')
  };
}

function parseTable(tableNode, rels) {
  const rows = [];
  for (const tr of findChildren(tableNode, 'tr')) {
    const cells = [];
    for (const tc of findChildren(tr, 'tc')) {
      const paragraphs = findChildren(tc, 'p').map(p => parseParagraph(p, rels).text.trim()).filter(Boolean);
      cells.push(paragraphs.join(' '));
    }
    if (cells.length) rows.push(cells);
  }
  return { type: 'table', rows };
}

function parseDocumentXml(xmlText, rels) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Could not parse the DOCX document XML.');
  }
  const body =
    doc.getElementsByTagNameNS(W_NS, 'body')[0] ||
    doc.getElementsByTagName('w:body')[0] ||
    doc.getElementsByTagName('body')[0];
  if (!body) {
    throw new Error('This DOCX file does not contain a readable document body.');
  }

  const blocks = [];
  for (const child of body.childNodes) {
    if (child.nodeType !== 1) continue;
    const tag = localName(child);
    if (tag === 'p') blocks.push(parseParagraph(child, rels));
    else if (tag === 'tbl') blocks.push(parseTable(child, rels));
  }
  return blocks;
}

function wrapWordsIntoLines(text, font, size, maxWidth) {
  const safe = sanitizePdfText(text);
  const lines = [];
  for (const paragraph of safe.split('\n')) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

async function embedZipImage(output, zip, zipPath) {
  const entry = zip.file(zipPath);
  if (!entry) return null;
  const rawBytes = await entry.async('uint8array');
  const lower = zipPath.toLowerCase();

  if (lower.endsWith('.png')) {
    return output.embedPng(rawBytes);
  }
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    return output.embedJpg(rawBytes);
  }

  // Convert WebP / GIF / BMP via browser canvas into PNG for pdf-lib embedding
  if (typeof document !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    try {
      const blob = new Blob([rawBytes]);
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      bitmap.close?.();
      const pngDataUrl = canvas.toDataURL('image/png');
      const pngBytes = await fetch(pngDataUrl).then(r => r.arrayBuffer());
      return output.embedPng(pngBytes);
    } catch {
      return null;
    }
  }
  return null;
}

function layoutMixedRuns(runs, pickFont, maxWidth, baseSize, prefix = '') {
  const tokens = [];
  if (prefix) {
    tokens.push({ text: prefix, bold: false, italic: false, size: baseSize });
  }
  for (const run of runs) {
    const parts = sanitizePdfText(run.text).split(/(\n|\s+)/);
    for (const part of parts) {
      if (!part) continue;
      tokens.push({ text: part, bold: run.bold, italic: run.italic, size: run.size || baseSize });
    }
  }

  const lines = [];
  let current = [];
  let lineWidth = 0;

  for (const token of tokens) {
    if (token.text === '\n') {
      lines.push(current);
      current = [];
      lineWidth = 0;
      continue;
    }
    const font = pickFont(token.bold, token.italic);
    const w = font.widthOfTextAtSize(token.text, token.size);
    if (!current.length && /^\s+$/.test(token.text)) continue;
    if (current.length && lineWidth + w > maxWidth && !/^\s+$/.test(token.text)) {
      while (current.length && /^\s+$/.test(current[current.length - 1].text)) current.pop();
      lines.push(current);
      current = [];
      lineWidth = 0;
    }
    current.push({ ...token, font, width: w });
    lineWidth += w;
  }
  if (current.length) lines.push(current);
  return lines;
}

export async function convertDocxInBrowser(arrayBuffer) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const documentEntry = zip.file('word/document.xml');
  if (!documentEntry) {
    throw new Error('This file is not a valid DOCX archive (missing word/document.xml).');
  }

  const relsEntry = zip.file('word/_rels/document.xml.rels');
  const rels = parseRelationships(relsEntry ? await relsEntry.async('text') : '');
  const xmlText = await documentEntry.async('text');
  const blocks = parseDocumentXml(xmlText, rels);

  const output = await PDFDocument.create();
  const fonts = {
    regular: await output.embedFont(StandardFonts.Helvetica),
    bold: await output.embedFont(StandardFonts.HelveticaBold),
    italic: await output.embedFont(StandardFonts.HelveticaOblique),
    boldItalic: await output.embedFont(StandardFonts.HelveticaBoldOblique)
  };

  const pageWidth = 612;
  const pageHeight = 792;
  const marginX = 56;
  const marginTop = 58;
  const marginBottom = 56;
  const contentWidth = pageWidth - marginX * 2;
  const textColor = rgb(0.18, 0.16, 0.15);
  const mutedColor = rgb(0.45, 0.41, 0.38);
  const accentColor = rgb(0.93, 0.42, 0.17);
  const accentSoft = rgb(0.99, 0.94, 0.90);
  const borderColor = rgb(0.84, 0.80, 0.76);
  const headerFill = rgb(0.97, 0.94, 0.91);

  let page = output.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - marginTop;
  let hasUnsupportedObjects = false;

  const ensureSpace = neededHeight => {
    if (cursorY - neededHeight < marginBottom) {
      page = output.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - marginTop;
    }
  };

  const pickFont = (bold, italic) => {
    if (bold && italic) return fonts.boldItalic;
    if (bold) return fonts.bold;
    if (italic) return fonts.italic;
    return fonts.regular;
  };

  const drawChart = chartData => {
    const visibleSeries = chartData.series.slice(0, 3);
    if (!visibleSeries.length) return;
    const palette = [accentColor, rgb(0.32, 0.28, 0.25), rgb(0.76, 0.56, 0.42)];
    const rowCount = Math.min(10, Math.max(...visibleSeries.map(s => s.values.length)));
    if (!rowCount) return;

    const multiSeries = visibleSeries.length > 1;
    const groupH = multiSeries ? visibleSeries.length * 10 + 10 : 20;
    const legendH = multiSeries ? 18 : 0;
    const chartHeight = 36 + legendH + rowCount * groupH + 10;
    ensureSpace(chartHeight + 12);

    const boxTop = cursorY;
    const boxBottom = boxTop - chartHeight;
    page.drawRectangle({
      x: marginX,
      y: boxBottom,
      width: contentWidth,
      height: chartHeight,
      color: rgb(0.995, 0.985, 0.975),
      borderColor,
      borderWidth: 0.75
    });

    page.drawText(sanitizePdfText(chartData.title), {
      x: marginX + 12,
      y: boxTop - 18,
      size: 11,
      font: fonts.bold,
      color: textColor
    });

    if (multiSeries) {
      let lx = marginX + 12;
      const ly = boxTop - 33;
      visibleSeries.forEach((ser, sIdx) => {
        page.drawRectangle({ x: lx, y: ly, width: 8, height: 8, color: palette[sIdx % palette.length] });
        const label = sanitizePdfText(ser.name).slice(0, 18);
        page.drawText(label, { x: lx + 12, y: ly + 0.5, size: 8, font: fonts.regular, color: mutedColor });
        lx += Math.min(140, 24 + fonts.regular.widthOfTextAtSize(label, 8) + 12);
      });
    }

    const allVals = visibleSeries.flatMap(s => s.values.slice(0, rowCount).map(v => Math.abs(v)));
    const maxVal = Math.max(1, ...allVals);
    const labelW = 120;
    const valueW = 48;
    const maxBarW = Math.max(60, contentWidth - labelW - valueW - 32);
    const startY = boxTop - 38 - legendH;
    const categories = visibleSeries[0].categories;

    for (let idx = 0; idx < rowCount; idx++) {
      const groupTopY = startY - idx * groupH;
      const catLabel = (categories[idx] || `Item ${idx + 1}`).slice(0, 22);
      page.drawText(catLabel, {
        x: marginX + 12,
        y: groupTopY - (multiSeries ? 4 : 0),
        size: 8.5,
        font: fonts.regular,
        color: mutedColor
      });

      visibleSeries.forEach((ser, sIdx) => {
        const val = ser.values[idx];
        if (typeof val !== 'number' || !Number.isFinite(val)) return;
        const rowY = groupTopY - sIdx * 10;
        const barW = Math.max(2, (Math.abs(val) / maxVal) * maxBarW);
        const barH = multiSeries ? 7 : 11;
        page.drawRectangle({
          x: marginX + 12 + labelW,
          y: rowY - (multiSeries ? 1 : 2),
          width: barW,
          height: barH,
          color: palette[sIdx % palette.length]
        });
        page.drawText(String(Number.isInteger(val) ? val : val.toFixed(1)), {
          x: marginX + 18 + labelW + barW,
          y: rowY - (multiSeries ? 0.5 : 0),
          size: multiSeries ? 7 : 8.5,
          font: fonts.bold,
          color: textColor
        });
      });
    }

    cursorY = boxBottom - 10;
  };

  const drawEmbeddedItem = async item => {
    if (item.type === 'image') {
      const embeddedImg = await embedZipImage(output, zip, item.target);
      if (!embeddedImg) {
        hasUnsupportedObjects = true;
        return;
      }
      const natW = embeddedImg.width;
      const natH = embeddedImg.height;
      let drawW = item.widthPt > 0 ? Math.min(contentWidth, item.widthPt) : Math.min(contentWidth, natW);
      let drawH = item.heightPt > 0 ? (item.heightPt * (drawW / (item.widthPt || drawW))) : natH * (drawW / Math.max(1, natW));
      const maxH = pageHeight - marginTop - marginBottom - 12;
      if (drawH > maxH) {
        const s = maxH / drawH;
        drawW *= s;
        drawH *= s;
      }
      ensureSpace(drawH + 8);
      page.drawImage(embeddedImg, {
        x: marginX,
        y: cursorY - drawH,
        width: drawW,
        height: drawH
      });
      cursorY -= drawH + 10;
      return;
    }

    if (item.type === 'chart') {
      const entry = zip.file(item.target);
      if (!entry) {
        hasUnsupportedObjects = true;
        return;
      }
      const chartData = parseChartXml(await entry.async('text'));
      if (chartData.series.length) {
        drawChart(chartData);
      } else {
        hasUnsupportedObjects = true;
      }
      return;
    }

    if (item.type === 'callout') {
      const lines = wrapWordsIntoLines(item.text, fonts.regular, 9.5, contentWidth - 24);
      const boxH = Math.max(28, lines.length * 13 + 16);
      ensureSpace(boxH + 8);
      const topY = cursorY;
      const botY = topY - boxH;
      page.drawRectangle({
        x: marginX,
        y: botY,
        width: contentWidth,
        height: boxH,
        color: accentSoft,
        borderColor,
        borderWidth: 0.75
      });
      lines.forEach((line, idx) => {
        if (!line) return;
        page.drawText(line, {
          x: marginX + 12,
          y: topY - 12 - 9.5 - idx * 13,
          size: 9.5,
          font: fonts.regular,
          color: textColor
        });
      });
      cursorY = botY - 10;
      return;
    }

    hasUnsupportedObjects = true;
  };

  for (const block of blocks) {
    if (block.type === 'paragraph') {
      for (const item of block.embedded || []) {
        await drawEmbeddedItem(item);
      }

      if (!block.text.trim()) {
        if (!(block.embedded && block.embedded.length)) {
          cursorY -= 8;
          ensureSpace(14);
        }
        continue;
      }

      const indent = block.kind === 'list' ? 18 + Math.min(block.listLevel, 4) * 14 : 0;
      const prefix = block.kind === 'list' ? '- ' : '';
      const availableWidth = contentWidth - indent;
      const isHeading = block.kind === 'heading';
      const baseSize = block.baseSize;
      const lineHeight = baseSize * (isHeading ? 1.32 : 1.48);

      if (isHeading) cursorY -= 8;

      const lines = layoutMixedRuns(block.runs, pickFont, availableWidth, baseSize, prefix);
      for (const tokens of lines) {
        ensureSpace(lineHeight);
        let drawX = marginX + indent;
        for (const tok of tokens) {
          page.drawText(tok.text, {
            x: drawX,
            y: cursorY - tok.size,
            size: tok.size,
            font: tok.font,
            color: block.kind === 'subtitle' ? mutedColor : textColor
          });
          drawX += tok.width;
        }
        cursorY -= lineHeight;
      }

      cursorY -= isHeading ? 6 : block.kind === 'list' ? 3 : 6;
      continue;
    }

    if (block.type === 'table' && block.rows.length) {
      const colCount = Math.max(...block.rows.map(row => row.length));
      const colWidth = contentWidth / Math.max(1, colCount);
      const cellPad = 6;
      const cellFontSize = 9.5;
      const cellLineHeight = 13;

      cursorY -= 6;
      block.rows.forEach((row, rowIndex) => {
        const font = rowIndex === 0 ? fonts.bold : fonts.regular;
        const wrappedCells = row.map(cell =>
          wrapWordsIntoLines(cell, font, cellFontSize, Math.max(20, colWidth - cellPad * 2))
        );
        const maxLines = Math.max(1, ...wrappedCells.map(lines => lines.length));
        const rowHeight = maxLines * cellLineHeight + cellPad * 2;
        ensureSpace(rowHeight + 4);

        const rowTop = cursorY;
        const rowBottom = cursorY - rowHeight;

        for (let col = 0; col < colCount; col++) {
          const x = marginX + col * colWidth;
          page.drawRectangle({
            x,
            y: rowBottom,
            width: colWidth,
            height: rowHeight,
            color: rowIndex === 0 ? headerFill : undefined,
            borderColor,
            borderWidth: 0.6
          });
          const lines = wrappedCells[col] || [];
          lines.forEach((line, lineIndex) => {
            if (!line) return;
            page.drawText(line, {
              x: x + cellPad,
              y: rowTop - cellPad - cellFontSize - lineIndex * cellLineHeight,
              size: cellFontSize,
              font,
              color: textColor
            });
          });
        }
        cursorY = rowBottom;
      });
      cursorY -= 10;
    }
  }

  const bytes = await output.save({ useObjectStreams: true });
  return { bytes, hasUnsupportedObjects };
}
