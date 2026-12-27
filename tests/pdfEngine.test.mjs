import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfEngine } from '../src/engine/pdfEngine/index.js';
import { parseContentOperators } from '../src/engine/pdfEngine/contentStreamCodec.js';

const DEJAVU_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

async function makeSimplePdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const times = await doc.embedFont(StandardFonts.TimesRoman);
  const helvBold = await doc.embedFont(StandardFonts.HelveticaBold);

  page.drawText('Project Proposal Header', { x: 56, y: 720, size: 18, font: helvBold, color: rgb(0.15, 0.12, 0.1) });
  page.drawText('The Autonomous Vehicle Systems Laboratory is developing software', { x: 56, y: 680, size: 11, font: times });
  page.drawText('to convert overlapping survey photographs into a georeferenced map.', { x: 56, y: 665, size: 11, font: times });
  page.drawText('Second paragraph stays below the first paragraph.', { x: 56, y: 625, size: 11, font: times });

  const img = await doc.embedPng(PNG_1X1);
  page.drawImage(img, { x: 56, y: 400, width: 120, height: 80 });
  return new Uint8Array(await doc.save());
}

async function makeMultiColumnPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (let i = 0; i < 6; i++) {
    page.drawText(`Left column line ${i + 1} content`, { x: 50, y: 700 - i * 16, size: 11, font });
    page.drawText(`Right column line ${i + 1} intact`, { x: 340, y: 700 - i * 16, size: 11, font });
  }
  return new Uint8Array(await doc.save());
}

async function makeRotatedPdf() {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Draft Watermark', { x: 200, y: 300, size: 22, font });
  return new Uint8Array(await doc.save());
}

async function extractAllText(bytes) {
  const proxy = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  let full = '';
  try {
    for (let i = 1; i <= proxy.numPages; i++) {
      const p = await proxy.getPage(i);
      const tc = await p.getTextContent();
      full += tc.items.map(it => it.str || '').join(' ') + '\n';
    }
  } finally {
    await proxy.destroy();
  }
  return full.replace(/\s+/g, ' ').trim();
}

function countWhiteFillRects(doc, pageIndex = 0) {
  const parsed = pdfEngine.parser.parsePage(doc, pageIndex);
  let count = 0;
  let fillWhite = false;
  for (const op of parsed.operators) {
    if (op.op === 'g' && op.args[0]?.value === 1) fillWhite = true;
    else if (op.op === 'rg' && op.args[0]?.value === 1 && op.args[1]?.value === 1 && op.args[2]?.value === 1) fillWhite = true;
    else if (op.op === 'rg' || op.op === 'g' || op.op === 'k') fillWhite = false;
    else if (op.op === 'f' && fillWhite) count++;
  }
  return count;
}

