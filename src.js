import './style.css';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';
import { isPointInLayer, screenToPageCoords } from './src/engine/coordinates.js';
import { fitTextareaToContent } from './src/engine/inlineTextOverlay.js';
import { computeMagneticSnap } from './src/engine/snapEngine.js';
import { areTextLinesCompatible, findTextBlockAt } from './src/engine/textBlocks.js';
import {
  changedDocumentSources,
  clearWorkspaceSnapshot,
  loadWorkspaceSnapshot,
  saveDocumentSources,
  saveWorkspaceSnapshot
} from './src/persistence/workspacePersistence.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const state = {
  documents: [],
  pages: [],
  selected: new Set(),
  fileCounter: 0
};
let workspaceSaveTimer = null;
let workspaceSaveTask = Promise.resolve();
let workspaceRevision = 0;
let workspaceDirty = false;
let restoringWorkspace = false;
let persistedDocumentSources = new Map();
let workspaceRestorePromise = Promise.resolve();

const app = document.querySelector('#app');
app.innerHTML = `
  <header>
    <div class="brand"><div class="brandmark">PDF</div><div><strong>PDF Studio</strong><span>Keep your data private</span></div></div>
  </header>
  <main>
    <section class="hero" id="hero">
      <input id="fileInput" type="file" accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,image/png,image/jpeg,image/webp" multiple hidden>
      <div class="upload-icon">PDF</div>
      <h1>Organise your PDF</h1>
      <p>Your files stay on this computer. No upload, account, or internet connection.</p>
      <button class="primary" id="chooseFiles">Choose files</button>
      <small>PDF, DOCX, PNG, JPG, or WebP files — or drop them here</small>
    </section>

    <section class="workspace hidden" id="workspace">
      <div class="files-row">
        <div><h2>Pages</h2><p id="summary">0 pages</p></div>
        <div class="file-actions"><button class="ghost" id="selectAllPages">Select all</button><button class="primary" id="downloadPdf">Download</button><button class="ghost" id="addFiles">Add files</button><button class="ghost" id="clearFiles">Clear all</button></div>
      </div>
      <div class="toolbar">
        <button data-action="merge">Merge selected</button><button data-action="split">Split selected</button><button data-action="rotate-left">Rotate left</button><button data-action="rotate-right">Rotate right</button>
        <button data-action="duplicate">Duplicate</button><button data-action="extract">Extract</button><button data-action="blank">Insert blank</button><button data-action="delete" class="danger">Delete</button><button data-action="crop">Crop</button>
        <button id="editPageButton">Edit page</button><button id="fillForm">Fill forms</button>
        <button id="pdfToImages">PDF to images</button><button id="pdfToText">PDF to text</button>
        <button id="compressPdf">Compress</button><button id="editDetails">Edit details</button><button id="removeDetails">Remove details</button><button id="comparePdf">Compare PDFs</button>
      </div>
      <div id="pages" class="pages"></div>
    </section>
    <section id="importProgress" class="import-progress hidden" aria-live="polite" aria-busy="true">
      <div class="import-progress-heading">
        <div class="import-heading-copy"><span class="import-kicker">PDF STUDIO · LOCAL IMPORT</span><strong>Review upload order</strong><span>Files import one at a time in this order</span></div>
        <span id="importCount" class="import-count">0 / 0</span>
      </div>
      <div id="importFiles" class="import-files"></div>
      <button id="startImport" class="primary import-start">Start import</button>
    </section>
    <section id="downloadProgress" class="download-progress hidden" aria-live="polite">
      <div class="download-progress-heading">
        <div class="download-progress-copy"><span class="import-kicker">PDF STUDIO · DOWNLOAD</span><strong id="downloadProgressTitle">Preparing download</strong><span id="downloadProgressDetail"></span></div>
        <span id="downloadProgressValue" class="download-progress-value">Preparing</span>
      </div>
      <div id="downloadProgressTrack" class="download-progress-track" role="progressbar" aria-label="Download preparation progress" aria-valuemin="0" aria-valuemax="100" aria-valuetext="Preparing download">
        <span id="downloadProgressFill" class="download-progress-fill is-indeterminate"></span>
      </div>
    </section>
  </main>
  <input id="imagePdfInput" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
  <input id="comparePdfInput" type="file" accept="application/pdf,.pdf" hidden>
  <div id="toast" class="toast"></div>
  <dialog id="compressDialog" class="compress-dialog"><div class="compress-panel"><h3>Compress PDF</h3><div class="compress-sizes"><div><span>Original size</span><strong id="compressOriginalSize">0 MB</strong></div><div><span>Recommended size</span><strong id="compressRecommendedSize">0 MB</strong></div></div><div class="compression-result" id="compressionResult" hidden><span>Optimized size</span><strong id="compressResultSize">0 MB</strong><small id="compressSaving"></small></div><label>Target size (MB)<input id="compressTargetSize" type="number" min="0.1" step="0.1"></label><small>Optimizes PDF structure without flattening pages. A target may not be reachable without reducing image quality or removing PDF features.</small><div class="dialog-actions"><button id="cancelCompress" class="ghost">Cancel</button><button id="applyCompress" class="primary">Compress PDF</button></div></div></dialog>
  <dialog id="detailsDialog" class="details-dialog"><div class="details-panel"><h3>Edit PDF details</h3><label>Title<input id="detailTitle"></label><label>Author<input id="detailAuthor"></label><label>Subject<input id="detailSubject"></label><label>Keywords<input id="detailKeywords"></label><div class="dialog-actions"><button id="cancelDetails" class="ghost">Cancel</button><button id="applyDetails" class="primary">Apply details</button></div></div></dialog>
  <dialog id="compareDialog" class="compare-dialog"><div class="compare-panel"><h3>PDF comparison</h3><div id="compareSummary"></div><div class="compare-columns"><textarea id="compareOriginal" readonly></textarea><textarea id="compareChanged" readonly></textarea></div><div class="dialog-actions"><button id="closeCompare" class="primary">Close</button></div></div></dialog>
  <dialog id="editorDialog" class="editor-dialog">
    <div class="editor-layout">
      <aside class="editor-tools">
        <strong>Edit tools</strong>
        <button id="selectTool" class="active">Select</button>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:2px 0">
        <button data-edit-tool="text">Edit text</button><button data-edit-tool="image">Add image</button><button data-edit-tool="highlight">Highlight</button>
        <button data-edit-tool="draw">Draw</button><button data-edit-tool="shape">Shape</button><button data-edit-tool="whiteout">Whiteout</button><button data-edit-tool="redact">Redact</button>
        <button data-edit-tool="sign">Sign</button>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:2px 0">
        <button id="openStampMenu" class="stamp-button">Stamp</button>
        <label class="tool-option">Shape<select id="shapeType"><option value="rectangle">Rectangle</option><option value="ellipse">Ellipse</option><option value="line">Line</option><option value="triangle">Triangle</option><option value="arrow">Arrow</option><option value="freehand">Freehand</option></select></label>
        <label class="tool-option" data-text-toolbar="true">Text size<input id="textSize" type="number" min="6" max="72" value="18"></label>
        <label class="tool-option" data-text-toolbar="true">Font<select id="textFont"><option>Helvetica</option><option>Times Roman</option><option>Courier</option></select></label>
        <label class="tool-option" data-text-toolbar="true">Spacing<input id="textSpacing" type="number" min="0" max="30" value="0"></label>
        <label class="tool-option" data-text-toolbar="true">Alignment<select id="textAlign"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
        <label class="tool-option">Brush size<input id="brushSize" type="range" min="1" max="20" value="3"></label>
        <label class="color-label" data-text-toolbar="true">Colour <input id="editColor" type="color" value="#ed2020"></label>
        <div class="history-controls"><button id="undoEdit" class="ghost">Undo</button><button id="redoEdit" class="ghost">Redo</button></div>
        <div class="page-nav"><button id="previousEditorPage">Previous</button><span id="editorPageLabel"></span><button id="nextEditorPage">Next</button></div>
        <details class="studio-panel" open>
          <summary>Text presets</summary>
          <button type="button" data-text-preset="heading">Display heading</button>
          <button type="button" data-text-preset="body">Body text</button>
          <button type="button" data-text-preset="label">Monospace label</button>
        </details>
        <section class="studio-panel layer-panel" aria-label="Page layers">
          <div class="layer-panel-heading"><strong>Layers</strong><span id="editorLayerCount">0</span></div>
          <div id="editorLayers" class="editor-layers"></div>
        </section>
        <label class="studio-panel notes-panel">Presenter notes<textarea id="pageNotes" rows="3" placeholder="Notes for this page"></textarea></label>
        <div class="studio-view-actions">
          <button id="toggleEditorRulers" type="button" class="ghost" aria-pressed="false">Rulers</button>
          <button id="toggleEditorGuides" type="button" class="ghost" aria-pressed="false">Guides</button>
          <button id="presentEditorPage" type="button" class="ghost">Present</button>
          <button id="exportEditJson" type="button" class="ghost">Export edit data</button>
        </div>
        <button id="deleteSelectedObject" class="danger ghost">Delete selected</button><button id="saveEdit" class="primary">Save</button><button id="closeEditor" class="ghost">Close</button>
      </aside>
      <div class="editor-stage">
        <div class="editor-view-controls" role="group" aria-label="Page view controls">
          <button id="editorZoomOut" type="button" aria-label="Zoom out">−</button>
          <input id="editorZoom" type="range" min="0.5" max="4" step="0.1" value="1" aria-label="Page zoom">
          <output id="editorZoomValue" for="editorZoom">100%</output>
          <button id="editorZoomIn" type="button" aria-label="Zoom in">+</button>
          <button id="editorFitPage" type="button">Fit page</button>
        </div>
        <div id="editorCanvasWrap"><canvas id="editorCanvas"></canvas><div id="editorTextLayer" class="editor-text-layer textLayer" aria-label="PDF text"></div><canvas id="editorOverlay" tabindex="0" aria-label="PDF page canvas"></canvas><textarea id="textEditor" aria-label="Edit PDF text" hidden></textarea><div id="canvasContextBar" class="canvas-context-bar" data-text-toolbar="true" hidden><button data-format="bold"><strong>B</strong></button><button data-format="italic"><em>I</em></button><button data-format="left">Left</button><button data-format="center">Center</button><button data-format="right">Right</button></div></div>
        <div id="presentationOverlay" class="presentation-overlay" hidden>
          <header class="presentation-header"><strong id="presentationLabel"></strong><div><button id="presentationPrevious" type="button">Previous</button><button id="presentationNext" type="button">Next</button><button id="closePresentation" type="button">Exit presentation</button></div></header>
          <canvas id="presentationCanvas"></canvas>
          <div id="presentationNotes" class="presentation-notes"></div>
        </div>
      </div>
    </div>
    <input id="editorImage" type="file" accept="image/png,image/jpeg" hidden>
  </dialog>
  <dialog id="signDialog" class="sign-dialog"><div class="sign-panel"><h3>Add signature</h3><div class="sign-tabs"><button id="drawSignatureTab" class="active">Draw</button><button id="uploadSignatureTab">Upload image</button></div><canvas id="signatureCanvas" width="560" height="220"></canvas><input id="signatureImage" type="file" accept="image/png,image/jpeg" hidden><div class="dialog-actions"><button id="clearSignature" class="ghost">Clear</button><button id="cancelSignature" class="ghost">Cancel</button><button id="useSignature" class="primary">Use signature</button></div></div></dialog>
  <dialog id="stampDialog" class="stamp-dialog"><div class="stamp-panel">
    <h3 id="stampDialogTitle">Add stamp</h3><label>Type<select id="stampKind"><option value="watermark">Watermark</option><option value="pageNumber">Page number</option><option value="header">Header</option><option value="footer">Footer</option><option value="date">Date stamp</option></select></label>
    <label id="stampTextRow">Text<input id="stampText" value="CONFIDENTIAL"></label><label>Placement<select id="stampPlacement"><option value="center">Center</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="top-left">Top left</option><option value="top-right">Top right</option><option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option></select></label>
    <div class="stamp-grid"><label>Font<select id="stampFont"><option>Helvetica</option><option>Times Roman</option><option>Courier</option></select></label><label>Colour<input id="stampColor" type="color" value="#111111"></label><label>Size<input id="stampSize" type="number" min="6" max="72" value="42"></label><label>Opacity<input id="stampOpacity" type="number" min="10" max="100" value="25"></label><label>Rotation<input id="stampRotation" type="number" min="-360" max="360" value="45"></label><label>Pages<select id="stampScope"><option value="current">Current page only</option><option value="all">Apply to all pages</option></select></label></div>
    <div class="dialog-actions"><button id="cancelStamp" class="ghost">Cancel</button><button id="applyStamp" class="primary">Add stamp</button></div>
  </div></dialog>
  <dialog id="saveOptionsDialog" class="save-options-dialog"><div class="save-options-panel"><h3>Save changes</h3><p>Choose how you want to apply your edits.</p><div class="save-options-actions"><button id="saveCurrentPage" class="primary">Save</button><button id="saveAllPages" class="primary">Apply changes to all pages and save</button></div></div></dialog>
  <dialog id="formDialog"><form class="form-panel"><h3>Fill PDF form</h3><div id="formFields"></div><div class="dialog-actions"><button id="closeForm" type="button" class="ghost">Cancel</button><button id="saveForm" type="button" class="primary">Save filled PDF</button></div></form></dialog>
  <dialog id="cropDialog"><form method="dialog" class="crop-form">
    <h3>Crop selected pages</h3><p>Enter the amount to remove from each edge.</p>
    <div class="crop-grid"><label>Top (%) <input id="cropTop" type="number" min="0" max="45" value="0"></label><label>Right (%) <input id="cropRight" type="number" min="0" max="45" value="0"></label><label>Bottom (%) <input id="cropBottom" type="number" min="0" max="45" value="0"></label><label>Left (%) <input id="cropLeft" type="number" min="0" max="45" value="0"></label></div>
    <div class="dialog-actions"><button value="cancel" class="ghost">Cancel</button><button id="applyCrop" value="default" class="primary">Apply crop</button></div>
  </form></dialog>
`;

const fileInput = document.querySelector('#fileInput');
const hero = document.querySelector('#hero');
const workspace = document.querySelector('#workspace');
const pagesElement = document.querySelector('#pages');
const importProgress = document.querySelector('#importProgress');
const importFilesElement = document.querySelector('#importFiles');
const importCount = document.querySelector('#importCount');
const startImportButton = document.querySelector('#startImport');
const downloadProgress = document.querySelector('#downloadProgress');
const downloadProgressTitle = document.querySelector('#downloadProgressTitle');
const downloadProgressDetail = document.querySelector('#downloadProgressDetail');
const downloadProgressValue = document.querySelector('#downloadProgressValue');
const downloadProgressTrack = document.querySelector('#downloadProgressTrack');
const downloadProgressFill = document.querySelector('#downloadProgressFill');
let importQueue = [];
let importTask = Promise.resolve();
let startImport;
let downloadHideTimer;

function queueFiles(files) {
  const selection = Array.from(files);
  const nextImport = importTask.then(
    () => loadFiles(selection),
    () => loadFiles(selection)
  );
  importTask = nextImport.catch(error => {
    console.error('Could not import the selected files.', error);
    showToast('Could not import the selected files.');
  });
  return importTask;
}

function animateImportPanel() {
  const gsap = window.gsap;
  if (!gsap || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  gsap.fromTo(importProgress, { autoAlpha: 0, y: 22, scale: 0.97 }, {
    autoAlpha: 1, y: 0, scale: 1, duration: 0.42, ease: 'power3.out'
  });
  gsap.fromTo(importFilesElement.children, { autoAlpha: 0, x: 16 }, {
    autoAlpha: 1, x: 0, duration: 0.32, stagger: 0.07, delay: 0.12, ease: 'power2.out'
  });
}

function renderImportQueue(files) {
  importQueue = [...files].map(file => ({
    file,
    name: file.name,
    status: 'waiting',
    detail: 'Waiting in selection order',
    percent: 0
  }));
  importCount.textContent = `0 / ${importQueue.length}`;
  importFilesElement.innerHTML = importQueue.map((file, index) => {
    const extension = file.name.split('.').pop()?.slice(0, 4).toUpperCase() || 'FILE';
    return `<article class="import-file" data-import-file="${index}">
      <span class="import-file-icon">${escapeHtml(extension)}</span>
      <div class="import-file-content">
        <div class="import-file-label"><strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong><span data-import-percent>Queued</span></div>
        <div class="import-file-track"><span class="import-file-fill" data-import-fill></span></div>
        <span class="import-file-detail" data-import-detail>${file.detail}</span>
      </div>
      <div class="import-file-actions">
        <button type="button" class="import-order-button" data-move-import="-1" aria-label="Move ${escapeHtml(file.name)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="import-order-button" data-move-import="1" aria-label="Move ${escapeHtml(file.name)} down" ${index === importQueue.length - 1 ? 'disabled' : ''}>↓</button>
        <span class="import-file-state" data-import-state aria-hidden="true"></span>
      </div>
    </article>`;
  }).join('');
  importProgress.classList.remove('hidden');
  animateImportPanel();
}

function moveImportFile(index, direction) {
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= importQueue.length) return;
  [importQueue[index], importQueue[nextIndex]] = [importQueue[nextIndex], importQueue[index]];
  const row = importFilesElement.children[index];
  const nextRow = importFilesElement.children[nextIndex];
  if (direction < 0) importFilesElement.insertBefore(row, nextRow);
  else importFilesElement.insertBefore(nextRow, row);
  [...importFilesElement.children].forEach((item, position) => {
    item.dataset.importFile = position;
    item.querySelector('[data-move-import="-1"]').disabled = position === 0;
    item.querySelector('[data-move-import="1"]').disabled = position === importQueue.length - 1;
  });
}

function updateImportFile(index, status, detail, percent = null) {
  const file = importQueue[index];
  if (!file) return;
  file.status = status;
  file.detail = detail;
  if (percent !== null) file.percent = Math.min(100, Math.max(0, percent));

  const row = importFilesElement.querySelector(`[data-import-file="${index}"]`);
  if (!row) return;
  row.dataset.state = status;
  row.querySelector('[data-import-detail]').textContent = detail;
  row.querySelector('[data-import-percent]').textContent =
    status === 'complete' ? '100%' : status === 'error' ? 'Failed' :
      status === 'uploading' && percent !== null ? `${file.percent}%` :
        status === 'converting' ? 'Converting' : status === 'processing' ? 'Preparing' : 'Queued';
  row.querySelector('[data-import-state]').textContent =
    status === 'complete' ? '✓' : status === 'error' ? '!' : '';

  const fill = row.querySelector('[data-import-fill]');
  fill.classList.toggle('is-indeterminate', ['processing', 'converting'].includes(status));
  fill.classList.toggle('is-converting', status === 'converting');
  const progressWidth = status === 'complete' ? 100 :
    status === 'uploading' && percent !== null ? file.percent :
      ['processing', 'converting'].includes(status) ? 34 : 0;
  const gsap = window.gsap;
  if (gsap && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    gsap.to(fill, { width: `${progressWidth}%`, duration: 0.35, ease: 'power2.out' });
  } else {
    fill.style.width = `${progressWidth}%`;
  }
  const completed = importQueue.filter(item => ['complete', 'error'].includes(item.status)).length;
  importCount.textContent = `${completed} / ${importQueue.length}`;
}

function hideImportProgress() {
  importProgress.setAttribute('aria-busy', 'false');
  const gsap = window.gsap;
  if (gsap && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    gsap.to(importProgress, {
      autoAlpha: 0,
      y: 14,
      duration: 0.22,
      onComplete: () => importProgress.classList.add('hidden')
    });
  } else {
    importProgress.classList.add('hidden');
  }
}

