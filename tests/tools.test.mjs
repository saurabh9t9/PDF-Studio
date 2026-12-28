import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { filterTools, getToolById, TOOL_CATALOG } from '../src/tools/toolCatalog.js';
import {
  applyBatesNumbering,
  buildNUpPdf,
  computeCanvasWhitenessRatio,
  computeNUpLayout,
  formatBatesNumber,
  isBlankByThreshold,
  partitionByPageCount,
  reversePageOrder,
  splitPdfByCount
} from '../src/tools/pageOps.js';
import {
  buildDocxBlobFromPages,
  clusterTextItemsToRows,
  markdownToPdfBytes,
  parseMarkdownToBlocks,
  rowsToCsv
} from '../src/tools/converters.js';
import {
  checkPdfEncryption,
  flattenPdfBytes,
  protectPdfBytes,
  sanitizePdfBytes,
  unlockFormFieldsBytes,
  unlockPdfBytes
} from '../src/tools/security.js';
import { normalizeBookmarkList, writePdfBookmarks } from '../src/tools/diagnostics.js';
import { runPipeline, validatePipeline } from '../src/tools/pipeline.js';

async function makeSamplePdf(pageCount = 4) {
  const doc = await PDFDocument.create();
  doc.setTitle('Sample Title');
  doc.setAuthor('Test Author');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pageCount; i++) {
    const page = doc.addPage([612, 792]);
    page.drawText(`Page ${i}`, { x: 72, y: 720, size: 20, font });
  }
  const form = doc.getForm();
  const field = form.createTextField('applicantName');
  field.setText('Ada');
  field.enableReadOnly();
  field.addToPage(doc.getPage(0), { x: 72, y: 650, width: 200, height: 24 });
  return doc.save();
}

test('tool catalog filters by category and search tokens', () => {
  assert.ok(TOOL_CATALOG.length >= 25);
  assert.ok(getToolById('bates-number'));
  const secTools = filterTools('', 'security');
  assert.ok(secTools.every(t => t.category === 'security'));
  const matches = filterTools('aes password');
  assert.ok(matches.some(t => t.id === 'protect-pdf'));
});

test('N-up layout produces non-overlapping grid slots within sheet margins', () => {
  const layout = computeNUpLayout(4, 612, 792, 24, 12);
  assert.equal(layout.cols, 2);
  assert.equal(layout.rows, 2);
  assert.equal(layout.slots.length, 4);
  for (const slot of layout.slots) {
    assert.ok(slot.x >= 24 && slot.y >= 24);
    assert.ok(slot.x + slot.width <= 612 - 24 + 0.01);
    assert.ok(slot.y + slot.height <= 792 - 24 + 0.01);
  }
});

test('split partitioning, reverse order, Bates formatting, and blank ratio work cleanly', () => {
  assert.deepEqual(partitionByPageCount(5, 2), [[0, 1], [2, 3], [4]]);
  assert.deepEqual(reversePageOrder([1, 2, 3]), [3, 2, 1]);
  assert.equal(formatBatesNumber(0, { prefix: 'EX-', startNumber: 42, digits: 5, suffix: '-A' }), 'EX-00042-A');
  assert.equal(formatBatesNumber(3, { prefix: 'EX-', startNumber: 42, digits: 5 }), 'EX-00045');

  const whitePixels = new Uint8ClampedArray([255, 255, 255, 255, 254, 254, 254, 255]);
  assert.equal(isBlankByThreshold(computeCanvasWhitenessRatio(whitePixels), 99.2), true);
  const darkPixels = new Uint8ClampedArray([20, 20, 20, 255, 255, 255, 255, 255]);
  assert.equal(isBlankByThreshold(computeCanvasWhitenessRatio(darkPixels), 99.2), false);
});

test('markdown parser, CSV clustering/escaping, and DOCX archive builder work', async () => {
  const blocks = parseMarkdownToBlocks('# Heading\n\n- Item 1\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1;\n```');
  assert.equal(blocks[0].type, 'heading');
  assert.ok(blocks.some(b => b.type === 'list'));
  assert.ok(blocks.some(b => b.type === 'table' && b.rows.length === 2));
  assert.ok(blocks.some(b => b.type === 'code'));

  const rows = clusterTextItemsToRows([
    { str: 'Total', transform: [1, 0, 0, 1, 200, 700] },
    { str: 'Item', transform: [1, 0, 0, 1, 50, 701] },
    { str: '100', transform: [1, 0, 0, 1, 200, 680] }
  ], 4);
  assert.deepEqual(rows, [['Item', 'Total'], ['100']]);
  assert.equal(rowsToCsv([['a,b', 'c"d']]), '"a,b","c""d"');

  const mdPdf = await markdownToPdfBytes('# Hello\n\nLocal **PDF** generation.');
  const loaded = await PDFDocument.load(mdPdf);
  assert.equal(loaded.getPageCount(), 1);

  const docxBlob = await buildDocxBlobFromPages([['Line 1', 'Line 2'], ['Page 2 line']], 'Notes');
  assert.ok(docxBlob.size > 100);
});

