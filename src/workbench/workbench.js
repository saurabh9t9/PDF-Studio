import {
  countToolsByCategory,
  filterTools,
  getCategoryLabel,
  getToolById,
  HOME_TOOL_GROUPS,
  loadFavoriteTools,
  loadRecentTools,
  recordRecentTool,
  saveFavoriteTools,
  TOOL_CATALOG,
  TOOL_CATEGORIES
} from '../tools/toolCatalog.js';
import { toolIcon } from '../tools/icons.js';
import { animateDialogOpen } from '../editor/motion.js';
import { createHistoryStack } from '../tools/undoHistory.js';
import {
  clearAllLocalData,
  deleteWorkEntry,
  listWorkSummaries,
  renameWorkEntry,
  setWorkStatus
} from '../persistence/workspacePersistence.js';
import {
  applyImageOrQrWatermark,
  applyScanEnhancementToCanvas,
  buildBookletPdf,
  detectCanvasSkewAngle,
  enhanceAndDeskewPdf,
  extractPdfCompareText,
  generateQrCodeDataUrl,
  renderVisualComparePage,
  resizePdfPages,
  runBatchProcess,
  runStandaloneOcr,
  splitPdfByBookmarks,
  splitPdfByCustomRanges
} from '../tools/advancedOps.js';
import {
  applyBatesNumbering,
  applyOverlayPdf,
  buildImagesZip,
  buildNUpPdf,
  convertPdfToGrayscale,
  detectBlankPages,
  extractImagesFromPdf,
  formatBatesNumber,
  splitPdfByCount,
  splitPdfBySize
} from '../tools/pageOps.js';
import {
  htmlToPdfBytes,
  imagesToPdfBytes,
  markdownToPdfBytes,
  pdfToCsv,
  pdfToDocxBytes,
  textToPdfBytes
} from '../tools/converters.js';
import {
  flattenPdfBytes,
  protectPdfBytes,
  sanitizePdfBytes,
  unlockFormFieldsBytes,
  unlockPdfBytes
} from '../tools/security.js';
import { inspectPdfDiagnostics, readPdfBookmarks, writePdfBookmarks } from '../tools/diagnostics.js';
import {
  autoArrangeGraph,
  connectNodes,
  createDefaultPipelineGraph,
  disconnectEdge,
  getStepDef,
  loadPipelinePresets,
  PIPELINE_GROUPS,
  PIPELINE_STEPS,
  runPipelineGraph,
  savePipelinePresets,
  summarizeNodeParams,
  validatePipelineGraph
} from '../tools/pipeline.js';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

function outputLabel(kind) {
  const map = {
    workspace: 'PDF file',
    pdf: 'PDF file',
    zip: 'ZIP archive',
    images: 'PNG images',
    txt: 'Text file',
    csv: 'CSV table',
    docx: 'DOCX file',
    report: 'Report'
  };
  return map[kind] || 'PDF file';
}

