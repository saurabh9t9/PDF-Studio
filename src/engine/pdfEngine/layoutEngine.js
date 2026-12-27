import { detectDirection } from './fontManager.js';

function graphemeSplit(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(s => s.segment);
  }
  return Array.from(text);
}

/**
 * Splits a paragraph line into word/break tokens without splitting Unicode grapheme clusters.
 * Honors explicit spaces, hyphens, and CJK ideograph break opportunities.
 */
function tokenizeForWrap(paragraphText) {
  const tokens = [];
  const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
  let current = '';

  const pushCurrent = () => {
    if (current) {
      tokens.push(current);
      current = '';
    }
  };

  for (const ch of graphemeSplit(paragraphText)) {
    if (/^\s+$/.test(ch)) {
      pushCurrent();
      tokens.push(ch);
    } else if (ch === '-' || ch === '\u00ad' || ch === '\u200b') {
      current += ch;
      pushCurrent();
    } else if (CJK_RE.test(ch)) {
      pushCurrent();
      tokens.push(ch);
    } else {
      current += ch;
    }
  }
  pushCurrent();
  return tokens;
}

export class LayoutEngine {
  constructor(fontManager) {
    this.fontManager = fontManager;
  }

  /**
   * Wraps text naturally using exact FontManager glyph measurements (never shrinks text to force fit).
   */
  wrapParagraph(text, {
    maxWidth = 400,
    fontInfo = null,
    fontFamily = 'Helvetica',
    fontSize = 12,
    lineHeight = null,
    charSpacing = 0,
    wordSpacing = 0,
    horizScale = 100
  } = {}) {
    const lh = lineHeight || fontSize * 1.25;
    const measure = str => this.fontManager.measureText(str, {
      fontInfo,
      fontFamily,
      fontSize,
      charSpacing,
      wordSpacing,
      horizScale
    });

    const lines = [];
    const safeWidth = Math.max(fontSize * 1.5, maxWidth);

    for (const hardLine of String(text || '').replace(/\r/g, '').split('\n')) {
      if (!hardLine.trim()) {
        lines.push({ text: '', width: 0, direction: 'ltr' });
        continue;
      }

      const tokens = tokenizeForWrap(hardLine);
      let current = '';

      for (const tok of tokens) {
        const isSpace = /^\s+$/.test(tok);
        if (!current && isSpace) continue;

        const candidate = current + tok;
        const candWidth = measure(candidate.trimEnd());

        if (!current || candWidth <= safeWidth + 0.5) {
          current = candidate;
          continue;
        }

        // Current line is full — push trimmed line and start a new one
        const trimmed = current.trimEnd();
        lines.push({ text: trimmed, width: measure(trimmed), direction: detectDirection(trimmed) });
        current = isSpace ? '' : tok;

        // Break overly long single word safely at grapheme-cluster boundaries
        if (!isSpace && measure(current) > safeWidth) {
          let chunk = '';
          for (const g of graphemeSplit(current)) {
            if (chunk && measure(chunk + g) > safeWidth) {
              lines.push({ text: chunk, width: measure(chunk), direction: detectDirection(chunk) });
              chunk = g;
            } else {
              chunk += g;
            }
          }
          current = chunk;
        }
      }

      if (current.trimEnd()) {
        const trimmed = current.trimEnd();
        lines.push({ text: trimmed, width: measure(trimmed), direction: detectDirection(trimmed) });
      }
    }

    if (!lines.length) lines.push({ text: '', width: 0, direction: 'ltr' });

    const height = lines.length * lh;
    const maxLineWidth = Math.max(0, ...lines.map(l => l.width));

    return {
      lines,
      lineCount: lines.length,
      lineHeight: lh,
      width: maxLineWidth,
      height
    };
  }

  /**
   * Computes incremental reflow plan for a paragraph edit under either:
   * - mode: 'fixed' (default): preserves page size, shifts safe subsequent paragraphs in column, reports overflow
   * - mode: 'reflow': allows content to expand across pages with widow/orphan control & keep-with-next
   */
  planReflow(pageModel, paragraph, layoutResult, { mode = 'fixed', bottomMargin = 36, topMargin = 54, widowOrphanMin = 2 } = {}) {
    const oldBottom = paragraph.firstBaselineY - (paragraph.lines.length - 1) * paragraph.lineHeight;
    const newBottom = paragraph.firstBaselineY - (layoutResult.lineCount - 1) * layoutResult.lineHeight;
    const deltaY = newBottom - oldBottom; // negative when paragraph grows taller!
    const overflowsPage = newBottom < bottomMargin;

    const shifts = [];
    const overflowParagraphs = [];

    if (Math.abs(deltaY) > 0.5) {
      // Find subsequent paragraphs in the SAME column below this paragraph
      const below = (pageModel.paragraphs || []).filter(p =>
        p.id !== paragraph.id &&
        p.columnIndex === paragraph.columnIndex &&
        p.firstBaselineY < paragraph.firstBaselineY - 2
      ).sort((a, b) => b.firstBaselineY - a.firstBaselineY);

      for (const next of below) {
        const nextNewBottom = next.firstBaselineY + deltaY - (next.lines.length - 1) * next.lineHeight;
        if (mode === 'reflow' && nextNewBottom < bottomMargin) {
          overflowParagraphs.push({
            paragraph: next,
            reason: next.lines.length <= widowOrphanMin ? 'orphan-control' : 'page-overflow'
          });
        } else {
          shifts.push({ paragraph: next, deltaY });
        }
      }
    }

    return {
      mode,
      deltaY,
      oldBottom,
      newBottom,
      overflowsPage,
      overflowAmount: overflowsPage ? bottomMargin - newBottom : 0,
      shifts,
      overflowParagraphs,
      needsNewPage: mode === 'reflow' && (overflowsPage || overflowParagraphs.length > 0),
      suggestedTopY: pageModel.pageHeight - topMargin
    };
  }
}