test('N-up, split-by-count, Bates numbering, bookmarks, sanitize, flatten, unlock forms, encrypt/decrypt', async () => {
  const sample = await makeSamplePdf(4);

  const nupBytes = await buildNUpPdf(sample, { perSheet: 4 });
  const nupDoc = await PDFDocument.load(nupBytes);
  assert.equal(nupDoc.getPageCount(), 1);

  const splitRes = await splitPdfByCount(sample, 2, 'demo');
  assert.equal(splitRes.parts.length, 2);

  const batesBytes = await applyBatesNumbering(sample, { prefix: 'CASE-', startNumber: 10, digits: 4 });
  const batesDoc = await PDFDocument.load(batesBytes);
  assert.equal(batesDoc.getPageCount(), 4);

  const sanitized = await sanitizePdfBytes(sample);
  const sanDoc = await PDFDocument.load(sanitized.bytes);
  assert.equal(sanDoc.getTitle() || '', '');

  const unlockedForms = await unlockFormFieldsBytes(sample);
  const ufDoc = await PDFDocument.load(unlockedForms.bytes);
  assert.equal(ufDoc.getForm().getTextField('applicantName').isReadOnly(), false);

  const flattened = await flattenPdfBytes(sample);
  assert.equal(flattened.fieldCount, 1);
  const flatDoc = await PDFDocument.load(flattened.bytes);
  assert.equal(flatDoc.getForm().getFields().length, 0);

  const normalized = normalizeBookmarkList([
    { title: 'Intro', pageNumber: 1 },
    { title: 'Over', pageNumber: 99 },
    { title: '   ', pageNumber: 2 }
  ], 4);
  assert.deepEqual(normalized, [
    { title: 'Intro', pageNumber: 1, level: 0 },
    { title: 'Over', pageNumber: 4, level: 0 }
  ]);
  const bmBytes = await writePdfBookmarks(sample, normalized);
  assert.ok(bmBytes.byteLength > 0);

  // AES-256 protect + decrypt round trip
  const encrypted = await protectPdfBytes(sample, {
    userPassword: 'secret-password',
    algorithm: 'AES-256',
    allowPrinting: true,
    allowCopying: false
  });
  const encInfo = await checkPdfEncryption(encrypted);
  assert.equal(encInfo.encrypted, true);

  const decrypted = await unlockPdfBytes(encrypted, 'secret-password');
  const decDoc = await PDFDocument.load(decrypted);
  assert.equal(decDoc.getPageCount(), 4);
});

test('pipeline validation and sequential execution succeed end-to-end', async () => {
  assert.equal(validatePipeline([]).valid, false);
  assert.equal(validatePipeline([
    { toolId: 'encrypt', params: { userPassword: 'pw' } },
    { toolId: 'reverse', params: {} }
  ]).valid, false);
  assert.equal(validatePipeline([
    { toolId: 'reverse', params: {} },
    { toolId: 'encrypt', params: { userPassword: '' } }
  ]).valid, false);

  const sample = await makeSamplePdf(3);
  const res = await runPipeline(sample, [
    { toolId: 'reverse', params: {} },
    { toolId: 'bates', params: { prefix: 'P-', startNumber: 1, digits: 3 } },
    { toolId: 'sanitize', params: {} }
  ]);
  assert.equal(res.log.length, 3);
  const doc = await PDFDocument.load(res.bytes);
  assert.equal(doc.getPageCount(), 3);
});

test('per-view undo history stack pushes, undoes, redoes, truncates branches, and caps depth', async () => {
  const { createHistoryStack } = await import('../src/tools/undoHistory.js');
  const history = createHistoryStack({ maxDepth: 3 });
  assert.equal(history.canUndo(), false);
  assert.equal(history.undo('cur'), null);

  history.push('s0', 'Step 0');
  history.push('s1', 'Step 1');
  history.push('s2', 'Step 2');
  history.push('s3', 'Step 3'); // caps out s0
  assert.deepEqual(history.counts(), { past: 3, future: 0 });
  assert.equal(history.peekUndoLabel(), 'Step 3');

  const u1 = history.undo('s4');
  assert.equal(u1.snapshot, 's3');
  assert.equal(history.canRedo(), true);
  assert.equal(history.peekRedoLabel(), 'Step 3');

  const r1 = history.redo('s3');
  assert.equal(r1.snapshot, 's4');
  assert.equal(history.canRedo(), false);

  history.undo('s4');
  history.push('s3-alt', 'Alt');
  assert.equal(history.canRedo(), false);
  history.clear();
  assert.deepEqual(history.counts(), { past: 0, future: 0 });
});

