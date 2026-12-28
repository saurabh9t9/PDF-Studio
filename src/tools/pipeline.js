import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import {
  applyBatesNumbering,
  buildImagesZip,
  buildNUpPdf,
  convertPdfToGrayscale,
  detectBlankPages,
  extractImagesFromPdf,
  reversePageOrder,
  splitPdfByCount
} from './pageOps.js';
import { imagesToPdfBytes } from './converters.js';
import { writePdfBookmarks } from './diagnostics.js';
import { flattenPdfBytes, protectPdfBytes, sanitizePdfBytes, unlockFormFieldsBytes } from './security.js';

const PRESET_STORAGE_KEY = 'pdf-studio-pipeline-presets-v1';

export const PIPELINE_GROUPS = [
  { id: 'input', label: 'Inputs' },
  { id: 'organize', label: 'Organize' },
  { id: 'edit', label: 'Edit & prep' },
  { id: 'security', label: 'Optimize & security' },
  { id: 'output', label: 'Output' }
];

export const PIPELINE_STEPS = [
  // Inputs
  {
    id: 'input',
    group: 'input',
    icon: 'upload',
    label: 'Input PDF',
    description: 'Start from active workspace PDF.',
    hasIn: false,
    hasOut: true,
    defaultParams: {}
  },
  {
    id: 'images-to-pdf',
    group: 'input',
    icon: 'imageToPdf',
    label: 'Images to PDF',
    description: 'Build PDF pages from queued images.',
    hasIn: false,
    hasOut: true,
    defaultParams: { pageSize: 'letter', orientation: 'portrait', margin: 24 }
  },

  // Organize
  {
    id: 'reverse',
    group: 'organize',
    icon: 'reverse',
    label: 'Reverse order',
    description: 'Flip pages from last to first.',
    hasIn: true,
    hasOut: true,
    defaultParams: {}
  },
  {
    id: 'n-up',
    group: 'organize',
    icon: 'layout',
    label: 'N-up layout',
    description: 'Place multiple pages onto each sheet.',
    hasIn: true,
    hasOut: true,
    defaultParams: { perSheet: 2, orientation: 'landscape', pageSize: 'letter', drawBorder: true }
  },
  {
    id: 'remove-blank',
    group: 'organize',
    icon: 'clean',
    label: 'Remove blank pages',
    description: 'Drop mostly white or empty pages.',
    hasIn: true,
    hasOut: true,
    defaultParams: { threshold: 99.0 }
  },
  {
    id: 'split-count',
    group: 'organize',
    icon: 'split',
    label: 'Split by count',
    description: 'Chunk PDF into a downloadable ZIP.',
    hasIn: true,
    hasOut: true,
    terminalOutput: 'zip',
    defaultParams: { pagesPerFile: 2 }
  },

  // Edit & Prep
  {
    id: 'watermark',
    group: 'edit',
    icon: 'stamp',
    label: 'Watermark / stamp',
    description: 'Stamp rotated or header/footer text.',
    hasIn: true,
    hasOut: true,
    defaultParams: { text: 'CONFIDENTIAL', placement: 'diagonal', fontSize: 42, opacity: 0.2, color: '#b84a14' }
  },
  {
    id: 'bates',
    group: 'edit',
    icon: 'hash',
    label: 'Bates numbering',
    description: 'Stamp sequential IDs on every page.',
    hasIn: true,
    hasOut: true,
    defaultParams: { prefix: 'DOC-', suffix: '', startNumber: 1, digits: 6, position: 'bottom-right', fontSize: 10 }
  },
  {
    id: 'grayscale',
    group: 'edit',
    icon: 'contrast',
    label: 'Convert to grayscale',
    description: 'Render pages as monochrome grayscale.',
    hasIn: true,
    hasOut: true,
    defaultParams: { scale: 1.5, quality: 0.88 }
  },
  {
    id: 'metadata',
    group: 'edit',
    icon: 'info',
    label: 'Edit metadata',
    description: 'Set or clear title, author, and keywords.',
    hasIn: true,
    hasOut: true,
    defaultParams: { mode: 'update', title: '', author: '', subject: '', keywords: '' }
  },
  {
    id: 'bookmarks',
    group: 'edit',
    icon: 'bookmark',
    label: 'Add bookmarks',
    description: 'Write outline entries (Title | Page).',
    hasIn: true,
    hasOut: true,
    defaultParams: { entriesText: 'Cover | 1\nSummary | 2' }
  },

  // Optimize & Security
  {
    id: 'compress',
    group: 'security',
    icon: 'compress',
    label: 'Compress PDF',
    description: 'Optimize object streams locally.',
    hasIn: true,
    hasOut: true,
    defaultParams: { level: 'standard' }
  },
  {
    id: 'sanitize',
    group: 'security',
    icon: 'shield',
    label: 'Sanitize PDF',
    description: 'Strip metadata, JS, and attachments.',
    hasIn: true,
    hasOut: true,
    defaultParams: {}
  },
  {
    id: 'flatten',
    group: 'security',
    icon: 'flatten',
    label: 'Flatten forms',
    description: 'Bake form fields into static content.',
    hasIn: true,
    hasOut: true,
    defaultParams: {}
  },
  {
    id: 'unlock-forms',
    group: 'security',
    icon: 'key',
    label: 'Unlock read-only forms',
    description: 'Clear read-only flags on form fields.',
    hasIn: true,
    hasOut: true,
    defaultParams: {}
  },
  {
    id: 'extract-images',
    group: 'security',
    icon: 'images',
    label: 'Extract images',
    description: 'Export embedded images as a ZIP.',
    hasIn: true,
    hasOut: true,
    terminalOutput: 'zip',
    defaultParams: {}
  },
  {
    id: 'encrypt',
    group: 'security',
    icon: 'lock',
    label: 'Password protect',
    description: 'Encrypt final PDF with AES-256 or RC4.',
    hasIn: true,
    hasOut: true,
    defaultParams: { userPassword: '', algorithm: 'AES-256', allowPrinting: true, allowCopying: false }
  },

  // Output
  {
    id: 'export',
    group: 'output',
    icon: 'exportOut',
    label: 'Export output',
    description: 'Download or update workspace.',
    hasIn: true,
    hasOut: false,
    defaultParams: { suffix: '-pipeline' }
  }
];