async function run() {
  // 1. Simple text native rewrite + no whiteout + image preservation + reflow
  const simpleBytes = await makeSimplePdf();
  const { doc: simpleDoc } = await pdfEngine.inspectDocument(simpleBytes);
  const { model: simpleModel } = await pdfEngine.extractPageModel({ id: 1, revision: 0, pdf: simpleDoc, bytes: simpleBytes }, 0);
  assert.ok(simpleModel.paragraphs.length >= 3, 'Should reconstruct heading + 2 paragraphs');
  assert.equal(simpleModel.graphicsObjects.filter(g => g.kind === 'image').length, 1, 'Should detect embedded image');

  const bodyPara = simpleModel.paragraphs.find(p => p.text.includes('Autonomous Vehicle'));
  assert.ok(bodyPara, 'Should locate body paragraph');
  assert.equal(bodyPara.family, 'Times Roman', 'Should preserve Times Roman family');

  const replacement = 'The updated AVS Lab pipeline converts drone photos into accurate maps with automatic wrapping and reflow across additional lines inside the original column width.';
  const edited = await pdfEngine.commitNativeTextEdits(simpleBytes, 0, [{
    paragraphId: bodyPara.id,
    text: replacement
  }], { mode: 'fixed', pdfjsLib });

  assert.equal(edited.validation.valid, true, `Validation failed: ${JSON.stringify(edited.validation.issues)}`);
  assert.equal(countWhiteFillRects(edited.doc, 0), 0, 'MUST NOT insert any whiteout rectangle!');

  const reopenedText = await extractAllText(edited.bytes);
  assert.ok(reopenedText.includes('updated AVS Lab pipeline'), 'Edited text must exist in saved PDF');
  assert.ok(!reopenedText.includes('Autonomous Vehicle'), 'Original replaced text must NOT remain in saved PDF');
  assert.ok(reopenedText.includes('Second paragraph stays below'), 'Untouched paragraph must remain intact');

  // Verify embedded image still present
  const reopenedParsed = pdfEngine.parser.parsePage(edited.doc, 0);
  assert.equal(reopenedParsed.graphicsObjects.filter(g => g.kind === 'image').length, 1, 'Embedded image must remain intact');

  // 2. Verify paragraph reflow shifted the second paragraph downward
  const origSecond = simpleModel.paragraphs.find(p => p.text.includes('Second paragraph'));
  const reopenedModel = pdfEngine.textExtractor.reconstructPage(reopenedParsed);
  const newSecond = reopenedModel.paragraphs.find(p => p.text.includes('Second paragraph'));
  assert.ok(newSecond.firstBaselineY < origSecond.firstBaselineY, `Second paragraph should shift downward (was ${origSecond.firstBaselineY}, now ${newSecond.firstBaselineY})`);
  console.log('PASS 1: Native rewrite, zero whiteout, image intact, paragraph reflow');

  // 3. Multi-column preservation
  const mcBytes = await makeMultiColumnPdf();
  const { doc: mcDoc } = await pdfEngine.inspectDocument(mcBytes);
  const { model: mcModel } = await pdfEngine.extractPageModel({ id: 2, revision: 0, pdf: mcDoc, bytes: mcBytes }, 0);
  assert.ok(mcModel.paragraphs.length >= 2, 'Multi-column PDF should separate columns');
  const leftCol = mcModel.paragraphs.find(p => p.text.includes('Left column line 1'));
  const rightCol = mcModel.paragraphs.find(p => p.text.includes('Right column line 1'));
  assert.ok(leftCol && rightCol && leftCol.columnIndex !== rightCol.columnIndex, 'Columns must have distinct columnIndex');
  const mcEdited = await pdfEngine.commitNativeTextEdits(mcBytes, 0, [{
    paragraphId: leftCol.id,
    text: 'Edited left column cleanly.'
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(mcEdited.validation.valid, true, 'Multi-column validation must pass');
  const mcText = await extractAllText(mcEdited.bytes);
  assert.ok(mcText.includes('Edited left column cleanly.') && mcText.includes('Right column line 1 intact'));
  assert.ok(!mcText.includes('Left column line 1 content'));
  console.log('PASS 2: Multi-column separation and independent column editing');

  // 4. Paragraph deletion leaves zero trace
  const delEdited = await pdfEngine.commitNativeTextEdits(simpleBytes, 0, [{
    paragraphId: bodyPara.id,
    text: ''
  }], { mode: 'fixed', pdfjsLib });
  const delText = await extractAllText(delEdited.bytes);
  assert.ok(!delText.includes('Autonomous Vehicle'), 'Deleted paragraph must be completely removed from stream');
  assert.ok(delText.includes('Project Proposal Header'), 'Heading must remain untouched');
  console.log('PASS 3: Native paragraph deletion');

  // 5. Fallback warning when StandardFont lacks Unicode character
  const unicodeCheck = pdfEngine.fontManager.checkGlyphCoverage('Hello \u03A9 World', bodyPara.fontInfo);
  assert.equal(unicodeCheck.canEncodeAll, false, 'Should detect unencodable Unicode character');
  assert.ok(unicodeCheck.useFallback && unicodeCheck.reason, 'Should report fallback reason');
  console.log('PASS 4: Subset/Unicode glyph coverage detection');

  // 6. Content-stream tokenizer handles nested parens, hex strings, TJ kerning, inline comments
  const ops = parseContentOperators(new TextEncoder().encode('% comment\nBT /F1 12 Tf [(He) -200 (llo (world))] TJ <4142> Tj ET'));
  assert.equal(ops.filter(o => o.op === 'TJ').length, 1);
  assert.equal(ops.filter(o => o.op === 'Tj').length, 1);
  console.log('PASS 5: Content-stream codec tokenizer');

  // 7. FontManager HarfBuzz / OpenType check + grapheme-safe wrapping
  const wrapped = pdfEngine.layoutEngine.wrapParagraph('Supercalifragilisticexpialidocious end', {
    maxWidth: 90, fontFamily: 'Helvetica', fontSize: 12
  });
  assert.ok(wrapped.lineCount >= 2, 'Long word must wrap cleanly');
  console.log('PASS 6: Grapheme-safe wrapping');

  // 8. Rotated/watermark text sanity
  const rotBytes = await makeRotatedPdf();
  const { doc: rotDoc } = await pdfEngine.inspectDocument(rotBytes);
  const { model: rotModel } = await pdfEngine.extractPageModel({ id: 3, revision: 0, pdf: rotDoc, bytes: rotBytes }, 0);
  assert.ok(rotModel.paragraphs.length === 1);
  console.log('PASS 7: Watermark/single-block extraction');

  // 9. Appending text inside a paragraph (new text retains full original phrase) must validate cleanly
  const appendTarget = simpleModel.paragraphs.find(p => p.text.includes('Second paragraph'));
  const appended = await pdfEngine.commitNativeTextEdits(simpleBytes, 0, [{
    paragraphId: appendTarget.id,
    text: `${appendTarget.text} Appended note here.`
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(appended.validation.valid, true, `Append validation failed: ${JSON.stringify(appended.validation.issues)}`);
  console.log('PASS 8: Text insertion retaining original phrase validates cleanly');

  // 10. Repeated identical phrase on another page must NOT trigger false duplicate error
  const twoPageDoc = await PDFDocument.create();
  const tpFont = await twoPageDoc.embedFont(StandardFonts.TimesRoman);
  const p1 = twoPageDoc.addPage([612, 792]);
  const p2 = twoPageDoc.addPage([612, 792]);
  p1.drawText('The Autonomous Vehicle Systems Laboratory builds drones.', { x: 56, y: 700, size: 11, font: tpFont });
  p2.drawText('The Autonomous Vehicle Systems Laboratory builds drones.', { x: 56, y: 700, size: 11, font: tpFont });
  const tpBytes = new Uint8Array(await twoPageDoc.save());
  const { doc: tpLoaded } = await pdfEngine.inspectDocument(tpBytes);
  const { model: tpModel } = await pdfEngine.extractPageModel({ id: 4, revision: 0, pdf: tpLoaded, bytes: tpBytes }, 0);
  const tpEdit = await pdfEngine.commitNativeTextEdits(tpBytes, 0, [{
    paragraphId: tpModel.paragraphs[0].id,
    text: 'The Robotics Lab builds autonomous drones.'
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(tpEdit.validation.valid, true, `Two-page duplicate phrase validation failed: ${JSON.stringify(tpEdit.validation.issues)}`);
  console.log('PASS 9: Page-scoped validation ignores identical phrase on other pages');

  // 11. Preserved baseline Y when edit.firstBaselineY is omitted
  const baseDoc = await PDFDocument.create();
  const basePage = baseDoc.addPage([612, 792]);
  const baseFont = await baseDoc.embedFont(StandardFonts.Helvetica);
  basePage.drawText('Hello World Baseline Check', { x: 56, y: 700, size: 12, font: baseFont });
  const baseBytes = new Uint8Array(await baseDoc.save());
  const { doc: baseLoaded } = await pdfEngine.inspectDocument(baseBytes);
  const { model: baseModel } = await pdfEngine.extractPageModel({ id: 5, revision: 0, pdf: baseLoaded, bytes: baseBytes }, 0);
  const baseEdit = await pdfEngine.commitNativeTextEdits(baseBytes, 0, [{
    paragraphId: baseModel.paragraphs[0].id,
    text: 'Hello World Baseline Fixed'
  }], { mode: 'fixed', pdfjsLib });
  const baseAfter = pdfEngine.parser.parsePage(baseEdit.doc, 0);
  const firstTm = baseAfter.operators.find(o => o.op === 'Tm' && !o.deleted);
  assert.ok(firstTm && Math.abs(firstTm.args[5].value - 700) < 1, `Expected baseline Y ~700, got ${firstTm?.args?.[5]?.value}`);
  console.log('PASS 10: Baseline Y preserved when edit.firstBaselineY is omitted');

  // 12. WinAnsi extended glyph insertion (€, —, é, curly quotes)
  const extDoc = await PDFDocument.create();
  const extPage = extDoc.addPage([612, 792]);
  const extFont = await extDoc.embedFont(StandardFonts.TimesRoman);
  extPage.drawText('Price: 100 dollars', { x: 56, y: 700, size: 12, font: extFont });
  const extBytes = new Uint8Array(await extDoc.save());
  const { doc: extLoaded } = await pdfEngine.inspectDocument(extBytes);
  const { model: extModel } = await pdfEngine.extractPageModel({ id: 6, revision: 0, pdf: extLoaded, bytes: extBytes }, 0);
  const extTarget = 'Price: \u20AC100 \u2014 caf\u00E9 \u201Cfresh\u201D';
  const extEdit = await pdfEngine.commitNativeTextEdits(extBytes, 0, [{
    paragraphId: extModel.paragraphs[0].id,
    text: extTarget
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(extEdit.validation.valid, true, `WinAnsi extended failed: ${JSON.stringify(extEdit.validation.issues)}`);
  const extText = await extractAllText(extEdit.bytes);
  assert.ok(extText.includes('\u20AC100') && extText.includes('caf\u00E9'), `Missing WinAnsi extended glyphs in "${extText}"`);
  console.log('PASS 11: WinAnsi extended glyph insertion (\u20AC, \u2014, \u00E9, curly quotes)');

  // 13. Honest warning when Unicode glyphs cannot be encoded without a registered TTF fallback
  const noTtfCov = pdfEngine.fontManager.checkGlyphCoverage('Resistance is 10 \u03A9 (\u20B9500)', extModel.paragraphs[0].fontInfo);
  assert.equal(noTtfCov.canEncodeAll, false);
  assert.deepEqual(noTtfCov.unencodableInFallback, ['\u03A9', '\u20B9']);
  assert.ok(noTtfCov.reason.includes('No Unicode fallback TTF/OTF is loaded'), `Expected honest warning, got: ${noTtfCov.reason}`);
  console.log('PASS 12: Honest missing-glyph warning without Unicode fallback TTF');

  // 14. Zero-width stub glyph detection on simple subset fonts
  const stubSubset = {
    resourceName: 'F1',
    baseFont: 'ABCDEF+CustomSans',
    cleanBaseFont: 'CustomSans',
    isSubset: true,
    isComposite: false,
    toUnicode: null,
    diffUnicodeToCode: new Map(),
    widths: new Map([[65, 600], [66, 600], [67, 0]])
  };
  const stubCov = pdfEngine.fontManager.checkGlyphCoverage('ABC', stubSubset);
  assert.equal(stubCov.canEncodeAll, false);
  assert.ok(stubCov.missing.includes('C'), 'Zero-width stub glyph C must be flagged as missing');
  console.log('PASS 13: Zero-width stub glyph detection on simple subset fonts');

  // 15. Shared BT..ET block preserves untouched sibling lines
  const sharedDoc = await PDFDocument.create();
  const sharedPage = sharedDoc.addPage([612, 792]);
  const sharedFont = await sharedDoc.embedFont(StandardFonts.Helvetica);
  const sharedStream = sharedDoc.context.flateStream([
    'BT', '/F1 12 Tf',
    '1 0 0 1 56 700 Tm', '(First line stays untouched) Tj',
    '1 0 0 1 56 640 Tm', '(Second line gets replaced) Tj',
    'ET'
  ].join('\n'));
  sharedPage.node.set(PDFName.of('Contents'), sharedDoc.context.register(sharedStream));
  sharedPage.node.set(PDFName.of('Resources'), sharedDoc.context.obj({ Font: { F1: sharedFont.ref } }));
  const sharedBytes = new Uint8Array(await sharedDoc.save());
  const { doc: sharedLoaded } = await pdfEngine.inspectDocument(sharedBytes);
  const { model: sharedModel } = await pdfEngine.extractPageModel({ id: 7, revision: 0, pdf: sharedLoaded, bytes: sharedBytes }, 0);
  const sharedTarget = sharedModel.paragraphs.find(p => p.text.includes('Second line'));
  const sharedEdit = await pdfEngine.commitNativeTextEdits(sharedBytes, 0, [{
    paragraphId: sharedTarget.id,
    text: 'Second line natively edited'
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(sharedEdit.validation.valid, true, `Shared BT..ET failed: ${JSON.stringify(sharedEdit.validation.issues)}`);
  const sharedText = await extractAllText(sharedEdit.bytes);
  assert.ok(sharedText.includes('First line stays untouched') && sharedText.includes('Second line natively edited') && !sharedText.includes('Second line gets replaced'));
  console.log('PASS 14: Shared BT..ET block preserves sibling line');

  // 16. Literal string escaping for nested parentheses and backslashes
  const escDoc = await PDFDocument.create();
  const escPage = escDoc.addPage([612, 792]);
  const escFont = await escDoc.embedFont(StandardFonts.Helvetica);
  escPage.drawText('Test (parens) and \\slash\\', { x: 56, y: 700, size: 12, font: escFont });
  const escBytes = new Uint8Array(await escDoc.save());
  const { doc: escLoaded } = await pdfEngine.inspectDocument(escBytes);
  const { model: escModel } = await pdfEngine.extractPageModel({ id: 8, revision: 0, pdf: escLoaded, bytes: escBytes }, 0);
  const escEdit = await pdfEngine.commitNativeTextEdits(escBytes, 0, [{
    paragraphId: escModel.paragraphs[0].id,
    text: 'Updated (nested (a)) \\path\\ 100%'
  }], { mode: 'fixed', pdfjsLib });
  assert.equal(escEdit.validation.valid, true, `Escaping failed: ${JSON.stringify(escEdit.validation.issues)}`);
  const escText = await extractAllText(escEdit.bytes);
  assert.ok(escText.includes('(nested (a))') && escText.includes('\\path\\'));
  console.log('PASS 15: Literal string escaping for nested parens & backslashes');

  // 17. Real embedded subset Type0 TrueType font + registered Unicode fallback TTF + HarfBuzz/OpenType parity
  if (fs.existsSync(DEJAVU_PATH)) {
    const dejavuBytes = new Uint8Array(fs.readFileSync(DEJAVU_PATH));
    const subDoc = await PDFDocument.create();
    subDoc.registerFontkit(fontkit);
    const subFont = await subDoc.embedFont(dejavuBytes, { subset: true });
    const subPage = subDoc.addPage([612, 792]);
    subPage.drawText('Hello world', { x: 56, y: 700, size: 14, font: subFont });
    const subBytes = new Uint8Array(await subDoc.save());
    const { doc: subLoaded } = await pdfEngine.inspectDocument(subBytes);
    const { model: subModel } = await pdfEngine.extractPageModel({ id: 9, revision: 0, pdf: subLoaded, bytes: subBytes }, 0);
    const subPara = subModel.paragraphs[0];

    // 17a. In-subset glyph edit reuses original subset font with zero warnings
    const inSub = await pdfEngine.commitNativeTextEdits(subBytes, 0, [{
      paragraphId: subPara.id,
      text: 'Hold low'
    }], { mode: 'fixed', pdfjsLib });
    assert.equal(inSub.validation.valid, true);
    assert.equal(inSub.warnings.length, 0);

    // 17b. Missing ASCII glyphs without TTF fallback fall back to WinAnsi with warning
    const asciiFallback = await pdfEngine.commitNativeTextEdits(subBytes, 0, [{
      paragraphId: subPara.id,
      text: 'Hello XYZ'
    }], { mode: 'fixed', pdfjsLib });
    assert.equal(asciiFallback.validation.valid, true);
    assert.ok(asciiFallback.warnings.some(w => w.includes('missing 3 glyph(s)')));

    // 17c. Missing Unicode glyphs WITH registered fallback TTF encode cleanly (no double-hex-encoding!)
    pdfEngine.fontManager.registerUnicodeFallbackFont(dejavuBytes, 'DejaVuSans');
    try {
      const uniEdit = await pdfEngine.commitNativeTextEdits(subBytes, 0, [{
        paragraphId: subPara.id,
        text: 'Hello \u03A9 \u20B9 caf\u00E9'
      }], { mode: 'fixed', pdfjsLib });
      assert.equal(uniEdit.validation.valid, true, `Unicode fallback failed: ${JSON.stringify(uniEdit.validation.issues)}`);
      const uniText = await extractAllText(uniEdit.bytes);
      assert.ok(uniText.includes('\u03A9') && uniText.includes('\u20B9') && uniText.includes('caf\u00E9'), `Extracted wrong Unicode text: "${uniText}"`);
    } finally {
      pdfEngine.fontManager.fallbackFontBytes = null;
      pdfEngine.fontManager.fallbackFontName = null;
    }

    // 17d. HarfBuzz WASM & OpenType.js width parity on 2048-upem embedded TrueType font
    const fullDoc = await PDFDocument.create();
    fullDoc.registerFontkit(fontkit);
    const fullFont = await fullDoc.embedFont(dejavuBytes, { subset: false });
    const fullPage = fullDoc.addPage([612, 792]);
    fullPage.drawText('Shaping Test', { x: 56, y: 700, size: 14, font: fullFont });
    const fullBytes = new Uint8Array(await fullDoc.save());
    const { doc: fullLoaded } = await pdfEngine.inspectDocument(fullBytes);
    const { model: fullModel } = await pdfEngine.extractPageModel({ id: 10, revision: 0, pdf: fullLoaded, bytes: fullBytes }, 0);
    const shaped = await pdfEngine.fontManager.shapeText('AVATAR fi fl', { fontInfo: fullModel.paragraphs[0].fontInfo, fontSize: 14 });
    const otWidth = pdfEngine.fontManager.measureText('AVATAR fi fl', { fontInfo: fullModel.paragraphs[0].fontInfo, fontSize: 14 });
    assert.equal(shaped.engine, 'harfbuzz');
    assert.ok(shaped.glyphs.length === 10, `Expected fi/fl ligature shaping (10 glyphs), got ${shaped.glyphs.length}`);
    assert.ok(Math.abs(shaped.width - otWidth) < 12, `HarfBuzz (${shaped.width.toFixed(2)}) and OpenType (${otWidth.toFixed(2)}) widths should be in the same scale`);
    console.log(`PASS 16: Real Type0 subset edit, Unicode TTF fallback, and HarfBuzz/OpenType parity (hb=${shaped.width.toFixed(2)}, ot=${otWidth.toFixed(2)})`);
  }

  console.log('\nALL PDF ENGINE TESTS PASSED');
}

run().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