function showToast(message, duration = 2400) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), duration);
}

async function loadFiles(files) {
  await workspaceRestorePromise;
  const selectedInOrder = Array.from(files);
  const supportedFiles = selectedInOrder.filter(file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name) || /\.docx$/i.test(file.name) || /^image\/(?:png|jpeg|jpg|webp)$/i.test(file.type));
  if (!supportedFiles.length) return showToast('Choose PDF, DOCX, PNG, JPG, or WebP files');
  renderImportQueue(supportedFiles);
  importProgress.setAttribute('aria-busy', 'false');
  await new Promise(resolve => {
    startImport = resolve;
  });
  importProgress.setAttribute('aria-busy', 'true');
  startImportButton.disabled = true;
  startImportButton.textContent = 'Importing files…';
  importFilesElement.querySelectorAll('.import-order-button').forEach(button => { button.disabled = true; });
  try {
    for (const [fileIndex, queuedFile] of importQueue.entries()) {
      const file = queuedFile.file;
      try {
        updateImportFile(fileIndex, 'processing', 'Reading locally', null);
        if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
          const bytes = await file.arrayBuffer();
          const pdf = await PDFDocument.load(bytes.slice(0));
          const sourceId = ++state.fileCounter;
          state.documents.push({ id: sourceId, name: file.name, bytes: bytes.slice(0), pdf });
          for (let index = 0; index < pdf.getPageCount(); index++) state.pages.push({ id: crypto.randomUUID(), sourceId, sourceIndex: index, rotation: 0 });
        } else if (/\.docx$/i.test(file.name)) {
          const originalBytes = await file.arrayBuffer();
          const bytes = await docxFileToPdf(originalBytes, file.name, fileIndex);
          const pdf = await PDFDocument.load(bytes.slice(0));
          const sourceId = ++state.fileCounter;
          state.documents.push({ id: sourceId, name: file.name, bytes: bytes.slice(0), pdf, originalDocxBytes: originalBytes });
          for (let index = 0; index < pdf.getPageCount(); index++) state.pages.push({ id: crypto.randomUUID(), sourceId, sourceIndex: index, rotation: 0 });
        } else {
          const imageDataUrl = await imageFileToDataUrl(file);
          const imageBytes = await fetch(imageDataUrl).then(response => response.arrayBuffer());
          const output = await PDFDocument.create();
          const image = imageDataUrl.startsWith('data:image/png') ? await output.embedPng(imageBytes) : await output.embedJpg(imageBytes);
          const page = output.addPage([image.width, image.height]);
          page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
          const bytes = await output.save();
          const sourceId = ++state.fileCounter;
          const pdf = await PDFDocument.load(bytes.slice(0));
          state.documents.push({ id: sourceId, name: file.name, bytes: bytes.slice(0), pdf });
          state.pages.push({ id: crypto.randomUUID(), sourceId, sourceIndex: 0, rotation: 0 });
        }
        updateImportFile(fileIndex, 'complete', 'Ready', 100);
      } catch (error) {
        updateImportFile(fileIndex, 'error', 'Could not import', 100);
        const message = `Could not open ${file.name}: ${error instanceof Error ? error.message : 'unsupported or invalid file'}`;
        showToast(message, /\.docx$/i.test(file.name) ? 6000 : 2400);
        console.error(error);
      }
    }
  } finally {
    hideImportProgress();
    startImportButton.disabled = false;
    startImportButton.textContent = 'Start import';
    startImport = null;
  }
  if (!state.pages.length) return;
  hero.classList.add('hidden');
  workspace.classList.remove('hidden');
  renderPages();
}

async function docxFileToPdf(originalBytes, fileName, fileIndex) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/docx-to-pdf');
    request.responseType = 'arraybuffer';
    request.setRequestHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    updateImportFile(fileIndex, 'uploading', 'Uploading', 0);
    request.upload.addEventListener('progress', event => {
      if (!event.lengthComputable) {
        updateImportFile(fileIndex, 'uploading', 'Uploading', 0);
        return;
      }
      updateImportFile(fileIndex, 'uploading', 'Uploading', Math.round(event.loaded / event.total * 100));
    });
    request.upload.addEventListener('load', () => {
      updateImportFile(fileIndex, 'converting', 'Converting locally');
    });
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        resolve(request.response);
        return;
      }
      let message = request.status === 404
        ? 'DOCX conversion service is unavailable. Restart the PDF Studio server with npm run dev.'
        : `DOCX conversion failed (HTTP ${request.status}).`;
      try {
        const response = JSON.parse(new TextDecoder().decode(request.response));
        if (response.error) message = response.error;
      } catch (error) {
        console.error('Could not read the DOCX conversion error response.', error);
      }
      reject(new Error(message));
    });
    request.addEventListener('error', () => reject(new Error('Could not connect to the local DOCX conversion service.')));
    request.addEventListener('abort', () => reject(new Error('DOCX conversion was cancelled.')));
    request.send(originalBytes);
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

async function renderThumbnail(page) {
  const source = state.documents.find(document => document.id === page.sourceId);
  const loadingTask = pdfjsLib.getDocument({ data: source.bytes.slice(0) });
  const pdf = await loadingTask.promise;
  const pdfPage = await pdf.getPage(page.sourceIndex + 1);
  const viewport = pdfPage.getViewport({ scale: 0.34, rotation: page.rotation });
  const canvas = document.querySelector(`[data-thumbnail="${page.id}"]`);
  if (!canvas) return;
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
}

function renderPages() {
  pagesElement.innerHTML = state.pages.map((page, position) => {
    const source = state.documents.find(document => document.id === page.sourceId);
    const selected = state.selected.has(page.id) ? ' selected' : '';
    return `<article class="page-card${selected}" draggable="true" data-page-id="${page.id}" data-source-page="${page.sourceIndex + 1}">
      <button class="select-check" aria-label="${state.selected.has(page.id) ? 'Deselect' : 'Select'} page ${page.sourceIndex + 1}" aria-pressed="${state.selected.has(page.id)}">${state.selected.has(page.id) ? '✓' : ''}</button>
      <span class="page-order">${position + 1}</span>
      <canvas data-thumbnail="${page.id}"></canvas>
      <div class="page-meta"><strong>Page ${page.sourceIndex + 1}</strong><span>${source.name}</span></div>
    </article>`;
  }).join('');
  document.querySelector('#summary').textContent = `${state.pages.length} pages · ${state.documents.length} files`;
  state.pages.forEach(renderThumbnail);
  bindPageEvents();
  updatePageSelectionUI();
  scheduleWorkspaceSave();
}

function bindPageEvents() {
  pagesElement.querySelectorAll('.page-card').forEach(card => {
    card.addEventListener('click', event => {
      if (event.target.classList.contains('select-check')) toggleSelection(card.dataset.pageId);
      else if (event.ctrlKey || event.metaKey) toggleSelection(card.dataset.pageId);
    });
    card.addEventListener('dragstart', event => {
      event.dataTransfer.setData('text/plain', card.dataset.pageId);
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', event => event.preventDefault());
    card.addEventListener('drop', event => {
      event.preventDefault();
      const fromId = event.dataTransfer.getData('text/plain');
      const toId = card.dataset.pageId;
      const from = state.pages.findIndex(page => page.id === fromId);
      const to = state.pages.findIndex(page => page.id === toId);
      if (from >= 0 && to >= 0 && from !== to) {
        const [moved] = state.pages.splice(from, 1);
        state.pages.splice(to, 0, moved);
        renderPages();
      }
    });
  });
}

function toggleSelection(id) {
  state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  updatePageSelectionUI();
}

function updatePageSelectionUI() {
  pagesElement.querySelectorAll('.page-card').forEach(card => {
    const selected = state.selected.has(card.dataset.pageId);
    card.classList.toggle('selected', selected);
    const checkbox = card.querySelector('.select-check');
    if (checkbox) {
      checkbox.textContent = selected ? '✓' : '';
      checkbox.setAttribute('aria-pressed', String(selected));
      checkbox.setAttribute('aria-label', `${selected ? 'Deselect' : 'Select'} page ${card.dataset.sourcePage}`);
    }
  });
  const allSelected = state.pages.length > 0 && state.pages.every(page => state.selected.has(page.id));
  const selectAllButton = document.querySelector('#selectAllPages');
  selectAllButton.textContent = allSelected ? 'Clear selection' : 'Select all';
  selectAllButton.setAttribute('aria-pressed', String(allSelected));
  scheduleWorkspaceSave();
}

function selectedPages() {
  const pages = state.pages.filter(page => state.selected.has(page.id));
  return pages.length ? pages : [];
}

async function newPdfFromPages(pagesToCopy, crop, onPageCopied) {
  const firstPage = pagesToCopy[0];
  const preserveDocument = !crop && pagesToCopy.length > 0 && pagesToCopy.every((page, index) =>
    page.sourceId === firstPage.sourceId && page.sourceIndex === index && page.rotation === 0
  ) && state.documents.find(document => document.id === firstPage.sourceId)?.pdf.getPageCount() === pagesToCopy.length;
  const output = preserveDocument
    ? await PDFDocument.load(state.documents.find(document => document.id === firstPage.sourceId).bytes.slice(0))
    : await PDFDocument.create();
  const cache = new Map();
  for (const [index, page] of pagesToCopy.entries()) {
    let source = cache.get(page.sourceId);
    if (!source) {
      const sourceDocument = state.documents.find(item => item.id === page.sourceId);
      source = preserveDocument ? output : await PDFDocument.load(sourceDocument.bytes.slice(0));
      cache.set(page.sourceId, source);
    }
    let outputPage;
    if (preserveDocument) {
      outputPage = output.getPage(page.sourceIndex);
    } else {
      [outputPage] = await output.copyPages(source, [page.sourceIndex]);
      outputPage.setRotation(degrees((outputPage.getRotation().angle + page.rotation) % 360));
      output.addPage(outputPage);
    }
    onPageCopied?.(index + 1, pagesToCopy.length);
  }
  if (!preserveDocument && pagesToCopy.every(page => page.sourceId === firstPage.sourceId)) {
    const sourceDocument = state.documents.find(document => document.id === firstPage.sourceId);
    const sourcePdf = cache.get(firstPage.sourceId);
    if (sourcePdf.getTitle()) output.setTitle(sourcePdf.getTitle());
    if (sourcePdf.getAuthor()) output.setAuthor(sourcePdf.getAuthor());
    if (sourcePdf.getSubject()) output.setSubject(sourcePdf.getSubject());
    if (sourcePdf.getKeywords()) output.setKeywords(sourcePdf.getKeywords());
    if (sourcePdf.getCreator()) output.setCreator(sourcePdf.getCreator());
    if (sourcePdf.getProducer()) output.setProducer(sourcePdf.getProducer());
    if (sourcePdf.getCreationDate()) output.setCreationDate(sourcePdf.getCreationDate());
    if (sourcePdf.getModificationDate()) output.setModificationDate(sourcePdf.getModificationDate());
  }
  if (crop) {
    output.getPages().forEach(page => {
      const box = page.getCropBox();
      const width = box.width;
      const height = box.height;
      const left = width * crop.left / 100;
      const right = width * crop.right / 100;
      const top = height * crop.top / 100;
      const bottom = height * crop.bottom / 100;
      page.setCropBox(box.x + left, box.y + bottom, width - left - right, height - top - bottom);
    });
  }
  return output;
}

async function addSearchableTextLayers(outputDocument) {
  const sourceBytes = await outputDocument.save({ useObjectStreams: true });
  const pdf = await pdfjsLib.getDocument({ data: sourceBytes }).promise;
  let worker = null;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const pdfPage = await pdf.getPage(pageNumber);
      const textContent = await pdfPage.getTextContent();
      if (textContent.items.some(item => item.str?.trim())) continue;
      if (!worker) worker = await createWorker('eng', 1);
      downloadProgressDetail.textContent = `Adding searchable text · page ${pageNumber} of ${pdf.numPages}`;
      await addSearchableOcrLayer(pdfPage, outputDocument.getPage(pageNumber - 1), outputDocument, worker);
    }
  } finally {
    if (worker) await worker.terminate();
    await pdf.destroy();
  }
}

async function addSearchableOcrLayer(pdfJsPage, outputPage, outputDocument, worker) {
  const viewport = pdfJsPage.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Could not create a canvas for OCR.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await pdfJsPage.render({ canvasContext: context, viewport }).promise;
  const { data } = await worker.recognize(canvas);
  const font = await outputDocument.embedFont(StandardFonts.Helvetica);
  drawOcrWords(data.words, viewport, outputPage, font);
}

function drawOcrWords(words, viewport, outputPage, font) {
  for (const word of words || []) {
    const text = word.text?.trim();
    const bounds = word.bbox;
    if (!text || !bounds || bounds.x1 <= bounds.x0 || bounds.y1 <= bounds.y0) continue;
    const [x, y] = viewport.convertToPdfPoint(bounds.x0, bounds.y1);
    const size = (bounds.y1 - bounds.y0) / viewport.scale;
    try {
      outputPage.drawText(text, { x, y, size, font, opacity: 0 });
    } catch (error) {
      throw new Error(`OCR text could not be embedded in the PDF: ${text}`, { cause: error });
    }
  }
}

function showDownloadProgress(name) {
  clearTimeout(downloadHideTimer);
  downloadProgressTitle.textContent = 'Preparing download';
  downloadProgressDetail.textContent = `${name} is being prepared on this device`;
  downloadProgressValue.textContent = 'Preparing';
  downloadProgressTrack.removeAttribute('aria-valuenow');
  downloadProgressTrack.setAttribute('aria-valuetext', 'Preparing download');
  downloadProgressFill.classList.add('is-indeterminate');
  downloadProgressFill.style.width = '';
  downloadProgress.classList.remove('hidden');
}

function updateDownloadPageProgress(name, completedPages, totalPages) {
  const percent = Math.round(completedPages / totalPages * 100);
  downloadProgressDetail.textContent = `Preparing ${name} · page ${completedPages} of ${totalPages}`;
  downloadProgressValue.textContent = `${percent}%`;
  downloadProgressTrack.setAttribute('aria-valuenow', String(percent));
  downloadProgressTrack.setAttribute('aria-valuetext', `${completedPages} of ${totalPages} pages prepared`);
  downloadProgressFill.classList.remove('is-indeterminate');
  downloadProgressFill.style.width = `${percent}%`;
}

function finalizeDownloadProgress(name) {
  downloadProgressDetail.textContent = `${name} is being finalized on this device`;
  downloadProgressValue.textContent = 'Finalizing';
  downloadProgressTrack.removeAttribute('aria-valuenow');
  downloadProgressTrack.setAttribute('aria-valuetext', 'Finalizing download');
  downloadProgressFill.classList.add('is-indeterminate');
  downloadProgressFill.style.width = '';
}

function completeDownloadProgress(name) {
  downloadProgressTitle.textContent = 'Download started';
  downloadProgressDetail.textContent = `${name} was handed to your browser`;
  downloadProgressValue.textContent = 'Ready';
  downloadProgressTrack.setAttribute('aria-valuenow', '100');
  downloadProgressTrack.setAttribute('aria-valuetext', 'Download started');
  downloadProgressFill.classList.remove('is-indeterminate');
  downloadProgressFill.style.width = '100%';
  downloadHideTimer = setTimeout(() => downloadProgress.classList.add('hidden'), 2200);
}

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadPdf(output, name, progressStarted = false) {
  if (progressStarted) finalizeDownloadProgress(name);
  else showDownloadProgress(name);
  try {
    await addSearchableTextLayers(output);
    const bytes = await output.save({ useObjectStreams: true, addDefaultPage: false });
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), name);
    completeDownloadProgress(name);
    return bytes;
  } catch (error) {
    clearTimeout(downloadHideTimer);
    downloadProgress.classList.add('hidden');
    const message = error instanceof Error ? error.message : 'Unknown error';
    showToast(`Could not prepare ${name}: ${message}`, 6000);
    console.error(error);
    throw error;
  }
}

function downloadBlob(blob, name) {
  showDownloadProgress(name);
  triggerDownload(blob, name);
  completeDownloadProgress(name);
}

function selectedSource() {
  const chosen = selectedPages()[0];
  return chosen ? state.documents.find(document => document.id === chosen.sourceId) : null;
}

async function imageFileToDataUrl(file) {
  if (file.type === 'image/jpeg' || file.type === 'image/png') return await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(file); });
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
  canvas.getContext('2d').drawImage(image, 0, 0);
  return canvas.toDataURL('image/jpeg', .92);
}

async function pdfText(source) {
  const pdf = await pdfjsLib.getDocument({ data: source.bytes.slice(0) }).promise;
  const parts = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    parts.push(`--- Page ${pageNumber} ---\n${content.items.map(item => item.str).join(' ')}`);
  }
  return parts.join('\n\n');
}

async function act(action) {
  const chosen = selectedPages();
  if (!chosen.length && !['blank'].includes(action)) return showToast('Select one or more pages first');

  if (action === 'rotate-left' || action === 'rotate-right') {
    chosen.forEach(page => page.rotation = (page.rotation + (action === 'rotate-right' ? 90 : 270)) % 360);
    renderPages();
  } else if (action === 'delete') {
    const ids = new Set(chosen.map(page => page.id));
    state.pages = state.pages.filter(page => !ids.has(page.id));
    state.selected.clear(); renderPages(); showToast('Pages deleted');
  } else if (action === 'duplicate') {
    const copies = chosen.map(page => ({ ...page, id: crypto.randomUUID() }));
    state.pages.splice(state.pages.findIndex(page => page.id === chosen[chosen.length - 1].id) + 1, 0, ...copies);
    renderPages(); showToast('Pages duplicated');
  } else if (action === 'blank') {
    const output = await PDFDocument.create();
    output.addPage([595.28, 841.89]);
    const blob = await output.save();
    const newPage = state.pages.find(page => page.id === [...state.selected][0]);
    const blankId = crypto.randomUUID();
    const sourceId = ++state.fileCounter;
    state.documents.push({ id: sourceId, name: 'blank.pdf', bytes: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength), pdf: output });
    const position = newPage ? state.pages.indexOf(newPage) + 1 : state.pages.length;
    state.pages.splice(position, 0, { id: blankId, sourceId, sourceIndex: 0, rotation: 0 });
    renderPages(); showToast('Blank page inserted');
  } else if (action === 'merge') {
    const output = await newPdfFromPages(state.pages.filter(page => state.selected.has(page.id)));
    await downloadPdf(output, 'pdf-studio-merged.pdf'); showToast('Merged PDF downloaded');
  } else if (action === 'extract') {
    const output = await newPdfFromPages(chosen);
    await downloadPdf(output, 'pdf-studio-extracted.pdf'); showToast('Extracted PDF downloaded');
  } else if (action === 'split') {
    for (let index = 0; index < chosen.length; index++) {
      const output = await newPdfFromPages([chosen[index]]);
      await downloadPdf(output, `page-${index + 1}.pdf`);
    }
    showToast(chosen.length === 1 ? 'Page downloaded' : `${chosen.length} pages downloaded separately`);
  }
}