export function getStepDef(toolId) {
  return PIPELINE_STEPS.find(s => s.id === toolId) || null;
}

export function createDefaultPipelineGraph() {
  return {
    nodes: [
      { id: 'node-input', toolId: 'input', x: 36, y: 120, params: {} },
      { id: 'node-sanitize', toolId: 'sanitize', x: 286, y: 120, params: {} },
      {
        id: 'node-bates',
        toolId: 'bates',
        x: 536,
        y: 120,
        params: { prefix: 'DOC-', suffix: '', startNumber: 1, digits: 6, position: 'bottom-right', fontSize: 10 }
      },
      { id: 'node-export', toolId: 'export', x: 786, y: 120, params: { suffix: '-pipeline' } }
    ],
    edges: [
      { id: 'edge-1', fromId: 'node-input', toId: 'node-sanitize' },
      { id: 'edge-2', fromId: 'node-sanitize', toId: 'node-bates' },
      { id: 'edge-3', fromId: 'node-bates', toId: 'node-export' }
    ],
    selectedNodeId: 'node-bates'
  };
}

export function parseBookmarkLines(text = '') {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const [rawTitle, rawPage] = line.split('|');
      const title = (rawTitle || '').trim();
      const pageNumber = Math.max(1, parseInt((rawPage || '1').trim(), 10) || 1);
      return title ? { title, pageNumber } : null;
    })
    .filter(Boolean);
}

