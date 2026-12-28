import { PDFDocument, PDFName, PDFNumber } from 'pdf-lib';
import { encryptPDF } from '@pdfsmaller/pdf-encrypt';
import { decryptPDF, isEncrypted } from '@pdfsmaller/pdf-decrypt';

export async function checkPdfEncryption(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    return await isEncrypted(arr);
  } catch {
    return { encrypted: false };
  }
}

export async function protectPdfBytes(bytes, opts = {}) {
  const userPassword = String(opts.userPassword ?? '');
  const ownerPassword = String(opts.ownerPassword || userPassword);
  if (!userPassword && !ownerPassword) {
    throw new Error('Enter a user or owner password to protect this PDF.');
  }
  const algorithm = opts.algorithm === 'RC4' ? 'RC4' : 'AES-256';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);

  return encryptPDF(arr, userPassword, {
    ownerPassword,
    algorithm,
    allowPrinting: Boolean(opts.allowPrinting),
    allowHighQualityPrint: Boolean(opts.allowPrinting),
    allowModifying: Boolean(opts.allowModifying),
    allowCopying: Boolean(opts.allowCopying),
    allowAnnotating: Boolean(opts.allowAnnotating),
    allowFillingForms: Boolean(opts.allowFillingForms),
    allowExtraction: Boolean(opts.allowCopying),
    allowAssembly: Boolean(opts.allowModifying)
  });
}

export async function unlockPdfBytes(bytes, password = '') {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return decryptPDF(arr, String(password ?? ''));
}

export async function sanitizePdfBytes(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const removed = [];

  // Strip document Info dictionary fields
  try {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setProducer('');
    doc.setCreator('');
    removed.push('Info metadata');
  } catch {
    // Ignore missing metadata entries
  }

  const catalog = doc.catalog;
  if (catalog) {
    const metadataKey = PDFName.of('Metadata');
    if (catalog.has(metadataKey)) {
      catalog.delete(metadataKey);
      removed.push('XMP metadata stream');
    }
    const openActionKey = PDFName.of('OpenAction');
    if (catalog.has(openActionKey)) {
      catalog.delete(openActionKey);
      removed.push('OpenAction trigger');
    }
    const aaKey = PDFName.of('AA');
    if (catalog.has(aaKey)) {
      catalog.delete(aaKey);
      removed.push('Catalog additional actions');
    }
    const namesKey = PDFName.of('Names');
    const namesDict = catalog.lookup(namesKey);
    if (namesDict && typeof namesDict.has === 'function') {
      const jsKey = PDFName.of('JavaScript');
      if (namesDict.has(jsKey)) {
        namesDict.delete(jsKey);
        removed.push('Embedded JavaScript');
      }
      const efKey = PDFName.of('EmbeddedFiles');
      if (namesDict.has(efKey)) {
        namesDict.delete(efKey);
        removed.push('Embedded file attachments');
      }
    }
    const afKey = PDFName.of('AF');
    if (catalog.has(afKey)) {
      catalog.delete(afKey);
      removed.push('Associated files');
    }
  }

  // Strip page-level additional actions and JavaScript links
  let pageActionsRemoved = 0;
  for (const page of doc.getPages()) {
    const node = page.node;
    if (node?.has?.(PDFName.of('AA'))) {
      node.delete(PDFName.of('AA'));
      pageActionsRemoved++;
    }
    const annots = node?.lookup?.(PDFName.of('Annots'));
    if (annots && typeof annots.size === 'function') {
      for (let i = 0; i < annots.size(); i++) {
        const annot = annots.lookup(i);
        if (!annot || typeof annot.has !== 'function') continue;
        if (annot.has(PDFName.of('AA'))) {
          annot.delete(PDFName.of('AA'));
          pageActionsRemoved++;
        }
        const action = annot.lookup(PDFName.of('A'));
        const actionType = action?.lookup?.(PDFName.of('S'))?.toString?.();
        if (actionType === '/JavaScript' || actionType === '/Launch') {
          annot.delete(PDFName.of('A'));
          pageActionsRemoved++;
        }
      }
    }
  }
  if (pageActionsRemoved > 0) {
    removed.push(`${pageActionsRemoved} page/annotation action${pageActionsRemoved === 1 ? '' : 's'}`);
  }

  const saved = await doc.save({ useObjectStreams: true });
  return { bytes: saved, removed };
}

export async function flattenPdfBytes(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  let fieldCount = 0;
  try {
    const form = doc.getForm();
    fieldCount = form.getFields().length;
    if (fieldCount > 0) {
      form.flatten();
    }
  } catch {
    // No AcroForm present
  }
  const saved = await doc.save({ useObjectStreams: true });
  return { bytes: saved, fieldCount };
}

export async function unlockFormFieldsBytes(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  let unlockedCount = 0;
  try {
    const form = doc.getForm();
    const fields = form.getFields();
    const ffKey = PDFName.of('Ff');
    for (const field of fields) {
      const acro = field.acroField;
      const dict = acro?.dict;
      if (!dict) continue;
      const currentObj = dict.lookup(ffKey);
      const current = currentObj instanceof PDFNumber ? currentObj.asNumber() : 0;
      if ((current & 1) === 1) {
        dict.set(ffKey, PDFNumber.of(current & ~1));
        unlockedCount++;
      }
      if (typeof field.disableReadOnly === 'function') {
        try {
          if (field.isReadOnly?.()) {
            field.disableReadOnly();
            unlockedCount = Math.max(unlockedCount, 1);
          }
        } catch {
          // Ignore individual field unlock errors
        }
      }
    }
  } catch {
    // No AcroForm present
  }
  const saved = await doc.save({ useObjectStreams: true });
  return { bytes: saved, unlockedCount };
}