document.querySelector('#chooseFiles').addEventListener('click', () => fileInput.click());
document.querySelector('#addFiles')?.addEventListener('click', () => fileInput.click());
startImportButton.addEventListener('click', () => startImport?.());
importFilesElement.addEventListener('click', event => {
  const button = event.target.closest('[data-move-import]');
  if (!button || importProgress.getAttribute('aria-busy') === 'true') return;
  moveImportFile(Number(button.closest('[data-import-file]').dataset.importFile), Number(button.dataset.moveImport));
});
document.querySelector('#selectAllPages').addEventListener('click', () => {
  const allSelected = state.pages.length > 0 && state.pages.every(page => state.selected.has(page.id));
  state.selected = allSelected ? new Set() : new Set(state.pages.map(page => page.id));
  updatePageSelectionUI();
  showToast(allSelected ? 'Selection cleared' : 'All pages selected');
});
document.querySelector('#downloadPdf').addEventListener('click', async () => {
  const pagesToDownload = selectedPages().length ? selectedPages() : state.pages;
  if (!pagesToDownload.length) return showToast('Add a PDF or images first');
  const name = 'pdf-studio-download.pdf';
  showDownloadProgress(name);
  try {
    const output = await newPdfFromPages(pagesToDownload, undefined, (completed, total) => {
      updateDownloadPageProgress(name, completed, total);
    });
    await downloadPdf(output, name, true);
    showToast('PDF downloaded');
  } catch (error) {
    if (!downloadProgress.classList.contains('hidden')) {
      clearTimeout(downloadHideTimer);
      downloadProgress.classList.add('hidden');
      const message = error instanceof Error ? error.message : 'Unknown error';
      showToast(`Could not prepare ${name}: ${message}`, 6000);
      console.error(error);
    }
  }
});
document.querySelector('#clearFiles').addEventListener('click', () => {
  state.documents = []; state.pages = []; state.selected.clear(); state.fileCounter = 0;
  pageAnnotations.clear();
  persistedSourceIds.clear();
  clearPersistedWorkspace();
  workspace.classList.add('hidden'); hero.classList.remove('hidden');
});
fileInput.addEventListener('change', () => { queueFiles(fileInput.files); fileInput.value = ''; });
document.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => act(button.dataset.action)));

const imagePdfInput = document.querySelector('#imagePdfInput');
imagePdfInput.addEventListener('change', async () => {
  const files = [...imagePdfInput.files];
  if (!files.length) return;
  const output = await PDFDocument.create();
  for (const file of files) {
    const dataUrl = await imageFileToDataUrl(file);
    const bytes = await fetch(dataUrl).then(response => response.arrayBuffer());
    const image = dataUrl.startsWith('data:image/png') ? await output.embedPng(bytes) : await output.embedJpg(bytes);
    const page = output.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
  }
  await downloadPdf(output, 'images-to-pdf.pdf'); imagePdfInput.value = ''; showToast('Images converted to PDF');
});

document.querySelector('#pdfToText').addEventListener('click', async () => {
  const source = selectedSource(); if (!source) return showToast('Select a page first');
  const text = await pdfText(source);
  downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), source.name.replace(/\.pdf$/i, '') + '-text.txt');
  showToast('PDF text downloaded');
});

document.querySelector('#pdfToImages').addEventListener('click', async () => {
  const source = selectedSource(); if (!source) return showToast('Select a page first');
  const pdf = await pdfjsLib.getDocument({ data: source.bytes.slice(0) }).promise;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas'); canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    downloadBlob(await new Promise(resolve => canvas.toBlob(resolve, 'image/png')), `${source.name.replace(/\.pdf$/i, '')}-page-${pageNumber}.png`);
  }
  showToast(`${pdf.numPages} pages converted to images`);
});

async function sourcePdfFromSelection() {
  const source = selectedSource();
  if (!source) return null;
  return await PDFDocument.load(source.bytes.slice(0));
}

function formatFileSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const compressDialog = document.querySelector('#compressDialog');

document.querySelector('#compressPdf').addEventListener('click', () => {
  const source = selectedSource(); if (!source) return showToast('Select a page first');
  const originalMb = source.bytes.byteLength / (1024 * 1024);
  const recommendedMb = Math.max(.1, originalMb * .65);
  document.querySelector('#compressOriginalSize').textContent = formatFileSize(source.bytes.byteLength);
  document.querySelector('#compressRecommendedSize').textContent = formatFileSize(Math.round(recommendedMb * 1024 * 1024));
  document.querySelector('#compressTargetSize').value = recommendedMb.toFixed(originalMb < 10 ? 1 : 0);
  document.querySelector('#compressionResult').hidden = true;
  compressDialog.showModal();
});
document.querySelector('#cancelCompress').addEventListener('click', () => compressDialog.close());
document.querySelector('#applyCompress').addEventListener('click', async () => {
  const source = selectedSource(); if (!source) return;
  const targetMb = Number(document.querySelector('#compressTargetSize').value);
  if (!Number.isFinite(targetMb) || targetMb <= 0) return showToast('Enter a valid target size');
  showToast('Compressing PDF locally…');
  const selectedPdf = await sourcePdfFromSelection();
  const targetBytes = Math.max(100_000, targetMb * 1024 * 1024);
  const actualBytes = (await downloadPdf(selectedPdf, source.name.replace(/\.pdf$/i, '') + '-compressed.pdf')).byteLength;
  const originalBytes = source.bytes.byteLength;
  document.querySelector('#compressResultSize').textContent = formatFileSize(actualBytes);
  const savedPercent = Math.max(0, Math.round((1 - actualBytes / originalBytes) * 100));
  document.querySelector('#compressSaving').textContent = actualBytes > targetBytes
    ? `Target not reached without flattening or losing PDF features${savedPercent ? ` · ${savedPercent}% smaller` : ''}`
    : savedPercent ? `${savedPercent}% smaller` : 'File is already optimized';
  document.querySelector('#compressionResult').hidden = false;
  showToast(`PDF optimized: ${formatFileSize(originalBytes)} → ${formatFileSize(actualBytes)}`);
});

const detailsDialog = document.querySelector('#detailsDialog');
document.querySelector('#editDetails').addEventListener('click', () => {
  const source = selectedSource(); if (!source) return showToast('Select a page first');
  document.querySelector('#detailTitle').value = source.pdf.getTitle() || ''; document.querySelector('#detailAuthor').value = source.pdf.getAuthor() || '';
  document.querySelector('#detailSubject').value = source.pdf.getSubject() || ''; document.querySelector('#detailKeywords').value = source.pdf.getKeywords() || '';
  detailsDialog.showModal();
});
document.querySelector('#cancelDetails').addEventListener('click', () => detailsDialog.close());
document.querySelector('#applyDetails').addEventListener('click', async () => {
  const source = selectedSource(); if (!source) return;
  const output = await PDFDocument.load(source.bytes.slice(0));
  output.setTitle(document.querySelector('#detailTitle').value); output.setAuthor(document.querySelector('#detailAuthor').value);
  output.setSubject(document.querySelector('#detailSubject').value); output.setKeywords(document.querySelector('#detailKeywords').value.split(',').map(value => value.trim()).filter(Boolean));
  await downloadPdf(output, source.name.replace(/\.pdf$/i, '') + '-details.pdf'); detailsDialog.close(); showToast('PDF details updated');
});
document.querySelector('#removeDetails').addEventListener('click', async () => {
  const source = selectedSource(); if (!source) return showToast('Select a page first');
  const output = await PDFDocument.load(source.bytes.slice(0));
  output.setTitle(''); output.setAuthor(''); output.setSubject(''); output.setKeywords([]); output.setProducer(''); output.setCreator('');
  await downloadPdf(output, source.name.replace(/\.pdf$/i, '') + '-clean.pdf'); showToast('PDF details removed');
});

const compareDialog = document.querySelector('#compareDialog');
document.querySelector('#comparePdf').addEventListener('click', () => document.querySelector('#comparePdfInput').click());
document.querySelector('#comparePdfInput').addEventListener('change', async () => {
  const file = document.querySelector('#comparePdfInput').files[0]; const source = selectedSource();
  if (!file || !source) return showToast('Choose a PDF and select a page first');
  const second = await file.arrayBuffer(); const firstText = await pdfText(source);
  const secondSource = { bytes: new Uint8Array(second), name: file.name };
  const secondText = await pdfText(secondSource);
  const firstWords = firstText.split(/\s+/).filter(Boolean); const secondWords = secondText.split(/\s+/).filter(Boolean);
  const matching = secondWords.filter(word => firstWords.includes(word)).length;
  const similarity = secondWords.length ? Math.round(matching / Math.max(firstWords.length, secondWords.length) * 100) : 0;
  document.querySelector('#compareSummary').textContent = `Text similarity: ${similarity}% · ${source.name} and ${file.name}`;
  document.querySelector('#compareOriginal').value = firstText; document.querySelector('#compareChanged').value = secondText;
  compareDialog.showModal(); document.querySelector('#comparePdfInput').value = '';
});
document.querySelector('#closeCompare').addEventListener('click', () => compareDialog.close());

for (const target of [hero, document.body]) {
  target.addEventListener('dragover', event => { event.preventDefault(); hero.classList.add('dragover'); });
  target.addEventListener('dragleave', () => hero.classList.remove('dragover'));
}
document.body.addEventListener('drop', event => { event.preventDefault(); hero.classList.remove('dragover'); queueFiles(event.dataTransfer.files); });

const cropDialog = document.querySelector('#cropDialog');
document.querySelector('[data-action="crop"]').addEventListener('click', () => {
  if (!selectedPages().length) return showToast('Select pages to crop');
  cropDialog.showModal();
});
document.querySelector('#applyCrop').addEventListener('click', async event => {
  event.preventDefault();
  const crop = {
    top: Number(document.querySelector('#cropTop').value), right: Number(document.querySelector('#cropRight').value),
    bottom: Number(document.querySelector('#cropBottom').value), left: Number(document.querySelector('#cropLeft').value)
  };
  if (Object.values(crop).some(value => !Number.isFinite(value) || value < 0 || value > 45)) return showToast('Crop values must be between 0 and 45%');
  const output = await newPdfFromPages(selectedPages(), crop);
  cropDialog.close(); await downloadPdf(output, 'pdf-studio-cropped.pdf'); showToast('Cropped PDF downloaded');
});

const editorDialog = document.querySelector('#editorDialog');
const editorCanvas = document.querySelector('#editorCanvas');
const editorTextLayer = document.querySelector('#editorTextLayer');
const editorOverlay = document.querySelector('#editorOverlay');
let editorPage = null;
let editorViewport = null;
let editorRenderScale = 1;
let editorTextLayerInstance = null;
let editorTool = null;
let editorAnnotations = [];
let drawingStart = null;
let drawingPoints = [];
let editorTextRects = [];
let editorTextBlocks = [];
let hoveredTextBlock = null;
let hoveredTextAnnotation = null;
let textEditorAnnotation = null;
let activeTextMask = null;
let activeTextBounds = null;
let editingTextId = null;
let inlineTextValue = '';
let selectedTextBlock = null;
let textBlockPointer = null;
let ocrWords = [];
let selectedAnnotation = null;
let annotationAction = null;
let annotationHistory = [];
let annotationRedo = [];
let inlineHistoryPushed = false;
let activeSnapLines = [];
let activeSpacingGuides = [];
const pageAnnotations = new Map();
let editorPageIndex = 0;
let editingStamp = null;
function workspaceSnapshot() {
  const annotations = new Map(pageAnnotations);
  if (editorPage) annotations.set(editorPage.id, editorAnnotations);
  return {
    fileCounter: state.fileCounter,
    pages: state.pages,
    selected: [...state.selected],
    annotations: [...annotations.entries()],
    annotationHistory,
    annotationRedo,
    activePageId: editorPage?.id || null,
    savedAt: Date.now()
  };
}

function scheduleWorkspaceSave() {
  if (restoringWorkspace) return;
  workspaceDirty = true;
  workspaceRevision++;
  clearTimeout(workspaceSaveTimer);
  workspaceSaveTimer = setTimeout(persistWorkspace, 280);
}

function persistWorkspace() {
  const revision = workspaceRevision;
  const snapshot = workspaceSnapshot();
  workspaceSaveTask = workspaceSaveTask.then(async () => {
    const changedSources = changedDocumentSources(state.documents, persistedDocumentSources);
    await saveDocumentSources(changedSources);
    changedSources.forEach(document => persistedDocumentSources.set(document.id, {
      bytes: document.bytes,
      originalDocxBytes: document.originalDocxBytes
    }));
    await saveWorkspaceSnapshot(snapshot);
    if (revision === workspaceRevision) workspaceDirty = false;
  }).catch(error => {
    workspaceDirty = true;
    console.error('Could not autosave the local PDF Studio workspace.', error);
    showToast('Could not autosave this workspace. Check browser storage availability.', 6000);
  });
  return workspaceSaveTask;
}

function clearPersistedWorkspace() {
  clearTimeout(workspaceSaveTimer);
  workspaceRevision++;
  workspaceDirty = false;
  workspaceSaveTask = workspaceSaveTask.then(async () => {
    await clearWorkspaceSnapshot();
    persistedDocumentSources.clear();
  }).catch(error => {
    workspaceDirty = true;
    console.error('Could not clear the local PDF Studio workspace.', error);
    showToast('Could not clear saved workspace data from this browser.', 6000);
  });
}

async function restoreWorkspace() {
  restoringWorkspace = true;
  try {
    const snapshot = await loadWorkspaceSnapshot();
    if (!snapshot?.documents?.length || !snapshot.pages?.length) return;
    const documents = await Promise.all(snapshot.documents.map(async source => {
      const bytes = source.bytes instanceof Uint8Array ? source.bytes : new Uint8Array(source.bytes);
      const originalDocxBytes = source.originalDocxBytes
        ? source.originalDocxBytes instanceof Uint8Array ? source.originalDocxBytes : new Uint8Array(source.originalDocxBytes)
        : undefined;
      return {
        ...source,
        bytes,
        originalDocxBytes,
        pdf: await PDFDocument.load(bytes.slice())
      };
    }));
    state.documents = documents;
    state.pages = snapshot.pages;
    state.selected = new Set((snapshot.selected || []).filter(id => state.pages.some(page => page.id === id)));
    state.fileCounter = snapshot.fileCounter || Math.max(0, ...documents.map(document => Number(document.id) || 0));
    pageAnnotations.clear();
    (snapshot.annotations || []).forEach(([pageId, annotations]) => pageAnnotations.set(pageId, annotations));
    annotationHistory = snapshot.annotationHistory || [];
    annotationRedo = snapshot.annotationRedo || [];
    persistedDocumentSources = new Map(documents.map(document => [document.id, {
      bytes: document.bytes,
      originalDocxBytes: document.originalDocxBytes
    }]));
    hero.classList.add('hidden');
    workspace.classList.remove('hidden');
    renderPages();
    workspaceDirty = false;
  } catch (error) {
    console.error('Could not restore the local PDF Studio workspace.', error);
    showToast('Could not restore the saved workspace from browser storage.', 6000);
  } finally {
    restoringWorkspace = false;
  }
}

window.addEventListener('beforeunload', event => {
  if (!workspaceDirty) return;
  event.preventDefault();
  event.returnValue = '';
});
window.setInterval(() => {
  if (!workspaceDirty) return;
  clearTimeout(workspaceSaveTimer);
  persistWorkspace();
}, 30_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || !workspaceDirty) return;
  clearTimeout(workspaceSaveTimer);
  persistWorkspace();
});

const editorView = { zoom: 1, panX: 0, panY: 0 };
let spacePanActive = false;
let panGesture = null;
const editorCanvasWrap = document.querySelector('#editorCanvasWrap');
const editorStage = document.querySelector('.editor-stage');

function pointOnEditor(event) {
  const rect = editorOverlay.getBoundingClientRect();
  return screenToPageCoords(
    event.clientX,
    event.clientY,
    { left: rect.left - editorView.panX, top: rect.top - editorView.panY },
    { x: editorView.panX, y: editorView.panY },
    editorView.zoom
  );
}

function pointInRotatedRect(point, bounds, rotation = 0, padding = 0) {
  return isPointInLayer(point.x, point.y, { ...bounds, rotation }, padding);
}

function applyEditorView() {
  editorCanvasWrap.style.transformOrigin = '0 0';
  editorCanvasWrap.style.transform = `translate(${editorView.panX}px, ${editorView.panY}px) scale(${editorView.zoom})`;
}

function zoomEditorAt(clientX, clientY, zoom) {
  const rect = editorCanvasWrap.getBoundingClientRect();
  const baseLeft = rect.left - editorView.panX;
  const baseTop = rect.top - editorView.panY;
  const pageX = (clientX - rect.left) / editorView.zoom;
  const pageY = (clientY - rect.top) / editorView.zoom;
  editorView.zoom = Math.max(.5, Math.min(4, zoom));
  editorView.panX = clientX - baseLeft - pageX * editorView.zoom;
  editorView.panY = clientY - baseTop - pageY * editorView.zoom;
  applyEditorView();
}

function isInteractiveTarget(target) {
  return target instanceof Element && Boolean(target.closest('input, textarea, select, button, [contenteditable="true"]'));
}

document.addEventListener('keydown', event => {
  if (!editorDialog.open || event.code !== 'Space' || isInteractiveTarget(event.target) || spacePanActive) return;
  spacePanActive = true;
  editorStage.classList.add('is-panning');
  event.preventDefault();
}, true);
document.addEventListener('keyup', event => {
  if (event.code !== 'Space') return;
  spacePanActive = false;
  panGesture = null;
  editorStage.classList.remove('is-panning');
}, true);
window.addEventListener('blur', () => {
  spacePanActive = false;
  panGesture = null;
  editorStage.classList.remove('is-panning');
});
editorStage.addEventListener('pointerdown', event => {
  if (!spacePanActive || event.button !== 0) return;
  panGesture = { x: event.clientX, y: event.clientY };
  editorStage.setPointerCapture(event.pointerId);
  event.preventDefault();
  event.stopPropagation();
}, true);
editorStage.addEventListener('pointermove', event => {
  if (!panGesture) return;
  editorView.panX += event.clientX - panGesture.x;
  editorView.panY += event.clientY - panGesture.y;
  panGesture = { x: event.clientX, y: event.clientY };
  applyEditorView();
});
editorStage.addEventListener('pointerup', () => { panGesture = null; });
editorStage.addEventListener('pointercancel', () => { panGesture = null; });
editorStage.addEventListener('wheel', event => {
  if (!event.ctrlKey || !editorDialog.open) return;
  event.preventDefault();
  zoomEditorAt(event.clientX, event.clientY, editorView.zoom * Math.exp(-event.deltaY * .002));
}, { passive: false });

async function openEditor() {
  const chosen = selectedPages();
  if (chosen.length !== 1) return showToast('Select exactly one page to edit');
  setEditorTextLayerEnabled(true);
  editorTool = null;
  selectedAnnotation = null;
  document.querySelector('#selectTool').classList.add('active');
  editorPage = chosen[0];
  editorPageIndex = state.pages.findIndex(page => page.id === editorPage.id);
  editorAnnotations = pageAnnotations.get(editorPage.id) || [];
  editorView.zoom = 1;
  editorView.panX = 0;
  editorView.panY = 0;
  editorDialog.showModal();
  await renderEditorPage();
}