function hexToRgbColor(hex = '#b84a14') {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return rgb(0.72, 0.29, 0.08);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

export async function applyWatermarkBytes(bytes, params = {}) {
  const text = String(params.text || 'CONFIDENTIAL').trim() || 'CONFIDENTIAL';
  const placement = params.placement || 'diagonal';
  const fontSize = Math.max(8, Math.min(120, Number(params.fontSize) || 42));
  const opacity = Math.max(0.05, Math.min(1, Number(params.opacity) || 0.2));
  const color = hexToRgbColor(params.color || '#b84a14');

  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    if (placement === 'header') {
      page.drawText(text, {
        x: Math.max(16, (width - textWidth) / 2),
        y: height - fontSize - 18,
        size: fontSize,
        font,
        color,
        opacity
      });
    } else if (placement === 'footer') {
      page.drawText(text, {
        x: Math.max(16, (width - textWidth) / 2),
        y: 18,
        size: fontSize,
        font,
        color,
        opacity
      });
    } else if (placement === 'center') {
      page.drawText(text, {
        x: Math.max(12, (width - textWidth) / 2),
        y: (height - fontSize) / 2,
        size: fontSize,
        font,
        color,
        opacity
      });
    } else {
      const diagSize = Math.min(fontSize, Math.max(18, width / Math.max(text.length * 0.72, 6)));
      const tw = font.widthOfTextAtSize(text, diagSize);
      page.drawText(text, {
        x: width / 2 - tw * 0.36,
        y: height / 2 - tw * 0.25,
        size: diagSize,
        font,
        color,
        opacity,
        rotate: degrees(35)
      });
    }
  }
  return doc.save({ useObjectStreams: true });
}

export async function applyMetadataBytes(bytes, params = {}) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (params.mode === 'strip') {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('');
    doc.setProducer('');
  } else {
    if (params.title !== undefined && String(params.title).trim()) doc.setTitle(String(params.title).trim());
    if (params.author !== undefined && String(params.author).trim()) doc.setAuthor(String(params.author).trim());
    if (params.subject !== undefined && String(params.subject).trim()) doc.setSubject(String(params.subject).trim());
    if (params.keywords !== undefined && String(params.keywords).trim()) {
      doc.setKeywords(String(params.keywords).split(',').map(s => s.trim()).filter(Boolean));
    }
  }
  return doc.save({ useObjectStreams: true });
}