export function initWorkbench(api) {
  let heroCategory = 'all';
  let heroSpecialView = null; // null | 'recent' | 'favorites' | 'works'
  let heroQuery = '';
  let drawerCategory = 'all';
  let drawerQuery = '';
  let favoriteTools = loadFavoriteTools();
  let recentTools = loadRecentTools();
  let worksList = [];
  let worksQuery = '';
  let worksFilter = 'all'; // 'all' | 'draft' | 'saved'
  let worksTypeFilter = 'all'; // 'all' | 'document' | 'edit' | 'organize' | 'pipeline'
  let worksSort = 'newest'; // 'newest' | 'oldest' | 'title' | 'pages'
  let pendingToolAfterImport = null;
  let extractedImages = [];
  let blankCandidates = [];
  let bookmarksDraft = [];
  let lastCsvResult = null;
  let lastDiagnostics = null;
  let pipelineGraph = createDefaultPipelineGraph();
  let pipelineImages = [];
  let pipelineNodeStatus = {}; // nodeId -> 'running' | 'done' | 'error'
  let pipelineRunLog = [];
  let pipelineRunError = '';
  let pipelineNodeCounter = 1;
  let pipePaletteOpen = false;
  let pipeInspectorOpen = window.innerWidth > 1080;
  let pipeParamSnapshotPushed = false;
  let pipeActiveWire = null; // { fromId, startX, startY, currX, currY }
  const pipelineHistory = createHistoryStack({ maxDepth: 40 });
  let overlayFileBytes = null;
  let overlayFileName = '';
  let createImagesQueue = [];
  let unlockSourceBytes = null;
  let unlockSourceName = '';

  function cloneGraph(graph) {
    return {
      nodes: (graph?.nodes || []).map(n => ({ ...n, params: { ...(n.params || {}) } })),
      edges: (graph?.edges || []).map(e => ({ ...e })),
      selectedNodeId: graph?.selectedNodeId || null
    };
  }

  function pushPipelineUndo(label = 'Edit pipeline') {
    pipelineHistory.push(cloneGraph(pipelineGraph), label);
    syncPipelineUndoButtons();
  }

  function syncPipelineUndoButtons() {
    const undoBtn = document.querySelector('#pipeUndoBtn');
    const redoBtn = document.querySelector('#pipeRedoBtn');
    if (undoBtn) {
      undoBtn.disabled = !pipelineHistory.canUndo();
      undoBtn.title = pipelineHistory.canUndo()
        ? `Undo: ${pipelineHistory.peekUndoLabel()} (Ctrl+Z)`
        : 'Nothing to undo';
    }
    if (redoBtn) {
      redoBtn.disabled = !pipelineHistory.canRedo();
      redoBtn.title = pipelineHistory.canRedo()
        ? `Redo: ${pipelineHistory.peekRedoLabel()} (Ctrl+Shift+Z)`
        : 'Nothing to redo';
    }
  }

  function undoPipeline() {
    const entry = pipelineHistory.undo(cloneGraph(pipelineGraph));
    if (!entry) {
      api.showToast('Nothing to undo in pipeline');
      return false;
    }
    pipelineGraph = cloneGraph(entry.snapshot);
    renderPipelineView();
    api.showToast(entry.label ? `Undid: ${entry.label}` : 'Undid pipeline change');
    return true;
  }

  function redoPipeline() {
    const entry = pipelineHistory.redo(cloneGraph(pipelineGraph));
    if (!entry) {
      api.showToast('Nothing to redo in pipeline');
      return false;
    }
    pipelineGraph = cloneGraph(entry.snapshot);
    renderPipelineView();
    api.showToast(entry.label ? `Redid: ${entry.label}` : 'Redid pipeline change');
    return true;
  }

  function toggleFavoriteTool(toolId) {
    const set = new Set(favoriteTools);
    if (set.has(toolId)) set.delete(toolId);
    else set.add(toolId);
    favoriteTools = [...set];
    saveFavoriteTools(favoriteTools);
    renderHeroCatalog();
  }

  // Mount workbench tool modal + quick finder into document.body
  const modalHost = document.createElement('div');
  modalHost.id = 'workbenchModals';
  modalHost.innerHTML = `
    <dialog id="wbToolDialog" class="wb-dialog" aria-labelledby="wbToolTitle">
      <div class="wb-dialog-shell">
        <div class="wb-dialog-head">
          <div class="wb-dialog-head-text">
            <h2 id="wbToolTitle">Tool</h2>
            <p id="wbToolSubtitle" class="wb-dialog-sub"></p>
          </div>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" id="wbToolClose" aria-label="Close tool dialog">×</button>
        </div>
        <div id="wbToolBody" class="wb-dialog-body"></div>
        <div id="wbToolStatus" class="wb-dialog-status hidden" role="status" aria-live="polite"></div>
        <div id="wbToolFoot" class="wb-dialog-foot"></div>
      </div>
    </dialog>

    <dialog id="wbQuickFindDialog" class="wb-dialog wb-quickfind" aria-label="Quick find tools">
      <div class="wb-dialog-shell">
        <div class="wb-quickfind-bar">
          ${toolIcon('search', 16)}
          <input id="wbQuickFindInput" type="search" placeholder="Jump to any tool or action..." aria-label="Search tools">
          <button type="button" class="btn btn-ghost btn-sm" id="wbQuickFindClose">Esc</button>
        </div>
        <div id="wbQuickFindList" class="wb-quickfind-list"></div>
      </div>
    </dialog>
  `;
  document.body.appendChild(modalHost);

  const wbDialog = document.querySelector('#wbToolDialog');
  const wbTitle = document.querySelector('#wbToolTitle');
  const wbSubtitle = document.querySelector('#wbToolSubtitle');
  const wbBody = document.querySelector('#wbToolBody');
  const wbStatus = document.querySelector('#wbToolStatus');
  const wbFoot = document.querySelector('#wbToolFoot');
  const quickFindDialog = document.querySelector('#wbQuickFindDialog');
  const quickFindInput = document.querySelector('#wbQuickFindInput');
  const quickFindList = document.querySelector('#wbQuickFindList');

  function setStatus(message, tone = 'info') {
    if (!message) {
      wbStatus.classList.add('hidden');
      wbStatus.textContent = '';
      wbStatus.dataset.tone = '';
      return;
    }
    wbStatus.textContent = message;
    wbStatus.dataset.tone = tone;
    wbStatus.classList.remove('hidden');
  }

  function closeModal() {
    setStatus('');
    if (wbDialog.open) wbDialog.close();
  }

  function openModal({ title, subtitle = '', bodyHtml = '', footHtml = '', wide = false, fullscreen = false }) {
    wbDialog.classList.toggle('is-wide', wide && !fullscreen);
    wbDialog.classList.toggle('is-fullscreen', fullscreen);
    wbTitle.textContent = title;
    wbSubtitle.textContent = subtitle;
    wbSubtitle.classList.toggle('hidden', !subtitle);
    wbBody.innerHTML = bodyHtml;
    wbFoot.innerHTML = footHtml;
    wbFoot.classList.toggle('hidden', !footHtml);
    setStatus('');
    if (!wbDialog.open) wbDialog.showModal();
    animateDialogOpen(wbDialog);
  }

  document.querySelector('#wbToolClose').addEventListener('click', closeModal);
  wbDialog.addEventListener('click', event => {
    if (event.target === wbDialog) closeModal();
  });

  // ==================== Description-Only Modal ====================
  function openDescriptionModal(toolId) {
    const tool = getToolById(toolId);
    if (!tool) return;
    openModal({
      title: tool.label,
      subtitle: '',
      bodyHtml: `<p class="tool-desc-only">${esc(tool.fullDescription || tool.summary)}</p>`,
      footHtml: `<button type="button" class="btn btn-secondary" id="toolDescCloseBtn">Close</button>`
    });
    wbBody.parentElement.querySelector('#toolDescCloseBtn')?.addEventListener('click', closeModal);
  }

  // ==================== App Info Modal ====================
  function openAppInfo() {
    const categories = TOOL_CATEGORIES.filter(cat => cat.id !== 'all');
    const groupedFeaturesHtml = categories.map(cat => {
      const items = TOOL_CATALOG.filter(tool => tool.category === cat.id);
      if (!items.length) return '';
      return `
        <div class="app-info-cat-group">
          <div class="app-info-cat-head">
            <span class="tool-cat-tag" data-cat="${esc(cat.id)}">${esc(cat.label)}</span>
            <span class="app-info-cat-count">${items.length} ${items.length === 1 ? 'tool' : 'tools'}</span>
          </div>
          <div class="app-info-tool-list">
            ${items.map(tool => {
              const outKind = esc(tool.outputKind || 'pdf');
              return `
                <div class="app-info-tool-row">
                  <span class="tool-card-icon app-info-tool-icon" data-cat="${esc(cat.id)}">${toolIcon(tool.icon, 15)}</span>
                  <div class="app-info-tool-copy">
                    <strong>${esc(tool.label)}</strong>
                    <span>${esc(tool.summary)}</span>
                    <div class="app-info-tool-io">
                      <span class="app-info-io-in">Input: ${esc(tool.inputs || 'PDF')}</span>
                      <span class="tool-out-tag" data-out="${outKind}">${esc(outputLabel(tool.outputKind))}</span>
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');

    const bodyHtml = `
      <div class="app-info-wrap">
        <section class="app-info-hero">
          <div class="app-info-hero-copy">
            <span class="app-info-kicker">About PDF Studio</span>
            <h3>Private, browser-based PDF workspace</h3>
            <p>Organize, edit, convert, secure, inspect, and automate PDF documents directly on your device—with zero server uploads, no account required, and ${TOOL_CATALOG.length} built-in local tools.</p>
          </div>
          <div class="app-info-stats">
            <div class="app-info-stat">
              <strong>${TOOL_CATALOG.length}</strong>
              <span>Tools</span>
            </div>
            <div class="app-info-stat">
              <strong>0</strong>
              <span>Uploads</span>
            </div>
            <div class="app-info-stat">
              <strong>100%</strong>
              <span>Local</span>
            </div>
          </div>
        </section>

        <section class="app-info-section">
          <h4>1. What It Does</h4>
          <div class="app-info-grid-3">
            <div class="app-info-card">
              <strong>Organize Mode</strong>
              <p>Arrange pages visually across one or multiple merged files. Reorder, rotate, duplicate, insert blank pages, delete ranges, and crop with Undo/Redo.</p>
            </div>
            <div class="app-info-card">
              <strong>Edit Mode</strong>
              <p>Edit native text lines inline, add text boxes, highlights, shapes, freehand drawings, images, signatures, stamps, watermarks, redactions, and fill AcroForm fields.</p>
            </div>
            <div class="app-info-card">
              <strong>Pipeline &amp; Works</strong>
              <p>Wire multi-step automated workflows visually (reverse, Bates, sanitize, flatten, grayscale, compress, encrypt) and save drafts or reusable presets locally.</p>
            </div>
          </div>
        </section>

        <section class="app-info-section">
          <h4>2. Supported Uploads &amp; Inputs</h4>
          <div class="app-info-grid-2">
            <div class="app-info-card">
              <strong>Main Workspace Import</strong>
              <ul class="app-info-list">
                <li><strong>PDF</strong> (.pdf) — single or multiple files merged together</li>
                <li><strong>Word</strong> (.docx) — converted locally into editable PDF pages</li>
                <li><strong>Images</strong> (.png, .jpg / .jpeg, .webp) — turned into PDF pages</li>
              </ul>
            </div>
            <div class="app-info-card">
              <strong>Tool-Specific Inputs</strong>
              <ul class="app-info-list">
                <li><strong>Encrypted PDF</strong> — for Unlock PDF (with known password)</li>
                <li><strong>AcroForm PDFs</strong> — for Fill, Flatten, or Unlock Forms</li>
                <li><strong>Second PDF</strong> — for Compare PDFs and Overlay / Underlay</li>
                <li><strong>TXT, MD, HTML</strong> — for Text / Markdown / HTML to PDF</li>
                <li><strong>PNG / JPG / WebP</strong> — for image overlays and uploaded signatures</li>
              </ul>
            </div>
          </div>
        </section>

        <section class="app-info-section">
          <h4>3. Types of Output</h4>
          <div class="app-info-outputs">
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="pdf">PDF file</span>
              <span>Merged, organized, edited, compressed, encrypted, unlocked, sanitized, flattened, watermarked, Bates-numbered, N-up, overlay, or grayscale PDFs</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="zip">ZIP archive</span>
              <span>Split PDF chunks by count or target size, and batches of extracted embedded images</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="images">PNG images</span>
              <span>High-resolution rasterized page exports</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="txt">Text file</span>
              <span>Extracted UTF-8 plain text (.txt) across document pages</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="csv">CSV table</span>
              <span>Structured row/column data (.csv) ready for Excel or Sheets</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="docx">DOCX file</span>
              <span>Editable Word (.docx) document generated from PDF text</span>
            </div>
            <div class="app-info-out-item">
              <span class="tool-out-tag" data-out="report">Report</span>
              <span>PDF diagnostics summary (JSON export) and document comparison diffs</span>
            </div>
          </div>
        </section>

        <section class="app-info-section">
          <h4>4. All Features Present (${TOOL_CATALOG.length})</h4>
          <div class="app-info-cats">
            ${groupedFeaturesHtml}
          </div>
        </section>

        <section class="app-info-section">
          <h4>5. Security &amp; Privacy Details</h4>
          <div class="app-info-grid-2">
            <div class="app-info-card app-info-security-card">
              <strong>Zero Uploads &amp; Local Processing</strong>
              <ul class="app-info-list">
                <li>All parsing, rendering, conversion, encryption, and editing run inside your browser using local WebAssembly/JavaScript libraries.</li>
                <li>Files, text, signatures, and passwords never leave your device or touch any external server.</li>
                <li>No analytics trackers, no ads, and no third-party cloud storage.</li>
              </ul>
            </div>
            <div class="app-info-card app-info-security-card">
              <strong>Storage &amp; Built-in Protection</strong>
              <ul class="app-info-list">
                <li><strong>IndexedDB</strong> stores only local saved Works, drafts, and workspace snapshots in this browser.</li>
                <li><strong>localStorage</strong> keeps lightweight UI preferences (theme, favorites, recent tools, pipeline presets).</li>
                <li>Includes AES-256 / RC4 encryption, decryption, redaction, metadata &amp; JavaScript sanitization, and form flattening.</li>
              </ul>
            </div>
          </div>
        </section>

        <section class="app-info-section">
          <h4>6. Information Required</h4>
          <div class="app-info-card">
            <ul class="app-info-list">
              <li><strong>No account or personal details needed:</strong> no email, login, sign-up, or API keys are ever required.</li>
              <li><strong>Only the files you select:</strong> choose or drop local documents to begin working.</li>
              <li><strong>Optional tool-specific details:</strong> document passwords when locking or unlocking a PDF, a second PDF for Compare or Overlay/Underlay, custom text/stamps/signatures when marking up pages, and preferred page ranges or export settings.</li>
            </ul>
          </div>
        </section>

        <section class="app-info-section">
          <h4>7. Local Data &amp; Reset</h4>
          <div class="app-info-card app-info-danger-card">
            <div class="app-info-reset-row">
              <div>
                <strong>Clear all local data</strong>
                <p>Permanently remove all saved Works, drafts, workspace snapshots, favorites, recent tools, pipeline presets, and theme preference stored in this browser.</p>
              </div>
              <div class="app-info-reset-actions" id="appInfoResetActions">
                <button type="button" class="btn btn-danger-outline btn-sm" id="appInfoClearDataBtn">
                  ${toolIcon('trash', 14)}
                  <span>Clear local data</span>
                </button>
              </div>
            </div>
            <div id="appInfoClearConfirm" class="app-info-confirm hidden">
              <span>This cannot be undone. Erase everything stored locally?</span>
              <div class="app-info-confirm-btns">
                <button type="button" class="btn btn-secondary btn-sm" id="appInfoClearCancelBtn">Cancel</button>
                <button type="button" class="btn btn-danger-solid btn-sm" id="appInfoClearConfirmBtn">Yes, erase all</button>
              </div>
            </div>
          </div>
        </section>
      </div>
    `;

    openModal({
      title: 'About PDF Studio',
      subtitle: 'Features, supported files, outputs, security, and requirements',
      bodyHtml,
      footHtml: '',
      fullscreen: true
    });

    const clearBtn = document.querySelector('#appInfoClearDataBtn');
    const confirmBox = document.querySelector('#appInfoClearConfirm');
    const cancelBtn = document.querySelector('#appInfoClearCancelBtn');
    const confirmBtn = document.querySelector('#appInfoClearConfirmBtn');

    clearBtn?.addEventListener('click', () => {
      confirmBox?.classList.remove('hidden');
      clearBtn.classList.add('hidden');
    });
    cancelBtn?.addEventListener('click', () => {
      confirmBox?.classList.add('hidden');
      clearBtn?.classList.remove('hidden');
    });
    confirmBtn?.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Clearing...';
      try {
        await clearAllLocalData();
        favoriteTools = [];
        recentTools = [];
        worksList = [];
        api.onLocalDataCleared?.();
        renderHeroCatalog();
        renderDrawerTools();
        renderFilesPanel();
        closeModal();
        api.showToast('All local data cleared.');
      } catch (err) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Yes, erase all';
        api.showToast(err.message || 'Could not clear local data.');
      }
    });
  }

  // ==================== Works Helpers ====================
  function formatRelativeTime(timestamp) {
    const diffMs = Math.max(0, Date.now() - (Number(timestamp) || 0));
    const sec = Math.floor(diffMs / 1000);
    if (sec < 45) return 'Just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day}d ago`;
    return new Date(Number(timestamp)).toLocaleDateString();
  }

  async function refreshWorks() {
    try {
      worksList = await listWorkSummaries();
    } catch {
      worksList = [];
    }
    renderWorksBar();
    renderHeroCatalog();
  }

  function openRenameWorkModal(work) {
    openModal({
      title: 'Rename work',
      subtitle: 'Update the display name saved locally in your browser.',
      bodyHtml: `
        <form id="wbRenameWorkForm" class="wb-form-stack">
          <label class="wb-field">
            <span>Work title</span>
            <input id="wbRenameWorkInput" type="text" maxlength="120" value="${esc(work.title)}" required>
          </label>
        </form>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="wbRenameWorkCancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="wbRenameWorkSave">Save name</button>
      `
    });
    const input = wbBody.querySelector('#wbRenameWorkInput');
    input?.focus();
    input?.select();

    const submit = async () => {
      const next = input?.value?.trim();
      if (!next) return;
      await renameWorkEntry(work.id, next);
      closeModal();
      api.showToast('Work renamed');
      await refreshWorks();
    };
    wbBody.querySelector('#wbRenameWorkForm')?.addEventListener('submit', e => {
      e.preventDefault();
      submit();
    });
    wbBody.parentElement.querySelector('#wbRenameWorkSave')?.addEventListener('click', submit);
    wbBody.parentElement.querySelector('#wbRenameWorkCancel')?.addEventListener('click', closeModal);
  }

  function openDeleteWorkModal(work) {
    openModal({
      title: 'Delete saved work?',
      subtitle: 'This permanently removes the local draft from your browser.',
      bodyHtml: `<p class="tool-desc-only">Delete <strong>${esc(work.title)}</strong> (${work.pageCount} ${work.pageCount === 1 ? 'page' : 'pages'})? Your original file on disk will not be affected.</p>`,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="wbDelWorkCancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="wbDelWorkConfirm">Delete</button>
      `
    });
    wbBody.parentElement.querySelector('#wbDelWorkCancel')?.addEventListener('click', closeModal);
    wbBody.parentElement.querySelector('#wbDelWorkConfirm')?.addEventListener('click', async () => {
      await deleteWorkEntry(work.id);
      api.onWorkDeleted?.(work.id);
      closeModal();
      api.showToast('Work deleted');
      await refreshWorks();
    });
  }

  function getCombinedWorks() {
    const docItems = worksList.map(w => ({
      ...w,
      kind: 'document',
      searchText: `${w.title} ${w.status} ${w.mode === 'edit' ? 'edit editor' : 'organize pages'} document pdf`.toLowerCase()
    }));
    const presets = loadPipelinePresets();
    const pipeItems = presets.map((preset, idx) => {
      const nodeCount = Array.isArray(preset.nodes) ? preset.nodes.length : 0;
      const stepLabels = (preset.nodes || [])
        .map(n => getStepDef(n.toolId)?.label || n.toolId)
        .filter(Boolean);
      const updatedAt = Number(preset.updatedAt) || 0;
      return {
        kind: 'pipeline',
        presetIndex: idx,
        id: `pipeline-preset-${idx}`,
        title: preset.name || `Flow (${nodeCount} nodes)`,
        status: 'saved',
        mode: 'pipeline',
        pageCount: 0,
        fileCount: 0,
        nodeCount,
        stepLabels,
        updatedAt,
        searchText: `${preset.name || ''} pipeline flow batch workflow ${stepLabels.join(' ')}`.toLowerCase()
      };
    });
    return [...docItems, ...pipeItems];
  }

  function sortWorksItems(items) {
    const list = [...items];
    if (worksSort === 'oldest') {
      list.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    } else if (worksSort === 'title') {
      list.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' }));
    } else if (worksSort === 'pages') {
      list.sort((a, b) => (b.pageCount || b.nodeCount || 0) - (a.pageCount || a.nodeCount || 0));
    } else {
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return list;
  }

  function filterWorksItems(items) {
    const tokens = worksQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return sortWorksItems(items.filter(item => {
      if (worksFilter !== 'all' && item.status !== worksFilter) return false;
      if (worksTypeFilter === 'document' && item.kind !== 'document') return false;
      if (worksTypeFilter === 'edit' && !(item.kind === 'document' && item.mode === 'edit')) return false;
      if (worksTypeFilter === 'organize' && !(item.kind === 'document' && item.mode === 'organize')) return false;
      if (worksTypeFilter === 'pipeline' && item.kind !== 'pipeline') return false;
      if (tokens.length && !tokens.every(tok => item.searchText.includes(tok))) return false;
      return true;
    }));
  }

  function openRenamePipelineModal(presetIndex, currentTitle) {
    openModal({
      title: 'Rename pipeline',
      subtitle: 'Update the name of this saved pipeline flow.',
      bodyHtml: `
        <form id="wbRenamePipeForm" class="wb-form-stack">
          <label class="wb-field">
            <span>Pipeline title</span>
            <input id="wbRenamePipeInput" type="text" maxlength="120" value="${esc(currentTitle)}" required>
          </label>
        </form>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="wbRenamePipeCancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="wbRenamePipeSave">Save name</button>
      `
    });
    const input = wbBody.querySelector('#wbRenamePipeInput');
    input?.focus();
    input?.select();

    const submit = () => {
      const nextName = input?.value?.trim();
      if (!nextName) return;
      const presets = loadPipelinePresets();
      if (!presets[presetIndex]) return;
      presets[presetIndex] = { ...presets[presetIndex], name: nextName, updatedAt: Date.now() };
      savePipelinePresets(presets);
      closeModal();
      api.showToast('Pipeline renamed');
      refreshWorks();
    };
    wbBody.querySelector('#wbRenamePipeForm')?.addEventListener('submit', e => {
      e.preventDefault();
      submit();
    });
    wbBody.parentElement.querySelector('#wbRenamePipeSave')?.addEventListener('click', submit);
    wbBody.parentElement.querySelector('#wbRenamePipeCancel')?.addEventListener('click', closeModal);
  }

  function openDeletePipelineModal(presetIndex, title) {
    openModal({
      title: 'Delete saved pipeline?',
      subtitle: 'This removes the saved flow from your browser.',
      bodyHtml: `<p class="tool-desc-only">Delete <strong>${esc(title)}</strong>?</p>`,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="wbDelPipeCancel">Cancel</button>
        <button type="button" class="btn btn-danger" id="wbDelPipeConfirm">Delete</button>
      `
    });
    wbBody.parentElement.querySelector('#wbDelPipeCancel')?.addEventListener('click', closeModal);
    wbBody.parentElement.querySelector('#wbDelPipeConfirm')?.addEventListener('click', () => {
      const presets = loadPipelinePresets();
      presets.splice(presetIndex, 1);
      savePipelinePresets(presets);
      closeModal();
      api.showToast('Pipeline deleted');
      refreshWorks();
    });
  }

  function openPipelineFromWorks(presetIndex) {
    const preset = loadPipelinePresets()[presetIndex];
    if (!preset) return;
    pushPipelineUndo('Load saved pipeline');
    pipelineGraph = {
      nodes: (preset.nodes || []).map(n => ({ ...n, params: { ...(n.params || {}) } })),
      edges: (preset.edges || []).map(e => ({ ...e })),
      selectedNodeId: preset.nodes?.[0]?.id || null
    };
    api.openPipelineMode?.();
    renderPipelineView();
    api.showToast(`Opened "${preset.name || 'pipeline'}"`);
  }

  function renderWorksBar() {
    const barEl = document.querySelector('#heroWorksBar');
    if (!barEl) return;
    const allItems = sortWorksItems(getCombinedWorks());
    if (!allItems.length || heroSpecialView === 'works') {
      barEl.classList.add('hidden');
      barEl.innerHTML = '';
      return;
    }

    const activeId = api.getActiveWorkId?.();
    const recent = allItems.slice(0, 4);
    barEl.classList.remove('hidden');
    barEl.innerHTML = `
      <div class="works-bar-head">
        <div class="works-bar-title">
          ${toolIcon('files', 15)}
          <strong>Works &amp; drafts</strong>
          <span class="works-bar-count tabular">${allItems.length}</span>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" id="worksBarViewAll">View all</button>
      </div>
      <div class="works-bar-strip">
        ${recent.map(item => {
          if (item.kind === 'pipeline') {
            return `
              <div class="works-mini-card">
                <button type="button" class="works-mini-open" data-open-pipe-work="${item.presetIndex}" title="Open ${esc(item.title)}">
                  <div class="works-mini-top">
                    <span class="work-status-badge is-pipeline">Pipeline</span>
                    <span class="works-mini-time tabular">${item.updatedAt ? esc(formatRelativeTime(item.updatedAt)) : 'Flow'}</span>
                  </div>
                  <strong class="works-mini-title">${esc(item.title)}</strong>
                  <span class="works-mini-meta tabular">${item.nodeCount} ${item.nodeCount === 1 ? 'node' : 'nodes'} · Workflow</span>
                </button>
              </div>
            `;
          }
          return `
            <div class="works-mini-card ${activeId && activeId === item.id ? 'is-current' : ''}">
              <button type="button" class="works-mini-open" data-resume-work="${esc(item.id)}" title="Resume ${esc(item.title)}">
                <div class="works-mini-top">
                  <span class="work-status-badge is-${item.status}">${item.status === 'saved' ? 'Saved' : 'Draft'}</span>
                  <span class="works-mini-time tabular">${esc(formatRelativeTime(item.updatedAt))}</span>
                </div>
                <strong class="works-mini-title">${esc(item.title)}</strong>
                <span class="works-mini-meta tabular">${item.pageCount} ${item.pageCount === 1 ? 'page' : 'pages'} · ${item.mode === 'edit' ? 'Editor' : 'Organize'}</span>
              </button>
            </div>
          `;
        }).join('')}
      </div>
    `;

    barEl.querySelector('#worksBarViewAll')?.addEventListener('click', () => {
      heroSpecialView = 'works';
      renderWorksBar();
      renderHeroCatalog();
    });
    barEl.querySelectorAll('[data-resume-work]').forEach(btn => {
      btn.addEventListener('click', () => api.resumeWorkById?.(btn.dataset.resumeWork));
    });
    barEl.querySelectorAll('[data-open-pipe-work]').forEach(btn => {
      btn.addEventListener('click', () => openPipelineFromWorks(Number(btn.dataset.openPipeWork)));
    });
  }

  function renderWorksResults(wrapEl, countEl, allItems) {
    const items = filterWorksItems(allItems);
    const activeId = api.getActiveWorkId?.();
    const hasActiveFilter = Boolean(worksQuery.trim() || worksFilter !== 'all' || worksTypeFilter !== 'all');
    if (countEl) countEl.textContent = `${items.length} ${items.length === 1 ? 'work' : 'works'}`;

    const clearBtn = document.querySelector('#worksSearchClearBtn');
    if (clearBtn) clearBtn.classList.toggle('hidden', !worksQuery.trim());
    const resetTopBtn = document.querySelector('#worksClearAllFilters');
    if (resetTopBtn) resetTopBtn.classList.toggle('hidden', !hasActiveFilter);

    if (!items.length) {
      wrapEl.innerHTML = `
        <div class="catalog-empty">
          <p>${allItems.length ? 'No projects or pipeline drafts match your search and filters.' : 'No saved works or drafts yet. Open a PDF or save a pipeline flow — your progress will automatically appear here.'}</p>
          ${allItems.length ? '<button type="button" class="btn btn-secondary btn-sm" id="worksResetFilter">Reset search &amp; filters</button>' : ''}
        </div>
      `;
      wrapEl.querySelector('#worksResetFilter')?.addEventListener('click', () => {
        worksQuery = '';
        worksFilter = 'all';
        worksTypeFilter = 'all';
        worksSort = 'newest';
        renderWorksGallery(document.querySelector('#heroCatalogGrid'), countEl);
      });
      return;
    }

    wrapEl.innerHTML = `
      <div class="works-gallery-grid">
        ${items.map(work => {
          if (work.kind === 'pipeline') {
            const stepsPreview = work.stepLabels.slice(0, 4).join(' → ');
            return `
              <article class="work-card is-pipeline-card">
                <div class="work-card-head">
                  <span class="work-status-badge is-pipeline">Pipeline</span>
                  <span class="work-card-time tabular">${work.updatedAt ? esc(formatRelativeTime(work.updatedAt)) : 'Saved flow'}</span>
                </div>
                <h4 class="work-card-title">${esc(work.title)}</h4>
                <p class="work-card-meta tabular">${work.nodeCount} ${work.nodeCount === 1 ? 'node' : 'nodes'}${stepsPreview ? ` · ${esc(stepsPreview)}` : ''}</p>
                <div class="work-card-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-open-pipe-work="${work.presetIndex}">Open flow</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-rename-pipe="${work.presetIndex}">Rename</button>
                  <button type="button" class="btn btn-ghost btn-sm work-delete-btn" data-delete-pipe="${work.presetIndex}" aria-label="Delete ${esc(work.title)}">${toolIcon('trash', 14)}</button>
                </div>
              </article>
            `;
          }
          return `
            <article class="work-card ${activeId && activeId === work.id ? 'is-current' : ''}">
              <div class="work-card-head">
                <span class="work-status-badge is-${work.status}">${work.status === 'saved' ? 'Saved' : 'Draft'}</span>
                <span class="work-card-time tabular">${esc(formatRelativeTime(work.updatedAt))}</span>
              </div>
              <h4 class="work-card-title">${esc(work.title)}</h4>
              <p class="work-card-meta tabular">${work.pageCount} ${work.pageCount === 1 ? 'page' : 'pages'} · ${work.fileCount} ${work.fileCount === 1 ? 'file' : 'files'} · Last in ${work.mode === 'edit' ? 'Edit' : 'Organize'}</p>
              <div class="work-card-actions">
                <button type="button" class="btn btn-primary btn-sm" data-resume-work="${esc(work.id)}">Resume</button>
                <button type="button" class="btn btn-secondary btn-sm" data-rename-work="${esc(work.id)}">Rename</button>
                <button type="button" class="btn btn-ghost btn-sm" data-toggle-work-status="${esc(work.id)}" data-next-status="${work.status === 'saved' ? 'draft' : 'saved'}">${work.status === 'saved' ? 'Mark draft' : 'Mark saved'}</button>
                <button type="button" class="btn btn-ghost btn-sm work-delete-btn" data-delete-work="${esc(work.id)}" aria-label="Delete ${esc(work.title)}">${toolIcon('trash', 14)}</button>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;

    wrapEl.querySelectorAll('[data-resume-work]').forEach(btn => {
      btn.addEventListener('click', () => api.resumeWorkById?.(btn.dataset.resumeWork));
    });
    wrapEl.querySelectorAll('[data-open-pipe-work]').forEach(btn => {
      btn.addEventListener('click', () => openPipelineFromWorks(Number(btn.dataset.openPipeWork)));
    });
    wrapEl.querySelectorAll('[data-rename-work]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = worksList.find(w => w.id === btn.dataset.renameWork);
        if (target) openRenameWorkModal(target);
      });
    });
    wrapEl.querySelectorAll('[data-rename-pipe]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.renamePipe);
        const preset = loadPipelinePresets()[idx];
        if (preset) openRenamePipelineModal(idx, preset.name || 'Saved pipeline');
      });
    });
    wrapEl.querySelectorAll('[data-toggle-work-status]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextStatus = btn.dataset.nextStatus;
        await setWorkStatus(btn.dataset.toggleWorkStatus, nextStatus);
        api.showToast(nextStatus === 'saved' ? 'Marked as saved work' : 'Moved to drafts');
        await refreshWorks();
      });
    });
    wrapEl.querySelectorAll('[data-delete-work]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = worksList.find(w => w.id === btn.dataset.deleteWork);
        if (target) openDeleteWorkModal(target);
      });
    });
    wrapEl.querySelectorAll('[data-delete-pipe]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.deletePipe);
        const preset = loadPipelinePresets()[idx];
        if (preset) openDeletePipelineModal(idx, preset.name || 'Saved pipeline');
      });
    });
  }

  function renderWorksGallery(gridEl, countEl) {
    gridEl.classList.remove('is-grouped');
    const allItems = getCombinedWorks();
    const draftCount = allItems.filter(w => w.status === 'draft').length;
    const savedCount = allItems.filter(w => w.status === 'saved').length;
    const docCount = allItems.filter(w => w.kind === 'document').length;
    const editCount = allItems.filter(w => w.kind === 'document' && w.mode === 'edit').length;
    const organizeCount = allItems.filter(w => w.kind === 'document' && w.mode === 'organize').length;
    const pipeCount = allItems.filter(w => w.kind === 'pipeline').length;
    const hasActiveFilter = Boolean(worksQuery.trim() || worksFilter !== 'all' || worksTypeFilter !== 'all');

    gridEl.innerHTML = `
      <div class="works-toolbar-card">
        <div class="works-search-row">
          <label class="works-search-field">
            ${toolIcon('search', 16)}
            <input id="worksSearchInput" type="search" value="${esc(worksQuery)}" placeholder="Search projects, drafts, or pipeline steps..." aria-label="Search saved works and pipeline drafts">
            <button type="button" class="works-search-clear ${worksQuery.trim() ? '' : 'hidden'}" id="worksSearchClearBtn" aria-label="Clear search">×</button>
          </label>
          <select id="worksSortSelect" class="works-sort-select" aria-label="Sort works">
            <option value="newest" ${worksSort === 'newest' ? 'selected' : ''}>Newest first</option>
            <option value="oldest" ${worksSort === 'oldest' ? 'selected' : ''}>Oldest first</option>
            <option value="title" ${worksSort === 'title' ? 'selected' : ''}>Name A–Z</option>
            <option value="pages" ${worksSort === 'pages' ? 'selected' : ''}>Most pages / nodes</option>
          </select>
          <span class="works-results-count tabular" id="worksCountLabel"></span>
        </div>
        <div class="works-filters-row">
          <div class="works-filter-group" role="tablist" aria-label="Filter by status">
            <button type="button" class="works-pill ${worksFilter === 'all' ? 'active' : ''}" data-works-filter="all">All (${allItems.length})</button>
            <button type="button" class="works-pill ${worksFilter === 'draft' ? 'active' : ''}" data-works-filter="draft">Drafts (${draftCount})</button>
            <button type="button" class="works-pill ${worksFilter === 'saved' ? 'active' : ''}" data-works-filter="saved">Saved (${savedCount})</button>
          </div>
          <span class="works-filter-sep" aria-hidden="true"></span>
          <div class="works-filter-group" role="tablist" aria-label="Filter by type">
            <button type="button" class="works-pill ${worksTypeFilter === 'all' ? 'active' : ''}" data-works-type="all">All types</button>
            <button type="button" class="works-pill ${worksTypeFilter === 'document' ? 'active' : ''}" data-works-type="document">Projects (${docCount})</button>
            <button type="button" class="works-pill ${worksTypeFilter === 'edit' ? 'active' : ''}" data-works-type="edit">Edit (${editCount})</button>
            <button type="button" class="works-pill ${worksTypeFilter === 'organize' ? 'active' : ''}" data-works-type="organize">Organize (${organizeCount})</button>
            <button type="button" class="works-pill ${worksTypeFilter === 'pipeline' ? 'active' : ''}" data-works-type="pipeline">Pipelines (${pipeCount})</button>
          </div>
          <button type="button" class="btn btn-ghost btn-sm works-clear-filters ${hasActiveFilter ? '' : 'hidden'}" id="worksClearAllFilters">Clear</button>
        </div>
      </div>
      <div id="worksResultsWrap" class="works-results-wrap"></div>
    `;

    const wrapEl = gridEl.querySelector('#worksResultsWrap');
    const localCountEl = gridEl.querySelector('#worksCountLabel');
    const syncCounts = () => {
      const items = filterWorksItems(allItems);
      const label = `${items.length} ${items.length === 1 ? 'work' : 'works'}`;
      if (localCountEl) localCountEl.textContent = label;
      if (countEl) countEl.textContent = label;
    };

    const searchInput = gridEl.querySelector('#worksSearchInput');
    searchInput?.addEventListener('input', e => {
      worksQuery = e.target.value;
      renderWorksResults(wrapEl, countEl, allItems);
      syncCounts();
    });
    gridEl.querySelector('#worksSearchClearBtn')?.addEventListener('click', () => {
      worksQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      renderWorksResults(wrapEl, countEl, allItems);
      syncCounts();
    });
    gridEl.querySelector('#worksSortSelect')?.addEventListener('change', e => {
      worksSort = e.target.value;
      renderWorksResults(wrapEl, countEl, allItems);
    });
    gridEl.querySelectorAll('[data-works-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        worksFilter = btn.dataset.worksFilter;
        gridEl.querySelectorAll('[data-works-filter]').forEach(b => b.classList.toggle('active', b === btn));
        renderWorksResults(wrapEl, countEl, allItems);
        syncCounts();
      });
    });
    gridEl.querySelectorAll('[data-works-type]').forEach(btn => {
      btn.addEventListener('click', () => {
        worksTypeFilter = btn.dataset.worksType;
        gridEl.querySelectorAll('[data-works-type]').forEach(b => b.classList.toggle('active', b === btn));
        renderWorksResults(wrapEl, countEl, allItems);
        syncCounts();
      });
    });
    gridEl.querySelector('#worksClearAllFilters')?.addEventListener('click', () => {
      worksQuery = '';
      worksFilter = 'all';
      worksTypeFilter = 'all';
      worksSort = 'newest';
      renderWorksGallery(gridEl, countEl);
    });

    renderWorksResults(wrapEl, countEl, allItems);
    syncCounts();
  }

  // ==================== Reference Home Searchable Catalog ====================
  function renderToolCard(tool) {
    const isFav = favoriteTools.includes(tool.id);
    const cat = esc(tool.category);
    const outKind = esc(tool.outputKind || 'pdf');
    return `
      <div class="tool-card" data-cat="${cat}">
        <button type="button" class="tool-card-launch" data-launch-tool="${esc(tool.id)}">
          <span class="tool-card-icon" data-cat="${cat}">${toolIcon(tool.icon, 18)}</span>
          <span class="tool-card-copy">
            <strong>${esc(tool.label)}</strong>
            <span>${esc(tool.summary)}</span>
            <span class="tool-card-meta">
              <span class="tool-out-tag" data-out="${outKind}">${esc(outputLabel(tool.outputKind))}</span>
            </span>
          </span>
        </button>
        <button
          type="button"
          class="tool-star-btn ${isFav ? 'is-fav' : ''}"
          data-toggle-fav="${esc(tool.id)}"
          aria-pressed="${isFav}"
          aria-label="${isFav ? 'Remove from favorites' : 'Add to favorites'}: ${esc(tool.label)}"
          title="${isFav ? 'Remove favorite' : 'Add to favorites'}"
        >
          ${toolIcon(isFav ? 'starFilled' : 'star', 16)}
        </button>
        <button
          type="button"
          class="tool-desc-btn"
          data-tool-desc="${esc(tool.id)}"
          aria-label="Description for ${esc(tool.label)}"
        >Description</button>
      </div>
    `;
  }

  function renderHeroCatalog() {
    const sidebarEl = document.querySelector('#heroCatalogSidebar');
    const gridEl = document.querySelector('#heroCatalogGrid');
    const countEl = document.querySelector('#heroCatalogCount');
    if (!gridEl) return;

    const counts = countToolsByCategory();
    const catIconMap = {
      all: 'tools',
      organize: 'pages',
      edit: 'edit',
      convert: 'reverse',
      security: 'shield',
      inspector: 'inspect',
      extras: 'star'
    };

    if (sidebarEl) {
      sidebarEl.innerHTML = `
        <div class="cat-sidebar-card">
          <div class="cat-sidebar-title">Categories</div>
          <div class="cat-sidebar-list">
            ${TOOL_CATEGORIES.map(cat => {
              const isActive = !heroSpecialView && heroCategory === cat.id;
              return `
                <button type="button" class="cat-side-btn ${isActive ? 'active' : ''}" data-hero-cat="${cat.id}">
                  <span class="cat-side-left">${toolIcon(catIconMap[cat.id] || 'tools', 15)}<span>${esc(cat.label)}</span></span>
                  <span class="cat-side-count tabular">${counts[cat.id] || 0}</span>
                </button>
              `;
            }).join('')}
          </div>
          <div class="cat-sidebar-divider"></div>
          <div class="cat-sidebar-list">
            <button type="button" class="cat-side-btn ${heroSpecialView === 'works' ? 'active' : ''}" data-hero-special="works">
              <span class="cat-side-left">${toolIcon('files', 15)}<span>Works</span></span>
              <span class="cat-side-count tabular">${getCombinedWorks().length}</span>
            </button>
            <button type="button" class="cat-side-btn ${heroSpecialView === 'recent' ? 'active' : ''}" data-hero-special="recent">
              <span class="cat-side-left">${toolIcon('clock', 15)}<span>Recent tools</span></span>
              <span class="cat-side-count tabular">${recentTools.length}</span>
            </button>
            <button type="button" class="cat-side-btn ${heroSpecialView === 'favorites' ? 'active' : ''}" data-hero-special="favorites">
              <span class="cat-side-left">${toolIcon('star', 15)}<span>Favorites</span></span>
              <span class="cat-side-count tabular">${favoriteTools.length}</span>
            </button>
            <button type="button" class="cat-side-btn" data-launch-tool="pipeline-builder">
              <span class="cat-side-left">${toolIcon('pipeline', 15)}<span>Batch tools</span></span>
              <span class="cat-side-count tabular">${PIPELINE_STEPS.length - 2}</span>
            </button>
          </div>
        </div>
      `;
    }

    const toolsSearchBar = document.querySelector('.catalog-search-bar');
    if (toolsSearchBar) {
      toolsSearchBar.classList.toggle('hidden', heroSpecialView === 'works');
    }

    renderWorksBar();

    if (heroSpecialView === 'works') {
      renderWorksGallery(gridEl, countEl);
      sidebarEl?.querySelectorAll('[data-hero-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          heroSpecialView = null;
          heroCategory = btn.dataset.heroCat;
          renderHeroCatalog();
        });
      });
      sidebarEl?.querySelectorAll('[data-hero-special]').forEach(btn => {
        btn.addEventListener('click', () => {
          heroSpecialView = btn.dataset.heroSpecial;
          renderHeroCatalog();
        });
      });
      sidebarEl?.querySelectorAll('[data-launch-tool]').forEach(btn => {
        btn.addEventListener('click', () => launchTool(btn.dataset.launchTool));
      });
      return;
    }

    const q = heroQuery.trim();
    const showGrouped = !q && !heroSpecialView && heroCategory === 'all';

    if (showGrouped) {
      if (countEl) countEl.textContent = `${TOOL_CATALOG.length} tools`;
      gridEl.classList.add('is-grouped');
      gridEl.innerHTML = HOME_TOOL_GROUPS.map(group => {
        const items = group.toolIds.map(id => getToolById(id)).filter(Boolean);
        if (!items.length) return '';
        return `
          <section class="catalog-group" aria-label="${esc(group.label)}">
            <h3 class="catalog-group-title">${esc(group.label)}</h3>
            <div class="catalog-group-grid">
              ${items.map(renderToolCard).join('')}
            </div>
          </section>
        `;
      }).join('');
    } else {
      gridEl.classList.remove('is-grouped');
      let tools = [];
      let emptyText = `No local tools match "${esc(heroQuery)}".`;
      if (heroSpecialView === 'favorites') {
        tools = favoriteTools.map(id => getToolById(id)).filter(Boolean);
        if (q) tools = tools.filter(t => `${t.label} ${t.summary} ${t.keywords}`.toLowerCase().includes(q.toLowerCase()));
        emptyText = q ? emptyText : 'No favorite tools yet. Click the star on any tool card to pin it here.';
      } else if (heroSpecialView === 'recent') {
        tools = recentTools.map(id => getToolById(id)).filter(Boolean);
        if (q) tools = tools.filter(t => `${t.label} ${t.summary} ${t.keywords}`.toLowerCase().includes(q.toLowerCase()));
        emptyText = q ? emptyText : 'Tools you open will appear here for quick access.';
      } else {
        tools = filterTools(heroQuery, heroCategory);
      }

      if (countEl) countEl.textContent = `${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`;

      if (!tools.length) {
        gridEl.innerHTML = `
          <div class="catalog-empty">
            <p>${emptyText}</p>
            <button type="button" class="btn btn-secondary btn-sm" id="heroCatalogReset">Show all tools</button>
          </div>
        `;
        document.querySelector('#heroCatalogReset')?.addEventListener('click', () => {
          heroQuery = '';
          heroCategory = 'all';
          heroSpecialView = null;
          const input = document.querySelector('#heroCatalogSearch');
          if (input) input.value = '';
          renderHeroCatalog();
        });
      } else {
        gridEl.innerHTML = tools.map(renderToolCard).join('');
      }
    }

    const bindContainer = el => {
      if (!el) return;
      el.querySelectorAll('[data-hero-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          heroSpecialView = null;
          heroCategory = btn.dataset.heroCat;
          renderHeroCatalog();
        });
      });
      el.querySelectorAll('[data-hero-special]').forEach(btn => {
        btn.addEventListener('click', () => {
          heroSpecialView = btn.dataset.heroSpecial;
          renderHeroCatalog();
        });
      });
      el.querySelectorAll('[data-launch-tool]').forEach(btn => {
        btn.addEventListener('click', () => launchTool(btn.dataset.launchTool));
      });
      el.querySelectorAll('[data-tool-desc]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          openDescriptionModal(btn.dataset.toolDesc);
        });
      });
      el.querySelectorAll('[data-toggle-fav]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          toggleFavoriteTool(btn.dataset.toggleFav);
        });
      });
    };

    bindContainer(sidebarEl);
    bindContainer(gridEl);
  }

  // ==================== In-Workbench Tools Drawer ====================
  function renderDrawerTools() {
    const catsEl = document.querySelector('#drawerToolCats');
    const listEl = document.querySelector('#drawerToolList');
    if (!catsEl || !listEl) return;

    catsEl.innerHTML = TOOL_CATEGORIES.map(cat => `
      <button type="button" class="rail-cat-btn ${drawerCategory === cat.id ? 'active' : ''}" data-drawer-cat="${cat.id}">
        ${esc(cat.label)}
      </button>
    `).join('');

    const tools = filterTools(drawerQuery, drawerCategory);
    if (!tools.length) {
      listEl.innerHTML = `<p class="panel-empty">No tools match "${esc(drawerQuery)}".</p>`;
    } else {
      listEl.innerHTML = tools.map(tool => `
        <button type="button" class="drawer-tool-item" data-launch-tool="${esc(tool.id)}">
          <span class="drawer-tool-icon" data-cat="${esc(tool.category)}">${toolIcon(tool.icon, 16)}</span>
          <span class="drawer-tool-text">
            <strong>${esc(tool.label)}</strong>
            <span>${esc(getCategoryLabel(tool.category))} · ${esc(outputLabel(tool.outputKind))}</span>
          </span>
        </button>
      `).join('');
    }

    catsEl.querySelectorAll('[data-drawer-cat]').forEach(btn => {
      btn.addEventListener('click', () => {
        drawerCategory = btn.dataset.drawerCat;
        renderDrawerTools();
      });
    });

    listEl.querySelectorAll('[data-launch-tool]').forEach(btn => {
      btn.addEventListener('click', () => {
        launchTool(btn.dataset.launchTool);
        if (window.innerWidth <= 820) api.closeMobileLeftDrawer?.();
      });
    });
  }

  // ==================== Persistent Files Library Panel ====================
  function renderFilesPanel() {
    const listEl = document.querySelector('#filesLibraryList');
    const countEl = document.querySelector('#filesLibraryCount');
    if (!listEl) return;

    const { documents, pages } = api.getState();
    const activeDoc = api.getActiveDocument();
    if (countEl) countEl.textContent = `${documents.length} ${documents.length === 1 ? 'file' : 'files'}`;

    if (!documents.length) {
      listEl.innerHTML = `<p class="panel-empty">Drop or add PDF, DOCX, or image files to keep them ready across all tools.</p>`;
      return;
    }

    listEl.innerHTML = documents.map(doc => {
      const pageCount = pages.filter(p => p.sourceId === doc.id).length;
      const size = doc.bytes?.byteLength ? api.formatFileSize(doc.bytes.byteLength) : '0 KB';
      const isActive = activeDoc && activeDoc.id === doc.id;
      return `
        <div class="file-lib-item ${isActive ? 'active' : ''}" data-file-id="${esc(doc.id)}">
          <button type="button" class="file-lib-main" data-select-file="${esc(doc.id)}">
            <span class="file-lib-icon">${toolIcon('files', 16)}</span>
            <span class="file-lib-meta">
              <strong title="${esc(doc.name)}">${esc(doc.name)}</strong>
              <span class="tabular">${pageCount} ${pageCount === 1 ? 'page' : 'pages'} · ${esc(size)}</span>
            </span>
          </button>
          <div class="file-lib-actions">
            <button type="button" class="btn btn-ghost btn-icon btn-sm" data-inspect-file="${esc(doc.id)}" title="Inspect PDF info" aria-label="Inspect ${esc(doc.name)}">${toolIcon('inspect', 14)}</button>
            <button type="button" class="btn btn-ghost btn-icon btn-sm" data-download-file="${esc(doc.id)}" title="Download file" aria-label="Download ${esc(doc.name)}">${toolIcon('flatten', 14)}</button>
            <button type="button" class="btn btn-ghost btn-icon btn-sm file-lib-remove" data-remove-file="${esc(doc.id)}" title="Remove from workspace" aria-label="Remove ${esc(doc.name)}">×</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-select-file]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        api.selectDocumentById(btn.dataset.selectFile);
        renderFilesPanel();
      });
    });
    listEl.querySelectorAll('[data-inspect-file]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        api.selectDocumentById(btn.dataset.inspectFile);
        openDiagnosticsDialog();
      });
    });
    listEl.querySelectorAll('[data-download-file]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        api.downloadDocumentById(btn.dataset.downloadFile);
      });
    });
    listEl.querySelectorAll('[data-remove-file]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        api.removeDocumentById(btn.dataset.removeFile);
        renderFilesPanel();
      });
    });
  }

  // ==================== Quick Find (Ctrl/Cmd+K) ====================
  function renderQuickFind() {
    const q = quickFindInput.value;
    const tools = filterTools(q, 'all');
    if (!tools.length) {
      quickFindList.innerHTML = `<p class="panel-empty">No tools match "${esc(q)}".</p>`;
      return;
    }
    quickFindList.innerHTML = tools.map(t => `
      <button type="button" class="qf-item" data-qf-tool="${esc(t.id)}">
        <span class="drawer-tool-icon" data-cat="${esc(t.category)}">${toolIcon(t.icon, 16)}</span>
        <span class="qf-item-text">
          <strong>${esc(t.label)}</strong>
          <span>${esc(t.summary)}</span>
        </span>
        <span class="qf-item-cat">${esc(getCategoryLabel(t.category))}</span>
      </button>
    `).join('');
    quickFindList.querySelectorAll('[data-qf-tool]').forEach(btn => {
      btn.addEventListener('click', () => {
        quickFindDialog.close();
        launchTool(btn.dataset.qfTool);
      });
    });
  }

  function openQuickFind() {
    quickFindInput.value = '';
    renderQuickFind();
    if (!quickFindDialog.open) quickFindDialog.showModal();
    quickFindInput.focus();
  }

  quickFindInput.addEventListener('input', renderQuickFind);
  document.querySelector('#wbQuickFindClose').addEventListener('click', () => quickFindDialog.close());
  quickFindDialog.addEventListener('click', e => {
    if (e.target === quickFindDialog) quickFindDialog.close();
  });

  // ==================== Tool Launcher ====================
  async function ensureActiveBytes() {
    const built = await api.getActiveWorkspaceBytes();
    if (!built || !built.bytes) {
      throw new Error('Add a PDF document to the workspace first.');
    }
    return built;
  }

  function launchTool(toolId) {
    const tool = getToolById(toolId);
    if (!tool) return;
    const { pages } = api.getState();

    // Record tool launch in recents list
    recentTools = recordRecentTool(toolId);
    renderHeroCatalog();

    // Standalone tools that work without an open document
    if (toolId === 'pipeline-builder') {
      api.openPipelineMode ? api.openPipelineMode() : api.setMode('pipeline');
      renderPipelineView();
      return;
    }
    if (toolId === 'merge-pages') {
      api.openFilesPicker();
      return;
    }
    if (toolId === 'text-to-pdf') {
      openTextMarkdownHtmlDialog();
      return;
    }
    if (toolId === 'images-to-pdf') {
      openImagesToPdfDialog();
      return;
    }
    if (toolId === 'unlock-pdf') {
      openUnlockPdfDialog();
      return;
    }
    if (toolId === 'batch-process') {
      openBatchProcessDialog();
      return;
    }
    if (toolId === 'visual-compare') {
      openVisualCompareDialog();
      return;
    }

    if (tool.requiresDocument && !pages.length) {
      pendingToolAfterImport = toolId;
      api.showToast(`Choose a file to open ${tool.label}.`);
      api.openFilesPicker();
      return;
    }

    switch (toolId) {
      case 'organize-grid': api.setMode('organize'); break;
      case 'edit-studio': api.setMode('edit'); break;
      case 'reverse-pages': api.reverseWorkspacePages(); break;
      case 'n-up': openNUpDialog(); break;
      case 'split-advanced': openSplitAdvancedDialog(); break;
      case 'split-bookmarks-ranges': openSplitBookmarksRangesDialog(); break;
      case 'resize-pages': openResizePagesDialog(); break;
      case 'booklet-layout': openBookletDialog(); break;
      case 'image-qr-watermark': openImageQrWatermarkDialog(); break;
      case 'ocr-pdf': openStandaloneOcrDialog(); break;
      case 'deskew-enhance': openDeskewEnhanceDialog(); break;
      case 'visual-compare': openVisualCompareDialog(); break;
      case 'extract-images': openExtractImagesDialog(); break;
      case 'remove-blanks': openRemoveBlanksDialog(); break;
      case 'sign-pdf': api.openExistingTool('sign'); break;
      case 'stamp-watermark': api.openExistingTool('stamp'); break;
      case 'crop-pages': api.openExistingTool('crop'); break;
      case 'redact-pdf': api.openExistingTool('redact'); break;
      case 'fill-forms': api.openExistingTool('forms'); break;
      case 'metadata-details': api.openExistingTool('details'); break;
      case 'compress-pdf': api.openExistingTool('compress'); break;
      case 'pdf-to-images': api.openExistingTool('pdf-to-images'); break;
      case 'pdf-to-text': api.openExistingTool('pdf-to-text'); break;
      case 'bates-number': openBatesDialog(); break;
      case 'overlay-pdf': openOverlayDialog(); break;
      case 'grayscale-pdf': openGrayscaleDialog(); break;
      case 'pdf-to-csv': openPdfToCsvDialog(); break;
      case 'pdf-to-docx': openPdfToDocxDialog(); break;
      case 'protect-pdf': openProtectDialog(); break;
      case 'sanitize-pdf': openSanitizeDialog(); break;
      case 'flatten-pdf': openFlattenDialog(); break;
      case 'unlock-forms': openUnlockFormsDialog(); break;
      case 'pdf-info': openDiagnosticsDialog(); break;
      case 'bookmarks-editor': openBookmarksDialog(); break;
      default:
        api.showToast(`${tool.label} opened.`);
    }
  }

  // ==================== Tool Dialogs ====================
  function openNUpDialog() {
    openModal({
      title: 'N-up layout',
      subtitle: 'Combine multiple pages onto each output sheet.',
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Pages per sheet
            <select id="nupPerSheet">
              <option value="2">2-up (2 × 1)</option>
              <option value="4" selected>4-up (2 × 2)</option>
              <option value="6">6-up (3 × 2)</option>
              <option value="9">9-up (3 × 3)</option>
              <option value="16">16-up (4 × 4)</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select id="nupOrientation">
              <option value="landscape" selected>Landscape</option>
              <option value="portrait">Portrait</option>
            </select>
          </label>
          <label class="field-row">Sheet size
            <select id="nupPageSize">
              <option value="letter" selected>US Letter</option>
              <option value="a4">A4</option>
              <option value="legal">Legal</option>
            </select>
          </label>
          <label class="field-row">Margin (pt)
            <input id="nupMargin" type="number" min="0" max="96" value="24">
          </label>
        </div>
        <label class="toggle-row">
          <span>Draw subtle page borders</span>
          <input id="nupBorder" type="checkbox" checked>
        </label>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="nupApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="nupDownload">Download PDF</button>
      `
    });

    const run = async mode => {
      try {
        setStatus('Building N-up layout...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await buildNUpPdf(bytes, {
          perSheet: Number(document.querySelector('#nupPerSheet').value),
          orientation: document.querySelector('#nupOrientation').value,
          pageSize: document.querySelector('#nupPageSize').value,
          margin: Number(document.querySelector('#nupMargin').value),
          drawBorder: document.querySelector('#nupBorder').checked
        });
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-nup.pdf`);
          closeModal();
          api.showToast('N-up layout loaded into workspace.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-nup.pdf`);
          setStatus('Downloaded N-up PDF.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not build N-up PDF.', 'error');
      }
    };

    document.querySelector('#nupApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#nupDownload').addEventListener('click', () => run('download'));
  }

  function openSplitAdvancedDialog() {
    openModal({
      title: 'Split by count or size',
      subtitle: 'Partition the active PDF into multiple files inside one ZIP archive.',
      bodyHtml: `
        <div class="wb-seg" role="tablist">
          <button type="button" class="active" data-split-mode="count">By page count</button>
          <button type="button" data-split-mode="size">By target size</button>
        </div>
        <div id="splitCountPane" class="wb-pane">
          <label class="field-row">Pages per output PDF
            <input id="splitPagesPerFile" type="number" min="1" max="500" value="2">
          </label>
        </div>
        <div id="splitSizePane" class="wb-pane hidden">
          <label class="field-row">Approximate max size per file (KB)
            <input id="splitMaxKb" type="number" min="50" max="50000" value="500">
          </label>
        </div>
        <div id="splitSummary" class="wb-result-list"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-primary" id="splitRunBtn">Split &amp; download ZIP</button>
      `
    });

    let splitMode = 'count';
    wbBody.querySelectorAll('[data-split-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        splitMode = btn.dataset.splitMode;
        wbBody.querySelectorAll('[data-split-mode]').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelector('#splitCountPane').classList.toggle('hidden', splitMode !== 'count');
        document.querySelector('#splitSizePane').classList.toggle('hidden', splitMode !== 'size');
      });
    });

    document.querySelector('#splitRunBtn').addEventListener('click', async () => {
      try {
        setStatus('Splitting document locally...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = splitMode === 'count'
          ? await splitPdfByCount(bytes, Number(document.querySelector('#splitPagesPerFile').value), baseName)
          : await splitPdfBySize(bytes, Number(document.querySelector('#splitMaxKb').value) * 1024, baseName);

        document.querySelector('#splitSummary').innerHTML = result.parts.map(p => `
          <div class="wb-result-row">
            <span>${esc(p.name)}</span>
            <span class="tabular">${p.pages} pg · ${api.formatFileSize(p.bytes)}</span>
          </div>
        `).join('');
        api.triggerDownload(result.zipBlob, result.filename);
        setStatus(`Created ${result.parts.length} files in ${result.filename}.`, 'success');
      } catch (err) {
        setStatus(err.message || 'Split failed.', 'error');
      }
    });
  }

  // ==================== New Feature Dialogs ====================
  function openSplitBookmarksRangesDialog() {
    openModal({
      title: 'Split by bookmarks & ranges',
      subtitle: 'Split a PDF by custom page ranges or embedded outline bookmarks into a ZIP.',
      bodyHtml: `
        <div class="wb-seg" role="tablist">
          <button type="button" class="active" data-sbr-mode="ranges">Custom ranges</button>
          <button type="button" data-sbr-mode="bookmarks">By bookmarks</button>
        </div>
        <div id="sbrRangesPane" class="wb-pane">
          <label class="field-row">Page ranges (comma-separated)
            <input id="sbrRangesInput" type="text" placeholder="e.g. 1-3, 4-7, 8, 9-" value="1-2, 3-">
          </label>
          <p class="wb-helper-note">Each comma-separated entry creates a separate PDF file inside the downloaded ZIP archive.</p>
        </div>
        <div id="sbrBookmarksPane" class="wb-pane hidden">
          <label class="toggle-row">
            <span>Top-level chapters only</span>
            <input id="sbrTopOnly" type="checkbox" checked>
          </label>
          <p class="wb-helper-note">Reads embedded PDF outline bookmarks and creates one file per chapter. Front matter before chapter 1 is preserved.</p>
        </div>
        <div id="sbrSummary" class="wb-result-list"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-primary" id="sbrRunBtn">Split &amp; download ZIP</button>
      `
    });

    let mode = 'ranges';
    wbBody.querySelectorAll('[data-sbr-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.sbrMode;
        wbBody.querySelectorAll('[data-sbr-mode]').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelector('#sbrRangesPane').classList.toggle('hidden', mode !== 'ranges');
        document.querySelector('#sbrBookmarksPane').classList.toggle('hidden', mode !== 'bookmarks');
      });
    });

    document.querySelector('#sbrRunBtn').addEventListener('click', async () => {
      try {
        setStatus(mode === 'ranges' ? 'Splitting by custom ranges...' : 'Reading bookmarks & splitting...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = mode === 'ranges'
          ? await splitPdfByCustomRanges(bytes, document.querySelector('#sbrRangesInput').value, baseName)
          : await splitPdfByBookmarks(bytes, api.pdfjsLib, baseName, document.querySelector('#sbrTopOnly').checked);

        document.querySelector('#sbrSummary').innerHTML = result.parts.map(p => `
          <div class="wb-result-row">
            <span>${esc(p.label || p.name)}</span>
            <span class="tabular">${p.pages} pg · ${api.formatFileSize(p.bytes)}</span>
          </div>
        `).join('');
        api.triggerDownload(result.zipBlob, result.filename);
        setStatus(`Created ${result.parts.length} files in ${result.filename}.`, 'success');
      } catch (err) {
        setStatus(err.message || 'Could not split PDF.', 'error');
      }
    });
  }

  function openResizePagesDialog() {
    openModal({
      title: 'Resize / standardize pages',
      subtitle: 'Normalize mixed page sizes to uniform sheets cleanly.',
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Target size
            <select id="resizeSize">
              <option value="a4" selected>A4 (210 × 297 mm)</option>
              <option value="letter">US Letter (8.5 × 11 in)</option>
              <option value="legal">Legal (8.5 × 14 in)</option>
              <option value="a5">A5 (148 × 210 mm)</option>
              <option value="a3">A3 (297 × 420 mm)</option>
              <option value="tabloid">Tabloid (11 × 17 in)</option>
              <option value="custom">Custom (points)</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select id="resizeOrientation">
              <option value="auto" selected>Auto (match source)</option>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label class="field-row">Scaling mode
            <select id="resizeFitMode">
              <option value="fit" selected>Fit (keep all content)</option>
              <option value="fill">Fill (cover sheet)</option>
            </select>
          </label>
          <label class="field-row">Margin (pt)
            <input id="resizeMargin" type="number" min="0" max="144" value="0">
          </label>
        </div>
        <div id="resizeCustomFields" class="wb-form-grid hidden">
          <label class="field-row">Custom width (pt)
            <input id="resizeCustomW" type="number" min="72" max="4000" value="595">
          </label>
          <label class="field-row">Custom height (pt)
            <input id="resizeCustomH" type="number" min="72" max="4000" value="842">
          </label>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="resizeApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="resizeDownload">Download PDF</button>
      `
    });

    const sizeSel = document.querySelector('#resizeSize');
    sizeSel.addEventListener('change', () => {
      document.querySelector('#resizeCustomFields').classList.toggle('hidden', sizeSel.value !== 'custom');
    });

    const run = async mode => {
      try {
        setStatus('Resizing pages...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await resizePdfPages(bytes, {
          pageSize: sizeSel.value,
          orientation: document.querySelector('#resizeOrientation').value,
          fitMode: document.querySelector('#resizeFitMode').value,
          margin: Number(document.querySelector('#resizeMargin').value),
          customWidthPt: Number(document.querySelector('#resizeCustomW').value),
          customHeightPt: Number(document.querySelector('#resizeCustomH').value)
        });
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-resized.pdf`);
          closeModal();
          api.showToast('Standardized pages loaded into workspace.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-resized.pdf`);
          setStatus('Downloaded resized PDF.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not resize pages.', 'error');
      }
    };

    document.querySelector('#resizeApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#resizeDownload').addEventListener('click', () => run('download'));
  }

  function openBookletDialog() {
    openModal({
      title: 'Booklet imposition',
      subtitle: 'Reorder and pair pages for fold-and-staple saddle-stitch printing.',
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Paper size (Landscape)
            <select id="bookletSize">
              <option value="letter" selected>US Letter (11 × 8.5 in)</option>
              <option value="a4">A4 (297 × 210 mm)</option>
              <option value="legal">Legal (14 × 8.5 in)</option>
            </select>
          </label>
          <label class="field-row">Margin (pt)
            <input id="bookletMargin" type="number" min="0" max="72" value="16">
          </label>
        </div>
        <label class="toggle-row">
          <span>Draw dashed center fold guide</span>
          <input id="bookletFoldGuide" type="checkbox" checked>
        </label>
        <label class="toggle-row">
          <span>Draw subtle page borders</span>
          <input id="bookletBorder" type="checkbox">
        </label>
        <label class="toggle-row">
          <span>Right-to-left binding order</span>
          <input id="bookletRtl" type="checkbox">
        </label>
        <p class="wb-helper-note">Tip: Print double-sided and choose <strong>Flip on short edge</strong>, then fold stacked sheets down the center and staple.</p>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="bookletApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="bookletDownload">Download PDF</button>
      `
    });

    const run = async mode => {
      try {
        setStatus('Building booklet spreads...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = await buildBookletPdf(bytes, {
          pageSize: document.querySelector('#bookletSize').value,
          margin: Number(document.querySelector('#bookletMargin').value),
          drawFoldGuide: document.querySelector('#bookletFoldGuide').checked,
          drawBorder: document.querySelector('#bookletBorder').checked,
          rtl: document.querySelector('#bookletRtl').checked
        });
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(result.bytes, `${baseName}-booklet.pdf`);
          closeModal();
          api.showToast(`Booklet ready (${result.sheets} sheets, padded to ${result.paddedPages} pages).`);
        } else {
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), `${baseName}-booklet.pdf`);
          setStatus(`Downloaded booklet (${result.sheets} folded sheets).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not build booklet.', 'error');
      }
    };

    document.querySelector('#bookletApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#bookletDownload').addEventListener('click', () => run('download'));
  }

  function openImageQrWatermarkDialog() {
    openModal({
      title: 'Image & QR watermark',
      subtitle: 'Stamp a logo image or live-generated QR code across pages.',
      wide: true,
      bodyHtml: `
        <div class="wb-seg" role="tablist">
          <button type="button" class="active" data-iqw-mode="qr">QR Code stamp</button>
          <button type="button" data-iqw-mode="image">Image / Logo watermark</button>
        </div>

        <div id="iqwQrPane" class="wb-pane">
          <div class="wb-qr-layout">
            <div class="wb-qr-fields">
              <label class="field-row">QR content (URL, ID, or text)
                <input id="iqwQrText" type="text" value="https://example.com" placeholder="https://... or Document ID">
              </label>
              <div class="wb-form-grid">
                <label class="field-row">Caption below QR (optional)
                  <input id="iqwQrLabel" type="text" placeholder="Scan to verify">
                </label>
                <label class="field-row">QR color
                  <input id="iqwQrColor" type="color" value="#111111">
                </label>
              </div>
            </div>
            <div class="wb-qr-preview">
              <img id="iqwQrPreviewImg" alt="QR preview" class="hidden">
              <span id="iqwQrPreviewHint">Live preview</span>
            </div>
          </div>
        </div>

        <div id="iqwImagePane" class="wb-pane hidden">
          <label class="field-row">Logo / image file (PNG, JPG, WebP)
            <input id="iqwImageFile" type="file" accept="image/png,image/jpeg,image/webp">
          </label>
          <label class="toggle-row">
            <span>Tile across entire page</span>
            <input id="iqwTiled" type="checkbox">
          </label>
        </div>

        <div class="wb-form-grid">
          <label class="field-row">Position
            <select id="iqwPosition">
              <option value="bottom-right" selected>Bottom right</option>
              <option value="bottom-left">Bottom left</option>
              <option value="bottom-center">Bottom center</option>
              <option value="top-right">Top right</option>
              <option value="top-left">Top left</option>
              <option value="top-center">Top center</option>
              <option value="center">Center</option>
            </select>
          </label>
          <label class="field-row">Apply to pages
            <select id="iqwScope">
              <option value="all" selected>All pages</option>
              <option value="first">First page only</option>
              <option value="last">Last page only</option>
              <option value="odd">Odd pages</option>
              <option value="even">Even pages</option>
              <option value="custom">Custom range</option>
            </select>
          </label>
          <label class="field-row">Size (pt)
            <input id="iqwSizePt" type="number" min="24" max="460" value="88">
          </label>
          <label class="field-row">Opacity (<span id="iqwOpacityVal">100%</span>)
            <input id="iqwOpacity" type="range" min="0.08" max="1" step="0.02" value="1">
          </label>
        </div>
        <label id="iqwRangeWrap" class="field-row hidden">Custom range
          <input id="iqwCustomRange" type="text" placeholder="e.g. 1-3, 5">
        </label>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="iqwApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="iqwDownload">Download PDF</button>
      `
    });

    let mode = 'qr';
    const previewImg = document.querySelector('#iqwQrPreviewImg');
    const previewHint = document.querySelector('#iqwQrPreviewHint');
    const qrTextInput = document.querySelector('#iqwQrText');
    const qrColorInput = document.querySelector('#iqwQrColor');
    const opacityInput = document.querySelector('#iqwOpacity');
    const opacityVal = document.querySelector('#iqwOpacityVal');
    const sizeInput = document.querySelector('#iqwSizePt');
    const posSelect = document.querySelector('#iqwPosition');
    const scopeSelect = document.querySelector('#iqwScope');

    const updateQrPreview = async () => {
      const val = qrTextInput.value.trim();
      if (!val) {
        previewImg.classList.add('hidden');
        previewHint.classList.remove('hidden');
        return;
      }
      try {
        const url = await generateQrCodeDataUrl(val, { pxSize: 220, fgColor: qrColorInput.value });
        previewImg.src = url;
        previewImg.classList.remove('hidden');
        previewHint.classList.add('hidden');
      } catch {
        previewImg.classList.add('hidden');
        previewHint.classList.remove('hidden');
      }
    };
    updateQrPreview();
    qrTextInput.addEventListener('input', updateQrPreview);
    qrColorInput.addEventListener('input', updateQrPreview);
    opacityInput.addEventListener('input', () => {
      opacityVal.textContent = `${Math.round(Number(opacityInput.value) * 100)}%`;
    });
    scopeSelect.addEventListener('change', () => {
      document.querySelector('#iqwRangeWrap').classList.toggle('hidden', scopeSelect.value !== 'custom');
    });

    wbBody.querySelectorAll('[data-iqw-mode]').forEach(btn => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.iqwMode;
        wbBody.querySelectorAll('[data-iqw-mode]').forEach(b => b.classList.toggle('active', b === btn));
        document.querySelector('#iqwQrPane').classList.toggle('hidden', mode !== 'qr');
        document.querySelector('#iqwImagePane').classList.toggle('hidden', mode !== 'image');
        if (mode === 'image') {
          sizeInput.value = '180';
          opacityInput.value = '0.28';
          posSelect.value = 'center';
        } else {
          sizeInput.value = '88';
          opacityInput.value = '1';
          posSelect.value = 'bottom-right';
        }
        opacityVal.textContent = `${Math.round(Number(opacityInput.value) * 100)}%`;
      });
    });

    const run = async target => {
      try {
        setStatus(mode === 'qr' ? 'Generating QR code & stamping...' : 'Applying image watermark...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const file = document.querySelector('#iqwImageFile')?.files?.[0] || null;
        const out = await applyImageOrQrWatermark(bytes, {
          mode,
          qrText: qrTextInput.value,
          qrLabel: document.querySelector('#iqwQrLabel').value.trim(),
          qrFg: qrColorInput.value,
          imageFile: file,
          tiled: mode === 'image' && document.querySelector('#iqwTiled').checked,
          position: posSelect.value,
          sizePt: Number(sizeInput.value),
          opacity: Number(opacityInput.value),
          scope: scopeSelect.value,
          customRange: document.querySelector('#iqwCustomRange').value
        });
        if (target === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-${mode}.pdf`);
          closeModal();
          api.showToast(`${mode === 'qr' ? 'QR code stamp' : 'Image watermark'} loaded into workspace.`);
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-${mode}.pdf`);
          setStatus(`Downloaded PDF with ${mode === 'qr' ? 'QR code' : 'image watermark'}.`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not apply watermark.', 'error');
      }
    };

    document.querySelector('#iqwApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#iqwDownload').addEventListener('click', () => run('download'));
  }

  function openStandaloneOcrDialog() {
    openModal({
      title: 'Standalone OCR',
      subtitle: 'Recognize text in scanned PDFs locally using Tesseract.',
      wide: true,
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Output format
            <select id="ocrOutputMode">
              <option value="searchable-pdf" selected>Searchable PDF (invisible text layer)</option>
              <option value="text">Extract plain text (.txt)</option>
            </select>
          </label>
          <label class="field-row">Language
            <select id="ocrLang">
              <option value="eng" selected>English</option>
              <option value="spa">Spanish</option>
              <option value="fra">French</option>
              <option value="deu">German</option>
              <option value="ita">Italian</option>
              <option value="por">Portuguese</option>
            </select>
          </label>
        </div>
        <label class="field-row">Recognition quality (render scale)
          <select id="ocrScale">
            <option value="1.5">Fast (1.5×)</option>
            <option value="1.8" selected>Balanced (1.8×)</option>
            <option value="2.3">Sharp / Small text (2.3×)</option>
          </select>
        </label>
        <p class="wb-helper-note">Note: The first OCR run downloads the selected language model directly inside your browser cache. Your document itself is never uploaded anywhere.</p>
        <textarea id="ocrResultText" class="wb-ocr-output hidden" readonly rows="8" placeholder="Recognized text will appear here..."></textarea>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary hidden" id="ocrApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="ocrRunBtn">Run OCR</button>
      `
    });

    let lastPdfBytes = null;
    let lastBaseName = 'document';

    document.querySelector('#ocrRunBtn').addEventListener('click', async () => {
      const btn = document.querySelector('#ocrRunBtn');
      const wsBtn = document.querySelector('#ocrApplyWs');
      const textArea = document.querySelector('#ocrResultText');
      btn.disabled = true;
      wsBtn.classList.add('hidden');
      try {
        const outputMode = document.querySelector('#ocrOutputMode').value;
        const language = document.querySelector('#ocrLang').value;
        const scale = Number(document.querySelector('#ocrScale').value);
        const { bytes, baseName } = await ensureActiveBytes();
        lastBaseName = baseName;

        setStatus('Initializing local OCR engine...', 'info');
        const result = await runStandaloneOcr(
          bytes,
          api.pdfjsLib,
          { outputMode, language, scale },
          (_i, _total, msg) => setStatus(msg, 'info')
        );

        textArea.value = result.text;
        textArea.classList.remove('hidden');

        if (outputMode === 'text') {
          api.triggerDownload(new Blob([result.text], { type: 'text/plain;charset=utf-8' }), `${baseName}-ocr.txt`);
          setStatus(`Extracted text from ${result.pageCount} page(s).`, 'success');
        } else {
          lastPdfBytes = result.pdfBytes;
          wsBtn.classList.remove('hidden');
          api.triggerDownload(new Blob([result.pdfBytes], { type: 'application/pdf' }), `${baseName}-searchable.pdf`);
          setStatus(`Created searchable PDF (${result.pageCount} page(s)).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'OCR failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });

    document.querySelector('#ocrApplyWs').addEventListener('click', async () => {
      if (!lastPdfBytes) return;
      await api.replaceWorkspaceWithPdf(lastPdfBytes, `${lastBaseName}-searchable.pdf`);
      closeModal();
      api.showToast('Searchable PDF loaded into workspace.');
    });
  }

  function openDeskewEnhanceDialog() {
    openModal({
      title: 'Page deskew & scan clean',
      subtitle: 'Auto-straighten tilted scans and enhance contrast locally.',
      wide: true,
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Enhancement preset
            <select id="dskPreset">
              <option value="clean-scan" selected>Clean Scan (whiten background)</option>
              <option value="bw-crisp">Crisp Black &amp; White</option>
              <option value="grayscale-boost">Grayscale Boost</option>
              <option value="none">Deskew only (no color filter)</option>
            </select>
          </label>
          <label class="field-row">Strength (<span id="dskStrengthVal">1.0×</span>)
            <input id="dskStrength" type="range" min="0.6" max="1.5" step="0.05" value="1">
          </label>
        </div>
        <div class="wb-form-grid">
          <label class="toggle-row">
            <span>Auto-detect tilt angle</span>
            <input id="dskAuto" type="checkbox" checked>
          </label>
          <label class="field-row" id="dskManualWrap">Manual angle (<span id="dskAngleVal">0.0°</span>)
            <input id="dskManualAngle" type="range" min="-10" max="10" step="0.2" value="0" disabled>
          </label>
        </div>
        <div class="wb-compare-preview-grid">
          <div class="wb-preview-pane">
            <span class="wb-preview-label">Original (Page 1)</span>
            <img id="dskBeforeImg" alt="Original page preview">
          </div>
          <div class="wb-preview-pane">
            <span class="wb-preview-label" id="dskAfterLabel">Enhanced preview</span>
            <img id="dskAfterImg" alt="Enhanced page preview">
          </div>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="dskApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="dskDownload">Download PDF</button>
      `
    });

    let srcCanvas = null;
    let detectedAngle = 0;

    const autoCheck = document.querySelector('#dskAuto');
    const manualRange = document.querySelector('#dskManualAngle');
    const angleVal = document.querySelector('#dskAngleVal');
    const presetSel = document.querySelector('#dskPreset');
    const strengthRange = document.querySelector('#dskStrength');
    const strengthVal = document.querySelector('#dskStrengthVal');
    const beforeImg = document.querySelector('#dskBeforeImg');
    const afterImg = document.querySelector('#dskAfterImg');
    const afterLabel = document.querySelector('#dskAfterLabel');

    const updatePreview = () => {
      if (!srcCanvas) return;
      const angle = autoCheck.checked ? detectedAngle : Number(manualRange.value);
      angleVal.textContent = `${angle.toFixed(1)}°`;
      strengthVal.textContent = `${Number(strengthRange.value).toFixed(2)}×`;
      const out = applyScanEnhancementToCanvas(srcCanvas, -angle, presetSel.value, Number(strengthRange.value));
      afterImg.src = out.toDataURL('image/jpeg', 0.85);
      afterLabel.textContent = `Preview (${angle >= 0 ? '-' : '+'}${Math.abs(angle).toFixed(1)}° level)`;
    };

    autoCheck.addEventListener('change', () => {
      manualRange.disabled = autoCheck.checked;
      updatePreview();
    });
    manualRange.addEventListener('input', updatePreview);
    presetSel.addEventListener('change', updatePreview);
    strengthRange.addEventListener('input', updatePreview);

    (async () => {
      try {
        setStatus('Analyzing page 1 tilt angle...', 'info');
        const { bytes } = await ensureActiveBytes();
        const doc = await api.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        const p1 = await doc.getPage(1);
        const vp = p1.getViewport({ scale: 1.0 });
        srcCanvas = document.createElement('canvas');
        srcCanvas.width = Math.max(1, Math.floor(vp.width));
        srcCanvas.height = Math.max(1, Math.floor(vp.height));
        const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);
        await p1.render({ canvasContext: ctx, viewport: vp }).promise;
        beforeImg.src = srcCanvas.toDataURL('image/jpeg', 0.85);
        detectedAngle = detectCanvasSkewAngle(srcCanvas);
        manualRange.value = String(detectedAngle);
        updatePreview();
        setStatus(`Detected ${detectedAngle.toFixed(1)}° tilt on page 1.`, 'info');
      } catch (err) {
        setStatus(err.message || 'Could not preview page.', 'error');
      }
    })();

    const run = async target => {
      try {
        const { bytes, baseName } = await ensureActiveBytes();
        const result = await enhanceAndDeskewPdf(
          bytes,
          api.pdfjsLib,
          {
            autoDeskew: autoCheck.checked,
            manualAngle: Number(manualRange.value),
            preset: presetSel.value,
            strength: Number(strengthRange.value)
          },
          (i, total) => setStatus(`Enhancing page ${i} of ${total}...`, 'info')
        );
        if (target === 'workspace') {
          await api.replaceWorkspaceWithPdf(result.bytes, `${baseName}-enhanced.pdf`);
          closeModal();
          api.showToast('Deskewed and enhanced PDF loaded.');
        } else {
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), `${baseName}-enhanced.pdf`);
          setStatus(`Enhanced ${result.angles.length} page(s).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Enhancement failed.', 'error');
      }
    };

    document.querySelector('#dskApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#dskDownload').addEventListener('click', () => run('download'));
  }

  function openVisualCompareDialog() {
    openModal({
      title: 'Visual PDF compare',
      subtitle: 'Import multiple PDFs, pick any two versions, and compare side by side, diff overlay, or extracted text.',
      fullscreen: true,
      bodyHtml: `
        <div class="app-info-wrap">
          <div class="wb-vcompare-toolbar">
            <label class="btn btn-primary btn-sm wb-file-btn">
              ${toolIcon('upload', 15)}
              <span>Import PDFs</span>
              <input id="vcImportPdfs" type="file" accept="application/pdf,.pdf" multiple hidden>
            </label>
            <div class="wb-vcompare-pickers">
              <label class="wb-vcompare-select-wrap">
                <span class="wb-vc-badge">A</span>
                <select id="vcSelectA" aria-label="Select Version A PDF" disabled></select>
              </label>
              <button type="button" class="btn btn-ghost btn-icon btn-sm wb-vc-swap" id="vcSwapBtn" title="Swap Version A and B" aria-label="Swap Version A and B" disabled>
                ${toolIcon('reverse', 15)}
              </button>
              <label class="wb-vcompare-select-wrap">
                <span class="wb-vc-badge is-b">B</span>
                <select id="vcSelectB" aria-label="Select Version B PDF" disabled></select>
              </label>
            </div>
            <div class="wb-seg wb-vcompare-mode" role="tablist">
              <button type="button" class="active" data-vc-view="side">Side by side</button>
              <button type="button" data-vc-view="diff">Diff overlay</button>
              <button type="button" data-vc-view="text">Text diff</button>
            </div>
            <div class="wb-vcompare-nav" id="vcNavWrap">
              <button type="button" class="btn btn-ghost btn-sm" id="vcPrevBtn" disabled>Prev</button>
              <span id="vcPageLabel" class="tabular">Page 1 / 1</span>
              <button type="button" class="btn btn-ghost btn-sm" id="vcNextBtn" disabled>Next</button>
            </div>
          </div>
          <div id="vcFileChips" class="wb-vc-chips hidden"></div>
          <div id="vcStatsBar" class="wb-vcompare-stats hidden"></div>
          <div id="vcStage" class="wb-vcompare-stage">
            <p class="panel-empty">Import 2 or more PDF files above, then choose which two to compare.</p>
          </div>
        </div>
      `,
      footHtml: ''
    });

    const filePool = []; // { id, name, bytes, isWorkspace, key }
    let nextEntryId = 1;
    let selectedAId = null;
    let selectedBId = null;
    let currentPage = 1;
    let maxPages = 1;
    let viewMode = 'side';
    let lastResult = null;
    let lastResultKey = '';
    let lastTextResult = null;
    let lastTextKey = '';
    let visualReqSeq = 0;
    let textReqSeq = 0;

    const stage = document.querySelector('#vcStage');
    const statsBar = document.querySelector('#vcStatsBar');
    const chipsEl = document.querySelector('#vcFileChips');
    const selectA = document.querySelector('#vcSelectA');
    const selectB = document.querySelector('#vcSelectB');
    const swapBtn = document.querySelector('#vcSwapBtn');
    const navWrap = document.querySelector('#vcNavWrap');
    const pageLabel = document.querySelector('#vcPageLabel');
    const prevBtn = document.querySelector('#vcPrevBtn');
    const nextBtn = document.querySelector('#vcNextBtn');

    const getEntry = id => filePool.find(item => item.id === id) || null;
    const pairKey = () => `${selectedAId || ''}:${selectedBId || ''}`;
    const hasPair = () => Boolean(selectedAId && selectedBId && selectedAId !== selectedBId && getEntry(selectedAId) && getEntry(selectedBId));

    const bindCopyButton = (selector, getText) => {
      const btn = stage.querySelector(selector);
      if (!btn) return;
      btn.addEventListener('click', async () => {
        const text = getText();
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const tmp = document.createElement('textarea');
          tmp.value = text;
          tmp.style.position = 'fixed';
          tmp.style.opacity = '0';
          document.body.appendChild(tmp);
          tmp.select();
          document.execCommand?.('copy');
          tmp.remove();
        }
        const orig = btn.textContent;
        btn.textContent = 'Copied';
        btn.disabled = true;
        setTimeout(() => {
          btn.textContent = orig;
          btn.disabled = false;
        }, 1400);
      });
    };

    const syncControls = () => {
      const hasFiles = filePool.length > 0;
      const canCompare = filePool.length >= 2 && hasPair();
      selectA.disabled = !hasFiles;
      selectB.disabled = !hasFiles;
      swapBtn.disabled = !canCompare;
      navWrap.classList.toggle('hidden', viewMode === 'text');

      const optionsHtml = filePool.map(item =>
        `<option value="${item.id}">${esc(item.name)}${item.isWorkspace ? ' (Workspace)' : ''}</option>`
      ).join('');
      selectA.innerHTML = hasFiles ? optionsHtml : `<option value="">No files</option>`;
      selectB.innerHTML = hasFiles ? optionsHtml : `<option value="">No files</option>`;
      if (selectedAId) selectA.value = String(selectedAId);
      if (selectedBId) selectB.value = String(selectedBId);

      chipsEl.classList.toggle('hidden', !hasFiles);
      chipsEl.innerHTML = filePool.map(item => {
        const tag = item.id === selectedAId ? 'A' : item.id === selectedBId ? 'B' : '';
        return `
          <span class="wb-vc-chip ${tag ? `is-selected-${tag.toLowerCase()}` : ''}">
            ${tag ? `<span class="wb-vc-chip-tag">${tag}</span>` : ''}
            <span class="wb-vc-chip-name">${esc(item.name)}</span>
            <button type="button" class="wb-vc-chip-remove" data-vc-remove="${item.id}" aria-label="Remove ${esc(item.name)}">×</button>
          </span>
        `;
      }).join('');

      chipsEl.querySelectorAll('[data-vc-remove]').forEach(btn => {
        btn.addEventListener('click', () => {
          const removeId = Number(btn.dataset.vcRemove);
          const idx = filePool.findIndex(item => item.id === removeId);
          if (idx >= 0) filePool.splice(idx, 1);
          if (selectedAId === removeId) {
            selectedAId = filePool.find(item => item.id !== selectedBId)?.id || filePool[0]?.id || null;
          }
          if (selectedBId === removeId) {
            selectedBId = filePool.find(item => item.id !== selectedAId)?.id || null;
          }
          lastResult = null;
          lastResultKey = '';
          lastTextResult = null;
          lastTextKey = '';
          syncControls();
          if (hasPair()) {
            runActiveMode(1);
          } else {
            statsBar.classList.add('hidden');
            prevBtn.disabled = true;
            nextBtn.disabled = true;
            pageLabel.textContent = 'Page 1 / 1';
            stage.innerHTML = `<p class="panel-empty">Import at least 2 PDF files and select Version A and Version B to compare.</p>`;
          }
        });
      });
    };

    const renderView = () => {
      const entryA = getEntry(selectedAId);
      const entryB = getEntry(selectedBId);
      navWrap.classList.toggle('hidden', viewMode === 'text');

      if (viewMode === 'text') {
        if (!lastTextResult || lastTextKey !== pairKey()) return;
        const emptyHint = 'No embedded text found in this PDF. Try Side by side or Diff overlay, or run Standalone OCR first.';
        statsBar.classList.remove('hidden');
        statsBar.innerHTML = `
          <span>A: <strong>${esc(entryA?.name || 'Version A')}</strong> (${lastTextResult.pagesA} pg · ${lastTextResult.wordsA.toLocaleString()} words)</span>
          <span>B: <strong>${esc(entryB?.name || 'Version B')}</strong> (${lastTextResult.pagesB} pg · ${lastTextResult.wordsB.toLocaleString()} words)</span>
          <span>Vocabulary overlap: <strong class="${lastTextResult.similarity < 100 ? 'wb-diff-hot' : ''}">${lastTextResult.similarity}%</strong></span>
        `;
        stage.innerHTML = `
          <div class="wb-vcompare-text-grid">
            <div class="wb-preview-pane wb-vcompare-text-pane">
              <div class="wb-vcompare-pane-head">
                <span class="wb-preview-label">A — ${esc(entryA?.name || 'Version A')}</span>
                <button type="button" class="btn btn-ghost btn-sm wb-vcompare-copy-btn" id="vcCopyA">Copy</button>
              </div>
              <textarea class="wb-vcompare-textarea" readonly placeholder="${emptyHint}">${esc(lastTextResult.textA)}</textarea>
            </div>
            <div class="wb-preview-pane wb-vcompare-text-pane">
              <div class="wb-vcompare-pane-head">
                <span class="wb-preview-label">B — ${esc(entryB?.name || 'Version B')}</span>
                <button type="button" class="btn btn-ghost btn-sm wb-vcompare-copy-btn" id="vcCopyB">Copy</button>
              </div>
              <textarea class="wb-vcompare-textarea" readonly placeholder="${emptyHint}">${esc(lastTextResult.textB)}</textarea>
            </div>
          </div>
        `;
        bindCopyButton('#vcCopyA', () => lastTextResult?.textA || '');
        bindCopyButton('#vcCopyB', () => lastTextResult?.textB || '');
        return;
      }

      if (!lastResult || lastResultKey !== pairKey()) return;
      pageLabel.textContent = `Page ${lastResult.pageNumber} / ${lastResult.maxPages}`;
      prevBtn.disabled = currentPage <= 1;
      nextBtn.disabled = currentPage >= maxPages;
      statsBar.classList.remove('hidden');
      statsBar.innerHTML = `
        <span>A: <strong>${esc(entryA?.name || 'Version A')}</strong> (${lastResult.pagesA} pg)</span>
        <span>B: <strong>${esc(entryB?.name || 'Version B')}</strong> (${lastResult.pagesB} pg)</span>
        <span>Changed pixels on page ${lastResult.pageNumber}: <strong class="${lastResult.diffPercent > 0 ? 'wb-diff-hot' : ''}">${lastResult.diffPercent}%</strong></span>
      `;
      if (viewMode === 'diff') {
        stage.innerHTML = `
          <div class="wb-preview-pane wb-vcompare-diff-pane">
            <span class="wb-preview-label">Visual Diff Overlay (changed pixels in coral)</span>
            <img src="${lastResult.urlDiff}" alt="Visual diff page ${lastResult.pageNumber}">
          </div>
        `;
      } else {
        stage.innerHTML = `
          <div class="wb-compare-preview-grid">
            <div class="wb-preview-pane">
              <span class="wb-preview-label">A — ${esc(entryA?.name || 'Version A')}</span>
              <img src="${lastResult.urlA}" alt="Version A page ${lastResult.pageNumber}">
            </div>
            <div class="wb-preview-pane">
              <span class="wb-preview-label">B — ${esc(entryB?.name || 'Version B')}</span>
              <img src="${lastResult.urlB}" alt="Version B page ${lastResult.pageNumber}">
            </div>
          </div>
        `;
      }
    };

    const loadPage = async pageNum => {
      const entryA = getEntry(selectedAId);
      const entryB = getEntry(selectedBId);
      if (!entryA || !entryB || entryA.id === entryB.id) {
        statsBar.classList.add('hidden');
        prevBtn.disabled = true;
        nextBtn.disabled = true;
        stage.innerHTML = `<p class="panel-empty">Select two different PDF files for Version A and Version B to compare.</p>`;
        return;
      }
      const key = pairKey();
      const seq = ++visualReqSeq;
      stage.innerHTML = `<p class="panel-empty">Rendering page ${pageNum} comparison...</p>`;
      try {
        const res = await renderVisualComparePage(entryA.bytes, entryB.bytes, pageNum, api.pdfjsLib, 1.3);
        if (seq !== visualReqSeq || key !== pairKey()) return;
        lastResult = res;
        lastResultKey = key;
        currentPage = res.pageNumber;
        maxPages = res.maxPages;
        if (viewMode !== 'text') renderView();
      } catch (err) {
        if (seq !== visualReqSeq) return;
        stage.innerHTML = `<p class="panel-empty">${esc(err.message || 'Could not render comparison.')}</p>`;
      }
    };

    const loadTextCompare = async () => {
      const entryA = getEntry(selectedAId);
      const entryB = getEntry(selectedBId);
      if (!entryA || !entryB || entryA.id === entryB.id) {
        statsBar.classList.add('hidden');
        stage.innerHTML = `<p class="panel-empty">Select two different PDF files for Version A and Version B to compare.</p>`;
        return;
      }
      const key = pairKey();
      if (lastTextResult && lastTextKey === key) {
        renderView();
        return;
      }
      const seq = ++textReqSeq;
      statsBar.classList.add('hidden');
      stage.innerHTML = `<p class="panel-empty">Extracting text from both PDFs...</p>`;
      try {
        const res = await extractPdfCompareText(entryA.bytes, entryB.bytes, api.pdfjsLib);
        if (seq !== textReqSeq || key !== pairKey()) return;
        lastTextResult = res;
        lastTextKey = key;
        if (viewMode === 'text') renderView();
      } catch (err) {
        if (seq !== textReqSeq) return;
        stage.innerHTML = `<p class="panel-empty">${esc(err.message || 'Could not extract text from these PDF files.')}</p>`;
      }
    };

    const runActiveMode = pageNum => {
      if (viewMode === 'text') {
        loadTextCompare();
      } else {
        loadPage(pageNum);
      }
    };

    const ensureInitialWorkspaceEntry = async () => {
      const { pages } = api.getState();
      if (!pages.length) return;
      try {
        const active = await ensureActiveBytes();
        filePool.push({
          id: nextEntryId++,
          name: `${active.baseName}.pdf`,
          bytes: active.bytes,
          isWorkspace: true,
          key: '__workspace__'
        });
        selectedAId = filePool[0].id;
        syncControls();
        stage.innerHTML = `<p class="panel-empty">Active workspace PDF loaded as A. Import one or more PDFs above to compare.</p>`;
      } catch {
        // Ignore if workspace bytes cannot be exported right now
      }
    };
    ensureInitialWorkspaceEntry();

    wbBody.querySelectorAll('[data-vc-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.vcView;
        wbBody.querySelectorAll('[data-vc-view]').forEach(b => b.classList.toggle('active', b === btn));
        navWrap.classList.toggle('hidden', viewMode === 'text');
        if (!hasPair()) return;
        if (viewMode === 'text') {
          loadTextCompare();
        } else if (lastResult && lastResultKey === pairKey()) {
          renderView();
        } else {
          loadPage(currentPage);
        }
      });
    });

    selectA.addEventListener('change', () => {
      const nextId = Number(selectA.value);
      if (nextId === selectedBId && filePool.length >= 2) {
        selectedBId = selectedAId;
      }
      selectedAId = nextId;
      lastResult = null;
      lastResultKey = '';
      lastTextResult = null;
      lastTextKey = '';
      syncControls();
      runActiveMode(1);
    });

    selectB.addEventListener('change', () => {
      const nextId = Number(selectB.value);
      if (nextId === selectedAId && filePool.length >= 2) {
        selectedAId = selectedBId;
      }
      selectedBId = nextId;
      lastResult = null;
      lastResultKey = '';
      lastTextResult = null;
      lastTextKey = '';
      syncControls();
      runActiveMode(1);
    });

    swapBtn.addEventListener('click', () => {
      if (!hasPair()) return;
      const tmp = selectedAId;
      selectedAId = selectedBId;
      selectedBId = tmp;
      lastResult = null;
      lastResultKey = '';
      lastTextResult = null;
      lastTextKey = '';
      syncControls();
      runActiveMode(currentPage);
    });

    prevBtn.addEventListener('click', () => { if (currentPage > 1) loadPage(currentPage - 1); });
    nextBtn.addEventListener('click', () => { if (currentPage < maxPages) loadPage(currentPage + 1); });

    document.querySelector('#vcImportPdfs').addEventListener('change', async e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      let addedCount = 0;
      for (const file of files) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (filePool.some(item => item.key === key)) continue;
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          filePool.push({
            id: nextEntryId++,
            name: file.name,
            bytes,
            isWorkspace: false,
            key
          });
          addedCount++;
        } catch {
          // Skip unreadable file
        }
      }
      if (!selectedAId && filePool[0]) selectedAId = filePool[0].id;
      if ((!selectedBId || selectedBId === selectedAId) && filePool.length >= 2) {
        selectedBId = filePool.find(item => item.id !== selectedAId)?.id || null;
      }
      syncControls();
      if (hasPair()) {
        await runActiveMode(1);
      } else if (addedCount > 0 && filePool.length === 1) {
        stage.innerHTML = `<p class="panel-empty">Added ${esc(filePool[0].name)}. Import one more PDF to compare.</p>`;
      }
    });
  }

  function openBatchProcessDialog() {
    openModal({
      title: 'Batch processing',
      subtitle: 'Apply one operation to multiple PDFs locally and download a single ZIP.',
      wide: true,
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Operation
            <select id="batchOpSelect">
              <option value="compress" selected>Optimize / Compress PDFs</option>
              <option value="grayscale">Convert to grayscale</option>
              <option value="sanitize">Sanitize (strip metadata &amp; JS)</option>
              <option value="flatten">Flatten form fields</option>
              <option value="bates">Add Bates numbering</option>
              <option value="resize">Resize / standardize pages</option>
              <option value="booklet">Booklet imposition</option>
              <option value="qr-stamp">Stamp QR code</option>
              <option value="deskew">Deskew &amp; clean scans</option>
              <option value="reverse">Reverse page order</option>
              <option value="protect">Password protect (AES-256)</option>
              <option value="ocr-text">Extract OCR text (.txt)</option>
            </select>
          </label>
          <label class="field-row">Select PDF files
            <input id="batchFilesInput" type="file" accept="application/pdf,.pdf" multiple>
          </label>
        </div>
        <div id="batchExtraOpts" class="wb-form-grid hidden"></div>
        <div id="batchQueueList" class="wb-result-list">
          <p class="panel-empty">Select 2 or more PDF files to queue them for batch processing.</p>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-primary" id="batchRunBtn" disabled>Run batch &amp; download ZIP</button>
      `
    });

    let selectedFiles = [];
    const opSel = document.querySelector('#batchOpSelect');
    const extraWrap = document.querySelector('#batchExtraOpts');
    const queueEl = document.querySelector('#batchQueueList');
    const runBtn = document.querySelector('#batchRunBtn');

    const renderExtraOpts = () => {
      const op = opSel.value;
      if (op === 'bates') {
        extraWrap.classList.remove('hidden');
        extraWrap.innerHTML = `
          <label class="field-row">Bates prefix<input id="batchBatesPrefix" type="text" value="DOC-"></label>
          <label class="field-row">Starting number<input id="batchBatesStart" type="number" min="1" value="1"></label>
        `;
      } else if (op === 'resize' || op === 'booklet') {
        extraWrap.classList.remove('hidden');
        extraWrap.innerHTML = `
          <label class="field-row">Target size
            <select id="batchPageSize">
              <option value="a4" selected>A4</option>
              <option value="letter">US Letter</option>
              <option value="legal">Legal</option>
            </select>
          </label>
        `;
      } else if (op === 'protect') {
        extraWrap.classList.remove('hidden');
        extraWrap.innerHTML = `
          <label class="field-row">Password for all PDFs<input id="batchPassword" type="password" placeholder="Enter password"></label>
        `;
      } else if (op === 'qr-stamp') {
        extraWrap.classList.remove('hidden');
        extraWrap.innerHTML = `
          <label class="field-row">QR URL / Text (leave blank to use filename)<input id="batchQrText" type="text" placeholder="https://..."></label>
        `;
      } else if (op === 'deskew') {
        extraWrap.classList.remove('hidden');
        extraWrap.innerHTML = `
          <label class="field-row">Scan preset
            <select id="batchDeskewPreset">
              <option value="clean-scan" selected>Clean Scan</option>
              <option value="bw-crisp">Crisp Black &amp; White</option>
              <option value="grayscale-boost">Grayscale Boost</option>
            </select>
          </label>
        `;
      } else {
        extraWrap.classList.add('hidden');
        extraWrap.innerHTML = '';
      }
    };
    renderExtraOpts();
    opSel.addEventListener('change', renderExtraOpts);

    const renderQueue = (statuses = []) => {
      if (!selectedFiles.length) {
        queueEl.innerHTML = `<p class="panel-empty">Select 2 or more PDF files to queue them for batch processing.</p>`;
        runBtn.disabled = true;
        return;
      }
      runBtn.disabled = false;
      queueEl.innerHTML = selectedFiles.map((file, idx) => {
        const st = statuses[idx];
        const badge = st?.status === 'done'
          ? `Done (${api.formatFileSize(st.sizeOut || 0)})`
          : st?.status === 'running'
            ? 'Running...'
            : st?.status === 'error'
              ? `Error: ${st.message}`
              : api.formatFileSize(file.size);
        return `
          <div class="wb-result-row ${st?.status === 'error' ? 'is-error' : st?.status === 'done' ? 'is-ok' : ''}">
            <span>${esc(file.name)}</span>
            <span class="tabular">${esc(badge)}</span>
          </div>
        `;
      }).join('');
    };

    document.querySelector('#batchFilesInput').addEventListener('change', e => {
      selectedFiles = Array.from(e.target.files || []);
      renderQueue();
    });

    runBtn.addEventListener('click', async () => {
      if (!selectedFiles.length) return;
      runBtn.disabled = true;
      const statuses = [];
      try {
        setStatus(`Running batch on ${selectedFiles.length} file(s)...`, 'info');
        const opts = {
          batesPrefix: document.querySelector('#batchBatesPrefix')?.value || 'DOC-',
          batesStart: Number(document.querySelector('#batchBatesStart')?.value || 1),
          pageSize: document.querySelector('#batchPageSize')?.value || 'a4',
          password: document.querySelector('#batchPassword')?.value || '',
          qrText: document.querySelector('#batchQrText')?.value || '',
          deskewPreset: document.querySelector('#batchDeskewPreset')?.value || 'clean-scan'
        };
        const res = await runBatchProcess(
          selectedFiles,
          opSel.value,
          opts,
          api.pdfjsLib,
          (idx, info) => {
            statuses[idx] = info;
            renderQueue(statuses);
          }
        );
        if (res.zipBlob) {
          api.triggerDownload(res.zipBlob, res.filename);
          setStatus(`Completed ${res.succeeded} of ${selectedFiles.length} file(s). Downloaded ${res.filename}.`, 'success');
        } else {
          setStatus('No files succeeded in this batch.', 'error');
        }
      } catch (err) {
        setStatus(err.message || 'Batch processing failed.', 'error');
      } finally {
        runBtn.disabled = false;
      }
    });
  }

  function openExtractImagesDialog() {
    extractedImages.forEach(img => URL.revokeObjectURL(img.url));
    extractedImages = [];

    openModal({
      title: 'Extract images',
      subtitle: 'Pull embedded raster images from the active PDF locally.',
      wide: true,
      bodyHtml: `<div id="extractImagesGrid" class="wb-img-grid"><p class="panel-empty">Scanning pages for embedded images...</p></div>`,
      footHtml: `
        <button type="button" class="btn btn-primary" id="extractZipBtn" disabled>Download all as ZIP</button>
      `
    });

    (async () => {
      try {
        const { bytes, baseName } = await ensureActiveBytes();
        extractedImages = await extractImagesFromPdf(bytes, api.pdfjsLib, (i, total) => {
          setStatus(`Scanning page ${i} of ${total}...`, 'info');
        });
        const grid = document.querySelector('#extractImagesGrid');
        if (!extractedImages.length) {
          setStatus('');
          grid.innerHTML = `<p class="panel-empty">No embedded raster images were found in this PDF.</p>`;
          return;
        }
        setStatus(`Found ${extractedImages.length} ${extractedImages.length === 1 ? 'image' : 'images'}.`, 'success');
        grid.innerHTML = extractedImages.map((img, idx) => `
          <div class="wb-img-card">
            <img src="${img.url}" alt="${esc(img.name)}">
            <div class="wb-img-meta">
              <span class="tabular">Page ${img.pageNumber} · ${img.width}×${img.height}</span>
              <button type="button" class="btn btn-secondary btn-sm" data-save-img="${idx}">Save</button>
            </div>
          </div>
        `).join('');
        grid.querySelectorAll('[data-save-img]').forEach(btn => {
          btn.addEventListener('click', () => {
            const item = extractedImages[Number(btn.dataset.saveImg)];
            if (item) api.triggerDownload(item.blob, item.name);
          });
        });
        const zipBtn = document.querySelector('#extractZipBtn');
        zipBtn.disabled = false;
        zipBtn.addEventListener('click', async () => {
          const { zipBlob, filename } = await buildImagesZip(extractedImages, baseName);
          api.triggerDownload(zipBlob, filename);
        });
      } catch (err) {
        setStatus(err.message || 'Image extraction failed.', 'error');
      }
    })();
  }

  function openRemoveBlanksDialog() {
    blankCandidates = [];
    openModal({
      title: 'Remove blank pages',
      subtitle: 'Inspect low-content pages before removing them from the workspace.',
      wide: true,
      bodyHtml: `
        <div class="wb-inline-bar">
          <label class="field-row" style="flex:1;">Whitespace threshold (%)
            <input id="blankThreshold" type="number" min="90" max="100" step="0.1" value="99.2">
          </label>
          <button type="button" class="btn btn-secondary" id="blankScanBtn">Scan pages</button>
        </div>
        <div id="blankResults" class="wb-result-list"><p class="panel-empty">Click Scan pages to check for blank or nearly empty pages.</p></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-danger" id="blankRemoveBtn" disabled>Remove selected pages</button>
      `
    });

    const scan = async () => {
      try {
        setStatus('Analyzing page content...', 'info');
        const { bytes } = await ensureActiveBytes();
        const threshold = Number(document.querySelector('#blankThreshold').value) || 99.2;
        blankCandidates = await detectBlankPages(bytes, api.pdfjsLib, threshold, (i, t) => {
          setStatus(`Checking page ${i} of ${t}...`, 'info');
        });
        const list = document.querySelector('#blankResults');
        const blanks = blankCandidates.filter(p => p.isBlank);
        setStatus(blanks.length ? `Detected ${blanks.length} likely blank ${blanks.length === 1 ? 'page' : 'pages'}.` : 'No blank pages detected at this threshold.', blanks.length ? 'success' : 'info');
        list.innerHTML = blankCandidates.map(p => `
          <label class="wb-check-row ${p.isBlank ? 'is-flagged' : ''}">
            <input type="checkbox" data-blank-idx="${p.pageIndex}" ${p.isBlank ? 'checked' : ''}>
            <span>Page ${p.pageNumber}${p.isBlank ? ' — Likely blank' : ''}</span>
            <span class="tabular">${p.whitenessPercent}% white${p.hasText ? ' · has text' : ''}</span>
          </label>
        `).join('');
        document.querySelector('#blankRemoveBtn').disabled = false;
      } catch (err) {
        setStatus(err.message || 'Scan failed.', 'error');
      }
    };

    document.querySelector('#blankScanBtn').addEventListener('click', scan);
    document.querySelector('#blankRemoveBtn').addEventListener('click', () => {
      const checked = [...wbBody.querySelectorAll('[data-blank-idx]:checked')].map(el => Number(el.dataset.blankIdx));
      if (!checked.length) {
        setStatus('Select at least one page to remove.', 'error');
        return;
      }
      api.removePageIndices(checked);
      closeModal();
      api.showToast(`Removed ${checked.length} ${checked.length === 1 ? 'page' : 'pages'}.`);
    });
    scan();
  }

  function openBatesDialog() {
    openModal({
      title: 'Bates numbering',
      subtitle: 'Apply sequential archival or legal IDs as native PDF text.',
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Prefix
            <input id="batesPrefix" type="text" value="DOC-">
          </label>
          <label class="field-row">Suffix
            <input id="batesSuffix" type="text" value="">
          </label>
          <label class="field-row">Starting number
            <input id="batesStart" type="number" min="0" value="1">
          </label>
          <label class="field-row">Digits (padding)
            <input id="batesDigits" type="number" min="1" max="12" value="6">
          </label>
          <label class="field-row">Position
            <select id="batesPos">
              <option value="bottom-right" selected>Bottom right</option>
              <option value="bottom-center">Bottom center</option>
              <option value="bottom-left">Bottom left</option>
              <option value="top-right">Top right</option>
              <option value="top-center">Top center</option>
              <option value="top-left">Top left</option>
            </select>
          </label>
          <label class="field-row">Font size (pt)
            <input id="batesSize" type="number" min="6" max="36" value="10">
          </label>
        </div>
        <div class="wb-preview-line">
          <span>Preview</span>
          <strong id="batesPreview" class="mono tabular">DOC-000001</strong>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="batesApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="batesDownload">Download PDF</button>
      `
    });

    const getOpts = () => ({
      prefix: document.querySelector('#batesPrefix').value,
      suffix: document.querySelector('#batesSuffix').value,
      startNumber: Number(document.querySelector('#batesStart').value),
      digits: Number(document.querySelector('#batesDigits').value),
      position: document.querySelector('#batesPos').value,
      fontSize: Number(document.querySelector('#batesSize').value)
    });

    const updatePreview = () => {
      document.querySelector('#batesPreview').textContent = formatBatesNumber(0, getOpts());
    };
    wbBody.querySelectorAll('input, select').forEach(el => el.addEventListener('input', updatePreview));

    const run = async mode => {
      try {
        setStatus('Applying Bates numbers...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await applyBatesNumbering(bytes, getOpts());
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-bates.pdf`);
          closeModal();
          api.showToast('Bates numbers applied.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-bates.pdf`);
          setStatus('Downloaded Bates-numbered PDF.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not apply Bates numbering.', 'error');
      }
    };
    document.querySelector('#batesApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#batesDownload').addEventListener('click', () => run('download'));
  }

  function openOverlayDialog() {
    overlayFileBytes = null;
    overlayFileName = '';
    openModal({
      title: 'Overlay / underlay PDF',
      subtitle: 'Composite a letterhead, watermark, or background PDF onto every page.',
      bodyHtml: `
        <label class="field-row">Overlay PDF file
          <input id="overlayFileInput" type="file" accept="application/pdf,.pdf">
        </label>
        <div class="wb-form-grid">
          <label class="field-row">Layer order
            <select id="overlayMode">
              <option value="overlay" selected>Overlay (above page)</option>
              <option value="underlay">Underlay (behind page)</option>
            </select>
          </label>
          <label class="field-row">Repeat rule
            <select id="overlayRepeat">
              <option value="repeat-last" selected>Repeat last page</option>
              <option value="cycle">Cycle pages</option>
              <option value="first-only">First page only</option>
            </select>
          </label>
        </div>
        <label class="field-row">Opacity (<span id="overlayOpacityVal" class="tabular">100%</span>)
          <input id="overlayOpacity" type="range" min="10" max="100" value="100">
        </label>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="overlayApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="overlayDownload">Download PDF</button>
      `
    });

    document.querySelector('#overlayFileInput').addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      overlayFileName = f.name;
      overlayFileBytes = new Uint8Array(await f.arrayBuffer());
      setStatus(`Loaded overlay: ${overlayFileName}`, 'info');
    });
    document.querySelector('#overlayOpacity').addEventListener('input', e => {
      document.querySelector('#overlayOpacityVal').textContent = `${e.target.value}%`;
    });

    const run = async mode => {
      if (!overlayFileBytes) {
        setStatus('Select a second PDF file to overlay.', 'error');
        return;
      }
      try {
        setStatus('Compositing PDFs locally...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await applyOverlayPdf(bytes, overlayFileBytes, {
          mode: document.querySelector('#overlayMode').value,
          repeat: document.querySelector('#overlayRepeat').value,
          opacity: Number(document.querySelector('#overlayOpacity').value) / 100
        });
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-overlay.pdf`);
          closeModal();
          api.showToast('Overlay applied to workspace.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-overlay.pdf`);
          setStatus('Downloaded composited PDF.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Overlay failed.', 'error');
      }
    };
    document.querySelector('#overlayApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#overlayDownload').addEventListener('click', () => run('download'));
  }

  function openGrayscaleDialog() {
    openModal({
      title: 'Convert to grayscale',
      subtitle: 'Produce a monochrome copy suited for black-and-white printing.',
      bodyHtml: `
        <p class="wb-notice">This renders each page as a grayscale image, which makes text non-selectable unless you run OCR afterwards. Your original remains untouched if you choose Download.</p>
        <div class="wb-form-grid">
          <label class="field-row">Render sharpness
            <select id="grayScale">
              <option value="1.25">Standard (1.25×)</option>
              <option value="1.5" selected>Sharp (1.5×)</option>
              <option value="2">Print high (2×)</option>
            </select>
          </label>
          <label class="field-row">JPEG quality (%)
            <input id="grayQuality" type="number" min="50" max="95" value="88">
          </label>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="grayApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="grayDownload">Download PDF</button>
      `
    });

    const run = async mode => {
      try {
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await convertPdfToGrayscale(bytes, api.pdfjsLib, {
          scale: Number(document.querySelector('#grayScale').value),
          quality: Number(document.querySelector('#grayQuality').value) / 100
        }, (i, t) => setStatus(`Converting page ${i} of ${t}...`, 'info'));
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-grayscale.pdf`);
          closeModal();
          api.showToast('Converted to grayscale.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-grayscale.pdf`);
          setStatus(`Downloaded grayscale PDF (${api.formatFileSize(out.byteLength)}).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Grayscale conversion failed.', 'error');
      }
    };
    document.querySelector('#grayApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#grayDownload').addEventListener('click', () => run('download'));
  }

  function openTextMarkdownHtmlDialog() {
    openModal({
      title: 'Text, Markdown, or HTML to PDF',
      subtitle: 'Generate a clean local PDF directly from typed content or a local file.',
      wide: true,
      bodyHtml: `
        <div class="wb-seg" role="tablist">
          <button type="button" class="active" data-create-format="markdown">Markdown</button>
          <button type="button" data-create-format="text">Plain text</button>
          <button type="button" data-create-format="html">HTML</button>
        </div>
        <div class="wb-inline-bar">
          <input id="createFileInput" type="file" accept=".txt,.md,.markdown,.html,.htm,text/plain,text/markdown,text/html">
        </div>
        <textarea id="createSourceText" class="wb-textarea" rows="10" placeholder="# Project Notes&#10;&#10;Write Markdown, plain text, or HTML here..."></textarea>
        <div class="wb-form-grid">
          <label class="field-row">Page size
            <select id="createPageSize">
              <option value="letter" selected>US Letter</option>
              <option value="a4">A4</option>
              <option value="legal">Legal</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select id="createOrient">
              <option value="portrait" selected>Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label class="field-row">Font size (pt)
            <input id="createFontSize" type="number" min="8" max="20" value="11">
          </label>
          <label class="field-row">Margin (pt)
            <input id="createMargin" type="number" min="24" max="96" value="50">
          </label>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="createOpenWs">Open in workspace</button>
        <button type="button" class="btn btn-primary" id="createDownload">Download PDF</button>
      `
    });

    let fmt = 'markdown';
    wbBody.querySelectorAll('[data-create-format]').forEach(btn => {
      btn.addEventListener('click', () => {
        fmt = btn.dataset.createFormat;
        wbBody.querySelectorAll('[data-create-format]').forEach(b => b.classList.toggle('active', b === btn));
      });
    });

    document.querySelector('#createFileInput').addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      document.querySelector('#createSourceText').value = await f.text();
      if (/\.html?$/i.test(f.name)) fmt = 'html';
      else if (/\.md$/i.test(f.name)) fmt = 'markdown';
      else fmt = 'text';
      wbBody.querySelectorAll('[data-create-format]').forEach(b => b.classList.toggle('active', b.dataset.createFormat === fmt));
      setStatus(`Loaded ${f.name}`, 'info');
    });

    const run = async mode => {
      const source = document.querySelector('#createSourceText').value;
      if (!source.trim()) {
        setStatus('Enter content or choose a local file first.', 'error');
        return;
      }
      try {
        setStatus('Generating PDF locally...', 'info');
        const opts = {
          pageSize: document.querySelector('#createPageSize').value,
          orientation: document.querySelector('#createOrient').value,
          fontSize: Number(document.querySelector('#createFontSize').value),
          margin: Number(document.querySelector('#createMargin').value)
        };
        const out = fmt === 'markdown'
          ? await markdownToPdfBytes(source, opts)
          : fmt === 'html'
            ? await htmlToPdfBytes(source, opts)
            : await textToPdfBytes(source, opts);
        const filename = `${fmt}-document.pdf`;
        if (mode === 'workspace') {
          await api.importPdfBytesAsNew(out, filename);
          closeModal();
          api.showToast(`Created ${filename} in workspace.`);
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), filename);
          setStatus(`Downloaded ${filename}.`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not generate PDF.', 'error');
      }
    };
    document.querySelector('#createOpenWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#createDownload').addEventListener('click', () => run('download'));
  }

  function openImagesToPdfDialog() {
    createImagesQueue = [];
    openModal({
      title: 'Images to PDF',
      subtitle: 'Arrange PNG, JPEG, or WebP images into a sized PDF document.',
      bodyHtml: `
        <label class="field-row">Select images
          <input id="imgToPdfInput" type="file" accept="image/png,image/jpeg,image/webp" multiple>
        </label>
        <div id="imgToPdfList" class="wb-result-list"><p class="panel-empty">No images selected yet.</p></div>
        <div class="wb-form-grid">
          <label class="field-row">Page size
            <select id="imgPageSize">
              <option value="letter" selected>US Letter</option>
              <option value="a4">A4</option>
              <option value="legal">Legal</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select id="imgOrient">
              <option value="portrait" selected>Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          <label class="field-row">Placement
            <select id="imgFitMode">
              <option value="fit" selected>Fit inside page</option>
              <option value="fill">Fill page</option>
              <option value="match-image">Match image size</option>
            </select>
          </label>
          <label class="field-row">Margin (pt)
            <input id="imgMargin" type="number" min="0" max="72" value="20">
          </label>
        </div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="imgOpenWs">Open in workspace</button>
        <button type="button" class="btn btn-primary" id="imgDownload">Download PDF</button>
      `
    });

    const renderQueue = () => {
      const el = document.querySelector('#imgToPdfList');
      if (!createImagesQueue.length) {
        el.innerHTML = `<p class="panel-empty">No images selected yet.</p>`;
        return;
      }
      el.innerHTML = createImagesQueue.map((file, idx) => `
        <div class="wb-result-row">
          <span>${idx + 1}. ${esc(file.name)}</span>
          <span class="tabular">${api.formatFileSize(file.size)}</span>
        </div>
      `).join('');
    };

    document.querySelector('#imgToPdfInput').addEventListener('change', e => {
      createImagesQueue = Array.from(e.target.files || []);
      renderQueue();
    });

    const run = async mode => {
      if (!createImagesQueue.length) {
        setStatus('Select one or more images first.', 'error');
        return;
      }
      try {
        setStatus('Building PDF from images...', 'info');
        const out = await imagesToPdfBytes(createImagesQueue, {
          pageSize: document.querySelector('#imgPageSize').value,
          orientation: document.querySelector('#imgOrient').value,
          fitMode: document.querySelector('#imgFitMode').value,
          margin: Number(document.querySelector('#imgMargin').value)
        });
        if (mode === 'workspace') {
          await api.importPdfBytesAsNew(out, 'images.pdf');
          closeModal();
          api.showToast('Images imported as PDF.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), 'images.pdf');
          setStatus('Downloaded images.pdf.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Image conversion failed.', 'error');
      }
    };
    document.querySelector('#imgOpenWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#imgDownload').addEventListener('click', () => run('download'));
  }

  function openPdfToCsvDialog() {
    lastCsvResult = null;
    openModal({
      title: 'PDF to CSV',
      subtitle: 'Cluster positioned text into rows for spreadsheet export.',
      wide: true,
      bodyHtml: `<div id="csvPreviewWrap"><p class="panel-empty">Extracting rows from document...</p></div>`,
      footHtml: `<button type="button" class="btn btn-primary" id="csvDownloadBtn" disabled>Download CSV</button>`
    });

    (async () => {
      try {
        const { bytes, baseName } = await ensureActiveBytes();
        lastCsvResult = await pdfToCsv(bytes, api.pdfjsLib);
        const wrap = document.querySelector('#csvPreviewWrap');
        const previewRows = lastCsvResult.rows.slice(0, 40);
        if (!previewRows.length) {
          wrap.innerHTML = `<p class="panel-empty">No selectable text rows found. Run OCR on scanned pages first.</p>`;
          return;
        }
        wrap.innerHTML = `
          <div class="wb-table-wrap">
            <table class="wb-table">
              <tbody>
                ${previewRows.map(row => `<tr>${row.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
              </tbody>
            </table>
          </div>
          ${lastCsvResult.rows.length > 40 ? `<p class="wb-muted">Showing first 40 of ${lastCsvResult.rows.length} rows.</p>` : ''}
        `;
        const dlBtn = document.querySelector('#csvDownloadBtn');
        dlBtn.disabled = false;
        dlBtn.addEventListener('click', () => {
          api.triggerDownload(new Blob([lastCsvResult.csv], { type: 'text/csv;charset=utf-8' }), `${baseName}.csv`);
        });
      } catch (err) {
        setStatus(err.message || 'CSV extraction failed.', 'error');
      }
    })();
  }

  function openPdfToDocxDialog() {
    openModal({
      title: 'PDF to DOCX',
      subtitle: 'Export extracted text into a structured Word document (.docx).',
      bodyHtml: `
        <p class="wb-notice">This browser-only export preserves text rows and page breaks in a standard .docx file. Complex magazine layouts and vector diagrams are not reproduced pixel-for-pixel.</p>
      `,
      footHtml: `<button type="button" class="btn btn-primary" id="docxExportBtn">Export .docx</button>`
    });
    document.querySelector('#docxExportBtn').addEventListener('click', async () => {
      try {
        setStatus('Building .docx archive locally...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const blob = await pdfToDocxBytes(bytes, api.pdfjsLib, baseName);
        api.triggerDownload(blob, `${baseName}.docx`);
        setStatus(`Exported ${baseName}.docx (${api.formatFileSize(blob.size)}).`, 'success');
      } catch (err) {
        setStatus(err.message || 'DOCX export failed.', 'error');
      }
    });
  }

  function openProtectDialog() {
    openModal({
      title: 'Password protect PDF',
      subtitle: 'Encrypt locally using Web Crypto AES-256 or legacy RC4.',
      bodyHtml: `
        <div class="wb-form-grid">
          <label class="field-row">Open password
            <input id="protUserPw" type="password" placeholder="Required to open PDF">
          </label>
          <label class="field-row">Confirm password
            <input id="protConfirmPw" type="password" placeholder="Re-enter password">
          </label>
          <label class="field-row">Owner password (optional)
            <input id="protOwnerPw" type="password" placeholder="For changing permissions">
          </label>
          <label class="field-row">Encryption algorithm
            <select id="protAlgo">
              <option value="AES-256" selected>AES-256 (Recommended)</option>
              <option value="RC4">RC4 128-bit (Legacy)</option>
            </select>
          </label>
        </div>
        <div class="wb-checks-grid">
          <label class="toggle-row"><span>Allow printing</span><input id="protPrint" type="checkbox" checked></label>
          <label class="toggle-row"><span>Allow copying text</span><input id="protCopy" type="checkbox"></label>
          <label class="toggle-row"><span>Allow annotations</span><input id="protAnnot" type="checkbox" checked></label>
          <label class="toggle-row"><span>Allow filling forms</span><input id="protForms" type="checkbox" checked></label>
          <label class="toggle-row"><span>Allow modifying</span><input id="protMod" type="checkbox"></label>
        </div>
      `,
      footHtml: `<button type="button" class="btn btn-primary" id="protRunBtn">Encrypt &amp; download</button>`
    });

    document.querySelector('#protRunBtn').addEventListener('click', async () => {
      const pw = document.querySelector('#protUserPw').value;
      const confirmPw = document.querySelector('#protConfirmPw').value;
      if (!pw) {
        setStatus('Enter a password to encrypt the PDF.', 'error');
        return;
      }
      if (pw !== confirmPw) {
        setStatus('Passwords do not match.', 'error');
        return;
      }
      try {
        setStatus('Encrypting locally...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const encrypted = await protectPdfBytes(bytes, {
          userPassword: pw,
          ownerPassword: document.querySelector('#protOwnerPw').value || pw,
          algorithm: document.querySelector('#protAlgo').value,
          allowPrinting: document.querySelector('#protPrint').checked,
          allowCopying: document.querySelector('#protCopy').checked,
          allowAnnotating: document.querySelector('#protAnnot').checked,
          allowFillingForms: document.querySelector('#protForms').checked,
          allowModifying: document.querySelector('#protMod').checked
        });
        api.triggerDownload(new Blob([encrypted], { type: 'application/pdf' }), `${baseName}-protected.pdf`);
        setStatus(`Encrypted PDF downloaded (${api.formatFileSize(encrypted.byteLength)}).`, 'success');
      } catch (err) {
        setStatus(err.message || 'Encryption failed.', 'error');
      }
    });
  }

  function openUnlockPdfDialog() {
    unlockSourceBytes = null;
    unlockSourceName = '';
    openModal({
      title: 'Unlock PDF',
      subtitle: 'Decrypt a password-protected PDF completely on your device.',
      bodyHtml: `
        <label class="field-row">Encrypted PDF file
          <input id="unlockFileInput" type="file" accept="application/pdf,.pdf">
        </label>
        <label class="field-row">Password
          <input id="unlockPwInput" type="password" placeholder="Enter user or owner password">
        </label>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="unlockOpenWs">Open in workspace</button>
        <button type="button" class="btn btn-primary" id="unlockDownload">Download unlocked</button>
      `
    });

    document.querySelector('#unlockFileInput').addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      unlockSourceName = f.name.replace(/\.pdf$/i, '') || 'document';
      unlockSourceBytes = new Uint8Array(await f.arrayBuffer());
      setStatus(`Loaded ${f.name}`, 'info');
    });

    const run = async mode => {
      const pw = document.querySelector('#unlockPwInput').value;
      if (!unlockSourceBytes) {
        setStatus('Select an encrypted PDF file first.', 'error');
        return;
      }
      try {
        setStatus('Decrypting locally...', 'info');
        const unlocked = await unlockPdfBytes(unlockSourceBytes, pw);
        const outName = `${unlockSourceName}-unlocked.pdf`;
        if (mode === 'workspace') {
          await api.importPdfBytesAsNew(unlocked, outName);
          closeModal();
          api.showToast('Unlocked PDF opened in workspace.');
        } else {
          api.triggerDownload(new Blob([unlocked], { type: 'application/pdf' }), outName);
          setStatus(`Unlocked PDF downloaded (${api.formatFileSize(unlocked.byteLength)}).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Incorrect password or unsupported encryption.', 'error');
      }
    };
    document.querySelector('#unlockOpenWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#unlockDownload').addEventListener('click', () => run('download'));
  }

  function openSanitizeDialog() {
    openModal({
      title: 'Sanitize PDF',
      subtitle: 'Strip hidden metadata, JavaScript triggers, open actions, and attachments.',
      bodyHtml: `
        <p class="wb-notice">This cleans Info and XMP metadata, catalog OpenAction, embedded JavaScript, associated attachments, and page/annotation action triggers.</p>
        <div id="sanitizeReport" class="wb-result-list"></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="sanApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="sanDownload">Download sanitized</button>
      `
    });
    const run = async mode => {
      try {
        setStatus('Sanitizing document...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = await sanitizePdfBytes(bytes);
        document.querySelector('#sanitizeReport').innerHTML = result.removed.map(item => `
          <div class="wb-result-row"><span>${esc(item)}</span><span>Cleaned</span></div>
        `).join('');
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(result.bytes, `${baseName}-sanitized.pdf`);
          closeModal();
          api.showToast('PDF sanitized.');
        } else {
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), `${baseName}-sanitized.pdf`);
          setStatus(`Downloaded sanitized PDF (${api.formatFileSize(result.bytes.byteLength)}).`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Sanitize failed.', 'error');
      }
    };
    document.querySelector('#sanApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#sanDownload').addEventListener('click', () => run('download'));
  }

  function openFlattenDialog() {
    openModal({
      title: 'Flatten forms',
      subtitle: 'Convert interactive AcroForm fields into permanent static page content.',
      bodyHtml: `<p class="wb-notice">Flattening removes form interactivity so values cannot be changed in PDF readers. Use Download to keep your editable original in the workspace.</p>`,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="flatApplyWs">Replace workspace</button>
        <button type="button" class="btn btn-primary" id="flatDownload">Download flattened</button>
      `
    });
    const run = async mode => {
      try {
        setStatus('Flattening form fields...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = await flattenPdfBytes(bytes);
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(result.bytes, `${baseName}-flattened.pdf`);
          closeModal();
          api.showToast(`Flattened ${result.fieldCount} form ${result.fieldCount === 1 ? 'field' : 'fields'}.`);
        } else {
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), `${baseName}-flattened.pdf`);
          setStatus(`Flattened ${result.fieldCount} field${result.fieldCount === 1 ? '' : 's'} and downloaded.`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Flatten failed.', 'error');
      }
    };
    document.querySelector('#flatApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#flatDownload').addEventListener('click', () => run('download'));
  }

  function openUnlockFormsDialog() {
    openModal({
      title: 'Unlock read-only forms',
      subtitle: 'Clear read-only flags across locked PDF form fields.',
      bodyHtml: `<p class="wb-notice">Useful for government, HR, or invoice PDFs whose fields are marked read-only but not encrypted.</p>`,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="ufApplyWs">Unlock in workspace</button>
        <button type="button" class="btn btn-primary" id="ufDownload">Download unlocked</button>
      `
    });
    const run = async mode => {
      try {
        setStatus('Unlocking read-only fields...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const result = await unlockFormFieldsBytes(bytes);
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(result.bytes, `${baseName}-editable.pdf`);
          closeModal();
          api.showToast(`Unlocked ${result.unlockedCount} read-only ${result.unlockedCount === 1 ? 'field' : 'fields'}.`);
        } else {
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), `${baseName}-editable.pdf`);
          setStatus(`Unlocked ${result.unlockedCount} field${result.unlockedCount === 1 ? '' : 's'} and downloaded.`, 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not unlock form fields.', 'error');
      }
    };
    document.querySelector('#ufApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#ufDownload').addEventListener('click', () => run('download'));
  }

  function openDiagnosticsDialog() {
    lastDiagnostics = null;
    openModal({
      title: 'PDF info & diagnostics',
      subtitle: 'Inspect structure, version, fonts, encryption, and page dimensions.',
      wide: true,
      bodyHtml: `<div id="diagWrap"><p class="panel-empty">Inspecting document...</p></div>`,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="diagCopyJson" disabled>Copy JSON</button>
        <button type="button" class="btn btn-primary" id="diagDownloadJson" disabled>Export JSON</button>
      `
    });

    (async () => {
      try {
        const activeDoc = api.getActiveDocument();
        const source = activeDoc?.bytes ? { bytes: new Uint8Array(activeDoc.bytes), baseName: activeDoc.name.replace(/\.pdf$/i, '') } : await ensureActiveBytes();
        lastDiagnostics = await inspectPdfDiagnostics(source.bytes, api.pdfjsLib);
        const d = lastDiagnostics;
        document.querySelector('#diagWrap').innerHTML = `
          <div class="wb-kv-grid">
            <div class="wb-kv"><span>PDF version</span><strong class="tabular">${esc(d.pdfVersion)}</strong></div>
            <div class="wb-kv"><span>File size</span><strong class="tabular">${api.formatFileSize(d.byteSize)}</strong></div>
            <div class="wb-kv"><span>Pages</span><strong class="tabular">${d.pageCount}</strong></div>
            <div class="wb-kv"><span>Encryption</span><strong>${esc(d.encryptionAlgorithm)}</strong></div>
            <div class="wb-kv"><span>Form fields</span><strong class="tabular">${d.formFieldCount}</strong></div>
            <div class="wb-kv"><span>Annotations</span><strong class="tabular">${d.annotationCount}</strong></div>
            <div class="wb-kv"><span>Bookmarks</span><strong class="tabular">${d.bookmarkCount}</strong></div>
            <div class="wb-kv"><span>Detected fonts</span><strong class="tabular">${d.fonts.length}</strong></div>
          </div>
          ${d.fonts.length ? `<div class="wb-diag-block"><h3>Fonts</h3><p>${esc(d.fonts.join(', '))}</p></div>` : ''}
          ${d.pages.length ? `
            <div class="wb-diag-block">
              <h3>Page dimensions</h3>
              <div class="wb-table-wrap">
                <table class="wb-table">
                  <thead><tr><th>Page</th><th>Width (pt)</th><th>Height (pt)</th><th>Rotation</th></tr></thead>
                  <tbody>
                    ${d.pages.slice(0, 50).map(p => `<tr><td class="tabular">${p.pageNumber}</td><td class="tabular">${p.widthPt}</td><td class="tabular">${p.heightPt}</td><td class="tabular">${p.rotation}°</td></tr>`).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          ` : ''}
        `;
        const copyBtn = document.querySelector('#diagCopyJson');
        const dlBtn = document.querySelector('#diagDownloadJson');
        copyBtn.disabled = false;
        dlBtn.disabled = false;
        copyBtn.addEventListener('click', async () => {
          await navigator.clipboard?.writeText(JSON.stringify(d, null, 2));
          api.showToast('Diagnostics JSON copied.');
        });
        dlBtn.addEventListener('click', () => {
          api.triggerDownload(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), `${source.baseName}-diagnostics.json`);
        });
      } catch (err) {
        setStatus(err.message || 'Diagnostics failed.', 'error');
      }
    })();
  }

  function openBookmarksDialog() {
    bookmarksDraft = [];
    openModal({
      title: 'Bookmarks & outline',
      subtitle: 'Read, add, reorder, or remove PDF navigation bookmarks.',
      wide: true,
      bodyHtml: `
        <div class="wb-inline-bar">
          <input id="bmTitleInput" type="text" placeholder="Bookmark title (e.g. Chapter 1)" style="flex:1;">
          <input id="bmPageInput" type="number" min="1" value="1" style="width:88px;" aria-label="Page number">
          <button type="button" class="btn btn-secondary" id="bmAddBtn">Add</button>
        </div>
        <div id="bmList" class="wb-result-list"><p class="panel-empty">Reading existing outline...</p></div>
      `,
      footHtml: `
        <button type="button" class="btn btn-secondary" id="bmApplyWs">Save to workspace</button>
        <button type="button" class="btn btn-primary" id="bmDownload">Download PDF</button>
      `
    });

    const renderList = () => {
      const el = document.querySelector('#bmList');
      if (!bookmarksDraft.length) {
        el.innerHTML = `<p class="panel-empty">No bookmarks yet. Add one above.</p>`;
        return;
      }
      el.innerHTML = bookmarksDraft.map((bm, idx) => `
        <div class="wb-bm-row">
          <input type="text" value="${esc(bm.title)}" data-bm-title="${idx}" aria-label="Bookmark title">
          <input type="number" min="1" value="${bm.pageNumber}" data-bm-page="${idx}" class="tabular" style="width:76px;" aria-label="Bookmark page">
          <button type="button" class="btn btn-ghost btn-icon btn-sm" data-bm-up="${idx}" ${idx === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" data-bm-down="${idx}" ${idx === bookmarksDraft.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" data-bm-del="${idx}" aria-label="Delete bookmark">×</button>
        </div>
      `).join('');

      el.querySelectorAll('[data-bm-title]').forEach(inp => {
        inp.addEventListener('input', () => { bookmarksDraft[Number(inp.dataset.bmTitle)].title = inp.value; });
      });
      el.querySelectorAll('[data-bm-page]').forEach(inp => {
        inp.addEventListener('input', () => { bookmarksDraft[Number(inp.dataset.bmPage)].pageNumber = Number(inp.value) || 1; });
      });
      el.querySelectorAll('[data-bm-up]').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.bmUp);
          if (i > 0) {
            [bookmarksDraft[i - 1], bookmarksDraft[i]] = [bookmarksDraft[i], bookmarksDraft[i - 1]];
            renderList();
          }
        });
      });
      el.querySelectorAll('[data-bm-down]').forEach(btn => {
        btn.addEventListener('click', () => {
          const i = Number(btn.dataset.bmDown);
          if (i < bookmarksDraft.length - 1) {
            [bookmarksDraft[i + 1], bookmarksDraft[i]] = [bookmarksDraft[i], bookmarksDraft[i + 1]];
            renderList();
          }
        });
      });
      el.querySelectorAll('[data-bm-del]').forEach(btn => {
        btn.addEventListener('click', () => {
          bookmarksDraft.splice(Number(btn.dataset.bmDel), 1);
          renderList();
        });
      });
    };

    document.querySelector('#bmAddBtn').addEventListener('click', () => {
      const title = document.querySelector('#bmTitleInput').value.trim();
      const pageNumber = Math.max(1, Number(document.querySelector('#bmPageInput').value) || 1);
      if (!title) {
        setStatus('Enter a bookmark title.', 'error');
        return;
      }
      bookmarksDraft.push({ title, pageNumber, level: 0 });
      document.querySelector('#bmTitleInput').value = '';
      setStatus('');
      renderList();
    });

    (async () => {
      try {
        const { bytes } = await ensureActiveBytes();
        bookmarksDraft = await readPdfBookmarks(bytes, api.pdfjsLib);
        renderList();
      } catch (err) {
        renderList();
        setStatus(err.message || 'Could not read existing bookmarks.', 'error');
      }
    })();

    const run = async mode => {
      try {
        setStatus('Writing PDF outline...', 'info');
        const { bytes, baseName } = await ensureActiveBytes();
        const out = await writePdfBookmarks(bytes, bookmarksDraft);
        if (mode === 'workspace') {
          await api.replaceWorkspaceWithPdf(out, `${baseName}-bookmarked.pdf`);
          closeModal();
          api.showToast('Bookmarks saved.');
        } else {
          api.triggerDownload(new Blob([out], { type: 'application/pdf' }), `${baseName}-bookmarked.pdf`);
          setStatus('Downloaded PDF with bookmarks.', 'success');
        }
      } catch (err) {
        setStatus(err.message || 'Could not save bookmarks.', 'error');
      }
    };
    document.querySelector('#bmApplyWs').addEventListener('click', () => run('workspace'));
    document.querySelector('#bmDownload').addEventListener('click', () => run('download'));
  }

  // ==================== Connecting-Node Pipeline Canvas ====================
  function computeBoardSize() {
    let maxX = 1040;
    let maxY = 500;
    for (const n of pipelineGraph.nodes) {
      maxX = Math.max(maxX, (n.x || 0) + 270);
      maxY = Math.max(maxY, (n.y || 0) + 180);
    }
    return { width: maxX, height: maxY };
  }

  function makeEdgePath(x1, y1, x2, y2) {
    const dx = Math.max(54, Math.abs(x2 - x1) * 0.5);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }

  function getPortCenter(boardEl, nodeId, kind) {
    const attrName = kind === 'in' ? 'portIn' : 'portOut';
    const port = Array.from(boardEl.querySelectorAll(`[data-port-${kind}]`))
      .find(el => el.dataset[attrName] === nodeId);
    if (!port) return null;
    const boardRect = boardEl.getBoundingClientRect();
    const portRect = port.getBoundingClientRect();
    return {
      x: portRect.left - boardRect.left + portRect.width / 2,
      y: portRect.top - boardRect.top + portRect.height / 2
    };
  }

  function updatePipeEdges(boardEl) {
    const svg = boardEl?.querySelector('#pipeSvgLayer');
    if (!svg) return;
    const size = computeBoardSize();
    svg.setAttribute('width', String(size.width));
    svg.setAttribute('height', String(size.height));
    svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);

    const edgeMarkup = pipelineGraph.edges.map(edge => {
      const a = getPortCenter(boardEl, edge.fromId, 'out');
      const b = getPortCenter(boardEl, edge.toId, 'in');
      if (!a || !b) return '';
      const d = makeEdgePath(a.x, a.y, b.x, b.y);
      return `
        <g class="pipe-edge-group" data-edge-id="${esc(edge.id)}">
          <path class="pipe-edge-hit" d="${d}" />
          <path class="pipe-edge" d="${d}" marker-end="url(#pipeArrow)" />
        </g>
      `;
    }).join('');

    const wirePreview = pipeActiveWire
      ? `<path class="pipe-edge is-preview" d="${makeEdgePath(pipeActiveWire.startX, pipeActiveWire.startY, pipeActiveWire.currX, pipeActiveWire.currY)}" marker-end="url(#pipeArrow)" />`
      : '';

    svg.innerHTML = `
      <defs>
        <marker id="pipeArrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#ed6a2c" />
        </marker>
      </defs>
      ${edgeMarkup}
      ${wirePreview}
    `;

    svg.querySelectorAll('[data-edge-id]').forEach(group => {
      group.addEventListener('click', e => {
        e.stopPropagation();
        const edgeId = group.dataset.edgeId;
        pushPipelineUndo('Disconnect wire');
        pipelineGraph = disconnectEdge(pipelineGraph, edgeId);
        renderPipelineView();
        api.showToast('Wire disconnected');
      });
    });
  }

  function renderInspectorFields(node) {
    if (!node) {
      return `<p class="panel-empty">Click any node on the canvas to adjust its settings, or add tools from the palette.</p>`;
    }
    const def = getStepDef(node.toolId);
    const p = node.params || {};
    const fieldWrap = html => `<div class="pipe-insp-fields">${html}</div>`;

    let controls = '';
    switch (node.toolId) {
      case 'input':
        controls = `<p class="pipe-insp-note">Reads the active document from the workspace. To build a PDF directly from images instead, add an <strong>Images to PDF</strong> input node and connect it.</p>`;
        break;
      case 'images-to-pdf':
        controls = fieldWrap(`
          <label class="field-row">Add images
            <input id="pipeImgInput" type="file" accept="image/png,image/jpeg,image/webp" multiple>
          </label>
          <div class="pipe-img-queue">
            ${pipelineImages.length
              ? pipelineImages.map((f, i) => `
                  <div class="pipe-img-row">
                    <span>${esc(f.name)}</span>
                    <button type="button" class="btn btn-ghost btn-icon btn-sm" data-pipe-rm-img="${i}" aria-label="Remove image">×</button>
                  </div>
                `).join('')
              : `<span class="pipe-insp-note">No images queued yet.</span>`}
          </div>
          <label class="field-row">Page size
            <select data-node-param="pageSize">
              <option value="letter" ${p.pageSize !== 'a4' && p.pageSize !== 'legal' ? 'selected' : ''}>US Letter</option>
              <option value="a4" ${p.pageSize === 'a4' ? 'selected' : ''}>A4</option>
              <option value="legal" ${p.pageSize === 'legal' ? 'selected' : ''}>Legal</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select data-node-param="orientation">
              <option value="portrait" ${p.orientation !== 'landscape' ? 'selected' : ''}>Portrait</option>
              <option value="landscape" ${p.orientation === 'landscape' ? 'selected' : ''}>Landscape</option>
            </select>
          </label>
          <label class="field-row">Margin (pt)
            <input type="number" min="0" max="72" value="${Number(p.margin ?? 24)}" data-node-param="margin">
          </label>
        `);
        break;
      case 'reverse':
        controls = `<p class="pipe-insp-note">Flips page order from last page to first. No extra settings needed.</p>`;
        break;
      case 'n-up':
        controls = fieldWrap(`
          <label class="field-row">Pages per sheet
            <select data-node-param="perSheet">
              ${[2, 4, 6, 9, 16].map(n => `<option value="${n}" ${Number(p.perSheet || 2) === n ? 'selected' : ''}>${n}-up</option>`).join('')}
            </select>
          </label>
          <label class="field-row">Sheet size
            <select data-node-param="pageSize">
              <option value="letter" ${p.pageSize !== 'a4' && p.pageSize !== 'legal' ? 'selected' : ''}>US Letter</option>
              <option value="a4" ${p.pageSize === 'a4' ? 'selected' : ''}>A4</option>
              <option value="legal" ${p.pageSize === 'legal' ? 'selected' : ''}>Legal</option>
            </select>
          </label>
          <label class="field-row">Orientation
            <select data-node-param="orientation">
              <option value="landscape" ${p.orientation !== 'portrait' ? 'selected' : ''}>Landscape</option>
              <option value="portrait" ${p.orientation === 'portrait' ? 'selected' : ''}>Portrait</option>
            </select>
          </label>
          <label class="toggle-row">
            <span>Draw subtle borders</span>
            <input type="checkbox" data-node-param="drawBorder" ${p.drawBorder !== false ? 'checked' : ''}>
          </label>
        `);
        break;
      case 'remove-blank':
        controls = fieldWrap(`
          <label class="field-row">Whitespace threshold (%)
            <input type="number" min="90" max="100" step="0.1" value="${Number(p.threshold ?? 99)}" data-node-param="threshold">
          </label>
          <p class="pipe-insp-note">Pages whiter than this ratio are removed automatically.</p>
        `);
        break;
      case 'split-count':
        controls = fieldWrap(`
          <label class="field-row">Pages per output PDF
            <input type="number" min="1" max="500" value="${Number(p.pagesPerFile ?? 2)}" data-node-param="pagesPerFile">
          </label>
          <p class="pipe-insp-note">Outputs a ZIP archive containing split PDF files. Connect directly to Export output.</p>
        `);
        break;
      case 'watermark':
        controls = fieldWrap(`
          <label class="field-row">Watermark text
            <input type="text" value="${esc(p.text ?? 'CONFIDENTIAL')}" data-node-param="text">
          </label>
          <label class="field-row">Placement
            <select data-node-param="placement">
              <option value="diagonal" ${(!p.placement || p.placement === 'diagonal') ? 'selected' : ''}>Diagonal</option>
              <option value="center" ${p.placement === 'center' ? 'selected' : ''}>Center</option>
              <option value="header" ${p.placement === 'header' ? 'selected' : ''}>Header</option>
              <option value="footer" ${p.placement === 'footer' ? 'selected' : ''}>Footer</option>
            </select>
          </label>
          <div class="pipe-insp-row">
            <label class="field-row">Size (pt)
              <input type="number" min="8" max="120" value="${Number(p.fontSize ?? 42)}" data-node-param="fontSize">
            </label>
            <label class="field-row">Opacity
              <input type="number" min="0.05" max="1" step="0.05" value="${Number(p.opacity ?? 0.2)}" data-node-param="opacity">
            </label>
          </div>
          <label class="field-row">Color
            <input type="color" value="${esc(p.color || '#b84a14')}" data-node-param="color">
          </label>
        `);
        break;
      case 'bates':
        controls = fieldWrap(`
          <div class="pipe-insp-row">
            <label class="field-row">Prefix
              <input type="text" value="${esc(p.prefix ?? 'DOC-')}" data-node-param="prefix">
            </label>
            <label class="field-row">Suffix
              <input type="text" value="${esc(p.suffix ?? '')}" data-node-param="suffix">
            </label>
          </div>
          <div class="pipe-insp-row">
            <label class="field-row">Start #
              <input type="number" min="0" value="${Number(p.startNumber ?? 1)}" data-node-param="startNumber">
            </label>
            <label class="field-row">Digits
              <input type="number" min="1" max="12" value="${Number(p.digits ?? 6)}" data-node-param="digits">
            </label>
          </div>
          <label class="field-row">Position
            <select data-node-param="position">
              ${['bottom-right', 'bottom-center', 'bottom-left', 'top-right', 'top-center', 'top-left'].map(pos =>
                `<option value="${pos}" ${(p.position || 'bottom-right') === pos ? 'selected' : ''}>${pos.replace('-', ' ')}</option>`
              ).join('')}
            </select>
          </label>
          <label class="field-row">Font size (pt)
            <input type="number" min="6" max="36" value="${Number(p.fontSize ?? 10)}" data-node-param="fontSize">
          </label>
          <div class="wb-preview-line">
            <span>Sample</span>
            <strong id="pipeBatesSample" class="mono tabular">${esc(formatBatesNumber(0, p))}</strong>
          </div>
        `);
        break;
      case 'grayscale':
        controls = fieldWrap(`
          <label class="field-row">Sharpness
            <select data-node-param="scale">
              <option value="1.25" ${Number(p.scale) === 1.25 ? 'selected' : ''}>Standard (1.25×)</option>
              <option value="1.5" ${(!p.scale || Number(p.scale) === 1.5) ? 'selected' : ''}>Sharp (1.5×)</option>
              <option value="2" ${Number(p.scale) === 2 ? 'selected' : ''}>Print high (2×)</option>
            </select>
          </label>
          <label class="field-row">JPEG quality (0.5–0.95)
            <input type="number" min="0.5" max="0.95" step="0.05" value="${Number(p.quality ?? 0.88)}" data-node-param="quality">
          </label>
        `);
        break;
      case 'metadata':
        controls = fieldWrap(`
          <label class="field-row">Mode
            <select data-node-param="mode">
              <option value="update" ${p.mode !== 'strip' ? 'selected' : ''}>Update metadata fields</option>
              <option value="strip" ${p.mode === 'strip' ? 'selected' : ''}>Strip all metadata</option>
            </select>
          </label>
          ${p.mode !== 'strip' ? `
            <label class="field-row">Title<input type="text" value="${esc(p.title ?? '')}" data-node-param="title" placeholder="Keep existing"></label>
            <label class="field-row">Author<input type="text" value="${esc(p.author ?? '')}" data-node-param="author" placeholder="Keep existing"></label>
            <label class="field-row">Subject<input type="text" value="${esc(p.subject ?? '')}" data-node-param="subject" placeholder="Keep existing"></label>
            <label class="field-row">Keywords (comma separated)<input type="text" value="${esc(p.keywords ?? '')}" data-node-param="keywords" placeholder="report, 2026"></label>
          ` : `<p class="pipe-insp-note">Clears title, author, subject, keywords, creator, and producer tags.</p>`}
        `);
        break;
      case 'bookmarks':
        controls = fieldWrap(`
          <label class="field-row">Bookmarks (Title | Page)
            <textarea class="wb-textarea" rows="5" data-node-param="entriesText" placeholder="Cover | 1&#10;Summary | 2">${esc(p.entriesText ?? 'Cover | 1\nSummary | 2')}</textarea>
          </label>
        `);
        break;
      case 'compress':
        controls = fieldWrap(`
          <label class="field-row">Compression mode
            <select data-node-param="level">
              <option value="standard" ${p.level !== 'strong' ? 'selected' : ''}>Standard (lossless object streams)</option>
              <option value="strong" ${p.level === 'strong' ? 'selected' : ''}>Strong (raster JPEG pages)</option>
            </select>
          </label>
        `);
        break;
      case 'sanitize':
        controls = `<p class="pipe-insp-note">Strips hidden JavaScript actions, embedded attachments, open actions, and metadata.</p>`;
        break;
      case 'flatten':
        controls = `<p class="pipe-insp-note">Bakes interactive AcroForm fields into fixed static page artwork.</p>`;
        break;
      case 'unlock-forms':
        controls = `<p class="pipe-insp-note">Clears read-only flags on form fields so they become editable again.</p>`;
        break;
      case 'extract-images':
        controls = `<p class="pipe-insp-note">Extracts embedded raster images into a ZIP archive. Connect directly to Export output.</p>`;
        break;
      case 'encrypt':
        controls = fieldWrap(`
          <label class="field-row">Password (required)
            <input type="password" value="${esc(p.userPassword ?? '')}" placeholder="Enter password" data-node-param="userPassword">
          </label>
          <label class="field-row">Algorithm
            <select data-node-param="algorithm">
              <option value="AES-256" ${p.algorithm !== 'RC4' ? 'selected' : ''}>AES-256 (Recommended)</option>
              <option value="RC4" ${p.algorithm === 'RC4' ? 'selected' : ''}>RC4 128-bit</option>
            </select>
          </label>
          <label class="toggle-row"><span>Allow printing</span><input type="checkbox" data-node-param="allowPrinting" ${p.allowPrinting !== false ? 'checked' : ''}></label>
          <label class="toggle-row"><span>Allow copying text</span><input type="checkbox" data-node-param="allowCopying" ${p.allowCopying ? 'checked' : ''}></label>
        `);
        break;
      case 'export':
        controls = fieldWrap(`
          <label class="field-row">Filename suffix
            <input type="text" value="${esc(p.suffix ?? '-pipeline')}" data-node-param="suffix">
          </label>
          <p class="pipe-insp-note">Output files use this suffix when downloading or replacing the workspace.</p>
        `);
        break;
      default:
        controls = `<p class="pipe-insp-note">${esc(def?.description || '')}</p>`;
    }

    const connectedEdges = pipelineGraph.edges.filter(e => e.fromId === node.id || e.toId === node.id);

    return `
      <div class="pipe-insp-head">
        <div class="pipe-insp-title">
          <span class="pipe-node-icon">${toolIcon(def?.icon || 'tools', 16)}</span>
          <div>
            <strong>${esc(def?.label || node.toolId)}</strong>
            <span>${esc(def?.description || '')}</span>
          </div>
        </div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" id="pipeInspCloseBtn" aria-label="Close inspector">×</button>
      </div>
      <div class="pipe-insp-body">
        ${controls}
      </div>
      <div class="pipe-insp-foot">
        <button type="button" class="btn btn-secondary btn-sm" id="pipeDupNodeBtn">${toolIcon('copy', 13)} Duplicate</button>
        <button type="button" class="btn btn-secondary btn-sm" id="pipeUnwireNodeBtn" ${!connectedEdges.length ? 'disabled' : ''}>Disconnect</button>
        <button type="button" class="btn btn-danger btn-sm" id="pipeDelNodeBtn">${toolIcon('trash', 13)} Delete</button>
      </div>
    `;
  }

  function renderPipelineView() {
    const view = document.querySelector('#pipelineView');
    if (!view) return;
    const presets = loadPipelinePresets();
    const validation = validatePipelineGraph(pipelineGraph);
    const boardSize = computeBoardSize();
    const selectedNode = pipelineGraph.nodes.find(n => n.id === pipelineGraph.selectedNodeId) || null;

    view.innerHTML = `
      <div class="pipe-shell">
        <div class="pipe-toolbar">
          <div class="pipe-toolbar-left">
            <button type="button" class="btn btn-secondary btn-sm pipe-compact-toggle" id="pipeTogglePalette" aria-expanded="${pipePaletteOpen}">
              ${toolIcon('plus', 14)}<span>Steps</span>
            </button>
            <div class="pipe-title-block">
              <h1>Pipeline canvas</h1>
              <span class="tabular">${pipelineGraph.nodes.length} nodes · ${pipelineGraph.edges.length} wires</span>
            </div>
          </div>

          <div class="pipe-toolbar-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="pipeUndoBtn" ${!pipelineHistory.canUndo() ? 'disabled' : ''} title="Undo (Ctrl+Z)">
              ${toolIcon('undo', 14)}<span class="hide-xs">Undo</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="pipeRedoBtn" ${!pipelineHistory.canRedo() ? 'disabled' : ''} title="Redo (Ctrl+Shift+Z)">
              ${toolIcon('redo', 14)}<span class="hide-xs">Redo</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="pipeArrangeBtn" title="Auto-arrange nodes">
              ${toolIcon('arrange', 14)}<span class="hide-mobile">Auto-arrange</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="pipeSavePresetBtn" title="Save preset">
              ${toolIcon('save', 14)}<span class="hide-mobile">Save</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm pipe-compact-toggle" id="pipeToggleInspector" aria-expanded="${pipeInspectorOpen}">
              ${toolIcon('sliders', 14)}<span>Inspector</span>
            </button>
            <button type="button" class="btn btn-secondary btn-sm" id="pipeRunApplyBtn" ${!validation.valid ? 'disabled' : ''}>Run &amp; replace</button>
            <button type="button" class="btn btn-primary btn-sm" id="pipeRunDownloadBtn" ${!validation.valid ? 'disabled' : ''}>
              ${toolIcon('play', 14)}<span>Run &amp; download</span>
            </button>
          </div>
        </div>

        <div class="pipe-status-bar ${validation.valid ? 'is-ok' : 'is-warn'}" id="pipeStatusBar">
          <span>${validation.valid ? 'Ready — drag nodes to reposition, drag ● to ● to connect, click a wire to disconnect.' : esc(validation.error)}</span>
          ${pipelineRunError ? `<strong class="pipe-err-text">${esc(pipelineRunError)}</strong>` : ''}
        </div>

        <div class="pipe-workspace ${pipePaletteOpen ? 'palette-open' : ''} ${pipeInspectorOpen ? 'inspector-open' : ''}">
          <aside class="pipe-palette" aria-label="Pipeline tool nodes">
            <div class="pipe-palette-head">
              <strong>Add node</strong>
              <button type="button" class="btn btn-ghost btn-icon btn-sm pipe-compact-toggle" id="pipeClosePalette" aria-label="Close steps">×</button>
            </div>
            <div class="pipe-palette-scroll">
              ${PIPELINE_GROUPS.map(group => {
                const items = PIPELINE_STEPS.filter(s => s.group === group.id);
                return `
                  <div class="pipe-pal-group">
                    <div class="pipe-pal-label">${esc(group.label)}</div>
                    ${items.map(def => `
                      <button type="button" class="pipe-pal-item" data-add-node="${esc(def.id)}">
                        <span class="pipe-pal-icon">${toolIcon(def.icon, 14)}</span>
                        <span class="pipe-pal-copy">
                          <strong>${esc(def.label)}</strong>
                          <span>${esc(def.description)}</span>
                        </span>
                      </button>
                    `).join('')}
                  </div>
                `;
              }).join('')}

              ${presets.length ? `
                <div class="pipe-pal-group">
                  <div class="pipe-pal-label">Saved presets</div>
                  ${presets.map((preset, idx) => `
                    <div class="pipe-preset-row">
                      <button type="button" class="btn btn-ghost btn-sm" data-load-preset="${idx}">${esc(preset.name)}</button>
                      <button type="button" class="btn btn-ghost btn-icon btn-sm" data-del-preset="${idx}" aria-label="Delete preset">×</button>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
            </div>
          </aside>

          <div class="pipe-canvas-scroll" id="pipeCanvasScroll">
            <div class="pipe-canvas-board" id="pipeCanvasBoard" style="width:${boardSize.width}px;height:${boardSize.height}px;">
              <svg class="pipe-svg-layer" id="pipeSvgLayer" width="${boardSize.width}" height="${boardSize.height}" viewBox="0 0 ${boardSize.width} ${boardSize.height}"></svg>
              ${pipelineGraph.nodes.map(node => {
                const def = getStepDef(node.toolId);
                const isSelected = node.id === pipelineGraph.selectedNodeId;
                const status = pipelineNodeStatus[node.id] || '';
                const badge = status === 'running' ? 'Running…' : status === 'done' ? 'Done' : status === 'error' ? 'Error' : '';
                return `
                  <div
                    class="pipe-node group-${esc(def?.group || 'edit')} ${isSelected ? 'is-selected' : ''} ${status ? `is-${status}` : ''}"
                    data-node-id="${esc(node.id)}"
                    style="left:${Math.round(node.x || 36)}px;top:${Math.round(node.y || 80)}px;"
                  >
                    ${def?.hasIn ? `<button type="button" class="pipe-port pipe-port-in" data-port-in="${esc(node.id)}" title="Input port — drop wire here" aria-label="Input port for ${esc(def?.label || node.toolId)}"></button>` : ''}
                    <div class="pipe-node-head" data-drag-node="${esc(node.id)}">
                      <span class="pipe-node-icon">${toolIcon(def?.icon || 'tools', 14)}</span>
                      <strong class="pipe-node-title">${esc(def?.label || node.toolId)}</strong>
                      ${badge ? `<span class="pipe-node-status">${badge}</span>` : ''}
                    </div>
                    <div class="pipe-node-summary">${esc(summarizeNodeParams(node))}</div>
                    ${def?.hasOut ? `<button type="button" class="pipe-port pipe-port-out" data-port-out="${esc(node.id)}" title="Drag to another node's input port" aria-label="Output port for ${esc(def?.label || node.toolId)}"></button>` : ''}
                  </div>
                `;
              }).join('')}
            </div>

            ${pipelineRunLog.length ? `
              <div class="pipe-run-log">
                <strong>Last run</strong>
                ${pipelineRunLog.map(entry => `
                  <div class="wb-result-row">
                    <span>${entry.step}. ${esc(entry.label)}</span>
                    <span class="tabular">${api.formatFileSize(entry.beforeBytes)} → ${api.formatFileSize(entry.afterBytes)}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>

          <aside class="pipe-inspector" id="pipeInspector" aria-label="Selected node settings">
            ${renderInspectorFields(selectedNode)}
          </aside>
        </div>
      </div>
    `;

    syncPipelineUndoButtons();

    const boardEl = view.querySelector('#pipeCanvasBoard');
    requestAnimationFrame(() => updatePipeEdges(boardEl));

    // Compact toggles
    view.querySelector('#pipeTogglePalette')?.addEventListener('click', () => {
      pipePaletteOpen = !pipePaletteOpen;
      if (pipePaletteOpen && window.innerWidth <= 1080) pipeInspectorOpen = false;
      renderPipelineView();
    });
    view.querySelector('#pipeClosePalette')?.addEventListener('click', () => {
      pipePaletteOpen = false;
      renderPipelineView();
    });
    view.querySelector('#pipeToggleInspector')?.addEventListener('click', () => {
      pipeInspectorOpen = !pipeInspectorOpen;
      if (pipeInspectorOpen && window.innerWidth <= 1080) pipePaletteOpen = false;
      renderPipelineView();
    });
    view.querySelector('#pipeInspCloseBtn')?.addEventListener('click', () => {
      pipeInspectorOpen = false;
      renderPipelineView();
    });

    // Undo / Redo / Auto-arrange / Save preset
    view.querySelector('#pipeUndoBtn')?.addEventListener('click', undoPipeline);
    view.querySelector('#pipeRedoBtn')?.addEventListener('click', redoPipeline);
    view.querySelector('#pipeArrangeBtn')?.addEventListener('click', () => {
      pushPipelineUndo('Auto-arrange');
      pipelineGraph.nodes = autoArrangeGraph(pipelineGraph.nodes, pipelineGraph.edges);
      renderPipelineView();
    });
    view.querySelector('#pipeSavePresetBtn')?.addEventListener('click', () => {
      if (!pipelineGraph.nodes.length) return;
      const name = `Flow (${pipelineGraph.nodes.length} nodes)`;
      const next = [...loadPipelinePresets(), { name, updatedAt: Date.now(), nodes: cloneGraph(pipelineGraph).nodes, edges: cloneGraph(pipelineGraph).edges }];
      savePipelinePresets(next);
      refreshWorks();
      api.showToast('Pipeline saved to Works & presets.');
      renderPipelineView();
    });

    // Add node from palette
    view.querySelectorAll('[data-add-node]').forEach(btn => {
      btn.addEventListener('click', () => {
        const def = getStepDef(btn.dataset.addNode);
        if (!def) return;
        pushPipelineUndo(`Add ${def.label}`);
        const id = `node-${def.id}-${Date.now().toString(36)}-${pipelineNodeCounter++}`;
        const sel = pipelineGraph.nodes.find(n => n.id === pipelineGraph.selectedNodeId);
        const selDef = sel ? getStepDef(sel.toolId) : null;
        const maxX = Math.max(36, ...pipelineGraph.nodes.map(n => n.x || 0));
        const x = sel ? (sel.x + 248) : (maxX + 248);
        const y = sel ? sel.y : 120;
        const newNode = { id, toolId: def.id, x, y, params: { ...(def.defaultParams || {}) } };
        pipelineGraph.nodes.push(newNode);
        // Auto-wire from selected node if output is open
        if (sel && selDef?.hasOut && def.hasIn && !pipelineGraph.edges.some(e => e.fromId === sel.id)) {
          const connected = connectNodes(pipelineGraph, sel.id, id);
          if (connected.ok) pipelineGraph = connected.graph;
        }
        pipelineGraph.selectedNodeId = id;
        pipeInspectorOpen = true;
        if (window.innerWidth <= 1080) pipePaletteOpen = false;
        renderPipelineView();
      });
    });

    // Load / delete presets
    view.querySelectorAll('[data-load-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = loadPipelinePresets()[Number(btn.dataset.loadPreset)];
        if (!preset) return;
        pushPipelineUndo('Load preset');
        pipelineGraph = {
          nodes: (preset.nodes || []).map(n => ({ ...n, params: { ...(n.params || {}) } })),
          edges: (preset.edges || []).map(e => ({ ...e })),
          selectedNodeId: preset.nodes?.[0]?.id || null
        };
        renderPipelineView();
      });
    });
    view.querySelectorAll('[data-del-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const next = loadPipelinePresets();
        next.splice(Number(btn.dataset.delPreset), 1);
        savePipelinePresets(next);
        refreshWorks();
        renderPipelineView();
      });
    });

    // Click empty canvas clears selection
    boardEl?.addEventListener('click', e => {
      if (e.target === boardEl) {
        pipelineGraph.selectedNodeId = null;
        if (window.innerWidth <= 1080) pipeInspectorOpen = false;
        renderPipelineView();
      }
    });

    // Node selection & pointer dragging
    view.querySelectorAll('[data-node-id]').forEach(nodeEl => {
      const nodeId = nodeEl.dataset.nodeId;
      nodeEl.addEventListener('click', e => {
        if (e.target.closest('.pipe-port')) return;
        if (pipelineGraph.selectedNodeId !== nodeId) {
          pipelineGraph.selectedNodeId = nodeId;
          pipeInspectorOpen = true;
          renderPipelineView();
        }
      });

      const dragHandle = nodeEl.querySelector('[data-drag-node]');
      dragHandle?.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('.pipe-port')) return;
        const node = pipelineGraph.nodes.find(n => n.id === nodeId);
        if (!node) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = node.x || 0;
        const origY = node.y || 0;
        const snapshotBefore = cloneGraph(pipelineGraph);
        let moved = false;

        dragHandle.setPointerCapture(e.pointerId);
        const onMove = ev => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!moved && Math.hypot(dx, dy) < 4) return;
          moved = true;
          node.x = Math.max(12, Math.round(origX + dx));
          node.y = Math.max(12, Math.round(origY + dy));
          nodeEl.style.left = `${node.x}px`;
          nodeEl.style.top = `${node.y}px`;
          updatePipeEdges(boardEl);
        };
        const onUp = () => {
          dragHandle.removeEventListener('pointermove', onMove);
          dragHandle.removeEventListener('pointerup', onUp);
          dragHandle.removeEventListener('pointercancel', onUp);
          if (moved) {
            pipelineHistory.push(snapshotBefore, 'Move node');
            syncPipelineUndoButtons();
            const size = computeBoardSize();
            boardEl.style.width = `${size.width}px`;
            boardEl.style.height = `${size.height}px`;
            updatePipeEdges(boardEl);
          }
        };
        dragHandle.addEventListener('pointermove', onMove);
        dragHandle.addEventListener('pointerup', onUp);
        dragHandle.addEventListener('pointercancel', onUp);
      });
    });

    // Output port drag-to-wire
    view.querySelectorAll('[data-port-out]').forEach(portOut => {
      const fromId = portOut.dataset.portOut;
      portOut.addEventListener('pointerdown', e => {
        e.stopPropagation();
        e.preventDefault();
        const start = getPortCenter(boardEl, fromId, 'out');
        if (!start) return;
        pipeActiveWire = { fromId, startX: start.x, startY: start.y, currX: start.x, currY: start.y };
        updatePipeEdges(boardEl);

        const onMove = ev => {
          const rect = boardEl.getBoundingClientRect();
          pipeActiveWire.currX = ev.clientX - rect.left;
          pipeActiveWire.currY = ev.clientY - rect.top;
          updatePipeEdges(boardEl);
        };
        const onUp = ev => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          const elUnder = document.elementFromPoint(ev.clientX, ev.clientY);
          const portIn = elUnder?.closest?.('[data-port-in]');
          const nodeUnder = elUnder?.closest?.('[data-node-id]');
          const targetId = portIn?.dataset?.portIn || nodeUnder?.dataset?.nodeId;
          pipeActiveWire = null;
          if (targetId && targetId !== fromId) {
            const next = connectNodes(pipelineGraph, fromId, targetId);
            if (next.ok) {
              pushPipelineUndo('Connect nodes');
              pipelineGraph = next.graph;
              api.showToast('Nodes connected');
            } else {
              api.showToast(next.error);
            }
          }
          renderPipelineView();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    });

    // Inspector parameter updates
    pipeParamSnapshotPushed = false;
    const inspEl = view.querySelector('#pipeInspector');
    inspEl?.querySelectorAll('[data-node-param]').forEach(el => {
      const eventName = (el.type === 'checkbox' || el.tagName === 'SELECT') ? 'change' : 'input';
      el.addEventListener(eventName, () => {
        if (!selectedNode) return;
        if (!pipeParamSnapshotPushed) {
          pushPipelineUndo(`Edit ${getStepDef(selectedNode.toolId)?.label || 'node'}`);
          pipeParamSnapshotPushed = true;
        }
        const key = el.dataset.nodeParam;
        if (!selectedNode.params) selectedNode.params = {};
        if (el.type === 'checkbox') selectedNode.params[key] = el.checked;
        else if (el.type === 'number') selectedNode.params[key] = Number(el.value);
        else selectedNode.params[key] = el.value;

        // Update node summary live without losing focus
        const nodeCard = Array.from(boardEl?.querySelectorAll('[data-node-id]') || [])
          .find(el => el.dataset.nodeId === selectedNode.id)
          ?.querySelector('.pipe-node-summary');
        if (nodeCard) nodeCard.textContent = summarizeNodeParams(selectedNode);
        const batesSample = inspEl.querySelector('#pipeBatesSample');
        if (batesSample) batesSample.textContent = formatBatesNumber(0, selectedNode.params);

        // If metadata mode toggled, re-render inspector fields
        if (selectedNode.toolId === 'metadata' && key === 'mode') {
          renderPipelineView();
          return;
        }

        // Re-validate run buttons live
        const v = validatePipelineGraph(pipelineGraph);
        const runApply = view.querySelector('#pipeRunApplyBtn');
        const runDl = view.querySelector('#pipeRunDownloadBtn');
        const statusBar = view.querySelector('#pipeStatusBar');
        if (runApply) runApply.disabled = !v.valid;
        if (runDl) runDl.disabled = !v.valid;
        if (statusBar) {
          statusBar.classList.toggle('is-ok', v.valid);
          statusBar.classList.toggle('is-warn', !v.valid);
          statusBar.firstElementChild.textContent = v.valid
            ? 'Ready — drag nodes to reposition, drag ● to ● to connect, click a wire to disconnect.'
            : v.error;
        }
      });
    });

    // Images-to-PDF node file picker
    inspEl?.querySelector('#pipeImgInput')?.addEventListener('change', e => {
      const files = Array.from(e.target.files || []);
      if (!files.length) return;
      pipelineImages = [...pipelineImages, ...files];
      renderPipelineView();
    });
    inspEl?.querySelectorAll('[data-pipe-rm-img]').forEach(btn => {
      btn.addEventListener('click', () => {
        pipelineImages.splice(Number(btn.dataset.pipeRmImg), 1);
        renderPipelineView();
      });
    });

    // Inspector actions: duplicate / disconnect / delete
    inspEl?.querySelector('#pipeDupNodeBtn')?.addEventListener('click', () => {
      if (!selectedNode) return;
      pushPipelineUndo('Duplicate node');
      const copyId = `node-${selectedNode.toolId}-${Date.now().toString(36)}-${pipelineNodeCounter++}`;
      const copy = {
        id: copyId,
        toolId: selectedNode.toolId,
        x: (selectedNode.x || 36) + 36,
        y: (selectedNode.y || 80) + 128,
        params: { ...(selectedNode.params || {}) }
      };
      pipelineGraph.nodes.push(copy);
      pipelineGraph.selectedNodeId = copyId;
      renderPipelineView();
    });
    inspEl?.querySelector('#pipeUnwireNodeBtn')?.addEventListener('click', () => {
      if (!selectedNode) return;
      pushPipelineUndo('Disconnect node');
      pipelineGraph.edges = pipelineGraph.edges.filter(e => e.fromId !== selectedNode.id && e.toId !== selectedNode.id);
      renderPipelineView();
    });
    inspEl?.querySelector('#pipeDelNodeBtn')?.addEventListener('click', () => {
      if (!selectedNode) return;
      pushPipelineUndo('Delete node');
      pipelineGraph.nodes = pipelineGraph.nodes.filter(n => n.id !== selectedNode.id);
      pipelineGraph.edges = pipelineGraph.edges.filter(e => e.fromId !== selectedNode.id && e.toId !== selectedNode.id);
      pipelineGraph.selectedNodeId = pipelineGraph.nodes[0]?.id || null;
      renderPipelineView();
    });

    // Execute DAG pipeline
    const execute = async mode => {
      pipelineNodeStatus = {};
      pipelineRunError = '';
      pipelineRunLog = [];
      try {
        const validationNow = validatePipelineGraph(pipelineGraph);
        if (!validationNow.valid) throw new Error(validationNow.error);

        let initialBytes = null;
        let baseName = 'document';
        if (validationNow.sourceNode.toolId === 'input') {
          const built = await ensureActiveBytes();
          initialBytes = built.bytes;
          baseName = built.baseName;
        } else {
          baseName = 'images';
        }

        const result = await runPipelineGraph(
          initialBytes,
          pipelineGraph,
          api.pdfjsLib,
          { pipelineImages },
          p => {
            if (p.nodeId) pipelineNodeStatus[p.nodeId] = p.status;
            const nodeCard = Array.from(view.querySelectorAll('[data-node-id]'))
              .find(el => el.dataset.nodeId === p.nodeId);
            if (nodeCard) {
              nodeCard.classList.toggle('is-running', p.status === 'running');
              nodeCard.classList.toggle('is-done', p.status === 'done');
              const head = nodeCard.querySelector('.pipe-node-head');
              let badge = head?.querySelector('.pipe-node-status');
              if (!badge && head) {
                badge = document.createElement('span');
                badge.className = 'pipe-node-status';
                head.appendChild(badge);
              }
              if (badge) badge.textContent = p.status === 'running' ? 'Running…' : 'Done';
            }
          }
        );

        pipelineRunLog = result.log;
        const suffix = result.filenameSuffix || '-pipeline';
        if (result.outputKind === 'zip') {
          const fname = `${baseName}${suffix}.zip`;
          api.triggerDownload(new Blob([result.bytes], { type: 'application/zip' }), fname);
          api.showToast(`Pipeline complete — downloaded ${fname}`);
        } else if (mode === 'workspace' && !result.hasEncrypt) {
          const fname = `${baseName}${suffix}.pdf`;
          await api.replaceWorkspaceWithPdf(result.bytes, fname);
          api.showToast('Pipeline complete — updated workspace.');
        } else {
          const fname = `${baseName}${suffix}.pdf`;
          api.triggerDownload(new Blob([result.bytes], { type: 'application/pdf' }), fname);
          api.showToast(result.hasEncrypt ? 'Encrypted pipeline PDF downloaded.' : 'Pipeline PDF downloaded.');
        }
        renderPipelineView();
      } catch (err) {
        pipelineRunError = err.message || 'Pipeline execution failed.';
        renderPipelineView();
      }
    };

    view.querySelector('#pipeRunApplyBtn')?.addEventListener('click', () => execute('workspace'));
    view.querySelector('#pipeRunDownloadBtn')?.addEventListener('click', () => execute('download'));
  }

  // ==================== Bind Static Workbench Triggers ====================
  document.querySelector('#heroCatalogSearch')?.addEventListener('input', e => {
    heroQuery = e.target.value;
    renderHeroCatalog();
  });
  document.querySelector('#drawerToolSearch')?.addEventListener('input', e => {
    drawerQuery = e.target.value;
    renderDrawerTools();
  });
  document.querySelector('#quickFindBtn')?.addEventListener('click', openQuickFind);
  document.querySelector('#appInfoBtn')?.addEventListener('click', openAppInfo);
  document.querySelector('#filesAddMoreBtn')?.addEventListener('click', () => api.openFilesPicker());

  // Keyboard Ctrl/Cmd+K quick finder
  window.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openQuickFind();
    }
  });

  // Initial renders
  renderHeroCatalog();
  renderDrawerTools();
  renderFilesPanel();
  refreshWorks();

  return {
    refreshFiles: renderFilesPanel,
    refreshTools: renderDrawerTools,
    refreshCatalog: renderHeroCatalog,
    refreshWorks,
    renderPipeline: renderPipelineView,
    undoPipeline,
    redoPipeline,
    canUndoPipeline: () => pipelineHistory.canUndo(),
    canRedoPipeline: () => pipelineHistory.canRedo(),
    syncPipelineUndoButtons,
    openQuickFind,
    openAppInfo,
    launchTool,
    consumePendingTool() {
      const next = pendingToolAfterImport;
      pendingToolAfterImport = null;
      if (next) {
        setTimeout(() => launchTool(next), 120);
      }
    },
    toolCount: TOOL_CATALOG.length
  };
}