async function renderEditorPage() {
  if (!textEditor.hidden) finishInlineText();
  pageAnnotations.set(editorPage.id, editorAnnotations);
  activeTextMask = null;
  activeTextBounds = null;
  editingTextId = null;
  inlineTextValue = '';
  selectedTextBlock = null;
  hoveredTextBlock = null;
  hoveredTextAnnotation = null;
  textBlockPointer = null;
  textEditorAnnotation = null;
  editorTextLayerInstance?.cancel();
  editorTextLayerInstance = null;
  editorTextLayer.replaceChildren();
  editorTextRects = [];
  editorTextBlocks = [];
  const source = state.documents.find(document => document.id === editorPage.sourceId);
  const pdf = await pdfjsLib.getDocument({ data: source.bytes.slice(0) }).promise;
  const page = await pdf.getPage(editorPage.sourceIndex + 1);
  const editorStage = document.querySelector('.editor-stage');
  editorStage.scrollTop = 0;
  editorStage.scrollLeft = 0;
  editorDialog.scrollTop = 0;
  const stageStyle = getComputedStyle(editorStage);
  const horizontalPadding = parseFloat(stageStyle.paddingLeft) + parseFloat(stageStyle.paddingRight);
  const availableWidth = Math.max(280, editorStage.clientWidth - horizontalPadding);
  const pageWidth = page.getViewport({ scale: 1 }).width;
  const pageScale = Math.max(.4, Math.min(1.25, availableWidth / pageWidth));
  const viewport = page.getViewport({ scale: pageScale });
  editorViewport = viewport;
  editorRenderScale = Math.min(
    Math.max(window.devicePixelRatio || 1, 2),
    4096 / Math.max(viewport.width, viewport.height)
  );
  editorCanvas.width = Math.ceil(viewport.width * editorRenderScale);
  editorCanvas.height = Math.ceil(viewport.height * editorRenderScale);
  editorOverlay.width = Math.ceil(viewport.width * editorRenderScale);
  editorOverlay.height = Math.ceil(viewport.height * editorRenderScale);
  editorCanvas.style.width = editorOverlay.style.width = `${viewport.width}px`;
  editorCanvas.style.height = editorOverlay.style.height = `${viewport.height}px`;
  editorOverlay.getContext('2d').setTransform(editorRenderScale, 0, 0, editorRenderScale, 0, 0);
  applyEditorView();
  await page.render({
    canvasContext: editorCanvas.getContext('2d'),
    viewport,
    transform: [editorRenderScale, 0, 0, editorRenderScale, 0, 0]
  }).promise;
  document.querySelector('#editorPageLabel').textContent = `${editorPageIndex + 1} / ${state.pages.length}`;
  const textContent = await page.getTextContent();
  ocrWords = [];
  await renderPdfTextLayer(textContent, viewport);
  editorTextRects = textContent.items.filter(item => item.str?.trim()).map(item => {
    const point = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const transformScale = Math.hypot(item.transform[0], item.transform[1]) || viewport.scale;
    const width = Math.max(item.width || 0, (item.str || '').length * transformScale * .55) * viewport.scale;
    const height = Math.max(8, Math.abs(item.height || item.transform[3] || transformScale) * viewport.scale);
    const [viewportA, viewportB, viewportC, viewportD] = viewport.transform;
    const baselineVectorX = viewportA * item.transform[0] + viewportC * item.transform[1];
    const baselineVectorY = viewportB * item.transform[0] + viewportD * item.transform[1];
    const rotation = Math.atan2(baselineVectorY, baselineVectorX) * 180 / Math.PI;
    const angle = rotation * Math.PI / 180;
    const directionX = Math.cos(angle), directionY = Math.sin(angle);
    const normalX = -directionY, normalY = directionX;
    const x = point[0] + directionX * width / 2 - normalX * height / 2 - width / 2;
    const y = point[1] + directionY * width / 2 - normalY * height / 2 - height / 2;
    const fontStyle = textContent.styles?.[item.fontName] || {};
    const fontObject = page.commonObjs?.has(item.fontName) ? page.commonObjs.get(item.fontName) : {};
    const fontFamily = fontStyle.fontFamily || '';
    const fontDescription = `${item.fontName || ''} ${fontObject.name || ''} ${fontObject.loadedName || ''} ${fontObject.fallbackName || ''} ${fontFamily}`;
    const font = /mono|courier/i.test(fontDescription)
      ? 'Courier'
      : /times|georgia|(?:^|[\s,])serif(?:$|[\s,])/i.test(fontDescription)
        ? 'Times Roman'
        : 'Helvetica';
    const bold = fontObject.bold || fontObject.black || fontStyle.fontWeight === 'bold' ||
      Number(fontStyle.fontWeight) >= 600 || /\b(?:bold|black|demi|semibold)\b/i.test(fontDescription);
    const italic = fontObject.italic || /italic|oblique/i.test(fontStyle.fontStyle || '') ||
      /\b(?:italic|oblique|slanted)\b/i.test(fontDescription);
    return {
      x, y, baselineX: point[0], baselineY: point[1], width, height: height * 1.15,
      rotation, fontSize: Math.max(6, transformScale * viewport.scale), font, bold, italic, text: item.str
    };
  });
  editorTextBlocks = buildEditorTextBlocks(editorTextRects);
  if (!editorTextRects.length) detectScannedTextAutomatically(editorPage.id, editorCanvas, editorRenderScale);
  redrawOverlay();
}

function buildEditorTextBlocks(rects) {
  const horizontal = rects.filter(rect => Math.abs(rect.rotation || 0) < .5);
  const rotated = rects.filter(rect => Math.abs(rect.rotation || 0) >= .5);
  return [...buildHorizontalEditorTextBlocks(horizontal), ...buildRotatedEditorTextBlocks(rotated)];
}

function buildHorizontalEditorTextBlocks(rects) {
  const lines = [];
  [...rects].sort((a, b) => a.baselineY - b.baselineY || a.x - b.x).forEach(rect => {
    const fontSize = rect.fontSize || rect.height;
    const line = [...lines].reverse().find(candidate =>
      Math.abs(candidate.baselineY - rect.baselineY) <= Math.max(1.5, Math.min(candidate.height, rect.height) * .25) &&
      rect.x - candidate.right <= Math.max(24, fontSize * 2.5) &&
      rect.x >= candidate.x - fontSize
    );
    if (!line) {
      lines.push({
        x: rect.x, y: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height,
        baselineY: rect.baselineY, height: rect.height, fontSize, font: rect.font,
        bold: rect.bold, italic: rect.italic, items: [rect]
      });
      return;
    }
    line.items.push(rect);
    line.x = Math.min(line.x, rect.x);
    line.y = Math.min(line.y, rect.y);
    line.right = Math.max(line.right, rect.x + rect.width);
    line.bottom = Math.max(line.bottom, rect.y + rect.height);
    line.height = Math.max(line.height, rect.height);
    line.fontSize = Math.max(line.fontSize, fontSize);
    line.bold = line.bold && rect.bold;
    line.italic = line.italic && rect.italic;
  });

  const orderedLines = lines.map(line => {
    const items = line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let right = items[0]?.x || 0;
    items.forEach(item => {
      const gap = item.x - right;
      if (text && gap > Math.max(1, (item.fontSize || line.fontSize) * .18) && !/\s$/.test(text) && !/^\s/.test(item.text)) text += ' ';
      text += item.text;
      right = Math.max(right, item.x + item.width);
    });
    return { ...line, width: line.right - line.x, text };
  }).sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);

  const lineSteps = [];
  orderedLines.forEach((line, index) => {
    const previous = [...orderedLines.slice(0, index)].reverse().find(candidate =>
      areTextLinesCompatible(line, candidate)
    );
    if (previous) lineSteps.push(line.baselineY - previous.baselineY);
  });
  lineSteps.sort((a, b) => a - b);
  const typicalLineStep = lineSteps.length ? lineSteps[Math.floor(lineSteps.length / 2)] : 0;

  const blocks = [];
  orderedLines.forEach(line => {
    const block = [...blocks].reverse().find(candidate =>
      line.baselineY > candidate.lastBaselineY &&
      line.baselineY - candidate.lastBaselineY <= Math.max(8, Math.min(line.fontSize * 1.65, typicalLineStep * 1.35)) &&
      areTextLinesCompatible(line, candidate)
    );
    if (!block) {
      blocks.push({
        x: line.x, y: line.y, width: line.width, height: line.bottom - line.y,
        baselineY: line.baselineY, lastBaselineY: line.baselineY, fontSize: line.fontSize,
        lineSteps: [], lineBounds: [{ x: line.x, width: line.width }],
        lineHeight: line.fontSize * 1.2, font: line.font,
        bold: line.bold, italic: line.italic, text: line.text
      });
      return;
    }
    block.lineSteps.push(line.baselineY - block.lastBaselineY);
    block.lineBounds.push({ x: line.x, width: line.width });
    const right = Math.max(block.x + block.width, line.x + line.width);
    block.x = Math.min(block.x, line.x);
    block.width = right - block.x;
    block.height = line.bottom - block.y;
    block.lastBaselineY = line.baselineY;
    block.fontSize = Math.max(block.fontSize, line.fontSize);
    block.bold = block.bold && line.bold;
    block.italic = block.italic && line.italic;
    block.text += `\n${line.text}`;
  });
  return blocks.map(block => {
    const steps = block.lineSteps.filter(step => step > 0).sort((a, b) => a - b);
    const lineHeight = steps.length ? steps[Math.floor(steps.length / 2)] : block.lineHeight;
    const tolerance = Math.max(2, block.fontSize * .25);
    const lefts = block.lineBounds.map(line => line.x);
    const rights = block.lineBounds.map(line => line.x + line.width);
    const centers = block.lineBounds.map(line => line.x + line.width / 2);
    const spread = values => Math.max(...values) - Math.min(...values);
    const align = spread(centers) <= tolerance && spread(lefts) > tolerance
      ? 'center'
      : spread(rights) <= tolerance && spread(lefts) > tolerance ? 'right' : 'left';
    const { lineSteps, lineBounds, ...result } = block;
    return { ...result, lineHeight, align };
  });
}

function buildRotatedEditorTextBlocks(rects) {
  const lines = [];
  [...rects].sort((a, b) => a.rotation - b.rotation || a.baselineY - b.baselineY).forEach(rect => {
    const angle = rect.rotation * Math.PI / 180;
    const direction = { x: Math.cos(angle), y: Math.sin(angle) };
    const normal = { x: -direction.y, y: direction.x };
    const progress = rect.baselineX * direction.x + rect.baselineY * direction.y;
    const baseline = rect.baselineX * normal.x + rect.baselineY * normal.y;
    const fontSize = rect.fontSize || rect.height;
    const line = [...lines].reverse().find(candidate =>
      Math.abs(candidate.rotation - rect.rotation) < 1 &&
      Math.abs(candidate.baseline - baseline) <= Math.max(1.5, Math.min(candidate.height, rect.height) * .25) &&
      progress - candidate.right <= Math.max(24, fontSize * 2.5) &&
      progress >= candidate.left - fontSize
    );
    if (!line) {
      lines.push({
        rotation: rect.rotation, direction, normal, baseline, left: progress,
        right: progress + rect.width, height: rect.height, fontSize,
        font: rect.font, bold: rect.bold, italic: rect.italic, items: [rect]
      });
      return;
    }
    line.items.push(rect);
    line.left = Math.min(line.left, progress);
    line.right = Math.max(line.right, progress + rect.width);
    line.height = Math.max(line.height, rect.height);
    line.fontSize = Math.max(line.fontSize, fontSize);
    line.bold = line.bold && rect.bold;
    line.italic = line.italic && rect.italic;
  });

  const orderedLines = lines.map(line => {
    const items = line.items.map(item => ({
      item,
      progress: item.baselineX * line.direction.x + item.baselineY * line.direction.y
    })).sort((a, b) => a.progress - b.progress);
    let text = '';
    let right = line.left;
    items.forEach(({ item, progress }) => {
      const gap = progress - right;
      if (text && gap > Math.max(1, (item.fontSize || line.fontSize) * .18) && !/\s$/.test(text) && !/^\s/.test(item.text)) text += ' ';
      text += item.text;
      right = Math.max(right, progress + item.width);
    });
    const width = line.right - line.left;
    const baselinePoint = {
      x: line.direction.x * line.left + line.normal.x * line.baseline,
      y: line.direction.y * line.left + line.normal.y * line.baseline
    };
    const centerX = baselinePoint.x + line.direction.x * width / 2 - line.normal.x * line.height / 2;
    const centerY = baselinePoint.y + line.direction.y * width / 2 - line.normal.y * line.height / 2;
    return {
      ...line, x: centerX - width / 2, y: centerY - line.height / 2,
      width, text, baselineOffset: line.baseline
    };
  }).sort((a, b) => a.baselineOffset - b.baselineOffset || a.left - b.left);

  const blocks = [];
  orderedLines.forEach(line => {
    const block = [...blocks].reverse().find(candidate =>
      line.baselineOffset > candidate.lastBaseline &&
      line.baselineOffset - candidate.lastBaseline <= Math.max(8, line.fontSize * 1.65) &&
      Math.abs(line.left - candidate.left) <= Math.max(24, line.fontSize * 2.5)
    );
    if (block) {
      block.lines.push(line);
      block.lastBaseline = line.baselineOffset;
    } else {
      blocks.push({
        rotation: line.rotation, direction: line.direction, normal: line.normal,
        left: line.left, lastBaseline: line.baselineOffset, lines: [line]
      });
    }
  });

  return blocks.map(block => {
    const ordered = block.lines.sort((a, b) => a.baselineOffset - b.baselineOffset);
    const first = ordered[0];
    const baselineStart = Math.min(...ordered.map(line => line.baselineOffset));
    const baselineEnd = Math.max(...ordered.map(line => line.baselineOffset));
    const left = Math.min(...ordered.map(line => line.left));
    const right = Math.max(...ordered.map(line => line.right));
    const fontSize = Math.max(...ordered.map(line => line.fontSize));
    const lineHeight = ordered.length > 1
      ? (baselineEnd - baselineStart) / (ordered.length - 1)
      : fontSize * 1.2;
    const height = baselineEnd - baselineStart + Math.max(...ordered.map(line => line.height));
    const baselinePoint = {
      x: block.direction.x * left + block.normal.x * baselineStart,
      y: block.direction.y * left + block.normal.y * baselineStart
    };
    const width = right - left;
    const centerX = baselinePoint.x + block.direction.x * width / 2 - block.normal.x * height / 2;
    const centerY = baselinePoint.y + block.direction.y * width / 2 - block.normal.y * height / 2;
    const starts = ordered.map(line => line.left);
    const ends = ordered.map(line => line.right);
    const align = Math.max(...starts) - Math.min(...starts) > fontSize * .25 &&
      Math.max(...ends) - Math.min(...ends) <= fontSize * .25 ? 'right' : 'left';
    return {
      x: centerX - width / 2, y: centerY - height / 2, width, height,
      rotation: block.rotation, fontSize, font: first.font,
      bold: ordered.every(line => line.bold), italic: ordered.every(line => line.italic),
      lineHeight, align, text: ordered.map(line => line.text).join('\n')
    };
  });
}

async function renderPdfTextLayer(textContent, viewport) {
  editorTextLayer.style.setProperty('--scale-factor', String(viewport.scale));
  editorTextLayerInstance = new pdfjsLib.TextLayer({
    textContentSource: textContent,
    container: editorTextLayer,
    viewport
  });
  await editorTextLayerInstance.render();
}

async function renderOcrTextLayer(words, viewport) {
  const styles = {
    OCRFont: {
      fontFamily: 'sans-serif',
      ascent: .8,
      descent: -.2,
      vertical: false
    }
  };
  const items = words.map(word => {
    const height = word.height / viewport.scale;
    const [x, y] = viewport.convertToPdfPoint(word.x, word.y + word.height);
    return {
      str: word.text,
      dir: 'ltr',
      width: word.width / viewport.scale,
      height,
      transform: [height, 0, 0, height, x, y],
      fontName: 'OCRFont',
      hasEOL: false
    };
  });
  await renderPdfTextLayer({ items, styles, lang: 'en' }, viewport);
}

function setEditorTextLayerEnabled(enabled) {
  editorTextLayer.classList.toggle('is-disabled', !enabled);
}

function pushHistory() {
  annotationHistory.push(JSON.stringify(editorAnnotations));
  if (annotationHistory.length > 50) annotationHistory.shift();
  annotationRedo = [];
}

function ensureInlineTextHistory() {
  if (inlineHistoryPushed) return;
  pushHistory();
  inlineHistoryPushed = true;
}

function annotationBounds(annotation) {
  if (annotation.type === 'text') {
    const context = editorOverlay.getContext('2d');
    const size = annotation.size || 18;
    context.font = `${annotation.italic ? 'italic ' : ''}${annotation.bold ? 'bold ' : ''}${size}px ${canvasFontName(annotation.font)}`;
    const measuredWidth = Math.max(...annotation.text.split('\n').map(line => context.measureText(line).width), 20);
    const width = annotation.width || measuredWidth;
    const height = annotation.height || wrappedTextLines(context, annotation.text, width).length * size * 1.2;
    return { x: annotation.x, y: annotation.y - size, width, height };
  }
  if (annotation.points?.length) {
    const xs = annotation.points.map(point => point.x), ys = annotation.points.map(point => point.y);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  }
  if (annotation.type === 'stamp') {
    const context = editorOverlay.getContext('2d'); context.font = `${annotation.size || 18}px ${canvasFontName(annotation.font)}`;
    const width = context.measureText(resolveStampText(annotation)).width;
    return { x: annotation.x - width / 2, y: annotation.y - (annotation.size || 18) / 2, width, height: annotation.size || 18 };
  }
  return { x: annotation.x || 0, y: annotation.y || 0, width: annotation.width || 20, height: annotation.height || 20 };
}

function rotatedTextBaseline(annotation) {
  const bounds = annotationBounds(annotation);
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const angle = (annotation.rotation || 0) * Math.PI / 180;
  const dx = annotation.x - centerX;
  const dy = annotation.y - centerY;
  return {
    x: centerX + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: centerY + dx * Math.sin(angle) + dy * Math.cos(angle)
  };
}

function stampTransformPoint(annotation, x, y) {
  const angle = (annotation.rotation || 0) * Math.PI / 180;
  return { x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) };
}

function pointInStamp(annotation, point) {
  const bounds = annotationBounds(annotation);
  const dx = point.x - annotation.x, dy = point.y - annotation.y;
  const angle = -(annotation.rotation || 0) * Math.PI / 180;
  const localX = dx * Math.cos(angle) - dy * Math.sin(angle);
  const localY = dx * Math.sin(angle) + dy * Math.cos(angle);
  return Math.abs(localX) <= bounds.width / 2 + 14 && Math.abs(localY) <= bounds.height / 2 + 14;
}

function stampHandles(annotation) {
  const bounds = annotationBounds(annotation);
  const points = {
    nw: { x: -bounds.width / 2, y: -bounds.height / 2 }, ne: { x: bounds.width / 2, y: -bounds.height / 2 },
    sw: { x: -bounds.width / 2, y: bounds.height / 2 }, se: { x: bounds.width / 2, y: bounds.height / 2 }
  };
  Object.keys(points).forEach(key => Object.assign(points[key], stampTransformPoint(annotation, points[key].x, points[key].y)));
  Object.keys(points).forEach(key => { points[key].x += annotation.x; points[key].y += annotation.y; });
  points.rotate = stampTransformPoint(annotation, 0, -bounds.height / 2 - 28); points.rotate.x += annotation.x; points.rotate.y += annotation.y;
  return points;
}