export async function compressPdfStreamBytes(bytes, params = {}, pdfjsLib = null) {
  if (params.level === 'strong' && pdfjsLib) {
    const srcPdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const out = await PDFDocument.create();
    for (let i = 1; i <= srcPdf.numPages; i++) {
      const page = await srcPdf.getPage(i);
      const vp = page.getViewport({ scale: 1.25 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const jpgUrl = canvas.toDataURL('image/jpeg', 0.66);
      const jpgBytes = await fetch(jpgUrl).then(r => r.arrayBuffer());
      const img = await out.embedJpg(jpgBytes);
      const baseVp = page.getViewport({ scale: 1 });
      const p = out.addPage([baseVp.width, baseVp.height]);
      p.drawImage(img, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });
    }
    return out.save({ useObjectStreams: true });
  }
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.save({ useObjectStreams: true });
}

export function summarizeNodeParams(node) {
  const p = node.params || {};
  switch (node.toolId) {
    case 'input': return 'Active workspace PDF';
    case 'images-to-pdf': return `${String(p.pageSize || 'letter').toUpperCase()} · ${p.orientation || 'portrait'}`;
    case 'reverse': return 'Last page to first';
    case 'n-up': return `${p.perSheet || 2}-up · ${p.orientation || 'landscape'}`;
    case 'remove-blank': return `Threshold ${Number(p.threshold ?? 99).toFixed(1)}%`;
    case 'split-count': return `${p.pagesPerFile || 2} pages per PDF (ZIP)`;
    case 'watermark': return `"${String(p.text || 'CONFIDENTIAL').slice(0, 18)}" · ${p.placement || 'diagonal'}`;
    case 'bates': return `${p.prefix || ''}${String(p.startNumber || 1).padStart(Number(p.digits) || 6, '0')}`;
    case 'grayscale': return `Scale ${p.scale || 1.5}x monochrome`;
    case 'metadata': return p.mode === 'strip' ? 'Clear all metadata' : (p.title || 'Update fields');
    case 'bookmarks': {
      const n = parseBookmarkLines(p.entriesText).length;
      return `${n} ${n === 1 ? 'bookmark' : 'bookmarks'}`;
    }
    case 'compress': return p.level === 'strong' ? 'Strong (raster JPEG)' : 'Standard (lossless streams)';
    case 'sanitize': return 'Strip JS, metadata & embeds';
    case 'flatten': return 'Static form fields';
    case 'unlock-forms': return 'Make fields editable';
    case 'extract-images': return 'Embedded PNGs (ZIP)';
    case 'encrypt': return p.userPassword ? `${p.algorithm || 'AES-256'} · Password set` : 'Password required';
    case 'export': return `Suffix "${p.suffix || '-pipeline'}"`;
    default: return '';
  }
}

// ==================== DAG Graph Helpers ====================
export function wouldCreateCycle(edges = [], fromId, toId) {
  if (fromId === toId) return true;
  const visited = new Set();
  const stack = [toId];
  while (stack.length) {
    const curr = stack.pop();
    if (curr === fromId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const edge of edges) {
      if (edge.fromId === curr) stack.push(edge.toId);
    }
  }
  return false;
}

export function connectNodes(graph, fromId, toId) {
  const fromNode = graph.nodes.find(n => n.id === fromId);
  const toNode = graph.nodes.find(n => n.id === toId);
  if (!fromNode || !toNode) return { ok: false, error: 'Node not found.', graph };

  const fromDef = getStepDef(fromNode.toolId);
  const toDef = getStepDef(toNode.toolId);
  if (!fromDef?.hasOut || !toDef?.hasIn) {
    return { ok: false, error: 'Those ports cannot be connected.', graph };
  }
  if (fromId === toId) {
    return { ok: false, error: 'A node cannot connect to itself.', graph };
  }
  if (graph.edges.some(e => e.fromId === fromId && e.toId === toId)) {
    return { ok: false, error: 'Those nodes are already connected.', graph };
  }
  // Keep linear-safe single chain by removing previous outgoing from `fromId` and incoming to `toId`
  const nextEdges = graph.edges.filter(e => e.fromId !== fromId && e.toId !== toId);
  if (wouldCreateCycle(nextEdges, fromId, toId)) {
    return { ok: false, error: 'Connecting those nodes would create a loop.', graph };
  }
  const edgeId = `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    ok: true,
    error: '',
    graph: {
      ...graph,
      edges: [...nextEdges, { id: edgeId, fromId, toId }]
    }
  };
}

export function disconnectEdge(graph, edgeId) {
  return {
    ...graph,
    edges: graph.edges.filter(e => e.id !== edgeId)
  };
}

export function autoArrangeGraph(nodes = [], edges = []) {
  if (!nodes.length) return [];
  const start = nodes.find(n => n.toolId === 'input' || n.toolId === 'images-to-pdf') || nodes[0];
  const ordered = [];
  const seen = new Set();

  let curr = start;
  while (curr && !seen.has(curr.id)) {
    seen.add(curr.id);
    ordered.push(curr);
    const out = edges.find(e => e.fromId === curr.id);
    curr = out ? nodes.find(n => n.id === out.toId) : null;
  }

  const orphans = nodes.filter(n => !seen.has(n.id));
  const colGap = 248;
  const rowGap = 132;
  const maxPerRow = 4;

  const placed = new Map();
  ordered.forEach((node, idx) => {
    const row = Math.floor(idx / maxPerRow);
    const colInRow = idx % maxPerRow;
    const col = row % 2 === 1 ? (maxPerRow - 1 - colInRow) : colInRow;
    placed.set(node.id, {
      ...node,
      x: 36 + col * colGap,
      y: 44 + row * rowGap
    });
  });

  const orphanRow = Math.ceil(ordered.length / maxPerRow);
  orphans.forEach((node, idx) => {
    placed.set(node.id, {
      ...node,
      x: 36 + (idx % maxPerRow) * colGap,
      y: 68 + (orphanRow + Math.floor(idx / maxPerRow)) * rowGap
    });
  });

  return nodes.map(n => placed.get(n.id) || n);
}

export function resolveExecutionPath(graph) {
  const nodes = graph?.nodes || [];
  const edges = graph?.edges || [];
  if (!nodes.length) {
    return { ok: false, path: [], error: 'Add nodes to build a pipeline.' };
  }
  const sourceNode = nodes.find(n => n.toolId === 'input' || n.toolId === 'images-to-pdf');
  if (!sourceNode) {
    return { ok: false, path: [], error: 'Add an Input PDF or Images to PDF node to start the flow.' };
  }

  const path = [];
  const visited = new Set();
  let curr = sourceNode;
  while (curr) {
    if (visited.has(curr.id)) {
      return { ok: false, path: [], error: 'Pipeline contains a loop. Disconnect the cycle first.' };
    }
    visited.add(curr.id);
    path.push(curr);
    const outgoing = edges.find(e => e.fromId === curr.id);
    curr = outgoing ? nodes.find(n => n.id === outgoing.toId) : null;
  }

  const stepNodes = path.filter(n => n.toolId !== 'input' && n.toolId !== 'export');
  if (!stepNodes.length) {
    return { ok: false, path, error: 'Connect at least one PDF tool node between Input and Export.' };
  }

  const exportNode = path.find(n => n.toolId === 'export');
  if (!exportNode) {
    return { ok: false, path, error: 'Connect the last step to an Export output node.' };
  }

  return { ok: true, path, stepNodes, sourceNode, exportNode, error: '' };
}

export function validatePipelineGraph(graph) {
  const resolved = resolveExecutionPath(graph);
  if (!resolved.ok) {
    return { valid: false, error: resolved.error, path: resolved.path || [] };
  }

  const { stepNodes } = resolved;
  const encryptIdx = stepNodes.findIndex(n => n.toolId === 'encrypt');
  if (encryptIdx >= 0) {
    if (encryptIdx !== stepNodes.length - 1) {
      return { valid: false, error: 'Connect Password protect right before Export output.', path: resolved.path };
    }
    const pwd = String(stepNodes[encryptIdx].params?.userPassword || '');
    if (!pwd.trim()) {
      return { valid: false, error: 'Enter a password in the Password protect node inspector.', path: resolved.path };
    }
  }

  const zipIdx = stepNodes.findIndex(n => getStepDef(n.toolId)?.terminalOutput === 'zip');
  if (zipIdx >= 0 && zipIdx !== stepNodes.length - 1) {
    return { valid: false, error: 'ZIP export nodes (Split by count / Extract images) must connect directly to Export.', path: resolved.path };
  }

  return { valid: true, error: '', path: resolved.path, sourceNode: resolved.sourceNode, stepNodes, exportNode: resolved.exportNode };
}

// Backward-compatible linear validator
export function validatePipeline(steps = []) {
  if (!Array.isArray(steps) || !steps.length) {
    return { valid: false, error: 'Add at least one step to run the pipeline.' };
  }
  const encryptIdx = steps.findIndex(s => s.toolId === 'encrypt');
  if (encryptIdx >= 0) {
    if (encryptIdx !== steps.length - 1) {
      return { valid: false, error: 'Place Password protect as the final pipeline step.' };
    }
    const pwd = String(steps[encryptIdx].params?.userPassword || '');
    if (!pwd.trim()) {
      return { valid: false, error: 'Enter a password in the Password protect step.' };
    }
  }
  return { valid: true, error: '' };
}

async function runSingleStep(current, toolId, params, pdfjsLib, extraContext = {}) {
  if (toolId === 'images-to-pdf') {
    const images = extraContext.pipelineImages || [];
    if (!images.length) throw new Error('Select at least one image in the Images to PDF node inspector.');
    const bytes = await imagesToPdfBytes(images, params || {});
    return { bytes, outputKind: 'pdf' };
  }
  if (toolId === 'reverse') {
    const doc = await PDFDocument.load(current, { ignoreEncryption: true });
    const out = await PDFDocument.create();
    const order = reversePageOrder(doc.getPageIndices());
    const copied = await out.copyPages(doc, order);
    copied.forEach(p => out.addPage(p));
    return { bytes: await out.save({ useObjectStreams: true }), outputKind: 'pdf' };
  }
  if (toolId === 'n-up') {
    return { bytes: await buildNUpPdf(current, params || {}), outputKind: 'pdf' };
  }
  if (toolId === 'remove-blank') {
    if (!pdfjsLib) throw new Error('Blank page detection requires the PDF renderer.');
    const report = await detectBlankPages(current, pdfjsLib, Number(params?.threshold ?? 99));
    const blanks = new Set(report.filter(r => r.isBlank).map(r => r.pageNumber - 1));
    if (!blanks.size || blanks.size >= report.length) {
      return { bytes: current, outputKind: 'pdf' };
    }
    const doc = await PDFDocument.load(current, { ignoreEncryption: true });
    const keep = doc.getPageIndices().filter(i => !blanks.has(i));
    const out = await PDFDocument.create();
    const copied = await out.copyPages(doc, keep);
    copied.forEach(p => out.addPage(p));
    return { bytes: await out.save({ useObjectStreams: true }), outputKind: 'pdf' };
  }
  if (toolId === 'split-count') {
    const res = await splitPdfByCount(current, Number(params?.pagesPerFile) || 2, 'split');
    return { bytes: new Uint8Array(await res.zipBlob.arrayBuffer()), outputKind: 'zip' };
  }
  if (toolId === 'watermark') {
    return { bytes: await applyWatermarkBytes(current, params || {}), outputKind: 'pdf' };
  }
  if (toolId === 'bates') {
    return { bytes: await applyBatesNumbering(current, params || {}), outputKind: 'pdf' };
  }
  if (toolId === 'grayscale') {
    if (!pdfjsLib) throw new Error('Grayscale requires the PDF renderer.');
    return { bytes: await convertPdfToGrayscale(current, pdfjsLib, params || {}), outputKind: 'pdf' };
  }
  if (toolId === 'metadata') {
    return { bytes: await applyMetadataBytes(current, params || {}), outputKind: 'pdf' };
  }
  if (toolId === 'bookmarks') {
    const list = parseBookmarkLines(params?.entriesText || '');
    return { bytes: await writePdfBookmarks(current, list), outputKind: 'pdf' };
  }
  if (toolId === 'compress') {
    return { bytes: await compressPdfStreamBytes(current, params || {}, pdfjsLib), outputKind: 'pdf' };
  }
  if (toolId === 'flatten') {
    const res = await flattenPdfBytes(current);
    return { bytes: res.bytes, outputKind: 'pdf' };
  }
  if (toolId === 'unlock-forms') {
    const res = await unlockFormFieldsBytes(current);
    return { bytes: res.bytes, outputKind: 'pdf' };
  }
  if (toolId === 'sanitize') {
    const res = await sanitizePdfBytes(current);
    return { bytes: res.bytes, outputKind: 'pdf' };
  }
  if (toolId === 'extract-images') {
    if (!pdfjsLib) throw new Error('Extract images requires the PDF renderer.');
    const extracted = await extractImagesFromPdf(current, pdfjsLib);
    if (!extracted.length) throw new Error('No embedded raster images found in this PDF.');
    const { zipBlob } = await buildImagesZip(extracted);
    return { bytes: new Uint8Array(await zipBlob.arrayBuffer()), outputKind: 'zip' };
  }
  if (toolId === 'encrypt') {
    return { bytes: await protectPdfBytes(current, params || {}), outputKind: 'pdf' };
  }
  throw new Error(`Unsupported pipeline step: ${toolId}`);
}

export async function runPipelineGraph(initialBytes, graph, pdfjsLib = null, extraContext = {}, onProgress = null) {
  const validation = validatePipelineGraph(graph);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const { sourceNode, stepNodes, exportNode } = validation;
  let current = null;
  if (sourceNode.toolId === 'input') {
    if (!initialBytes) throw new Error('Open a PDF in the workspace or swap Input PDF for Images to PDF.');
    current = initialBytes instanceof Uint8Array ? initialBytes.slice() : new Uint8Array(initialBytes);
  }

  const log = [];
  let outputKind = 'pdf';

  for (let i = 0; i < stepNodes.length; i++) {
    const node = stepNodes[i];
    const meta = getStepDef(node.toolId);
    const label = meta?.label || node.toolId;
    const beforeSize = current ? current.byteLength : 0;
    onProgress?.({ index: i, total: stepNodes.length, nodeId: node.id, label, status: 'running' });

    const res = await runSingleStep(current, node.toolId, node.params || {}, pdfjsLib, extraContext);
    current = res.bytes;
    outputKind = res.outputKind || 'pdf';

    log.push({
      step: i + 1,
      nodeId: node.id,
      toolId: node.toolId,
      label,
      beforeBytes: beforeSize,
      afterBytes: current.byteLength,
      outputKind
    });
    onProgress?.({ index: i + 1, total: stepNodes.length, nodeId: node.id, label, status: 'done' });
  }

  return {
    bytes: current,
    outputKind,
    filenameSuffix: String(exportNode?.params?.suffix || '-pipeline'),
    hasEncrypt: stepNodes.some(n => n.toolId === 'encrypt'),
    log
  };
}

// Backward-compatible linear runner used by existing tests
export async function runPipeline(initialBytes, steps = [], pdfjsLib = null, onProgress = null) {
  const validation = validatePipeline(steps);
  if (!validation.valid) {
    throw new Error(validation.error);
  }
  let current = initialBytes instanceof Uint8Array ? initialBytes.slice() : new Uint8Array(initialBytes);
  const log = [];

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const meta = getStepDef(step.toolId);
    const label = meta?.label || step.toolId;
    const beforeSize = current.byteLength;
    onProgress?.({ index: i, total: steps.length, label, status: 'running' });
    const res = await runSingleStep(current, step.toolId, step.params || {}, pdfjsLib);
    current = res.bytes;
    log.push({
      step: i + 1,
      toolId: step.toolId,
      label,
      beforeBytes: beforeSize,
      afterBytes: current.byteLength
    });
    onProgress?.({ index: i + 1, total: steps.length, label, status: 'done' });
  }

  return { bytes: current, log };
}

export function loadPipelinePresets() {
  try {
    const raw = window.localStorage.getItem(PRESET_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Migrate legacy linear presets into node graphs cleanly
    return parsed.map(preset => {
      if (Array.isArray(preset.nodes) && Array.isArray(preset.edges)) return preset;
      if (Array.isArray(preset.steps)) {
        const nodes = [
          { id: 'node-in', toolId: 'input', x: 36, y: 120, params: {} },
          ...preset.steps.map((s, idx) => ({
            id: `node-s${idx}`,
            toolId: s.toolId,
            x: 36 + (idx + 1) * 248,
            y: 120,
            params: { ...(s.params || {}) }
          })),
          { id: 'node-out', toolId: 'export', x: 36 + (preset.steps.length + 1) * 248, y: 120, params: { suffix: '-pipeline' } }
        ];
        const edges = nodes.slice(0, -1).map((n, idx) => ({
          id: `edge-m${idx}`,
          fromId: n.id,
          toId: nodes[idx + 1].id
        }));
        return { name: preset.name || 'Saved pipeline', nodes, edges };
      }
      return null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

export function savePipelinePresets(presets) {
  try {
    window.localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets.slice(0, 20)));
  } catch {
    // Ignore storage quota issues
  }
}
