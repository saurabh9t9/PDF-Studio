import { PDFDict, PDFName } from 'pdf-lib';
import {
  formatPdfNumber,
  latin1ToBytes,
  serializeOperators
} from './contentStreamCodec.js';
import { standardFontEnum } from './fontManager.js';

function numTok(value) {
  return { type: 'number', value, raw: formatPdfNumber(value) };
}

function nameTok(name) {
  return { type: 'name', value: name, raw: `/${name}` };
}

function hexToRgbTuple(hex = '#000000') {
  const clean = String(hex).replace('#', '').padEnd(6, '0');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
}

/**
 * Genuine native PDF content-stream rewriter.
 * Replaces or removes the exact original text operators (Tj, TJ, ', ") inside BT..ET blocks.
 * NEVER uses white rectangles, NEVER duplicates underlying text, and preserves unrelated graphics/images/clipping.
 */
export class ContentEditor {
  constructor(fontManager) {
    this.fontManager = fontManager;
    this._fallbackCounter = 0;
  }

  /**
   * Ensures a fallback font resource exists on the page's /Resources /Font dictionary.
   */
  async _ensureFallbackFont(pdfDoc, page, { family = 'Helvetica', bold = false, italic = false } = {}) {
    const resources = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict) || pdfDoc.context.obj({});
    page.node.set(PDFName.of('Resources'), resources);
    const fontDict = resources.lookupMaybe(PDFName.of('Font'), PDFDict) || pdfDoc.context.obj({});
    resources.set(PDFName.of('Font'), fontDict);

    let embeddedFont;
    if (this.fontManager.fallbackFontBytes) {
      // Embed real Unicode TTF/OTF via @pdf-lib/fontkit when available
      embeddedFont = await pdfDoc.embedFont(this.fontManager.fallbackFontBytes, { subset: false });
    } else {
      embeddedFont = await pdfDoc.embedFont(standardFontEnum(family, bold, italic));
    }