function redrawOverlay() {
  const context = editorOverlay.getContext('2d');
  context.clearRect(0, 0, editorViewport.width, editorViewport.height);
  if (activeTextMask) {
    const centerX = activeTextMask.x + activeTextMask.width / 2;
    const centerY = activeTextMask.y + activeTextMask.height / 2;
    context.save();
    context.translate(centerX, centerY);
    context.rotate((activeTextMask.rotation || 0) * Math.PI / 180);
    context.fillStyle = '#ffffff';
    context.fillRect(-activeTextMask.width / 2, -activeTextMask.height / 2, activeTextMask.width, activeTextMask.height);
    context.restore();
  }
  [...editorAnnotations]
    .sort((a, b) => (a.type === 'whiteout' ? 0 : 1) - (b.type === 'whiteout' ? 0 : 1))
    .forEach(annotation => {
      if (annotation.type === 'text' && annotation.id === editingTextId) return;
      drawAnnotationPreview(context, annotation);
    });
  drawSnapGuides(context);
  if (activeTextBounds) {
    context.save();
    context.translate(activeTextBounds.x + activeTextBounds.width / 2, activeTextBounds.y + activeTextBounds.height / 2);
    context.rotate((activeTextBounds.rotation || 0) * Math.PI / 180);
    context.strokeStyle = '#1683ff';
    context.lineWidth = 1;
    context.setLineDash([5, 3]);
    context.strokeRect(-activeTextBounds.width / 2, -activeTextBounds.height / 2, activeTextBounds.width, activeTextBounds.height);
    context.restore();
  }
  const hoveredBounds = hoveredTextAnnotation && editorAnnotations.includes(hoveredTextAnnotation)
    ? annotationBounds(hoveredTextAnnotation)
    : hoveredTextBlock;
  if (textEditor.hidden && !selectedAnnotation && !selectedTextBlock && hoveredBounds) {
    context.save();
    context.translate(hoveredBounds.x + hoveredBounds.width / 2, hoveredBounds.y + hoveredBounds.height / 2);
    const rotation = hoveredTextAnnotation?.rotation ?? hoveredTextBlock?.rotation ?? 0;
    context.rotate(rotation * Math.PI / 180);
    context.strokeStyle = '#1683ff';
    context.globalAlpha = .65;
    context.lineWidth = 1;
    context.setLineDash([3, 3]);
    context.strokeRect(-hoveredBounds.width / 2, -hoveredBounds.height / 2, hoveredBounds.width, hoveredBounds.height);
    context.restore();
  }
  if (selectedTextBlock) {
    context.save();
    context.translate(selectedTextBlock.x + selectedTextBlock.width / 2, selectedTextBlock.y + selectedTextBlock.height / 2);
    context.rotate((selectedTextBlock.rotation || 0) * Math.PI / 180);
    context.strokeStyle = '#1683ff';
    context.lineWidth = 1;
    context.setLineDash([5, 3]);
    context.strokeRect(-selectedTextBlock.width / 2, -selectedTextBlock.height / 2, selectedTextBlock.width, selectedTextBlock.height);
    context.restore();
  }
  if (selectedAnnotation && editorAnnotations.includes(selectedAnnotation)) {
    const bounds = annotationBounds(selectedAnnotation);
    context.save(); context.strokeStyle = '#1683ff'; context.lineWidth = 1;
    if (selectedAnnotation.type === 'stamp') {
      const handles = stampHandles(selectedAnnotation);
      context.translate(selectedAnnotation.x, selectedAnnotation.y); context.rotate((selectedAnnotation.rotation || 0) * Math.PI / 180);
      context.setLineDash([5, 3]); context.strokeRect(-bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height); context.setLineDash([]);
      context.beginPath(); context.moveTo(0, -bounds.height / 2); context.lineTo(0, -bounds.height / 2 - 28); context.stroke();
      context.restore(); context.save(); context.fillStyle = '#ffffff'; context.strokeStyle = '#1683ff';
      Object.values({ nw: handles.nw, ne: handles.ne, sw: handles.sw, se: handles.se }).forEach(handle => { context.fillRect(handle.x - 5, handle.y - 5, 10, 10); context.strokeRect(handle.x - 5, handle.y - 5, 10, 10); });
      context.beginPath(); context.arc(handles.rotate.x, handles.rotate.y, 7, 0, Math.PI * 2); context.fillStyle = '#1683ff'; context.fill(); context.stroke();
    } else {
      if (selectedAnnotation.type === 'text' && selectedAnnotation.rotation) {
        context.translate(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        context.rotate(selectedAnnotation.rotation * Math.PI / 180);
        context.setLineDash([5, 3]); context.strokeRect(-bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height); context.setLineDash([]);
        context.fillStyle = '#ffffff'; context.strokeStyle = '#1683ff';
        [[-bounds.width / 2, -bounds.height / 2], [bounds.width / 2, -bounds.height / 2], [-bounds.width / 2, bounds.height / 2], [bounds.width / 2, bounds.height / 2]].forEach(([x, y]) => { context.fillRect(x - 4, y - 4, 8, 8); context.strokeRect(x - 4, y - 4, 8, 8); });
      } else {
        context.setLineDash([5, 3]); context.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height); context.setLineDash([]);
        context.fillStyle = '#ffffff'; context.strokeStyle = '#1683ff';
        [[bounds.x, bounds.y], [bounds.x + bounds.width, bounds.y], [bounds.x, bounds.y + bounds.height], [bounds.x + bounds.width, bounds.y + bounds.height]].forEach(([x, y]) => { context.fillRect(x - 4, y - 4, 8, 8); context.strokeRect(x - 4, y - 4, 8, 8); });
      }
    }
    context.restore();
  }
  updateCanvasContextBar();
  if (editorPage) scheduleWorkspaceSave();
}

function drawSnapGuides(context) {
  if (!activeSnapLines.length && !activeSpacingGuides.length) return;
  context.save();
  context.lineWidth = 1 / editorView.zoom;
  context.setLineDash([]);
  context.strokeStyle = '#1683ff';
  activeSnapLines.forEach(line => {
    context.beginPath();
    if (line.axis === 'x') {
      context.moveTo(line.position, line.start);
      context.lineTo(line.position, line.end);
    } else {
      context.moveTo(line.start, line.position);
      context.lineTo(line.end, line.position);
    }
    context.stroke();
  });
  context.strokeStyle = '#e85ca8';
  context.fillStyle = '#c23d86';
  context.font = `${11 / editorView.zoom}px sans-serif`;
  activeSpacingGuides.forEach(guide => {
    context.beginPath();
    if (guide.axis === 'x') {
      context.moveTo(guide.start, guide.position);
      context.lineTo(guide.end, guide.position);
      context.fillText(`${Math.round(guide.distance)} px`, (guide.start + guide.end) / 2, guide.position - 4 / editorView.zoom);
    } else {
      context.moveTo(guide.position, guide.start);
      context.lineTo(guide.position, guide.end);
      context.fillText(`${Math.round(guide.distance)} px`, guide.position + 4 / editorView.zoom, (guide.start + guide.end) / 2);
    }
    context.stroke();
  });
  context.restore();
}

function drawAnnotationPreview(context, annotation) {
  const color = hexToRgb(annotation.color || '#ed2020');
  context.save(); context.strokeStyle = annotation.color || '#ed2020'; context.fillStyle = annotation.color || '#ed2020'; context.lineWidth = 3;
  if (annotation.type === 'highlight') { context.globalAlpha = .35; context.fillRect(annotation.x, annotation.y, annotation.width, annotation.height); }
  if (annotation.type === 'whiteout' || annotation.type === 'redact') {
    context.globalAlpha = 1; context.fillStyle = annotation.type === 'redact' ? '#111111' : '#ffffff';
    context.translate(annotation.x + annotation.width / 2, annotation.y + annotation.height / 2);
    context.rotate((annotation.rotation || 0) * Math.PI / 180);
    context.fillRect(-annotation.width / 2, -annotation.height / 2, annotation.width, annotation.height);
  }
  if (annotation.type === 'shape') { drawShapePreview(context, annotation); }
  if (annotation.type === 'draw' && annotation.points.length > 1) { context.lineWidth = annotation.brushSize || 3; context.beginPath(); annotation.points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y)); context.stroke(); }
  if (annotation.type === 'text') {
    context.fillStyle = annotation.color || '#111111';
    const size = annotation.size || 18;
    context.font = `${annotation.italic ? 'italic ' : ''}${annotation.bold ? 'bold ' : ''}${size}px ${canvasFontName(annotation.font)}`;
    if ('letterSpacing' in context) context.letterSpacing = `${annotation.spacing || 0}px`;
    context.textAlign = annotation.align || 'left';
    const width = annotation.width || Math.max(...annotation.text.split('\n').map(line => context.measureText(line).width), 20);
    const bounds = annotationBounds(annotation);
    const lineHeight = annotation.lineHeight || size * 1.2;
    context.translate(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    context.rotate((annotation.rotation || 0) * Math.PI / 180);
    const anchorX = annotation.align === 'center' ? 0 : annotation.align === 'right' ? width / 2 : -width / 2;
    wrappedTextLines(context, annotation.text, width).forEach((line, index) => {
      context.fillText(line, anchorX, -bounds.height / 2 + size + index * lineHeight);
    });
  }
  if (annotation.type === 'stamp') {
    context.save(); context.globalAlpha = annotation.opacity ?? 1; context.fillStyle = annotation.color || '#111111'; context.font = `${annotation.size || 18}px ${canvasFontName(annotation.font)}`; context.textAlign = 'center'; context.textBaseline = 'middle'; context.translate(annotation.x, annotation.y); context.rotate((annotation.rotation || 0) * Math.PI / 180); context.fillText(resolveStampText(annotation), 0, 0); context.restore();
  }
  context.restore();
}

function wrappedTextLines(context, text, maxWidth) {
  const lines = [];
  text.split('\n').forEach(paragraph => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      return;
    }
    let line = '';
    words.forEach(word => {
      const candidate = line ? `${line} ${word}` : word;
      if (line && context.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    });
    lines.push(line);
  });
  return lines;
}

function hexToRgb(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function updateCanvasContextBar() {
  const bar = document.querySelector('#canvasContextBar');
  const editor = document.querySelector('#textEditor');
  let bounds = null;
  if (!editor.hidden) {
    bounds = {
      x: parseFloat(editor.style.left) || 0,
      y: parseFloat(editor.style.top) || 0,
      width: parseFloat(editor.style.width) || 0,
      height: parseFloat(editor.style.height) || 0
    };
  } else if (selectedAnnotation?.type === 'text' && editorAnnotations.includes(selectedAnnotation)) {
    bounds = annotationBounds(selectedAnnotation);
  }
  if (!bounds) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const left = Math.max(4, Math.min(editorViewport.width - bar.offsetWidth - 4, bounds.x + bounds.width / 2 - bar.offsetWidth / 2));
  const top = bounds.y > bar.offsetHeight + 12
    ? bounds.y - bar.offsetHeight - 8
    : Math.min(editorViewport.height - bar.offsetHeight - 4, bounds.y + bounds.height + 8);
  bar.style.left = `${left}px`;
  bar.style.top = `${Math.max(4, top)}px`;
}

function syncInlineTextLayout(editor) {
  const minimumHeight = Number(editor.dataset.minHeight) || 0;
  const height = fitTextareaToContent(editor, minimumHeight);
  if (textEditorAnnotation) textEditorAnnotation.height = height;
  if (activeTextBounds) activeTextBounds.height = height;
  updateCanvasContextBar();
  return height;
}

function detectedInlineTextRegion(editor) {
  const width = Number(editor.dataset.detectedWidth);
  const height = Number(editor.dataset.detectedHeight);
  if (width <= 0 || height <= 0) return null;
  return {
    x: Number(editor.dataset.detectedX),
    y: Number(editor.dataset.detectedY),
    width,
    height,
    rotation: Number(editor.dataset.rotation) || 0
  };
}

function inlineTextChangedFromSource(editor, text = inlineTextValue) {
  return text !== editor.dataset.originalText ||
    Number(editor.dataset.size) !== Number(editor.dataset.originalSize) ||
    editor.dataset.font !== editor.dataset.originalFont ||
    editor.dataset.bold !== editor.dataset.originalBold ||
    editor.dataset.italic !== editor.dataset.originalItalic ||
    editor.dataset.align !== editor.dataset.originalAlign ||
    Number(editor.dataset.spacing) !== Number(editor.dataset.originalSpacing) ||
    editor.dataset.color !== editor.dataset.originalColor;
}

function updateInlineTextDraft(editor) {
  const region = textEditorAnnotation?.replacementRegion || detectedInlineTextRegion(editor);
  const size = Number(editor.dataset.size);
  const height = parseFloat(editor.style.height) || size * 1.2;
  if (!textEditorAnnotation) {
    if ((!region && !editor.value) || (region && !inlineTextChangedFromSource(editor))) return;
    textEditorAnnotation = {
      type: 'text',
      id: editingTextId,
      x: parseFloat(editor.style.left),
      y: parseFloat(editor.style.top) + size,
      width: parseFloat(editor.style.width),
      height,
      rotation: Number(editor.dataset.rotation) || 0,
      lineHeight: parseFloat(editor.style.lineHeight) || size * 1.2,
      text: editor.value,
      color: editor.dataset.color,
      size,
      font: editor.dataset.font,
      bold: editor.dataset.bold === 'true',
      italic: editor.dataset.italic === 'true',
      spacing: Number(editor.dataset.spacing),
      align: editor.dataset.align,
      ...(region ? { replacementRegion: region } : {})
    };
    editorAnnotations.push(textEditorAnnotation);
    editor.dataset.inlineDraft = 'true';
  }
  Object.assign(textEditorAnnotation, {
    text: editor.value,
    width: parseFloat(editor.style.width),
    height,
    lineHeight: parseFloat(editor.style.lineHeight) || size * 1.2,
    rotation: Number(editor.dataset.rotation) || 0,
    color: editor.dataset.color,
    size,
    font: editor.dataset.font,
    bold: editor.dataset.bold === 'true',
    italic: editor.dataset.italic === 'true',
    spacing: Number(editor.dataset.spacing),
    align: editor.dataset.align
  });
  if (region) {
    upsertTextReplacementMask(textEditorAnnotation, region, height);
    removeSupersededTextReplacements(textEditorAnnotation);
  }
}

function findTextAnnotationAt(point) {
  return [...editorAnnotations].reverse().find(annotation => {
    if (annotation.type !== 'text') return false;
    return pointInRotatedRect(point, annotationBounds(annotation), annotation.rotation);
  });
}

function updateTextHover(event) {
  if (!textEditor.hidden || !editorDialog.open || annotationAction || spacePanActive ||
      editorTool && editorTool !== 'text') return;

  const point = pointOnEditor(event);
  const annotation = findTextAnnotationAt(point);
  const block = annotation ? null : findTextBlockAt(editorTextBlocks, point);
  if (annotation === hoveredTextAnnotation && block === hoveredTextBlock) return;
  hoveredTextAnnotation = annotation;
  hoveredTextBlock = block;
  redrawOverlay();
}

editorCanvasWrap.addEventListener('pointermove', updateTextHover);
editorCanvasWrap.addEventListener('pointerleave', () => {
  if (!hoveredTextAnnotation && !hoveredTextBlock) return;
  hoveredTextAnnotation = null;
  hoveredTextBlock = null;
  redrawOverlay();
});

function sameReplacementRegion(first, second) {
  return Math.abs(first.x - second.x) < 1 &&
    Math.abs(first.y - second.y) < 1 &&
    Math.abs(first.width - second.width) < 1 &&
    Math.abs((first.rotation || 0) - (second.rotation || 0)) < 1;
}

function upsertTextReplacementMask(annotation, region, textHeight) {
  const masks = editorAnnotations.filter(item => item.type === 'whiteout' &&
    (item.ownerTextId === annotation.id || sameReplacementRegion(item, region)));
  const mask = masks[0];
  if (mask) {
    Object.assign(mask, {
      x: region.x,
      y: region.y,
      width: region.width,
      height: Math.max(region.height, textHeight),
      rotation: region.rotation || 0,
      color: '#ffffff',
      ownerTextId: annotation.id
    });
    masks.slice(1).forEach(duplicate => editorAnnotations.splice(editorAnnotations.indexOf(duplicate), 1));
  } else {
    editorAnnotations.push({
      type: 'whiteout',
      id: crypto.randomUUID(),
      ownerTextId: annotation.id,
      ...region,
      height: Math.max(region.height, textHeight),
      color: '#ffffff'
    });
  }
  annotation.replacementRegion = { ...region };
}

function removeSupersededTextReplacements(annotation) {
  const region = annotation.replacementRegion;
  if (!region) return;
  editorAnnotations
    .filter(item => item !== annotation && item.type === 'text' && item.replacementRegion &&
      sameReplacementRegion(item.replacementRegion, region))
    .forEach(duplicate => editorAnnotations.splice(editorAnnotations.indexOf(duplicate), 1));
}

let movingText = null;

function beginInlineText(point, detectedRect, existingAnnotation) {
  const editor = document.querySelector('#textEditor');
  annotationAction = null;
  inlineHistoryPushed = false;
  if (!existingAnnotation && detectedRect) {
    existingAnnotation = findTextAnnotationAt(point);
    if (existingAnnotation) detectedRect = null;
  }
  const size = existingAnnotation?.size ?? detectedRect?.fontSize ?? Number(document.querySelector('#textSize').value);
  const font = existingAnnotation?.font ?? detectedRect?.font ?? document.querySelector('#textFont').value;
  const bold = existingAnnotation?.bold ?? detectedRect?.bold ?? false;
  const italic = existingAnnotation?.italic ?? detectedRect?.italic ?? false;
  const spacing = existingAnnotation?.spacing ?? detectedRect?.spacing ?? 0;
  const align = existingAnnotation?.align ?? detectedRect?.align ?? 'left';
  const bounds = existingAnnotation ? annotationBounds(existingAnnotation) : detectedRect;
  const left = bounds?.x ?? point.x;
  const top = bounds?.y ?? point.y - size;
  const width = existingAnnotation?.width ?? bounds?.width ?? Math.max(160, size * 8);
  const height = existingAnnotation?.height ?? bounds?.height ?? size * 1.5;
  const lineHeight = existingAnnotation?.lineHeight ?? detectedRect?.lineHeight ?? size * 1.2;
  const rotation = existingAnnotation?.rotation ?? detectedRect?.rotation ?? 0;
  editor.hidden = false;
  editor.style.left = `${left}px`;
  editor.style.top = `${top}px`;
  editor.style.width = `${Math.max(24, width)}px`;
  editor.style.height = `${Math.max(size * 1.2, height)}px`;
  editor.style.transform = rotation ? `rotate(${rotation}deg)` : 'none';
  editor.dataset.minHeight = String(Math.max(size * 1.2, lineHeight));
  editor.style.fontSize = `${size}px`;
  editor.style.lineHeight = `${lineHeight}px`;
  editor.style.fontFamily = canvasFontName(font);
  editor.style.letterSpacing = `${spacing}px`;
  editor.style.fontWeight = bold ? 'bold' : 'normal';
  editor.style.fontStyle = italic ? 'italic' : 'normal';
  editor.style.textAlign = align;
  const color = existingAnnotation?.color ?? (detectedRect ? '#111111' : document.querySelector('#editColor').value);
  editor.style.color = color;
  editor.dataset.color = color;
  document.querySelector('#textSize').value = String(size);
  document.querySelector('#textFont').value = font;
  document.querySelector('#textAlign').value = align;
  document.querySelector('#textSpacing').value = String(spacing);
  document.querySelector('#editColor').value = editor.dataset.color;
  editor.value = existingAnnotation?.text ?? detectedRect?.text ?? '';
  inlineTextValue = editor.value;
  const fittedHeight = fitTextareaToContent(editor, Number(editor.dataset.minHeight));
  textEditorAnnotation = existingAnnotation || null;
  if (existingAnnotation) existingAnnotation.id ||= crypto.randomUUID();
  editingTextId = existingAnnotation?.id || crypto.randomUUID();
  selectedAnnotation = existingAnnotation || null;
  editor.dataset.detectedX = detectedRect?.x ?? '';
  editor.dataset.detectedY = detectedRect?.y ?? '';
  editor.dataset.detectedWidth = detectedRect?.width ?? '';
  editor.dataset.detectedHeight = detectedRect?.height ?? '';
  editor.dataset.rotation = rotation;
  editor.dataset.size = size;
  editor.dataset.font = font;
  editor.dataset.bold = bold ? 'true' : 'false';
  editor.dataset.italic = italic ? 'true' : 'false';
  editor.dataset.align = align;
  editor.dataset.spacing = spacing;
  editor.dataset.originalText = editor.value;
  editor.dataset.originalSize = String(size);
  editor.dataset.originalFont = font;
  editor.dataset.originalBold = bold ? 'true' : 'false';
  editor.dataset.originalItalic = italic ? 'true' : 'false';
  editor.dataset.originalAlign = align;
  editor.dataset.originalSpacing = String(spacing);
  editor.dataset.originalColor = color;
  editor.dataset.inlineDraft = 'false';
  selectedTextBlock = null;
  hoveredTextBlock = null;
  hoveredTextAnnotation = null;
  textBlockPointer = null;
  activeTextMask = detectedRect
    ? { x: detectedRect.x, y: detectedRect.y, width: detectedRect.width, height: detectedRect.height, rotation }
    : existingAnnotation?.replacementRegion
      ? { ...existingAnnotation.replacementRegion, rotation: existingAnnotation.replacementRegion.rotation ?? rotation }
      : null;
  activeTextBounds = existingAnnotation ? null : { x: left, y: top, width, height: fittedHeight, rotation };
  setEditorTextLayerEnabled(false);
  redrawOverlay();
  updateCanvasContextBar();
  requestAnimationFrame(() => {
    editor.focus();
    const pageRect = editorOverlay.getBoundingClientRect();
    const clientX = pageRect.left + point.x * editorView.zoom;
    const clientY = pageRect.top + point.y * editorView.zoom;
    const caret = document.caretPositionFromPoint?.(clientX, clientY);
    if (caret?.offsetNode === editor) editor.setSelectionRange(caret.offset, caret.offset);
    else editor.setSelectionRange(editor.value.length, editor.value.length);
  });
}

function finishInlineText() {
  const editor = document.querySelector('#textEditor');
  if (editor.hidden) return;
  const text = inlineTextValue.replace(/\r/g, '').replace(/\n+$/, '');
  const rotation = Number(editor.dataset.rotation) || 0;
  const size = Number(editor.dataset.size);
  const width = parseFloat(editor.style.width);
  const height = Math.max(parseFloat(editor.style.height), editor.scrollHeight);
  const lineHeight = parseFloat(editor.style.lineHeight) || size * 1.2;
  const detectedRegion = detectedInlineTextRegion(editor);
  const hasDetectedRegion = Boolean(detectedRegion);
  const sourceEditChanged = inlineTextChangedFromSource(editor, text);

  if (hasDetectedRegion && !sourceEditChanged &&
      (!textEditorAnnotation || editor.dataset.inlineDraft === 'true')) {
    if (textEditorAnnotation && editor.dataset.inlineDraft === 'true') {
      editorAnnotations.splice(editorAnnotations.indexOf(textEditorAnnotation), 1);
      editorAnnotations
        .filter(annotation => annotation.type === 'whiteout' && annotation.ownerTextId === editingTextId)
        .forEach(mask => editorAnnotations.splice(editorAnnotations.indexOf(mask), 1));
      if (inlineHistoryPushed && annotationHistory[annotationHistory.length - 1] === JSON.stringify(editorAnnotations)) annotationHistory.pop();
    }
    selectedAnnotation = null;
    activeTextMask = null;
    activeTextBounds = null;
    editor.hidden = true;
    editor.value = '';
    inlineTextValue = '';
    editingTextId = null;
    textEditorAnnotation = null;
    inlineHistoryPushed = false;
    setEditorTextLayerEnabled(true);
    redrawOverlay();
    return;
  }

  if (textEditorAnnotation || text || hasDetectedRegion) ensureInlineTextHistory();
  if (textEditorAnnotation) {
    textEditorAnnotation.text = text;
  } else if (text) {
    textEditorAnnotation = {
      type: 'text',
      id: editingTextId,
      x: parseFloat(editor.style.left),
      y: parseFloat(editor.style.top) + size,
      width,
      height,
      rotation,
      lineHeight,
      text,
      color: editor.dataset.color,
      size,
      font: editor.dataset.font,
      bold: editor.dataset.bold === 'true',
      italic: editor.dataset.italic === 'true',
      spacing: Number(editor.dataset.spacing),
      align: editor.dataset.align
    };
    editorAnnotations.push(textEditorAnnotation);
  }
  if (textEditorAnnotation) {
    textEditorAnnotation.text = text;
    textEditorAnnotation.width = width;
    textEditorAnnotation.height = height;
    textEditorAnnotation.lineHeight = lineHeight;
    textEditorAnnotation.rotation = rotation;
    textEditorAnnotation.color = editor.dataset.color;
    textEditorAnnotation.font = editor.dataset.font;
    textEditorAnnotation.size = size;
    textEditorAnnotation.bold = editor.dataset.bold === 'true';
    textEditorAnnotation.italic = editor.dataset.italic === 'true';
    textEditorAnnotation.align = editor.dataset.align;
    textEditorAnnotation.spacing = Number(editor.dataset.spacing);
  }
  if (textEditorAnnotation?.replacementRegion) {
    upsertTextReplacementMask(textEditorAnnotation, textEditorAnnotation.replacementRegion, height);
  }
  if (hasDetectedRegion) {
    upsertTextReplacementMask(textEditorAnnotation || { id: editingTextId }, detectedRegion, height);
  }
  if (textEditorAnnotation) removeSupersededTextReplacements(textEditorAnnotation);
  if (textEditorAnnotation && !text) {
    editorAnnotations.splice(editorAnnotations.indexOf(textEditorAnnotation), 1);
    textEditorAnnotation = null;
  }
  selectedAnnotation = textEditorAnnotation;
  activeTextMask = null;
  activeTextBounds = null;
  editor.hidden = true;
  editor.value = '';
  inlineTextValue = '';
  editingTextId = null;
  textEditorAnnotation = null;
  inlineHistoryPushed = false;
  setEditorTextLayerEnabled(true);
  if (editorPage) pageAnnotations.set(editorPage.id, editorAnnotations);
  redrawOverlay();
}

const textEditor = document.querySelector('#textEditor');
textEditor.addEventListener('blur', event => {
  if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-text-toolbar="true"]')) return;
  finishInlineText();
});
['pointerdown', 'mousedown', 'click', 'dblclick'].forEach(type => {
  textEditor.addEventListener(type, event => event.stopPropagation());
});
document.addEventListener('pointerdown', event => {
  if (textEditor.hidden || textEditor.contains(event.target) || event.target.closest?.('[data-text-toolbar="true"]')) return;

  finishInlineText();
  if (editorCanvasWrap.contains(event.target)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);
textEditor.addEventListener('input', event => {
  const editor = event.currentTarget;
  inlineTextValue = editor.value;
  if (textEditorAnnotation || inlineTextChangedFromSource(editor) || inlineTextValue) ensureInlineTextHistory();
  syncInlineTextLayout(editor);
  updateInlineTextDraft(editor);
  redrawOverlay();
});
editorTextLayer.addEventListener('pointerdown', event => {
  const point = pointOnEditor(event);
  const annotation = findTextAnnotationAt(point);
  if (annotation) {
    if (editorTool === 'text') {
      beginInlineText(point, null, annotation);
      return;
    }
    editorOverlay.focus();
    textBlockPointer = {
      annotation,
      wasSelected: selectedAnnotation === annotation,
      clientX: event.clientX,
      clientY: event.clientY
    };
    selectedAnnotation = annotation;
    selectedTextBlock = null;
    redrawOverlay();
    return;
  }

  const block = findTextBlockAt(editorTextBlocks, point);
  if (!block) {
    selectedTextBlock = null;
    textBlockPointer = null;
    redrawOverlay();
    return;
  }
  if (editorTool === 'text') {
    beginInlineText(point, block);
    return;
  }
  editorOverlay.focus();
  textBlockPointer = {
    block,
    wasSelected: selectedTextBlock === block,
    clientX: event.clientX,
    clientY: event.clientY
  };
  selectedTextBlock = block;
  redrawOverlay();
});
editorTextLayer.addEventListener('pointerup', event => {
  const action = textBlockPointer;
  textBlockPointer = null;
  if (action?.annotation) {
    if (!action.wasSelected || Math.hypot(
      event.clientX - action.clientX,
      event.clientY - action.clientY
    ) >= 3) {
      setEditorTextLayerEnabled(true);
      redrawOverlay();
      return;
    }
    beginInlineText(pointOnEditor(event), null, action.annotation);
    return;
  }
  if (!action || !action.wasSelected || Math.hypot(
    event.clientX - action.clientX,
    event.clientY - action.clientY
  ) >= 3) return;
  beginInlineText(pointOnEditor(event), action.block);
});
editorTextLayer.addEventListener('pointercancel', () => { textBlockPointer = null; });
textEditor.addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.key === 'Escape' || event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    finishInlineText();
  }
});
editorDialog.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !textEditor.hidden || isInteractiveTarget(event.target)) return;
  const annotation = selectedAnnotation?.type === 'text' ? selectedAnnotation : null;
  if (!annotation && !selectedTextBlock) return;
  const bounds = annotation ? annotationBounds(annotation) : selectedTextBlock;
  beginInlineText(
    { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    annotation ? null : selectedTextBlock,
    annotation
  );
  event.preventDefault();
});
editorCanvasWrap.addEventListener('dblclick', event => {
  if (!textEditor.hidden) return;
  const point = pointOnEditor(event);
  const stampHit = [...editorAnnotations].reverse().find(annotation => annotation.type === 'stamp' && pointInStamp(annotation, point));
  if (stampHit) { openStampEditor(stampHit); return; }
  const annotationHit = findTextAnnotationAt(point);
  if (annotationHit) {
    beginInlineText(point, null, annotationHit);
    return;
  }
  const detectedText = findTextBlockAt(editorTextBlocks, point);
  if (detectedText) beginInlineText(point, detectedText);
});

