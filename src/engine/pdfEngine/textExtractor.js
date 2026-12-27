import { inferFamilyStyle } from './fontManager.js';

function segmentGraphemes(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return [...seg.segment(text)].map(s => s.segment);
  }
  return Array.from(text);
}

/**
 * Reconstructs Document -> Page -> TextBlock -> Paragraph -> Line -> TextRun -> Glyph
 * directly from PDFParser's native content-stream operators, preserving exact operator indices,
 * transformation matrices, fonts, colors, spacing, and confidence scores.
 */
export class TextExtractor {
  constructor(fontManager) {
    this.fontManager = fontManager;
  }

  reconstructPage(parsedPage, viewport = null) {
    const { pageIndex, pageWidth, pageHeight, textBlocks: btBlocks, graphicsObjects, hasFormXObject, warnings } = parsedPage;
    const rawRuns = [];

    for (const bt of btBlocks) {
      for (const run of bt.runs) {
        if (!run.text || !run.text.length) continue;
        const familyInfo = inferFamilyStyle(run.fontInfo?.cleanBaseFont || run.fontInfo?.baseFont || '');
        const metrics = this.fontManager.getFontMetrics(run.fontInfo, run.effectiveSize);
        const measuredW = run.width > 0
          ? run.width
          : this.fontManager.measureText(run.text, {
              fontInfo: run.fontInfo,
              fontSize: run.effectiveSize,
              fontFamily: familyInfo.family,
              charSpacing: run.charSpacing,
              wordSpacing: run.wordSpacing,
              horizScale: run.horizScale
            });

        // Split run into grapheme-level descriptors for accurate cursor placement & selection
        const chars = segmentGraphemes(run.text);
        const glyphs = [];
        let cursorX = 0;
        for (const ch of chars) {
          const adv = this.fontManager.measureText(ch, {
            fontInfo: run.fontInfo,
            fontSize: run.effectiveSize,
            fontFamily: familyInfo.family,
            charSpacing: run.charSpacing,
            wordSpacing: run.wordSpacing,
            horizScale: run.horizScale
          });
          glyphs.push({ char: ch, x: run.x + cursorX, y: run.y, width: adv, advance: adv });
          cursorX += adv;
        }
        // Normalize glyph advances so sum matches real PDF stream width exactly
        if (measuredW > 0 && cursorX > 0) {
          const scale = measuredW / cursorX;
          let acc = 0;
          for (const g of glyphs) {
            g.x = run.x + acc;
            g.width *= scale;
            g.advance *= scale;
            acc += g.advance;
          }
        }

        rawRuns.push({
          ...run,
          btBlockId: bt.id,
          family: familyInfo.family,
          bold: familyInfo.bold,
          italic: familyInfo.italic,
          ascent: metrics.ascent,
          descent: metrics.descent,
          width: measuredW,
          glyphs,
          // PDF user-space box (y grows upward)
          pdfRect: {
            x: run.x,
            y: run.y + metrics.descent,
            width: Math.max(1, measuredW),
            height: Math.max(run.effectiveSize, metrics.ascent - metrics.descent)
          }
        });
      }
    }

    // Separate horizontal runs from rotated runs
    const horizontal = rawRuns.filter(r => Math.abs(r.angle || 0) < 1);
    const rotated = rawRuns.filter(r => Math.abs(r.angle || 0) >= 1);

    // Group horizontal runs into visual lines (by PDF baseline Y descending)
    const lines = this._groupIntoLines(horizontal);

    // Detect multi-column gutters so adjacent columns never merge into a single paragraph
    const columnBreaks = this._detectColumnGutters(lines, pageWidth);

    // Group lines into semantic paragraphs within columns
    const paragraphs = this._groupIntoParagraphs(lines, columnBreaks, hasFormXObject);

    // Also include rotated runs as standalone editable paragraphs (confidence flagged)
    for (const rotRun of rotated) {
      paragraphs.push(this._makeSingleRunParagraph(rotRun, pageIndex));
    }

    // Sort reading order: column index, then top-to-bottom (higher PDF Y first)
    paragraphs.sort((a, b) => {
      if (Math.abs(a.columnIndex - b.columnIndex) > 0) return a.columnIndex - b.columnIndex;
      return b.pdfRect.y + b.pdfRect.height - (a.pdfRect.y + a.pdfRect.height);
    });

    // Build TextBlock wrappers around grouped paragraphs
    const textBlocks = paragraphs.map((p, idx) => ({
      id: `tb-${pageIndex}-${idx}`,
      pageIndex,
      pdfRect: { ...p.pdfRect },
      viewportRect: viewport ? this._pdfRectToViewport(p.pdfRect, viewport) : null,
      paragraphs: [p],
      columnIndex: p.columnIndex,
      confidence: p.confidence,
      confidenceReasons: p.confidenceReasons,
      editable: p.editable
    }));

    return {
      pageIndex,
      pageWidth,
      pageHeight,
      textBlocks,
      paragraphs,
      graphicsObjects,
      hasFormXObject,
      warnings: [...warnings]
    };
  }

