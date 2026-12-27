import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { PDFParser } from './parser.js';
import { PDFRenderer } from './renderer.js';
import { TextExtractor } from './textExtractor.js';
import { FontManager } from './fontManager.js';
import { ContentEditor } from './contentEditor.js';
import { LayoutEngine } from './layoutEngine.js';
import { ObjectManager } from './objectManager.js';
import { PDFWriter } from './writer.js';
import { PDFValidator } from './validator.js';

/**
 * Engine-agnostic facade for native PDF parsing, text reconstruction, glyph shaping,
 * content-stream editing, layout/reflow, collision checks, serialization, and validation.
 */
export class PDFEngine {
  constructor() {
    this.parser = new PDFParser();
    this.renderer = new PDFRenderer();
    this.fontManager = new FontManager();
    this.textExtractor = new TextExtractor(this.fontManager);
    this.contentEditor = new ContentEditor(this.fontManager);
    this.layoutEngine = new LayoutEngine(this.fontManager);
    this.objectManager = new ObjectManager();
    this.writer = new PDFWriter();
    this.validator = new PDFValidator();
    this._parsedPageCache = new Map(); // `${docId}:${rev}:${pageIdx}` -> parsedPage
  }

  async loadPdfDocument(bytes) {
    const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
    const doc = await PDFDocument.load(data, { ignoreEncryption: false });
    try {
      doc.registerFontkit(fontkit);
    } catch {
      // fontkit registration is optional if already registered
    }
    return doc;
  }

  async inspectDocument(bytes) {
    const doc = await this.loadPdfDocument(bytes);
    return {
      doc,
      meta: this.parser.inspectDocumentMeta(doc)
    };
  }

  async extractPageModel(source, pageIndex, viewport = null) {
    const cacheKey = `${source.id}:${source.revision || 0}:${pageIndex}`;
    let parsedPage = this._parsedPageCache.get(cacheKey);
    if (!parsedPage) {
      const doc = source.pdf || await this.loadPdfDocument(source.bytes);
      parsedPage = this.parser.parsePage(doc, pageIndex);
      this._parsedPageCache.set(cacheKey, parsedPage);
      if (this._parsedPageCache.size > 48) {
        const firstKey = this._parsedPageCache.keys().next().value;
        this._parsedPageCache.delete(firstKey);
      }
    }
    return {
      parsedPage,
      model: this.textExtractor.reconstructPage(parsedPage, viewport)
    };
  }

  invalidateSource(sourceId) {
    const prefix = `${sourceId}:`;
    for (const key of this._parsedPageCache.keys()) {
      if (key.startsWith(prefix)) this._parsedPageCache.delete(key);
    }
  }

  /**
   * Commits one or more native paragraph edits directly into the PDF's real content stream.
   * Zero whiteout rectangles, zero duplicate text layers.
   */
  async commitNativeTextEdits(sourceBytes, pageIndex, edits, { mode = 'fixed', pdfjsLib = null } = {}) {
    const doc = await this.loadPdfDocument(sourceBytes);
    const meta = this.parser.inspectDocumentMeta(doc);
    const warnings = [];
    if (meta.hasSignatures) {
      warnings.push('This PDF contains a digital signature. Modifying its content stream will invalidate the signature.');
    }

    const parsedPage = this.parser.parsePage(doc, pageIndex);
    const model = this.textExtractor.reconstructPage(parsedPage);
    warnings.push(...model.warnings);

    const collisions = [];
    const editChecks = [];
    let overflowDetected = false;
    let needsNewPage = false;

    // Capture edited-page text BEFORE modifying so validation uses exact per-page occurrence counts
    let beforePageText = null;
    if (pdfjsLib) {
      const beforeProxy = await pdfjsLib.getDocument({ data: (sourceBytes instanceof Uint8Array ? sourceBytes.slice() : new Uint8Array(sourceBytes.slice(0))) }).promise;
      try {
        const pg = await beforeProxy.getPage(pageIndex + 1);
        const tc = await pg.getTextContent();
        beforePageText = tc.items.map(it => it.str || '').join(' ');
      } finally {
        await beforeProxy.destroy();
      }
    }

    for (const edit of edits) {
      const paragraph = model.paragraphs.find(p => p.id === edit.paragraphId);
      if (!paragraph) continue;

      editChecks.push({
        oldText: paragraph.text,
        newText: String(edit.text ?? '')
      });

      const boxWidth = edit.width || paragraph.pdfRect.width;
      const layout = this.layoutEngine.wrapParagraph(edit.text ?? paragraph.text, {
        maxWidth: boxWidth,
        fontInfo: paragraph.fontInfo,
        fontFamily: edit.family || paragraph.family,
        fontSize: edit.fontSize || paragraph.fontSize,
        lineHeight: edit.lineHeight || paragraph.lineHeight,
        charSpacing: edit.charSpacing !== undefined ? edit.charSpacing : paragraph.charSpacing,
        wordSpacing: edit.wordSpacing !== undefined ? edit.wordSpacing : paragraph.wordSpacing,
        horizScale: edit.horizScale !== undefined ? edit.horizScale : paragraph.horizScale
      });

      const reflow = this.layoutEngine.planReflow(model, paragraph, layout, { mode });
      if (reflow.overflowsPage) overflowDetected = true;
      if (reflow.needsNewPage) needsNewPage = true;

      const result = await this.contentEditor.applyParagraphEdit(doc, parsedPage, paragraph, edit, layout);
      warnings.push(...result.warnings);

      // Apply safe vertical shift to subsequent paragraphs when content reflows
      if (reflow.shifts.length) {
        for (const s of reflow.shifts) {
          this.contentEditor.shiftParagraphInStream(parsedPage, s.paragraph, s.deltaY);
        }
      }

      const updatedRect = {
        x: edit.x !== undefined ? edit.x : paragraph.pdfRect.x,
        y: paragraph.firstBaselineY - (layout.lineCount - 1) * layout.lineHeight - (paragraph.fontSize * 0.25),
        width: Math.max(boxWidth, layout.width),
        height: layout.height
      };
      collisions.push(...this.objectManager.detectCollisions(model, updatedRect, paragraph.id));
    }

    this.writer.applyOperatorsToPage(doc, pageIndex, parsedPage.operators);
    const bytes = await this.writer.save(doc);

    const validation = await this.validator.validate(bytes, {
      expectedPageCount: mode === 'fixed' ? meta.pageCount : null,
      pageIndex,
      beforePageText,
      editChecks,
      pdfjsLib
    });

    return {
      bytes,
      doc,
      warnings: [...new Set(warnings)],
      collisions,
      overflowDetected,
      needsNewPage,
      validation
    };
  }
}

export const pdfEngine = new PDFEngine();