function textResizeHandle(annotation, point) {
  const bounds = annotationBounds(annotation);
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const angle = (annotation.rotation || 0) * Math.PI / 180;
  const handles = {
    nw: { x: -bounds.width / 2, y: -bounds.height / 2 },
    ne: { x: bounds.width / 2, y: -bounds.height / 2 },
    sw: { x: -bounds.width / 2, y: bounds.height / 2 },
    se: { x: bounds.width / 2, y: bounds.height / 2 }
  };
  Object.keys(handles).forEach(key => {
    const handle = handles[key];
    handles[key] = {
      x: centerX + handle.x * Math.cos(angle) - handle.y * Math.sin(angle),
      y: centerY + handle.x * Math.sin(angle) + handle.y * Math.cos(angle)
    };
  });
  return Object.entries(handles).find(([, handle]) => Math.hypot(point.x - handle.x, point.y - handle.y) <= 10)?.[0];
}

editorOverlay.addEventListener('pointerdown', async event => {
  const point = pointOnEditor(event);
  selectedTextBlock = null;
  textBlockPointer = null;
  editorOverlay.setPointerCapture(event.pointerId);

  const stampHit = [...editorAnnotations].reverse().find(annotation => {
    if (annotation.type !== 'stamp') return false;
    const handleHit = Object.values(stampHandles(annotation)).some(handle => Math.hypot(point.x - handle.x, point.y - handle.y) <= 16);
    return handleHit || pointInStamp(annotation, point);
  });
  if (stampHit) {
    selectedAnnotation = stampHit; editorTool = null;
    setEditorTextLayerEnabled(true);
    document.querySelectorAll('[data-edit-tool]').forEach(item => item.classList.remove('active'));
    document.querySelector('#selectTool').classList.add('active');
    const handles = stampHandles(stampHit);
    const handleHit = Object.entries(handles).find(([, handle]) => Math.hypot(point.x - handle.x, point.y - handle.y) <= 14);
    if (handleHit) {
      const rotationStartAngle = Math.atan2(point.y - stampHit.y, point.x - stampHit.x) * 180 / Math.PI;
      pushHistory(); annotationAction = { annotation: stampHit, start: point, original: annotationBounds(stampHit), mode: handleHit[0] === 'rotate' ? 'rotate' : 'resize', rotationStartAngle, rotationStart: stampHit.rotation || 0 }; redrawOverlay(); return;
    }
    pushHistory(); annotationAction = { annotation: stampHit, start: point, original: annotationBounds(stampHit) }; redrawOverlay(); return;
  }

  if (!editorTool) {
    const hit = [...editorAnnotations].reverse().find(annotation => {
      const bounds = annotationBounds(annotation);
      const padding = annotation.type === 'stamp' ? 12 : 0;
      if (annotation.type === 'text') {
        return pointInRotatedRect(point, bounds, annotation.rotation);
      }
      return point.x >= bounds.x - padding && point.x <= bounds.x + bounds.width + padding && point.y >= bounds.y - padding && point.y <= bounds.y + bounds.height + padding;
    });
    const alreadySelected = hit && selectedAnnotation === hit;
    selectedAnnotation = hit || null;
    setEditorTextLayerEnabled(true);
    if (hit) {
      const handle = hit.type === 'text' ? textResizeHandle(hit, point) : null;
      annotationAction = {
        annotation: hit,
        start: point,
        original: annotationBounds(hit),
        originalSize: hit.type === 'text' ? hit.size || 18 : undefined,
        mode: handle ? 'resize' : 'move',
        handle,
        pointerStart: point,
        moved: false,
        historyPushed: false,
        editOnClick: alreadySelected && hit.type === 'text' && !handle
      };
    }
    redrawOverlay(); return;
  }

  if (editorTool === 'text') {
    const textHit = findTextAnnotationAt(point);
    if (textHit) {
      beginInlineText(point, null, textHit);
      return;
    }
    const detectedText = findTextBlockAt(editorTextBlocks, point);
    beginInlineText(point, detectedText);
    return;
  }
  if (editorTool === 'sign') {
    if (!state.signatureDataUrl) {
      document.querySelector('#signDialog').showModal();
      return;
    }
    pushHistory();
    editorAnnotations.push({
      type: 'image',
      id: crypto.randomUUID(),
      x: point.x - 90,
      y: point.y - 35,
      width: 180,
      height: 70,
      dataUrl: state.signatureDataUrl,
      color: '#000000'
    });
    editorTool = null;
    document.querySelector('#selectTool').classList.add('active');
    document.querySelectorAll('[data-edit-tool]').forEach(b => b.classList.remove('active'));
    redrawOverlay();
    showToast('Signature placed');
    return;
  }
  pushHistory();
  drawingStart = point;
  drawingPoints = [point];
});

editorOverlay.addEventListener('pointermove', event => {
  const point = pointOnEditor(event);
  if (annotationAction && (!editorTool || annotationAction.annotation.type === 'text')) {
    if (annotationAction.pointerStart && !annotationAction.moved) {
      if (Math.hypot(point.x - annotationAction.pointerStart.x, point.y - annotationAction.pointerStart.y) < 3) return;
      if (!annotationAction.historyPushed) {
        pushHistory();
        annotationAction.historyPushed = true;
      }
      annotationAction.moved = true;
    }
    activeSnapLines = [];
    activeSpacingGuides = [];
    const dx = point.x - annotationAction.start.x, dy = point.y - annotationAction.start.y;
    const annotation = annotationAction.annotation;
    if (annotation.type === 'text' && annotationAction.mode === 'resize') {
      const original = annotationAction.original;
      const handle = annotationAction.handle;
      const left = original.x + (handle.includes('w') ? dx : 0);
      const top = original.y + (handle.includes('n') ? dy : 0);
      const width = Math.max(24, original.width + (handle.includes('e') ? dx : handle.includes('w') ? -dx : 0));
      const height = Math.max(annotationAction.originalSize * 1.2, original.height + (handle.includes('s') ? dy : handle.includes('n') ? -dy : 0));
      const scale = Math.max(.5, Math.min(3, height / Math.max(original.height, 1)));
      annotation.size = Math.max(6, annotationAction.originalSize * scale);
      annotation.x = left;
      annotation.width = width;
      annotation.lineHeight = annotation.size * 1.2;
      annotation.y = top + annotation.size;
      const context = editorOverlay.getContext('2d');
      context.font = `${annotation.bold ? 'bold ' : ''}${annotation.italic ? 'italic ' : ''}${annotation.size}px ${canvasFontName(annotation.font)}`;
      annotation.height = Math.max(height, wrappedTextLines(context, annotation.text, width).length * annotation.lineHeight);
      redrawOverlay();
      return;
    }
    if (annotation.type === 'stamp' && annotationAction.mode === 'resize') {
      const startDx = annotationAction.start.x - annotation.x, startDy = annotationAction.start.y - annotation.y;
      const startDistance = Math.max(20, Math.hypot(startDx, startDy));
      const currentDistance = Math.hypot(point.x - annotation.x, point.y - annotation.y);
      annotation.size = Math.max(6, Math.min(180, (annotationAction.original.height || 18) * currentDistance / startDistance)); redrawOverlay(); return;
    }
    if (annotation.type === 'stamp' && annotationAction.mode === 'rotate') {
      const currentAngle = Math.atan2(point.y - annotation.y, point.x - annotation.x) * 180 / Math.PI;
      let angleDelta = currentAngle - annotationAction.rotationStartAngle;
      if (angleDelta > 180) angleDelta -= 360;
      if (angleDelta < -180) angleDelta += 360;
      annotation.rotation = Math.round(annotationAction.rotationStart + angleDelta); redrawOverlay(); return;
    }
    if (event.shiftKey && !annotation.points?.length) {
      if (annotation.type === 'stamp') {
        annotation.size = Math.max(6, Math.min(180, (annotationAction.original.height || 18) + dy));
        redrawOverlay(); return;
      }
      annotation.width = Math.max(8, annotationAction.original.width + dx);
      annotation.height = Math.max(8, annotationAction.original.height + dy);
      if (annotation.type === 'text') annotation.size = Math.max(6, annotationAction.original.height + dy);
      redrawOverlay(); return;
    }
    if (annotation.points?.length) annotation.points.forEach(item => { item.x += dx; item.y += dy; });
    else if (annotation.type === 'text' || annotation.type === 'image') { annotation.x += dx; annotation.y += dy; }
    else { annotation.x += dx; annotation.y += dy; }
    const bounds = annotationBounds(annotation);
    const snap = computeMagneticSnap(
      bounds,
      editorAnnotations.filter(item => item !== annotation).map(annotationBounds),
      editorViewport.width,
      editorViewport.height,
      6 / editorView.zoom
    );
    const snapDx = snap.x - bounds.x;
    const snapDy = snap.y - bounds.y;
    if (annotation.points?.length) annotation.points.forEach(item => { item.x += snapDx; item.y += snapDy; });
    else { annotation.x += snapDx; annotation.y += snapDy; }
    activeSnapLines = snap.snapLines;
    activeSpacingGuides = snap.spacingGuides;
    if (annotation.type === 'stamp') {
      annotation.nx = Math.max(0, Math.min(1, annotation.x / editorViewport.width));
      annotation.ny = Math.max(0, Math.min(1, annotation.y / editorViewport.height));
    }
    annotationAction.start = point;
    redrawOverlay(); return;
  }
  if (movingText) {
    movingText.annotation.x = point.x - movingText.offsetX;
    movingText.annotation.y = point.y - movingText.offsetY;
    redrawOverlay();
    return;
  }
  if (!drawingStart) return;
  if (editorTool === 'draw' || (editorTool === 'shape' && document.querySelector('#shapeType').value === 'freehand')) drawingPoints.push(point);
  redrawOverlay();
  const context = editorOverlay.getContext('2d');
  if (editorTool === 'draw' || (editorTool === 'shape' && document.querySelector('#shapeType').value === 'freehand')) {
    drawAnnotationPreview(context, { type: editorTool === 'draw' ? 'draw' : 'shape', shape: 'freehand', points: drawingPoints, color: document.querySelector('#editColor').value, brushSize: Number(document.querySelector('#brushSize').value) });
  } else if (['highlight', 'shape', 'whiteout', 'redact'].includes(editorTool)) {
    const x = Math.min(drawingStart.x, point.x), y = Math.min(drawingStart.y, point.y);
    drawAnnotationPreview(context, { type: editorTool, shape: editorTool === 'shape' ? document.querySelector('#shapeType').value : undefined, x, y, width: Math.abs(point.x - drawingStart.x), height: Math.abs(point.y - drawingStart.y), color: document.querySelector('#editColor').value, brushSize: Number(document.querySelector('#brushSize').value) });
  }
});