  _groupIntoLines(runs) {
    const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];

    for (const run of sorted) {
      const target = lines.find(line =>
        Math.abs(line.baselineY - run.y) <= Math.max(1.5, Math.min(line.fontSize, run.effectiveSize) * 0.35) &&
        run.x - line.right <= Math.max(24, Math.max(line.fontSize, run.effectiveSize) * 2.8) &&
        run.x >= line.left - line.fontSize * 0.5
      );
      if (!target) {
        lines.push({
          baselineY: run.y,
          left: run.x,
          right: run.x + run.width,
          top: run.pdfRect.y + run.pdfRect.height,
          bottom: run.pdfRect.y,
          fontSize: run.effectiveSize,
          runs: [run]
        });
        continue;
      }
      target.runs.push(run);
      target.left = Math.min(target.left, run.x);
      target.right = Math.max(target.right, run.x + run.width);
      target.top = Math.max(target.top, run.pdfRect.y + run.pdfRect.height);
      target.bottom = Math.min(target.bottom, run.pdfRect.y);
      target.fontSize = Math.max(target.fontSize, run.effectiveSize);
    }

    return lines.map(line => {
      line.runs.sort((a, b) => a.x - b.x);
      let text = '';
      let prevEnd = line.runs[0]?.x || 0;
      let prevSize = line.runs[0]?.effectiveSize || line.fontSize;
      const glyphs = [];

      line.runs.forEach((r, idx) => {
        if (idx > 0) {
          const gap = r.x - prevEnd;
          const threshold = Math.max(1.2, Math.min(prevSize, r.effectiveSize) * 0.19);
          if (gap > threshold && !/\s$/.test(text) && !/^\s/.test(r.text)) {
            text += ' ';
            glyphs.push({ char: ' ', x: prevEnd, y: line.baselineY, width: gap, advance: gap });
          }
        }
        text += r.text;
        glyphs.push(...r.glyphs);
        prevEnd = Math.max(prevEnd, r.x + r.width);
        prevSize = r.effectiveSize;
      });

      const primary = this._dominantRun(line.runs);
      return {
        ...line,
        width: Math.max(1, line.right - line.left),
        height: Math.max(line.fontSize, line.top - line.bottom),
        text,
        glyphs,
        primaryRun: primary,
        opIndices: line.runs.map(r => r.opIndex)
      };
    }).filter(l => l.text.trim().length > 0);
  }

  _detectColumnGutters(lines, pageWidth) {
    if (lines.length < 6 || pageWidth < 200) return [];
    const bins = 60;
    const binW = pageWidth / bins;
    const coverage = new Array(bins).fill(0);
    for (const line of lines) {
      const start = Math.max(0, Math.floor(line.left / binW));
      const end = Math.min(bins - 1, Math.floor(line.right / binW));
      for (let b = start; b <= end; b++) coverage[b]++;
    }
    const gutters = [];
    const innerStart = Math.floor(bins * 0.25);
    const innerEnd = Math.floor(bins * 0.75);
    let runStart = -1;
    for (let b = innerStart; b <= innerEnd; b++) {
      if (coverage[b] === 0) {
        if (runStart < 0) runStart = b;
      } else if (runStart >= 0) {
        if (b - runStart >= 2) gutters.push(((runStart + b) / 2) * binW);
        runStart = -1;
      }
    }
    return gutters;
  }

  _columnForLine(line, gutters) {
    const cx = line.left + line.width / 2;
    let col = 0;
    for (const g of gutters) {
      if (cx > g) col++;
    }
    return col;
  }

  _groupIntoParagraphs(lines, gutters, hasFormXObject) {
    const withCol = lines.map(l => ({ ...l, columnIndex: this._columnForLine(l, gutters) }));
    withCol.sort((a, b) => a.columnIndex - b.columnIndex || b.baselineY - a.baselineY || a.left - b.left);

    const paragraphs = [];
    for (const line of withCol) {
      const prev = paragraphs.findLast(p => {
        if (p.columnIndex !== line.columnIndex) return false;
        const lastLine = p.lines[p.lines.length - 1];
        const baselineStep = lastLine.baselineY - line.baselineY;
        const sizeRef = Math.max(lastLine.fontSize, line.fontSize);
        if (baselineStep <= 0 || baselineStep > sizeRef * 1.9) return false;
        const sizeRatio = sizeRef / Math.max(1, Math.min(lastLine.fontSize, line.fontSize));
        if (sizeRatio > 1.32) return false;
        const leftDiff = Math.abs(lastLine.left - line.left);
        const rightDiff = Math.abs(lastLine.right - line.right);
        const overlap = Math.min(lastLine.right, line.right) - Math.max(lastLine.left, line.left);
        return overlap > 0 && (leftDiff <= sizeRef * 2.5 || rightDiff <= sizeRef * 2.5);
      });

      if (!prev) {
        paragraphs.push({
          id: `p-${paragraphs.length}`,
          columnIndex: line.columnIndex,
          lines: [line],
          hasFormXObject
        });
      } else {
        prev.lines.push(line);
      }
    }

    return paragraphs.map((p, idx) => this._finalizeParagraph(p, idx, gutters.length > 0));
  }

  _finalizeParagraph(p, idx, isMultiColumn) {
    const allRuns = p.lines.flatMap(l => l.runs);
    const primary = this._dominantRun(allRuns);
    const baselines = p.lines.map(l => l.baselineY);
    let lineHeight = primary.effectiveSize * 1.25;
    if (baselines.length > 1) {
      const diffs = [];
      for (let i = 1; i < baselines.length; i++) {
        const d = baselines[i - 1] - baselines[i];
        if (d > primary.effectiveSize * 0.8 && d < primary.effectiveSize * 2.4) diffs.push(d);
      }
      if (diffs.length) {
        diffs.sort((a, b) => a - b);
        lineHeight = diffs[Math.floor(diffs.length / 2)];
      }
    }

    const left = Math.min(...p.lines.map(l => l.left));
    const right = Math.max(...p.lines.map(l => l.right));
    const top = Math.max(...p.lines.map(l => l.top));
    const bottom = Math.min(...p.lines.map(l => l.bottom));

    // Confidence scoring with honest diagnostic reasons
    const reasons = [];
    let confidence = 0.96;
    const distinctFonts = new Set(allRuns.map(r => r.fontName).filter(Boolean));
    if (distinctFonts.size > 1) {
      confidence -= 0.10;
      reasons.push('mixed-fonts');
    }
    if (isMultiColumn) {
      confidence -= 0.08;
      reasons.push('multi-column');
    }
    if (primary.fontInfo?.isSubset) {
      confidence -= 0.08;
      reasons.push('subset-font');
    }
    if (p.hasFormXObject) {
      confidence -= 0.15;
      reasons.push('form-xobject');
    }
    confidence = Math.max(0.25, Math.min(1, Number(confidence.toFixed(2))));

    return {
      id: `para-${idx}`,
      columnIndex: p.columnIndex,
      lines: p.lines,
      runs: allRuns,
      opIndices: allRuns.map(r => r.opIndex),
      btBlockIds: [...new Set(allRuns.map(r => r.btBlockId))],
      text: p.lines.map(l => l.text).join('\n'),
      fontName: primary.fontName,
      fontInfo: primary.fontInfo,
      family: primary.family,
      bold: primary.bold,
      italic: primary.italic,
      fontSize: primary.effectiveSize,
      rawFontSize: primary.fontSize,
      lineHeight,
      charSpacing: primary.charSpacing,
      wordSpacing: primary.wordSpacing,
      horizScale: primary.horizScale,
      renderMode: primary.renderMode,
      rise: primary.rise,
      fillColor: primary.fillColor,
      fillColorOp: primary.fillColorOp,
      tm: [...primary.tm],
      baselineX: left,
      firstBaselineY: p.lines[0].baselineY,
      align: this._inferAlignment(p.lines, left, right),
      rotation: 0,
      pdfRect: { x: left, y: bottom, width: Math.max(8, right - left), height: Math.max(8, top - bottom) },
      confidence,
      confidenceReasons: reasons,
      editable: allRuns.length > 0
    };
  }

  _makeSingleRunParagraph(run, pageIndex) {
    return {
      id: `para-rot-${pageIndex}-${run.opIndex}`,
      columnIndex: 0,
      lines: [{
        baselineY: run.y,
        left: run.x,
        right: run.x + run.width,
        top: run.pdfRect.y + run.pdfRect.height,
        bottom: run.pdfRect.y,
        width: run.width,
        height: run.pdfRect.height,
        fontSize: run.effectiveSize,
        text: run.text,
        glyphs: run.glyphs,
        runs: [run],
        opIndices: [run.opIndex],
        primaryRun: run
      }],
      runs: [run],
      opIndices: [run.opIndex],
      btBlockIds: [run.btBlockId],
      text: run.text,
      fontName: run.fontName,
      fontInfo: run.fontInfo,
      family: run.family,
      bold: run.bold,
      italic: run.italic,
      fontSize: run.effectiveSize,
      rawFontSize: run.fontSize,
      lineHeight: run.effectiveSize * 1.25,
      charSpacing: run.charSpacing,
      wordSpacing: run.wordSpacing,
      horizScale: run.horizScale,
      renderMode: run.renderMode,
      rise: run.rise,
      fillColor: run.fillColor,
      fillColorOp: run.fillColorOp,
      tm: [...run.tm],
      baselineX: run.x,
      firstBaselineY: run.y,
      align: 'left',
      rotation: run.angle || 0,
      pdfRect: { ...run.pdfRect },
      confidence: 0.72,
      confidenceReasons: ['rotated-text'],
      editable: true
    };
  }

  _dominantRun(runs) {
    const counts = new Map();
    for (const r of runs) {
      const k = `${r.fontName}|${r.effectiveSize.toFixed(1)}|${r.fillColor}`;
      counts.set(k, (counts.get(k) || 0) + (r.text?.trim().length || 1));
    }
    let best = runs[0];
    let bestScore = -1;
    for (const r of runs) {
      const k = `${r.fontName}|${r.effectiveSize.toFixed(1)}|${r.fillColor}`;
      const score = counts.get(k) || 0;
      if (score > bestScore) {
        bestScore = score;
        best = r;
      }
    }
    return best;
  }

  _inferAlignment(lines, left, right) {
    if (lines.length < 2) return 'left';
    const maxLeftDiff = Math.max(...lines.map(l => Math.abs(l.left - left)));
    const maxRightDiff = Math.max(...lines.map(l => Math.abs(l.right - right)));
    const center = (left + right) / 2;
    const maxCenterDiff = Math.max(...lines.map(l => Math.abs((l.left + l.right) / 2 - center)));
    if (maxLeftDiff <= 3) return 'left';
    if (maxRightDiff <= 3) return 'right';
    if (maxCenterDiff <= 4) return 'center';
    return 'left';
  }

  _pdfRectToViewport(pdfRect, viewport) {
    const p1 = viewport.convertToViewportPoint(pdfRect.x, pdfRect.y);
    const p2 = viewport.convertToViewportPoint(pdfRect.x + pdfRect.width, pdfRect.y + pdfRect.height);
    return {
      x: Math.min(p1[0], p2[0]),
      y: Math.min(p1[1], p2[1]),
      width: Math.abs(p2[0] - p1[0]),
      height: Math.abs(p2[1] - p1[1])
    };
  }
}