    const resName = `FEd${++this._fallbackCounter}`;
    fontDict.set(PDFName.of(resName), embeddedFont.ref);
    return {
      resName,
      fontInfo: {
        resourceName: resName,
        baseFont: embeddedFont.name || family,
        cleanBaseFont: embeddedFont.name || family,
        isSubset: false,
        isComposite: Boolean(this.fontManager.fallbackFontBytes),
        toUnicode: null,
        diffUnicodeToCode: new Map(),
        widths: null
      },
      embeddedFont
    };
  }

  /**
   * Applies a native content-stream edit to a single paragraph on a parsed page.
   * Returns { operators, warnings, usedFallbackFont, newLineCount, heightDelta }.
   */
  async applyParagraphEdit(pdfDoc, parsedPage, paragraph, edit, layoutResult = null) {
    const page = pdfDoc.getPage(parsedPage.pageIndex);
    const operators = parsedPage.operators;
    const warnings = [];

    const opIndexSet = new Set(paragraph.opIndices || []);
    if (!opIndexSet.size) {
      throw new Error('Selected paragraph has no mapped content-stream text operators.');
    }

    const newText = edit.text !== undefined ? String(edit.text) : paragraph.text;
    const targetFamily = edit.family || paragraph.family || 'Helvetica';
    const targetBold = edit.bold !== undefined ? Boolean(edit.bold) : Boolean(paragraph.bold);
    const targetItalic = edit.italic !== undefined ? Boolean(edit.italic) : Boolean(paragraph.italic);
    const targetSize = edit.fontSize || paragraph.fontSize || 12;
    const targetLineHeight = edit.lineHeight || paragraph.lineHeight || targetSize * 1.25;
    const targetColor = edit.color || paragraph.fillColor || '#000000';
    const targetAlign = edit.align || paragraph.align || 'left';
    const targetCharSpacing = edit.charSpacing !== undefined ? edit.charSpacing : (paragraph.charSpacing || 0);
    const targetWordSpacing = edit.wordSpacing !== undefined ? edit.wordSpacing : (paragraph.wordSpacing || 0);
    const targetHorizScale = edit.horizScale !== undefined ? edit.horizScale : (paragraph.horizScale || 100);
    const targetRenderMode = paragraph.renderMode || 0;
    const targetRise = paragraph.rise || 0;
    const boxWidth = edit.width || paragraph.pdfRect.width;

    // Decide whether we can reuse the original PDF font resource cleanly
    const styleChanged =
      (edit.family && edit.family !== paragraph.family) ||
      (edit.bold !== undefined && Boolean(edit.bold) !== Boolean(paragraph.bold)) ||
      (edit.italic !== undefined && Boolean(edit.italic) !== Boolean(paragraph.italic));

    let activeResName = paragraph.fontName;
    let activeFontInfo = paragraph.fontInfo;
    let usedFallbackFont = false;
    let embeddedFallback = null;

    const coverage = this.fontManager.checkGlyphCoverage(newText, paragraph.fontInfo);
    if (!activeResName || styleChanged || !coverage.canEncodeAll) {
      const fb = await this._ensureFallbackFont(pdfDoc, page, {
        family: targetFamily,
        bold: targetBold,
        italic: targetItalic
      });
      activeResName = fb.resName;
      activeFontInfo = fb.fontInfo;
      embeddedFallback = fb.embeddedFont;
      usedFallbackFont = !coverage.canEncodeAll;
      if (!coverage.canEncodeAll && coverage.reason) warnings.push(coverage.reason);
    }

    // Remove the exact original text show operators (Tj, TJ, ', ") for this paragraph
    const firstRemovedIdx = Math.min(...opIndexSet);
    for (const entry of operators) {
      if (opIndexSet.has(entry.index)) {
        entry.deleted = true;
      }
    }

    // Build replacement lines from layoutResult (or split raw newlines)
    const lines = layoutResult?.lines?.length
      ? layoutResult.lines
      : newText.replace(/\r/g, '').split('\n').map(t => ({
          text: t,
          width: this.fontManager.measureText(t, {
            fontInfo: activeFontInfo,
            fontSize: targetSize,
            fontFamily: targetFamily,
            charSpacing: targetCharSpacing,
            wordSpacing: targetWordSpacing,
            horizScale: targetHorizScale
          })
        }));

    // Build genuine PDF text-block operators (inserted right where the original text lived inside its page stream)
    const [r, g, b] = hexToRgbTuple(targetColor);
    const angleRad = ((edit.rotation ?? paragraph.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const baseX = edit.x !== undefined ? edit.x : paragraph.baselineX;
    const baseY = (edit.firstBaselineY !== undefined ? edit.firstBaselineY : paragraph.firstBaselineY) + (edit.deltaY || 0);

    const replacementOps = [];
    // If paragraph was deleted completely, simply omit replacement operators (original ops are already deleted!)
    if (newText.trim().length > 0) {
      // Save graphics state so color/font/spacing edits NEVER leak to subsequent untouched objects
      replacementOps.push({ op: 'q', args: [] });
      replacementOps.push({ op: 'BT', args: [] });
      replacementOps.push({ op: 'rg', args: [numTok(r), numTok(g), numTok(b)] });
      replacementOps.push({ op: 'Tf', args: [nameTok(activeResName), numTok(targetSize)] });
      replacementOps.push({ op: 'Tc', args: [numTok(targetCharSpacing)] });
      replacementOps.push({ op: 'Tw', args: [numTok(targetWordSpacing)] });
      replacementOps.push({ op: 'Tz', args: [numTok(targetHorizScale)] });
      replacementOps.push({ op: 'TL', args: [numTok(targetLineHeight)] });
      replacementOps.push({ op: 'Tr', args: [numTok(targetRenderMode)] });
      replacementOps.push({ op: 'Ts', args: [numTok(targetRise)] });

      lines.forEach((lineObj, lineIdx) => {
        const lineText = typeof lineObj === 'string' ? lineObj : lineObj.text;
        const lineWidth = typeof lineObj === 'object' && lineObj.width !== undefined
          ? lineObj.width
          : this.fontManager.measureText(lineText, {
              fontInfo: activeFontInfo,
              fontSize: targetSize,
              fontFamily: targetFamily,
              charSpacing: targetCharSpacing,
              wordSpacing: targetWordSpacing,
              horizScale: targetHorizScale
            });

        let alignOffset = 0;
        if (targetAlign === 'center') alignOffset = Math.max(0, (boxWidth - lineWidth) / 2);
        else if (targetAlign === 'right') alignOffset = Math.max(0, boxWidth - lineWidth);

        const lx = baseX + alignOffset * cos + lineIdx * targetLineHeight * sin;
        const ly = baseY + alignOffset * sin - lineIdx * targetLineHeight * cos;

        replacementOps.push({
          op: 'Tm',
          args: [numTok(cos), numTok(sin), numTok(-sin), numTok(cos), numTok(lx), numTok(ly)]
        });

        if (lineText) {
          if (embeddedFallback && this.fontManager.fallbackFontBytes) {
            const encodedHex = embeddedFallback.encodeText(lineText);
            const rawBytes = typeof encodedHex.asBytes === 'function'
              ? encodedHex.asBytes()
              : latin1ToBytes(encodedHex.asString());
            replacementOps.push({ op: 'Tj', args: [{ type: 'hexstring', bytes: rawBytes }] });
          } else {
            const enc = this.fontManager.encodeTextForFont(lineText, activeFontInfo);
            replacementOps.push({
              op: 'Tj',
              args: [{ type: enc.useHex ? 'hexstring' : 'string', bytes: enc.bytes }]
            });
          }
        }
      });

      replacementOps.push({ op: 'ET', args: [] });
      replacementOps.push({ op: 'Q', args: [] });
    }

    // Splice replacement right BEFORE the enclosing BT block if deleting all ops of that block,
    // otherwise safely right after the enclosing ET so we never nest BT inside BT!
    const enclosingBlock = parsedPage.textBlocks.find(bt =>
      firstRemovedIdx >= bt.startOpIndex && firstRemovedIdx <= bt.endOpIndex
    );
    const insertAt = enclosingBlock ? enclosingBlock.endOpIndex + 1 : firstRemovedIdx;

    // Clean up every now-empty BT..ET block touched by this paragraph edit
    const touchedBlocks = parsedPage.textBlocks.filter(bt =>
      (paragraph.btBlockIds || []).includes(bt.id) ||
      (firstRemovedIdx >= bt.startOpIndex && firstRemovedIdx <= bt.endOpIndex)
    );
    for (const bt of touchedBlocks) {
      const remainingShows = operators
        .slice(bt.startOpIndex, bt.endOpIndex + 1)
        .some(e => !e.deleted && ['Tj', 'TJ', "'", '"'].includes(e.op));
      if (!remainingShows) {
        for (let idx = bt.startOpIndex; idx <= bt.endOpIndex; idx++) {
          operators[idx].deleted = true;
        }
      }
    }

    operators.splice(insertAt, 0, ...replacementOps);

    // Keep all subsequent BT block index ranges synchronized with the spliced operators array
    if (replacementOps.length) {
      for (const bt of parsedPage.textBlocks) {
        if (bt.startOpIndex >= insertAt) {
          bt.startOpIndex += replacementOps.length;
          bt.endOpIndex += replacementOps.length;
        } else if (bt.endOpIndex >= insertAt) {
          bt.endOpIndex += replacementOps.length;
        }
      }
    }

    // Re-index operators sequentially
    operators.forEach((op, idx) => { op.index = idx; });

    const oldLineCount = paragraph.lines.length;
    const newLineCount = Math.max(1, lines.length);
    const heightDelta = (newLineCount * targetLineHeight) - (oldLineCount * paragraph.lineHeight);

    return {
      operators,
      warnings,
      usedFallbackFont,
      newLineCount,
      heightDelta,
      serializedBytes: serializeOperators(operators)
    };
  }

  /**
   * Shifts a subsequent paragraph vertically inside the content stream (for incremental paragraph reflow).
   * Rewrites only its Tm/Td/TD Y translation values while preserving all fonts, text, and graphics.
   */
  shiftParagraphInStream(parsedPage, paragraph, deltaY) {
    if (!deltaY || Math.abs(deltaY) < 0.01) return;
    const opSet = new Set(paragraph.btBlockIds || []);
    for (const bt of parsedPage.textBlocks) {
      if (!opSet.has(bt.id)) continue;
      let shiftedFirstTd = false;
      for (let i = bt.startOpIndex; i <= bt.endOpIndex; i++) {
        const entry = parsedPage.operators[i];
        if (!entry || entry.deleted) continue;
        if (entry.op === 'Tm' && entry.args.length >= 6 && entry.args[5]?.type === 'number') {
          entry.args[5].value += deltaY;
          entry.args[5].raw = formatPdfNumber(entry.args[5].value);
        } else if ((entry.op === 'Td' || entry.op === 'TD') && entry.args.length >= 2 && entry.args[1]?.type === 'number' && !shiftedFirstTd) {
          entry.args[1].value += deltaY;
          entry.args[1].raw = formatPdfNumber(entry.args[1].value);
          shiftedFirstTd = true;
        }
      }
    }
  }

  /**
   * Inserts a brand-new native PDF text block directly into the page content stream (zero overlay hacks).
   */
  async insertNewTextBlock(pdfDoc, parsedPage, { x, y, text, family = 'Helvetica', bold = false, italic = false, fontSize = 14, lineHeight = null, color = '#2f2926', align = 'left', width = 220 }) {
    const page = pdfDoc.getPage(parsedPage.pageIndex);
    const fb = await this._ensureFallbackFont(pdfDoc, page, { family, bold, italic });
    const [r, g, b] = hexToRgbTuple(color);
    const lh = lineHeight || fontSize * 1.25;
    const lines = String(text || '').replace(/\r/g, '').split('\n');

    const newOps = [
      { op: 'q', args: [] },
      { op: 'BT', args: [] },
      { op: 'rg', args: [numTok(r), numTok(g), numTok(b)] },
      { op: 'Tf', args: [nameTok(fb.resName), numTok(fontSize)] },
      { op: 'TL', args: [numTok(lh)] }
    ];

    lines.forEach((line, idx) => {
      const lw = this.fontManager.measureText(line, { fontInfo: fb.fontInfo, fontSize, fontFamily: family });
      const alignOff = align === 'center' ? Math.max(0, (width - lw) / 2) : align === 'right' ? Math.max(0, width - lw) : 0;
      newOps.push({ op: 'Tm', args: [numTok(1), numTok(0), numTok(0), numTok(1), numTok(x + alignOff), numTok(y - idx * lh)] });
      if (this.fontManager.fallbackFontBytes && fb.embeddedFont) {
        const encodedHex = fb.embeddedFont.encodeText(line);
        const rawBytes = typeof encodedHex.asBytes === 'function'
          ? encodedHex.asBytes()
          : latin1ToBytes(encodedHex.asString());
        newOps.push({ op: 'Tj', args: [{ type: 'hexstring', bytes: rawBytes }] });
      } else {
        const enc = this.fontManager.encodeTextForFont(line, fb.fontInfo);
        newOps.push({ op: 'Tj', args: [{ type: enc.useHex ? 'hexstring' : 'string', bytes: enc.bytes }] });
      }
    });

    newOps.push({ op: 'ET', args: [] });
    newOps.push({ op: 'Q', args: [] });

    parsedPage.operators.push(...newOps);
    parsedPage.operators.forEach((op, idx) => { op.index = idx; });
    return parsedPage.operators;
  }
}