editorOverlay.addEventListener('pointerup', event => {
  if (annotationAction) {
    const action = annotationAction;
    annotationAction = null;
    activeSnapLines = [];
    activeSpacingGuides = [];
    if (action.editOnClick && !action.moved) beginInlineText(pointOnEditor(event), null, action.annotation);
    else redrawOverlay();
    return;
  }
  if (movingText) { movingText = null; return; }
  if (!drawingStart) return;
  const point = pointOnEditor(event);
  const x = Math.min(drawingStart.x, point.x), y = Math.min(drawingStart.y, point.y);
  const width = Math.abs(point.x - drawingStart.x), height = Math.abs(point.y - drawingStart.y);
  if (editorTool === 'draw') editorAnnotations.push({ type: 'draw', points: drawingPoints, color: document.querySelector('#editColor').value, brushSize: Number(document.querySelector('#brushSize').value) });
  else if (editorTool === 'highlight') {
    const draggedStart = Math.min(drawingStart.x, point.x), draggedEnd = Math.max(drawingStart.x, point.x);
    const hitRects = editorTextRects.filter(rect => rect.y < Math.max(drawingStart.y, point.y) && rect.y + rect.height > Math.min(drawingStart.y, point.y) && rect.x < draggedEnd && rect.x + rect.width > draggedStart);
    if (hitRects.length) {
      const x = Math.min(...hitRects.map(rect => rect.x)), right = Math.max(...hitRects.map(rect => rect.x + rect.width));
      const y = Math.min(...hitRects.map(rect => rect.y)), bottom = Math.max(...hitRects.map(rect => rect.y + rect.height));
      editorAnnotations.push({ type: 'highlight', x, y, width: right - x, height: bottom - y, color: document.querySelector('#editColor').value });
    } else editorAnnotations.push({ type: 'highlight', x, y, width, height, color: document.querySelector('#editColor').value });
  }
  else if (editorTool === 'shape' && document.querySelector('#shapeType').value === 'freehand') editorAnnotations.push({ type: 'shape', shape: 'freehand', points: drawingPoints, color: document.querySelector('#editColor').value, brushSize: Number(document.querySelector('#brushSize').value) });
  else editorAnnotations.push({ type: editorTool === 'highlight' ? 'highlight' : editorTool, shape: editorTool === 'shape' ? document.querySelector('#shapeType').value : undefined, x, y, width, height, color: document.querySelector('#editColor').value, brushSize: Number(document.querySelector('#brushSize').value) });
  drawingStart = null; drawingPoints = []; redrawOverlay();
});

document.querySelectorAll('[data-edit-tool]').forEach(button => button.addEventListener('click', () => {
  editorTool = button.dataset.editTool;
  if (editorTool === 'image') {
    document.querySelector('#editorImage').click();
  } else if (editorTool === 'sign') {
    // Clear any existing signature so user always goes through dialog when clicking button
    state.signatureDataUrl = null;
    document.querySelector('#signDialog').showModal();
  } else if (editorTool === 'text') {
    // Keep text layer enabled so the user can see hoverable text blocks before clicking
    setEditorTextLayerEnabled(true);
    if (selectedAnnotation?.type === 'text' || selectedTextBlock) {
      const annotation = selectedAnnotation?.type === 'text' ? selectedAnnotation : null;
      const bounds = annotation ? annotationBounds(annotation) : selectedTextBlock;
      pushHistory();
      beginInlineText(
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
        annotation ? null : selectedTextBlock,
        annotation
      );
    }
    showToast('Click text to edit it inline. Click outside to finish; double-click text to edit it again.');
  } else {
    setEditorTextLayerEnabled(false);
  }
  document.querySelector('#selectTool').classList.remove('active');
  document.querySelectorAll('[data-edit-tool]').forEach(item => item.classList.toggle('active', item === button));
}));

document.querySelector('#editPageButton').addEventListener('click', openEditor);
document.querySelector('#openStampMenu').addEventListener('click', () => {
  editingStamp = null;
  document.querySelector('#stampDialogTitle').textContent = 'Add stamp';
  document.querySelector('#applyStamp').textContent = 'Add stamp';
  setEditorTextLayerEnabled(true);
  editorTool = null;
  document.querySelectorAll('[data-edit-tool]').forEach(item => item.classList.remove('active'));
  document.querySelector('#selectTool').classList.add('active');
  document.querySelector('#stampDialog').showModal();
});
document.querySelector('#cancelStamp').addEventListener('click', () => { editingStamp = null; document.querySelector('#stampDialog').close(); });

function openStampEditor(stamp) {
  editingStamp = stamp;
  document.querySelector('#stampDialogTitle').textContent = 'Edit stamp';
  document.querySelector('#applyStamp').textContent = 'Update stamp';
  document.querySelector('#stampKind').value = stamp.stampKind || 'watermark';
  document.querySelector('#stampText').value = stamp.text || '';
  document.querySelector('#stampTextRow').hidden = !['watermark', 'header', 'footer'].includes(stamp.stampKind);
  document.querySelector('#stampPlacement').value = stamp.placement || 'center';
  document.querySelector('#stampFont').value = stamp.font || 'Helvetica';
  document.querySelector('#stampColor').value = stamp.color || '#111111';
  document.querySelector('#stampSize').value = stamp.size || 18;
  document.querySelector('#stampOpacity').value = Math.round((stamp.opacity ?? 1) * 100);
  document.querySelector('#stampRotation').value = stamp.rotation || 0;
  document.querySelector('#stampScope').value = 'current';
  document.querySelector('#stampDialog').showModal();
}

document.querySelector('#stampKind').addEventListener('change', event => {
  const kind = event.target.value;
  document.querySelector('#stampTextRow').hidden = !['watermark', 'header', 'footer'].includes(kind);
  if (kind === 'pageNumber') {
    document.querySelector('#stampText').value = 'Page {{page}}';
    document.querySelector('#stampPlacement').value = 'bottom';
    document.querySelector('#stampSize').value = 12;
    document.querySelector('#stampRotation').value = 0;
    document.querySelector('#stampOpacity').value = 100;
  }
  if (kind === 'date') document.querySelector('#stampText').value = '{{date}}';
  if (kind === 'header') document.querySelector('#stampPlacement').value = 'top';
  if (kind === 'footer') document.querySelector('#stampPlacement').value = 'bottom';
});
document.querySelector('#applyStamp').addEventListener('click', () => {
  const kind = document.querySelector('#stampKind').value;
  const placement = document.querySelector('#stampPlacement').value;
  const scope = document.querySelector('#stampScope').value;
  const text = kind === 'pageNumber' ? 'Page {{page}}' : kind === 'date' ? '{{date}}' : document.querySelector('#stampText').value.trim();
  if (!text && kind !== 'pageNumber' && kind !== 'date') return showToast('Enter stamp text');
  pushHistory();
  if (editingStamp) {
    editingStamp.stampKind = kind; editingStamp.text = text; editingStamp.placement = kind === 'pageNumber' ? 'bottom' : placement;
    editingStamp.font = document.querySelector('#stampFont').value; editingStamp.size = Number(document.querySelector('#stampSize').value);
    editingStamp.opacity = Number(document.querySelector('#stampOpacity').value) / 100; editingStamp.rotation = Number(document.querySelector('#stampRotation').value);
    editingStamp.color = document.querySelector('#stampColor').value;
    editingStamp.nx = editingStamp.nx ?? editingStamp.x / editorViewport.width;
    editingStamp.ny = editingStamp.ny ?? editingStamp.y / editorViewport.height;
    document.querySelector('#stampDialog').close(); selectedAnnotation = editingStamp; editingStamp = null; redrawOverlay(); showToast('Stamp updated'); return;
  }
  const stamp = { type: 'stamp', stampKind: kind, text, placement: kind === 'pageNumber' ? 'bottom' : placement, x: 0, y: 0, font: document.querySelector('#stampFont').value, size: Number(document.querySelector('#stampSize').value), opacity: Number(document.querySelector('#stampOpacity').value) / 100, rotation: Number(document.querySelector('#stampRotation').value), color: document.querySelector('#stampColor').value, pageNumber: editorPageIndex + 1 };
  stampPosition(stamp, editorViewport.width, editorViewport.height);
  if (scope === 'current') {
    editorAnnotations.push(stamp);
  } else {
    const targets = state.pages.filter(page => page.sourceId === editorPage.sourceId);
    targets.forEach((page, index) => {
      const copy = { ...stamp, pageNumber: index + 1, x: stamp.x, y: stamp.y };
      const annotations = pageAnnotations.get(page.id) || [];
      pageAnnotations.set(page.id, [...annotations, copy]);
    });
    editorAnnotations = pageAnnotations.get(editorPage.id);
  }
  document.querySelector('#stampDialog').close(); selectedAnnotation = stamp; redrawOverlay(); showToast(scope === 'all' ? 'Stamp added to all pages' : 'Stamp added');
});

function stampPosition(stamp, width, height) {
  const yOffsets = { center: .5, top: .12, bottom: .88, 'top-left': .12, 'top-right': .12, 'bottom-left': .88, 'bottom-right': .88 };
  const xOffsets = { center: .5, top: .5, bottom: .5, 'top-left': .08, 'top-right': .92, 'bottom-left': .08, 'bottom-right': .92 };
  stamp.nx = xOffsets[stamp.placement] ?? .5;
  stamp.ny = yOffsets[stamp.placement] ?? .5;
  stamp.x = width * stamp.nx;
  stamp.y = height * stamp.ny;
}
function canvasFontName(font) {
  return font === 'Times Roman' ? 'Times New Roman' : font === 'Courier' ? 'Courier New' : 'Helvetica';
}
function resolveStampText(annotation) {
  if (annotation.text === '{{date}}') return new Date().toLocaleDateString();
  return annotation.text.replaceAll('{{page}}', String(annotation.pageNumber || 1));
}

function pdfFontKey(annotation) {
  const family = annotation.font === 'Times Roman' ? 'TimesRoman' : annotation.font || 'Helvetica';
  const style = annotation.bold && annotation.italic
    ? family === 'TimesRoman' ? 'BoldItalic' : 'BoldOblique'
    : annotation.bold ? 'Bold'
      : annotation.italic ? family === 'TimesRoman' ? 'Italic' : 'Oblique'
        : '';
  return `${family}${style}`;
}

function wrapPdfTextLines(text, font, size, maxWidth, spacing) {
  const lines = [];
  text.split('\n').forEach(paragraph => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      return;
    }
    let line = '';
    words.forEach(word => {
      const candidate = line ? `${line} ${word}` : word;
      const candidateWidth = font.widthOfTextAtSize(candidate, size) + Math.max(0, candidate.length - 1) * spacing;
      if (line && candidateWidth > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    });
    lines.push(line);
  });
  return lines;
}

document.querySelector('#editorImage').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  pushHistory();
  const dataUrl = await fileToDataUrl(file);
  const img = new Image();
  img.onload = () => {
    const vw = editorViewport?.width || 400;
    const vh = editorViewport?.height || 500;
    const maxDim = Math.min(vw * 0.6, vh * 0.6, 400);
    const ratio = Math.min(1, maxDim / Math.max(img.naturalWidth || 150, img.naturalHeight || 75));
    const w = Math.round((img.naturalWidth || 150) * ratio);
    const h = Math.round((img.naturalHeight || 75) * ratio);
    const cx = vw / 2 - w / 2;
    const cy = vh / 2 - h / 2;
    editorAnnotations.push({
      type: 'image',
      id: crypto.randomUUID(),
      x: cx,
      y: cy,
      width: w,
      height: h,
      dataUrl,
      color: '#000000'
    });
    redrawOverlay();
    showToast('Image added — drag to reposition');
  };
  img.onerror = () => {
    // Fallback: place at center with default size
    editorAnnotations.push({
      type: 'image',
      id: crypto.randomUUID(),
      x: 30, y: 30, width: 150, height: 75,
      dataUrl, color: '#000000'
    });
    redrawOverlay();
    showToast('Image added');
  };
  img.src = dataUrl;
  event.target.value = '';
  editorTool = null;
  document.querySelector('#selectTool').classList.add('active');
  document.querySelectorAll('[data-edit-tool]').forEach(b => b.classList.remove('active'));
});

function fileToDataUrl(file) { return new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(file); }); }

const signatureCanvas = document.querySelector('#signatureCanvas');
const signatureContext = signatureCanvas.getContext('2d');
let signatureDrawing = false;
signatureContext.lineWidth = 3; signatureContext.lineCap = 'round'; signatureContext.strokeStyle = '#111111';
signatureCanvas.addEventListener('pointerdown', event => { signatureDrawing = true; signatureContext.beginPath(); const point = signaturePoint(event); signatureContext.moveTo(point.x, point.y); });
signatureCanvas.addEventListener('pointermove', event => { if (!signatureDrawing) return; const point = signaturePoint(event); signatureContext.lineTo(point.x, point.y); signatureContext.stroke(); });
signatureCanvas.addEventListener('pointerup', () => { signatureDrawing = false; });
function signaturePoint(event) { const rect = signatureCanvas.getBoundingClientRect(); return { x: (event.clientX - rect.left) * signatureCanvas.width / rect.width, y: (event.clientY - rect.top) * signatureCanvas.height / rect.height }; }
document.querySelector('#clearSignature').addEventListener('click', () => signatureContext.clearRect(0, 0, signatureCanvas.width, signatureCanvas.height));
document.querySelector('#cancelSignature').addEventListener('click', () => document.querySelector('#signDialog').close());
// Reset sign dialog to Draw tab each time it opens
document.querySelector('#signDialog').addEventListener('show', () => {
  signatureCanvas.hidden = false;
  document.querySelector('#drawSignatureTab').classList.add('active');
  document.querySelector('#uploadSignatureTab').classList.remove('active');
});
document.querySelector('#uploadSignatureTab').addEventListener('click', () => {
  signatureCanvas.hidden = true;
  document.querySelector('#drawSignatureTab').classList.remove('active');
  document.querySelector('#uploadSignatureTab').classList.add('active');
  document.querySelector('#signatureImage').click();
});
document.querySelector('#drawSignatureTab').addEventListener('click', () => {
  signatureCanvas.hidden = false;
  document.querySelector('#drawSignatureTab').classList.add('active');
  document.querySelector('#uploadSignatureTab').classList.remove('active');
});
document.querySelector('#signatureImage').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  state.signatureDataUrl = await fileToDataUrl(file);
  event.target.value = '';
  document.querySelector('#signDialog').close();
  editorTool = 'sign';
  document.querySelector('#selectTool').classList.remove('active');
  document.querySelectorAll('[data-edit-tool]').forEach(b => b.classList.toggle('active', b.dataset.editTool === 'sign'));
  showToast('Signature ready — click anywhere on the page to place it');
});
document.querySelector('#useSignature').addEventListener('click', () => {
  state.signatureDataUrl = signatureCanvas.toDataURL('image/png');
  document.querySelector('#signDialog').close();
  editorTool = 'sign';
  document.querySelector('#selectTool').classList.remove('active');
  document.querySelectorAll('[data-edit-tool]').forEach(b => b.classList.toggle('active', b.dataset.editTool === 'sign'));
  showToast('Signature ready — click anywhere on the page to place it');
});

function undoEditorChange() {
  if (!annotationHistory.length) return;
  annotationRedo.push(JSON.stringify(editorAnnotations));
  editorAnnotations = JSON.parse(annotationHistory.pop()); selectedAnnotation = null; redrawOverlay();
}
function redoEditorChange() {
  if (!annotationRedo.length) return;
  annotationHistory.push(JSON.stringify(editorAnnotations));
  editorAnnotations = JSON.parse(annotationRedo.pop()); selectedAnnotation = null; redrawOverlay();
}
document.querySelector('#undoEdit').addEventListener('click', undoEditorChange);
document.querySelector('#redoEdit').addEventListener('click', redoEditorChange);
document.addEventListener('keydown', event => {
  if (!event.ctrlKey && !event.metaKey) return;
  if (!document.querySelector('#editorDialog').open || isInteractiveTarget(event.target)) return;
  if (event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) redoEditorChange();
    else undoEditorChange();
  } else if (event.key.toLowerCase() === 'y') {
    event.preventDefault();
    redoEditorChange();
  }
});
document.querySelector('#deleteSelectedObject').addEventListener('click', () => {
  if (!selectedAnnotation) return;
  pushHistory(); editorAnnotations.splice(editorAnnotations.indexOf(selectedAnnotation), 1); selectedAnnotation = null; redrawOverlay();
});
document.querySelector('#closeEditor').addEventListener('click', () => {
  finishInlineText();
  if (editorPage) pageAnnotations.set(editorPage.id, editorAnnotations);
  editorDialog.close();
});
document.querySelector('#editSelected')?.addEventListener('click', openEditor);

document.querySelector('#saveEdit')?.addEventListener('click', () => {
  if (!editorAnnotations.length) return showToast('Make an edit first');
  document.querySelector('#saveOptionsDialog').showModal();
});

