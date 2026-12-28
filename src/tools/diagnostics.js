import { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib';
import { checkPdfEncryption } from './security.js';

function detectPdfHeaderVersion(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  const match = /%PDF-(\d+\.\d+)/.exec(head);
  return match ? match[1] : 'Unknown';
}

export function normalizeBookmarkList(bookmarks = [], maxPage = 1) {
  const limit = Math.max(1, Number(maxPage) || 1);
  return bookmarks
    .map(b => ({
      title: String(b.title || '').trim(),
      pageNumber: Math.max(1, Math.min(limit, Math.floor(Number(b.pageNumber) || 1))),
      level: Math.max(0, Math.min(4, Math.floor(Number(b.level) || 0)))
    }))
    .filter(b => b.title.length > 0);
}

export async function inspectPdfDiagnostics(bytes, pdfjsLib) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const encryption = await checkPdfEncryption(arr);
  const pdfVersion = detectPdfHeaderVersion(arr);

  const report = {
    pdfVersion,
    byteSize: arr.byteLength,
    encrypted: Boolean(encryption?.encrypted),
    encryptionAlgorithm: encryption?.algorithm || (encryption?.encrypted ? 'Encrypted' : 'None'),
    pageCount: 0,
    pages: [],
    metadata: {},
    fonts: [],
    formFieldCount: 0,
    annotationCount: 0,
    bookmarkCount: 0
  };

  if (!report.encrypted) {
    const doc = await PDFDocument.load(arr, { ignoreEncryption: true });
    report.pageCount = doc.getPageCount();
    report.metadata = {
      title: doc.getTitle() || '',
      author: doc.getAuthor() || '',
      subject: doc.getSubject() || '',
      keywords: doc.getKeywords() || '',
      creator: doc.getCreator() || '',
      producer: doc.getProducer() || '',
      creationDate: doc.getCreationDate()?.toISOString?.() || '',
      modificationDate: doc.getModificationDate()?.toISOString?.() || ''
    };
    try {
      report.formFieldCount = doc.getForm().getFields().length;
    } catch {
      report.formFieldCount = 0;
    }
    report.pages = doc.getPages().map((page, index) => {
      const size = page.getSize();
      const rot = page.getRotation()?.angle || 0;
      const annots = page.node?.lookup?.(PDFName.of('Annots'));
      if (annots && typeof annots.size === 'function') {
        report.annotationCount += annots.size();
      }
      return {
        pageNumber: index + 1,
        widthPt: Number(size.width.toFixed(1)),
        heightPt: Number(size.height.toFixed(1)),
        rotation: rot
      };
    });
  }

  if (pdfjsLib && !report.encrypted) {
    try {
      const pdfJsDoc = await pdfjsLib.getDocument({ data: arr.slice() }).promise;
      const fontSet = new Set();
      const limit = Math.min(pdfJsDoc.numPages, 25);
      for (let i = 1; i <= limit; i++) {
        const page = await pdfJsDoc.getPage(i);
        const text = await page.getTextContent();
        for (const styleKey of Object.keys(text.styles || {})) {
          const family = text.styles[styleKey]?.fontFamily;
          if (family) fontSet.add(family);
        }
      }
      report.fonts = [...fontSet].sort();
      const outline = await pdfJsDoc.getOutline();
      const countOutline = items =>
        (items || []).reduce((sum, item) => sum + 1 + countOutline(item.items), 0);
      report.bookmarkCount = countOutline(outline);
    } catch {
      // Keep structural report even if PDF.js font inspection skips a damaged stream
    }
  }

  return report;
}

export async function readPdfBookmarks(bytes, pdfjsLib) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const pdfJsDoc = await pdfjsLib.getDocument({ data: arr.slice() }).promise;
  const outline = await pdfJsDoc.getOutline();
  if (!outline || !outline.length) return [];

  const flat = [];
  const walk = async (items, level) => {
    for (const item of items || []) {
      let pageNumber = 1;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await pdfJsDoc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          const idx = await pdfJsDoc.getPageIndex(dest[0]);
          pageNumber = idx + 1;
        }
      } catch {
        pageNumber = 1;
      }
      flat.push({ title: String(item.title || 'Untitled').trim(), pageNumber, level });
      if (item.items && item.items.length) {
        await walk(item.items, Math.min(4, level + 1));
      }
    }
  };
  await walk(outline, 0);
  return flat;
}

export async function writePdfBookmarks(bytes, bookmarks = []) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const clean = normalizeBookmarkList(bookmarks, pages.length);

  if (!clean.length) {
    doc.catalog.delete(PDFName.of('Outlines'));
    return doc.save({ useObjectStreams: true });
  }

  const ctx = doc.context;
  const outlineRootDict = ctx.obj({
    Type: PDFName.of('Outlines'),
    Count: PDFNumber.of(clean.length)
  });
  const outlineRootRef = ctx.register(outlineRootDict);

  const itemRefs = clean.map(() => ctx.register(ctx.obj({})));

  clean.forEach((entry, idx) => {
    const pageRef = pages[Math.max(0, entry.pageNumber - 1)].ref;
    const destArray = ctx.obj([pageRef, PDFName.of('Fit')]);
    const hasUnicode = /[^\x20-\x7E]/.test(entry.title);
    const titleObj = hasUnicode
      ? PDFHexString.fromText(entry.title)
      : PDFString.of(entry.title);

    const dict = ctx.obj({
      Title: titleObj,
      Parent: outlineRootRef,
      Dest: destArray
    });
    if (idx > 0) dict.set(PDFName.of('Prev'), itemRefs[idx - 1]);
    if (idx < clean.length - 1) dict.set(PDFName.of('Next'), itemRefs[idx + 1]);
    ctx.assign(itemRefs[idx], dict);
  });

  outlineRootDict.set(PDFName.of('First'), itemRefs[0]);
  outlineRootDict.set(PDFName.of('Last'), itemRefs[itemRefs.length - 1]);
  doc.catalog.set(PDFName.of('Outlines'), outlineRootRef);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));

  return doc.save({ useObjectStreams: true });
}
