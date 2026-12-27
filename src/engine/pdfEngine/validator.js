import { PDFDocument } from 'pdf-lib';

/**
 * Validates serialized PDF bytes by round-tripping through pdf-lib (and optionally pdfjs-dist)
 * to confirm structural integrity, edited text presence, and absence of replaced/duplicated text.
 */
function normalizeForMatch(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function countOccurrences(haystack, needle) {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

export class PDFValidator {
  async validate(pdfBytes, {
    expectedPageCount = null,
    pageIndex = null,
    beforePageText = null,
    editChecks = [],
    expectedTexts = [],
    forbiddenTexts = [],
    pdfjsLib = null
  } = {}) {
    const issues = [];
    const bytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes);

    // 1. Header check
    const header = String.fromCharCode(...bytes.subarray(0, 8));
    if (!header.startsWith('%PDF-')) {
      issues.push({ severity: 'error', code: 'INVALID_HEADER', message: 'Saved file is missing the %PDF- header.' });
      return { valid: false, issues, pageCount: 0 };
    }

    // 2. Round-trip parse with pdf-lib
    let doc;
    try {
      doc = await PDFDocument.load(bytes.slice());
    } catch (error) {
      issues.push({ severity: 'error', code: 'PARSE_FAILED', message: `pdf-lib could not reopen the saved PDF: ${error.message}` });
      return { valid: false, issues, pageCount: 0 };
    }

    const pageCount = doc.getPageCount();
    if (expectedPageCount !== null && pageCount !== expectedPageCount) {
      issues.push({
        severity: 'error',
        code: 'PAGE_COUNT_MISMATCH',
        message: `Expected ${expectedPageCount} page(s), got ${pageCount}.`
      });
    }

    // 3. Content verification via pdfjs-dist (scoped to edited page when provided)
    const hasChecks = editChecks.length > 0 || expectedTexts.length > 0 || forbiddenTexts.length > 0;
    if (pdfjsLib && hasChecks) {
      let extractedText = '';
      const proxy = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      try {
        const startPage = pageIndex !== null ? Math.max(1, pageIndex + 1) : 1;
        const endPage = pageIndex !== null ? Math.min(proxy.numPages, pageIndex + 1) : proxy.numPages;
        for (let p = startPage; p <= endPage; p++) {
          const pg = await proxy.getPage(p);
          const tc = await pg.getTextContent();
          extractedText += ` ${tc.items.map(it => it.str || '').join(' ')}`;
        }
      } finally {
        await proxy.destroy();
      }

      const afterNorm = normalizeForMatch(extractedText);
      const beforeNorm = beforePageText !== null ? normalizeForMatch(beforePageText) : null;

      // Smart per-edit occurrence-count checks (handles insertions, partial edits, and duplicate phrases cleanly)
      for (const check of editChecks) {
        const oldNorm = normalizeForMatch(check.oldText);
        const newNorm = normalizeForMatch(check.newText);

        if (newNorm && !afterNorm.includes(newNorm)) {
          issues.push({
            severity: 'error',
            code: 'MISSING_EDITED_TEXT',
            message: `Edited text "${newNorm.slice(0, 40)}" was not found in the saved PDF stream.`
          });
        }

        // Only verify old text removal when the user did NOT intentionally retain the full old phrase inside the new text
        const retainedInNew = Boolean(oldNorm && newNorm && newNorm.includes(oldNorm));
        if (oldNorm && oldNorm !== newNorm && !retainedInNew) {
          const afterCount = countOccurrences(afterNorm, oldNorm);
          if (beforeNorm !== null) {
            const beforeCount = countOccurrences(beforeNorm, oldNorm);
            if (beforeCount > 0 && afterCount >= beforeCount) {
              issues.push({
                severity: 'error',
                code: 'DUPLICATE_ORIGINAL_TEXT',
                message: `Replaced original text "${oldNorm.slice(0, 40)}" is still extractable on this page.`
              });
            }
          } else if (afterCount > 0) {
            issues.push({
              severity: 'error',
              code: 'DUPLICATE_ORIGINAL_TEXT',
              message: `Replaced original text "${oldNorm.slice(0, 40)}" is still extractable in the saved PDF.`
            });
          }
        }
      }

      // Legacy callers using flat expectedTexts / forbiddenTexts
      for (const expected of expectedTexts) {
        const needle = normalizeForMatch(expected);
        if (needle && !afterNorm.includes(needle)) {
          issues.push({
            severity: 'error',
            code: 'MISSING_EDITED_TEXT',
            message: `Edited text "${needle.slice(0, 40)}" was not found in the saved PDF stream.`
          });
        }
      }
      for (const forbidden of forbiddenTexts) {
        const needle = normalizeForMatch(forbidden);
        if (needle && afterNorm.includes(needle)) {
          issues.push({
            severity: 'error',
            code: 'DUPLICATE_ORIGINAL_TEXT',
            message: `Replaced original text "${needle.slice(0, 40)}" is still extractable in the saved PDF.`
          });
        }
      }
    }

    return {
      valid: !issues.some(i => i.severity === 'error'),
      pageCount,
      issues
    };
  }
}