async function saveEditedPdf(applyToAllPages = false) {
  document.querySelector('#saveOptionsDialog').close();
  pageAnnotations.set(editorPage.id, editorAnnotations);
  if (applyToAllPages) {
    const changes = JSON.parse(JSON.stringify(editorAnnotations));
    state.pages.filter(pageRef => pageRef.sourceId === editorPage.sourceId).forEach(pageRef => {
      pageAnnotations.set(pageRef.id, JSON.parse(JSON.stringify(changes)));
    });
  }
  const source = state.documents.find(document => document.id === editorPage.sourceId);
  const output = await PDFDocument.load(source.bytes.slice(0));
  const embeddedFonts = {
    Helvetica: await output.embedFont(StandardFonts.Helvetica),
    HelveticaBold: await output.embedFont(StandardFonts.HelveticaBold),
    HelveticaOblique: await output.embedFont(StandardFonts.HelveticaOblique),
    HelveticaBoldOblique: await output.embedFont(StandardFonts.HelveticaBoldOblique),
    'Times Roman': await output.embedFont(StandardFonts.TimesRoman),
    TimesRomanBold: await output.embedFont(StandardFonts.TimesRomanBold),
    TimesRomanItalic: await output.embedFont(StandardFonts.TimesRomanItalic),
    TimesRomanBoldItalic: await output.embedFont(StandardFonts.TimesRomanBoldItalic),
    Courier: await output.embedFont(StandardFonts.Courier),
    CourierBold: await output.embedFont(StandardFonts.CourierBold),
    CourierOblique: await output.embedFont(StandardFonts.CourierOblique),
    CourierBoldOblique: await output.embedFont(StandardFonts.CourierBoldOblique)
  };
  const pagesToSave = applyToAllPages ? state.pages.filter(pageRef => pageRef.sourceId === editorPage.sourceId) : [editorPage];
  const sourcePdfJs = await pdfjsLib.getDocument({ data: source.bytes.slice(0) }).promise;
  const ocrResults = new Map();
  let ocrWorker = null;
  for (const pageRef of pagesToSave) {
    const pdfJsPage = await sourcePdfJs.getPage(pageRef.sourceIndex + 1);
    const annotationViewport = pdfJsPage.getViewport({ scale: editorViewport.scale });
    const redactions = (pageAnnotations.get(pageRef.id) || []).filter(annotation => annotation.type === 'redact');
    if (redactions.length) {
      const renderScale = 2 / editorViewport.scale;
      const viewport = pdfJsPage.getViewport({ scale: editorViewport.scale * renderScale });
      const canvas = document.createElement('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      const context = canvas.getContext('2d', { alpha: false });
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
      await pdfJsPage.render({ canvasContext: context, viewport }).promise;
      const renderScaleX = canvas.width / editorViewport.width;
      const renderScaleY = canvas.height / editorViewport.height;
      context.fillStyle = '#000000';
      redactions.forEach(annotation => context.fillRect(annotation.x * renderScaleX, annotation.y * renderScaleY, (annotation.width || 150) * renderScaleX, (annotation.height || 18) * renderScaleY));
      if (!ocrWorker) ocrWorker = await createWorker('eng', 1);
      const { data } = await ocrWorker.recognize(canvas);
      ocrResults.set(pageRef.id, { words: data.words, viewport });
      const jpegBytes = await fetch(canvas.toDataURL('image/jpeg', .92)).then(response => response.arrayBuffer());
      const jpeg = await output.embedJpg(jpegBytes);
      const originalPage = output.getPage(pageRef.sourceIndex);
      const { width, height } = originalPage.getSize();
      output.removePage(pageRef.sourceIndex);
      const flattenedPage = output.insertPage(pageRef.sourceIndex, [width, height]);
      flattenedPage.drawImage(jpeg, { x: 0, y: 0, width, height });
    }
  }
  for (const pageRef of pagesToSave) {
    const annotationsPage = output.getPage(pageRef.sourceIndex);
    const annotationsPageSize = annotationsPage.getSize();
    const pdfJsPage = await sourcePdfJs.getPage(pageRef.sourceIndex + 1);
    const annotationViewport = pdfJsPage.getViewport({ scale: editorViewport.scale });
    const annotations = pageAnnotations.get(pageRef.id) || [];
    const scaleX = annotationsPageSize.width / editorViewport.width;
    const scaleY = annotationsPageSize.height / editorViewport.height;
    const orderedAnnotations = [
      ...annotations.filter(annotation => !['text', 'stamp'].includes(annotation.type)).sort((a, b) => (a.type === 'whiteout' ? 0 : 1) - (b.type === 'whiteout' ? 0 : 1)),
      ...annotations.filter(annotation => annotation.type === 'text' || annotation.type === 'stamp')
    ];
    for (const annotation of orderedAnnotations) {
    const page = annotationsPage, pageHeight = annotationsPageSize.height;
    const x = annotation.x * scaleX;
    const width = (annotation.width || 150) * scaleX;
    const y = pageHeight - ((annotation.y || 0) + (annotation.height || 18)) * scaleY;
    const height = (annotation.height || 18) * scaleY;
    const color = annotation.color === '#111111' ? rgb(0.07, 0.07, 0.07) : hexToPdfRgb(annotation.color || '#ed2020');
    if (annotation.type === 'text') {
      const baseline = rotatedTextBaseline(annotation);
      const pointScale = annotationViewport.width / editorViewport.width / editorViewport.scale;
      const size = (annotation.size || 18) * pointScale;
      const fontKey = pdfFontKey(annotation);
      const font = embeddedFonts[fontKey] || embeddedFonts.Helvetica;
      const spacing = (annotation.spacing || 0) * annotationViewport.width / editorViewport.width / editorViewport.scale;
      const maxWidth = annotation.width ? annotation.width * scaleX : Infinity;
      const lineHeight = (annotation.lineHeight || (annotation.size || 18) * 1.2) * pointScale;
      const angle = (annotation.rotation || 0) * Math.PI / 180;
      const direction = { x: Math.cos(angle), y: Math.sin(angle) };
      const normal = { x: -direction.y, y: direction.x };
      wrapPdfTextLines(annotation.text, font, size, maxWidth, spacing).forEach((line, index) => {
        if (!line) return;
        const textWidth = font.widthOfTextAtSize(line, size) + spacing * Math.max(0, line.length - 1);
        const alignmentWidth = Number.isFinite(maxWidth) ? maxWidth / pointScale : textWidth / pointScale;
        const textWidthOnCanvas = textWidth / pointScale;
        const alignmentOffset = annotation.align === 'center' ? (alignmentWidth - textWidthOnCanvas) / 2
          : annotation.align === 'right' ? alignmentWidth - textWidthOnCanvas : 0;
        const baselineX = baseline.x + direction.x * alignmentOffset + normal.x * index * (lineHeight / pointScale);
        const baselineY = baseline.y + direction.y * alignmentOffset + normal.y * index * (lineHeight / pointScale);
        const targetX = baselineX * annotationViewport.width / editorViewport.width;
        const targetY = baselineY * annotationViewport.height / editorViewport.height;
        const point = annotationViewport.convertToPdfPoint(targetX, targetY);
        page.drawText(line, {
          x: point[0], y: point[1], size, font, color,
          characterSpacing: spacing, rotate: degrees(-(annotation.rotation || 0))
        });
      });
    }
    if (annotation.type === 'stamp') {
      const text = resolveStampText(annotation);
      const centerX = annotation.x * annotationViewport.width / editorViewport.width;
      const centerY = annotation.y * annotationViewport.height / editorViewport.height;
      const point = annotationViewport.convertToPdfPoint(centerX, centerY);
      const size = (annotation.size || 18) * annotationViewport.width / editorViewport.width / editorViewport.scale;
      const font = embeddedFonts[annotation.font] || embeddedFonts.Helvetica;
      const textWidth = font.widthOfTextAtSize(text, size);
      page.drawText(text, {
        x: point[0] - textWidth / 2,
        y: point[1] - size * .35,
        size,
        font,
        color,
        opacity: annotation.opacity ?? 1,
        rotate: degrees(annotation.rotation || 0)
      });
    }
    if (annotation.type === 'highlight') page.drawRectangle({ x, y: pageHeight - (annotation.y + annotation.height) * scaleY, width, height, color: rgb(1, .92, 0), opacity: .45 });
    if (annotation.type === 'shape' && annotation.shape === 'ellipse') page.drawEllipse({ x: x + width / 2, y: pageHeight - (annotation.y + height / 2) * scaleY, xScale: Math.max(width / 2, 1), yScale: Math.max(height / 2, 1), borderColor: color, borderWidth: annotation.brushSize || 2 });
    if (annotation.type === 'shape' && annotation.shape === 'line') page.drawLine({ start: { x, y: pageHeight - (annotation.y + height) * scaleY }, end: { x: x + width, y: pageHeight - annotation.y * scaleY }, color, thickness: annotation.brushSize || 2 });
    if (annotation.type === 'shape' && ['rectangle', undefined].includes(annotation.shape)) page.drawRectangle({ x, y: pageHeight - (annotation.y + annotation.height) * scaleY, width, height, borderColor: color, borderWidth: annotation.brushSize || 2 });
    if (annotation.type === 'shape' && annotation.shape === 'triangle') {
      const top = { x: x + width / 2, y: pageHeight - annotation.y * scaleY }; const left = { x, y: pageHeight - (annotation.y + annotation.height) * scaleY }; const right = { x: x + width, y: left.y }; page.drawLine({ start: top, end: left, color, thickness: annotation.brushSize || 2 }); page.drawLine({ start: left, end: right, color, thickness: annotation.brushSize || 2 }); page.drawLine({ start: right, end: top, color, thickness: annotation.brushSize || 2 });
    }
    if (annotation.type === 'shape' && annotation.shape === 'arrow') {
      const start = { x, y: pageHeight - (annotation.y + annotation.height) * scaleY }, end = { x: x + width, y: pageHeight - annotation.y * scaleY }; page.drawLine({ start, end, color, thickness: annotation.brushSize || 2 });
      const angle = Math.atan2(end.y - start.y, end.x - start.x), head = 10;
      page.drawLine({ start: end, end: { x: end.x - head * Math.cos(angle - Math.PI / 6), y: end.y - head * Math.sin(angle - Math.PI / 6) }, color, thickness: annotation.brushSize || 2 });
      page.drawLine({ start: end, end: { x: end.x - head * Math.cos(angle + Math.PI / 6), y: end.y - head * Math.sin(angle + Math.PI / 6) }, color, thickness: annotation.brushSize || 2 });
    }
    if (annotation.type === 'shape' && annotation.shape === 'freehand') {
      const points = annotation.points.map(point => ({ x: point.x * scaleX, y: pageHeight - point.y * scaleY }));
      for (let index = 1; index < points.length; index++) page.drawLine({ start: points[index - 1], end: points[index], color, thickness: annotation.brushSize || 2 });
    }
    if (annotation.type === 'whiteout') page.drawRectangle({ x, y: pageHeight - (annotation.y + annotation.height) * scaleY, width, height, color: rgb(1, 1, 1), rotate: degrees(-(annotation.rotation || 0)) });
    if (annotation.type === 'redact') page.drawRectangle({ x, y: pageHeight - (annotation.y + annotation.height) * scaleY, width, height, color: rgb(0, 0, 0) });
    if (annotation.type === 'draw') {
      const points = annotation.points.map(point => ({ x: point.x * scaleX, y: pageHeight - point.y * scaleY }));
      for (let index = 1; index < points.length; index++) page.drawLine({ start: points[index - 1], end: points[index], color, thickness: annotation.brushSize || 2 });
    }
    if (annotation.type === 'image' && annotation.dataUrl) {
      const bytes = await fetch(annotation.dataUrl).then(response => response.arrayBuffer());
      const image = annotation.dataUrl.startsWith('data:image/png') ? await output.embedPng(bytes) : await output.embedJpg(bytes);
      page.drawImage(image, { x, y, width, height });
    }
    }
    const ocrResult = ocrResults.get(pageRef.id);
    if (ocrResult) {
      const font = await output.embedFont(StandardFonts.Helvetica);
      drawOcrWords(ocrResult.words, ocrResult.viewport, annotationsPage, font);
    } else {
      const textContent = await pdfJsPage.getTextContent();
      if (!textContent.items.some(item => item.str?.trim())) {
        if (!ocrWorker) ocrWorker = await createWorker('eng', 1);
        await addSearchableOcrLayer(pdfJsPage, annotationsPage, output, ocrWorker);
      }
    }
  }
  if (ocrWorker) await ocrWorker.terminate();
  sourcePdfJs.destroy();
  const saved = await output.save();
  source.bytes = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength);
  source.pdf = await PDFDocument.load(source.bytes.slice(0));
  editorDialog.close(); renderPages(); showToast(applyToAllPages ? 'Changes applied to every page and saved' : 'Changes saved');
}

document.querySelector('#saveCurrentPage').addEventListener('click', () => saveEditedPdf(false));
document.querySelector('#saveAllPages').addEventListener('click', () => saveEditedPdf(true));

function drawShapePreview(context, annotation) {
  context.strokeStyle = annotation.color || '#ed2020'; context.lineWidth = annotation.brushSize || 3;
  const x = annotation.x, y = annotation.y, w = annotation.width, h = annotation.height;
  if (annotation.shape === 'ellipse') { context.beginPath(); context.ellipse(x + w / 2, y + h / 2, Math.max(w / 2, 1), Math.max(h / 2, 1), 0, 0, Math.PI * 2); context.stroke(); return; }
  if (annotation.shape === 'line' || annotation.shape === 'arrow') { context.beginPath(); context.moveTo(x, y + h); context.lineTo(x + w, y); context.stroke(); if (annotation.shape === 'arrow') { const angle = Math.atan2(-h, w), endX = x + w, endY = y; context.beginPath(); context.moveTo(endX, endY); context.lineTo(endX - 14 * Math.cos(angle - .45), endY - 14 * Math.sin(angle - .45)); context.moveTo(endX, endY); context.lineTo(endX - 14 * Math.cos(angle + .45), endY - 14 * Math.sin(angle + .45)); context.stroke(); } return; }
  if (annotation.shape === 'triangle') { context.beginPath(); context.moveTo(x + w / 2, y); context.lineTo(x + w, y + h); context.lineTo(x, y + h); context.closePath(); context.stroke(); return; }
  if (annotation.shape === 'freehand' && annotation.points?.length > 1) { context.beginPath(); annotation.points.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y)); context.stroke(); return; }
  context.strokeRect(x, y, w, h);
}

function hexToPdfRgb(hex) { const color = hexToRgb(hex || '#ed2020'); return rgb(color.r, color.g, color.b); }

async function detectScannedTextAutomatically(pageId, canvas, renderScale) {
  let worker = null;
  try {
    worker = await createWorker('eng', 1);
    const result = await worker.recognize(canvas);
    const detectedWords = (result.data.words || []).filter(word => word.text?.trim() && word.confidence >= 35).map(word => ({
      x: word.bbox.x0 / renderScale,
      y: word.bbox.y0 / renderScale,
      width: (word.bbox.x1 - word.bbox.x0) / renderScale,
      height: (word.bbox.y1 - word.bbox.y0) / renderScale,
      baselineY: word.bbox.y1 / renderScale,
      fontSize: (word.bbox.y1 - word.bbox.y0) / renderScale,
      font: 'Helvetica',
      text: word.text,
      source: 'ocr'
    }));
    if (editorPage?.id !== pageId) return;
    ocrWords = detectedWords;
    editorTextRects = editorTextRects.concat(detectedWords);
    editorTextBlocks = buildEditorTextBlocks(editorTextRects);
    await renderOcrTextLayer(detectedWords, editorViewport);
    if (detectedWords.length) showToast(`${detectedWords.length} scanned text regions ready to select`);
  } catch (error) {
    console.error(error);
    showToast('Could not recognize scanned text for selection');
  } finally {
    if (worker) await worker.terminate();
  }
}

async function navigateEditorPage(offset) {
  const nextIndex = editorPageIndex + offset;
  if (nextIndex < 0 || nextIndex >= state.pages.length) return;
  pageAnnotations.set(editorPage.id, editorAnnotations);
  editorPageIndex = nextIndex;
  editorPage = state.pages[editorPageIndex];
  editorAnnotations = pageAnnotations.get(editorPage.id) || [];
  selectedAnnotation = null; annotationHistory = [];
  await renderEditorPage();
}
document.querySelector('#previousEditorPage').addEventListener('click', () => navigateEditorPage(-1));
document.querySelector('#nextEditorPage').addEventListener('click', () => navigateEditorPage(1));

document.querySelector('#selectTool').addEventListener('click', () => {
  setEditorTextLayerEnabled(true);
  editorTool = null; document.querySelectorAll('[data-edit-tool]').forEach(item => item.classList.remove('active')); document.querySelector('#selectTool').classList.add('active');
});

document.querySelector('#canvasContextBar').addEventListener('pointerdown', event => event.preventDefault());
document.querySelectorAll('[data-format]').forEach(button => button.addEventListener('click', () => {
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (button.dataset.format === 'bold') {
      ensureInlineTextHistory();
      editor.dataset.bold = editor.dataset.bold !== 'true' ? 'true' : 'false';
      editor.style.fontWeight = editor.dataset.bold === 'true' ? 'bold' : 'normal';
    }
    if (button.dataset.format === 'italic') {
      ensureInlineTextHistory();
      editor.dataset.italic = editor.dataset.italic !== 'true' ? 'true' : 'false';
      editor.style.fontStyle = editor.dataset.italic === 'true' ? 'italic' : 'normal';
    }
    if (['left', 'center', 'right'].includes(button.dataset.format)) {
      if (editor.dataset.align !== button.dataset.format) ensureInlineTextHistory();
      editor.dataset.align = button.dataset.format;
      editor.style.textAlign = button.dataset.format;
    }
    syncInlineTextLayout(editor);
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
    return;
  }
  if (selectedAnnotation?.type !== 'text') return;
  pushHistory();
  if (button.dataset.format === 'bold') selectedAnnotation.bold = !selectedAnnotation.bold;
  if (button.dataset.format === 'italic') selectedAnnotation.italic = !selectedAnnotation.italic;
  if (['left', 'center', 'right'].includes(button.dataset.format)) selectedAnnotation.align = button.dataset.format;
  redrawOverlay();
}));

document.querySelector('#textFont').addEventListener('change', event => {
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (editor.dataset.font !== event.target.value) ensureInlineTextHistory();
    editor.dataset.font = event.target.value;
    editor.style.fontFamily = canvasFontName(event.target.value);
    syncInlineTextLayout(editor);
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
  }
  else if (selectedAnnotation?.type === 'text') { pushHistory(); selectedAnnotation.font = event.target.value; redrawOverlay(); }
});
document.querySelector('#textSpacing').addEventListener('change', event => {
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (Number(editor.dataset.spacing) !== Number(event.target.value)) ensureInlineTextHistory();
    editor.dataset.spacing = event.target.value;
    editor.style.letterSpacing = `${event.target.value}px`;
    syncInlineTextLayout(editor);
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
  }
  else if (selectedAnnotation?.type === 'text') { pushHistory(); selectedAnnotation.spacing = Number(event.target.value); redrawOverlay(); }
});
document.querySelector('#textAlign').addEventListener('change', event => {
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (editor.dataset.align !== event.target.value) ensureInlineTextHistory();
    editor.dataset.align = event.target.value;
    editor.style.textAlign = event.target.value;
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
  }
  else if (selectedAnnotation?.type === 'text') { pushHistory(); selectedAnnotation.align = event.target.value; redrawOverlay(); }
});
document.querySelector('#editColor').addEventListener('change', event => {
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (editor.dataset.color !== event.target.value) ensureInlineTextHistory();
    editor.dataset.color = event.target.value;
    editor.style.color = event.target.value;
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
  }
  else if (selectedAnnotation) { pushHistory(); selectedAnnotation.color = event.target.value; redrawOverlay(); }
});
document.querySelector('#textSize').addEventListener('change', event => {
  const size = Math.max(6, Number(event.target.value));
  const editor = document.querySelector('#textEditor');
  if (!editor.hidden) {
    if (Number(editor.dataset.size) !== size) ensureInlineTextHistory();
    editor.dataset.size = size;
    editor.style.fontSize = `${size}px`;
    editor.style.lineHeight = `${size * 1.2}px`;
    editor.dataset.minHeight = String(size * 1.2);
    syncInlineTextLayout(editor);
    updateInlineTextDraft(editor);
    redrawOverlay();
    editor.focus();
  } else if (selectedAnnotation?.type === 'text') {
    pushHistory();
    selectedAnnotation.size = size;
    selectedAnnotation.lineHeight = size * 1.2;
    redrawOverlay();
  }
});

async function fillSelectedForm() {
  const chosen = selectedPages();
  if (chosen.length !== 1) return showToast('Select one PDF page to fill');
  const source = state.documents.find(document => document.id === chosen[0].sourceId);
  const pdf = await PDFDocument.load(source.bytes.slice(0));
  const form = pdf.getForm();
  const fields = form.getFields();
  const container = document.querySelector('#formFields');
  container.innerHTML = '';
  if (!fields.length) { container.innerHTML = '<p>This PDF has no fillable form fields.</p>'; }
  fields.forEach((field, index) => {
    const row = document.createElement('label'); row.innerHTML = `${field.getName()} <input data-form-field="${index}" value="${field.getText?.() || ''}">`;
    container.appendChild(row);
  });
  document.querySelector('#formDialog').showModal();
}

document.querySelector('#fillForm').addEventListener('click', fillSelectedForm);
document.querySelector('#closeForm').addEventListener('click', () => document.querySelector('#formDialog').close());
document.querySelector('#saveForm').addEventListener('click', async () => {
  const chosen = selectedPages();
  const source = state.documents.find(document => document.id === chosen[0].sourceId);
  const output = await PDFDocument.load(source.bytes.slice(0));
  const fields = output.getForm().getFields();
  document.querySelectorAll('[data-form-field]').forEach(input => {
    const field = fields[Number(input.dataset.formField)];
    if (field.constructor.name === 'PDFTextField') field.setText(input.value);
    if (field.constructor.name === 'PDFCheckBox') field.check();
  });
  await downloadPdf(output, 'pdf-studio-filled.pdf');
  document.querySelector('#formDialog').close(); showToast('Filled PDF downloaded');
});

workspaceRestorePromise = restoreWorkspace();