test('HOME_TOOL_GROUPS map only to valid catalog tools and category counts sum accurately', async () => {
  const { countToolsByCategory, HOME_TOOL_GROUPS } = await import('../src/tools/toolCatalog.js');
  for (const group of HOME_TOOL_GROUPS) {
    assert.ok(group.toolIds.length > 0);
    for (const id of group.toolIds) {
      assert.ok(getToolById(id), `Missing tool in catalog: ${id}`);
    }
  }
  const counts = countToolsByCategory();
  assert.equal(counts.all, TOOL_CATALOG.length);
  const sum = Object.entries(counts)
    .filter(([k]) => k !== 'all')
    .reduce((acc, [, v]) => acc + v, 0);
  assert.equal(sum, TOOL_CATALOG.length);
});

test('DAG pipeline graph handles wiring, cycle detection, auto-arrange, validation, and new tool nodes', async () => {
  const {
    autoArrangeGraph,
    connectNodes,
    createDefaultPipelineGraph,
    disconnectEdge,
    runPipelineGraph,
    validatePipelineGraph,
    wouldCreateCycle
  } = await import('../src/tools/pipeline.js');

  const graph = createDefaultPipelineGraph();
  assert.equal(validatePipelineGraph(graph).valid, true);
  assert.equal(wouldCreateCycle(graph.edges, 'node-export', 'node-input'), true);

  // Add watermark + metadata + bookmarks + compress chain
  const g2 = {
    nodes: [
      { id: 'in', toolId: 'input', x: 0, y: 0, params: {} },
      { id: 'wm', toolId: 'watermark', x: 200, y: 0, params: { text: 'DRAFT', placement: 'diagonal' } },
      { id: 'meta', toolId: 'metadata', x: 400, y: 0, params: { mode: 'update', title: 'Pipeline Title' } },
      { id: 'bm', toolId: 'bookmarks', x: 600, y: 0, params: { entriesText: 'Cover | 1\nNext | 2' } },
      { id: 'cmp', toolId: 'compress', x: 800, y: 0, params: { level: 'standard' } },
      { id: 'out', toolId: 'export', x: 1000, y: 0, params: { suffix: '-done' } }
    ],
    edges: [],
    selectedNodeId: 'wm'
  };
  let wired = g2;
  for (const [fromId, toId] of [['in', 'wm'], ['wm', 'meta'], ['meta', 'bm'], ['bm', 'cmp'], ['cmp', 'out']]) {
    const res = connectNodes(wired, fromId, toId);
    assert.equal(res.ok, true);
    wired = res.graph;
  }

  // Disconnecting breaks path cleanly
  const broken = disconnectEdge(wired, wired.edges[0].id);
  assert.equal(validatePipelineGraph(broken).valid, false);

  const arranged = autoArrangeGraph(wired.nodes, wired.edges);
  assert.equal(arranged.length, wired.nodes.length);

  // Run multi-tool DAG end-to-end
  const sample = await makeSamplePdf(3);
  const runRes = await runPipelineGraph(sample, wired);
  assert.equal(runRes.outputKind, 'pdf');
  assert.equal(runRes.log.length, 4);
  const outDoc = await PDFDocument.load(runRes.bytes);
  assert.equal(outDoc.getTitle(), 'Pipeline Title');
  assert.equal(outDoc.getPageCount(), 3);

  // Terminal ZIP node validation
  const badZip = {
    nodes: [
      { id: 'in', toolId: 'input', x: 0, y: 0, params: {} },
      { id: 'sp', toolId: 'split-count', x: 200, y: 0, params: { pagesPerFile: 2 } },
      { id: 'rev', toolId: 'reverse', x: 400, y: 0, params: {} },
      { id: 'out', toolId: 'export', x: 600, y: 0, params: {} }
    ],
    edges: [
      { id: 'e1', fromId: 'in', toId: 'sp' },
      { id: 'e2', fromId: 'sp', toId: 'rev' },
      { id: 'e3', fromId: 'rev', toId: 'out' }
    ]
  };
  assert.equal(validatePipelineGraph(badZip).valid, false);

  const okZip = {
    nodes: [
      { id: 'in', toolId: 'input', x: 0, y: 0, params: {} },
      { id: 'sp', toolId: 'split-count', x: 200, y: 0, params: { pagesPerFile: 2 } },
      { id: 'out', toolId: 'export', x: 400, y: 0, params: { suffix: '-parts' } }
    ],
    edges: [
      { id: 'e1', fromId: 'in', toId: 'sp' },
      { id: 'e2', fromId: 'sp', toId: 'out' }
    ]
  };
  const zipRes = await runPipelineGraph(sample, okZip);
  assert.equal(zipRes.outputKind, 'zip');
  assert.ok(zipRes.bytes.byteLength > 100);
});

