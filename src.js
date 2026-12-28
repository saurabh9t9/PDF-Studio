import './style.css';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';
import { isPointInLayer, screenToPageCoords } from './src/engine/coordinates.js';
import { fitTextareaToContent } from './src/engine/inlineTextOverlay.js';
import { computeMagneticSnap } from './src/engine/snapEngine.js';
import { areTextLinesCompatible, findTextBlockAt } from './src/engine/textBlocks.js';
import { convertDocxInBrowser } from './src/engine/docxConverter.js';
import { pdfEngine } from './src/engine/pdfEngine/index.js';
import {
  clearPdfCache,
  getCachedImage,
  getCachedPdfDocument,
  invalidatePdfDocument,
  sanitizePdfText
} from './src/editor/pdfCache.js';
import {
  applyFormFieldValues,
  describeFormFields,
  renderFormFieldElements
} from './src/editor/forms.js';
import {
  animateDialogOpen,
  animatePanelHide,
  animatePanelShow,
  animateThemeTransition,
  animateToast,
  animateWidth,
  resetMotionElement,
  revealElement,
  staggerChildren
} from './src/editor/motion.js';
import {
  changedDocumentSources,
  clearWorkspaceSnapshot,
  loadWorkEntry,
  loadWorkspaceSnapshot,
  saveDocumentSources,
  saveWorkEntry,
  saveWorkspaceSnapshot
} from './src/persistence/workspacePersistence.js';
import { initWorkbench } from './src/workbench/workbench.js';
import { toolIcon } from './src/tools/icons.js';
import { createHistoryStack } from './src/tools/undoHistory.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

// ==================== Application State ====================
const state = {
  documents: [], // { id, name, bytes: Uint8Array|ArrayBuffer, originalDocxBytes?, pdf, revision }
  pages: [],     // { id, sourceId, sourceIndex, rotation, crop? }
  selected: new Set(),
  fileCounter: 0,
  signatureDataUrl: null
};

const prefs = {
  mode: 'organize',        // 'organize' | 'edit' | 'pipeline'
  scrollMode: 'continuous', // 'continuous' | 'single'
  leftTab: 'files',        // 'files' | 'tools' | 'pages' | 'search' | 'layers'
  leftOpen: window.innerWidth > 820,
  rightOpen: window.innerWidth > 1120,
  showRulers: false,
  showGuides: false,
  autoOcrOnExport: false,
  zoom: 1,
  fitMode: 'width',        // 'width' | 'page' | 'custom'
  layoutMode: 'fixed'      // 'fixed' | 'reflow'
};

const pageAnnotations = new Map(); // pageId -> annotation[]
const pageNotes = new Map();       // pageId -> string
const pageUndo = new Map();        // pageId -> string[]
const pageRedo = new Map();        // pageId -> string[]
const docUndoStack = new Map();    // sourceId -> Uint8Array[] (native content-stream edits)
const docRedoStack = new Map();    // sourceId -> Uint8Array[]
const pageEditHistoryKind = new Map(); // pageId -> ('overlay' | 'native')[]
const pageEditRedoKind = new Map();    // pageId -> ('overlay' | 'native')[]
const pageMetrics = new Map();     // pageId -> { viewport, baseScale, renderScale, textRects, textBlocks, nativeModel, textContent, rendered }
const organizeHistory = createHistoryStack({ maxDepth: 40 });
let activeNativeEdit = null;       // { pageId, sourceId, paragraph, originalText, ... }

let activePageId = null;
let editorTool = null; // null (select) | 'hand' | 'text' | 'highlight' | 'draw' | 'shape' | 'image' | 'sign' | 'whiteout' | 'redact'
let selectedAnnotation = null;
let selectedTextBlock = null;
let hoveredTextBlock = null;
let hoveredTextAnnotation = null;
let editingTextPageId = null;
let editingTextId = null;
let textEditorAnnotation = null;
let inlineTextValue = '';
let inlineHistoryPushed = false;
let activeTextMask = null;
let activeTextBounds = null;
let textBlockPointer = null;
let annotationAction = null;
let drawingState = null; // { pageId, start, points }
let activeSnapLines = [];
let activeSpacingGuides = [];
let editingStamp = null;
let editingStampPageId = null;
let spacePanActive = false;
let panGesture = null;

const searchState = {
  query: '',
  matches: [], // { pageId, pagePos, startIndex, snippet, rects }
  activeIndex: -1,
  runId: 0
};

let persistedDocumentSources = new Map();
let workspaceSaveTimer = null;
let workspaceSaveTask = Promise.resolve();
let workspaceRevision = 0;
let workspaceDirty = false;
let restoringWorkspace = false;
let workspaceRestorePromise = Promise.resolve();
let activeWorkId = null;

let importQueue = [];
let importTask = Promise.resolve();
let startImport = null;
let cancelImport = null;
let downloadHideTimer = null;
let toastHideTimer = null;
let searchDebounceTimer = null;
let pageObserver = null;
let activeObserver = null;
let presentationIndex = 0;
let resizeRaf = 0;
let workbench = null;
let preferredDocumentId = null;

// ==================== Shell Markup ====================
const app = document.querySelector('#app');
app.innerHTML = `
  <div class="app-shell" id="appShell">
    <header class="topbar">
      <button type="button" class="brand" id="brandHome" aria-label="PDF Studio home">
        <span class="brandmark">PDF</span>
        <span class="brand-title">PDF Studio</span>
      </button>

      <div class="topbar-center">
        <div class="mode-switch hidden" id="modeSwitch" role="tablist" aria-label="Workspace mode">
          <button type="button" id="modeOrganize" role="tab" aria-selected="true" class="active">Organize</button>
          <button type="button" id="modeEdit" role="tab" aria-selected="false">Edit</button>
          <button type="button" id="modePipeline" role="tab" aria-selected="false">Pipeline</button>
        </div>
      </div>

      <div class="topbar-actions">
        <a href="/" class="btn btn-ghost btn-sm topbar-home-btn" id="homeNavBtn" title="Go to home screen" aria-label="Home">
          ${toolIcon('home', 16)}
          <span class="hide-mobile hide-landscape-sm">Home</span>
        </a>
        <button type="button" class="btn btn-ghost btn-sm topbar-info-btn" id="appInfoBtn" title="About PDF Studio" aria-label="App info">
          ${toolIcon('info', 16)}
          <span class="hide-mobile hide-landscape-sm">Info</span>
        </button>
        <button type="button" class="btn btn-ghost btn-sm topbar-theme-btn" id="themeToggleBtn" title="Switch to night mode" aria-label="Switch to night mode" aria-pressed="false">
          <span class="theme-icon-stack" aria-hidden="true">
            <span class="theme-icon theme-icon-moon">${toolIcon('moon', 16)}</span>
            <span class="theme-icon theme-icon-sun">${toolIcon('sun', 16)}</span>
          </span>
          <span class="theme-label hide-mobile hide-landscape-sm">Night</span>
        </button>
        <button type="button" class="btn btn-ghost btn-sm hide-mobile hide-landscape-sm" id="shortcutsBtn" title="Keyboard shortcuts">Shortcuts</button>
        <button type="button" class="btn btn-secondary btn-sm hidden" id="saveWorkBtn" title="Save current work to Works">
          ${toolIcon('save', 15)}
          <span class="hide-mobile hide-landscape-sm">Save</span>
        </button>
        <button type="button" class="btn btn-secondary btn-sm hidden" id="topbarAddFiles">Add</button>
        <button type="button" class="btn btn-primary btn-sm hidden" id="downloadPdf">Download</button>
      </div>
    </header>

    <main class="hero-wrap" id="heroWrap">
      <input id="fileInput" type="file" accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,image/png,image/jpeg,image/webp" multiple hidden>
      <section class="hero hero-banner" id="hero">
        <div class="hero-banner-copy">
          <h1>Organize, edit, and finish every PDF locally</h1>
          <p>Your files stay completely on your device · Zero uploads · Fast &amp; private</p>
        </div>
        <div class="hero-banner-cta">
          <button type="button" class="btn btn-primary" id="chooseFiles">
            ${toolIcon('upload', 16)}
            <span>Choose files</span>
          </button>
          <small>or drop files here<br>(PDF, DOCX, PNG, JPG, WebP)</small>
        </div>
      </section>

      <section class="hero-catalog" id="heroToolCatalog" aria-label="Local PDF tools">
        <aside class="catalog-sidebar" id="heroCatalogSidebar" aria-label="Categories sidebar"></aside>
        <div class="catalog-main">
          <section class="hero-works-bar hidden" id="heroWorksBar" aria-label="Works and drafts"></section>
          <div class="catalog-search-bar">
            <label class="catalog-search">
              ${toolIcon('search', 16)}
              <input id="heroCatalogSearch" type="search" placeholder="Search tools (merge, Bates, AES, N-up, CSV...)" aria-label="Search PDF tools">
            </label>
            <span id="heroCatalogCount" class="catalog-count tabular"></span>
          </div>
          <div class="catalog-grid is-grouped" id="heroCatalogGrid"></div>
        </div>
      </section>
    </main>

    <div class="studio-body hidden mode-organize" id="studioBody">
      <nav class="v2-rail" aria-label="Workbench navigation">
        <div class="v2-rail-top">
          <a href="/" class="rail-icon-btn" id="railHomeBtn" title="Go to home screen" aria-label="Home">
            ${toolIcon('home', 18)}
            <span>Home</span>
          </a>
          <button type="button" class="rail-icon-btn active" data-rail-tab="files" title="Files library" aria-label="Files library">
            ${toolIcon('files', 18)}
            <span>Files</span>
          </button>
          <button type="button" class="rail-icon-btn" data-rail-tab="tools" title="All tools" aria-label="All tools">
            ${toolIcon('tools', 18)}
            <span>Tools</span>
          </button>
          <button type="button" class="rail-icon-btn" data-rail-tab="pages" title="Pages" aria-label="Pages">
            ${toolIcon('pages', 18)}
            <span>Pages</span>
          </button>
          <button type="button" class="rail-icon-btn" data-rail-tab="search" title="Search document" aria-label="Search document">
            ${toolIcon('search', 18)}
            <span>Search</span>
          </button>
          <button type="button" class="rail-icon-btn" data-rail-tab="layers" title="Page layers" aria-label="Page layers">
            ${toolIcon('layers', 18)}
            <span>Layers</span>
          </button>
        </div>
        <div class="v2-rail-bottom">
          <button type="button" class="rail-icon-btn" id="railPipelineBtn" title="Multi-tool pipeline" aria-label="Pipeline">
            ${toolIcon('pipeline', 18)}
            <span>Flow</span>
          </button>
        </div>
      </nav>

      <aside class="rail rail-left" id="leftRail" aria-label="Document navigation">
        <div class="rail-drawer-head">
          <strong id="leftRailTitle">Files</strong>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" id="closeLeftRailBtn" aria-label="Collapse sidebar">×</button>
        </div>

        <div class="rail-scroll" id="leftTabFiles">
          <div class="files-lib-head">
            <span id="filesLibraryCount" class="tabular">0 files</span>
            <button type="button" class="btn btn-secondary btn-sm" id="filesAddMoreBtn">Add files</button>
          </div>
          <div class="files-lib-list" id="filesLibraryList"></div>
        </div>

        <div class="rail-scroll hidden" id="leftTabTools">
          <label class="drawer-search-wrap">
            ${toolIcon('search', 15)}
            <input id="drawerToolSearch" type="search" placeholder="Filter tools..." aria-label="Filter tools">
          </label>
          <div class="rail-cat-list" id="drawerToolCats"></div>
          <div class="drawer-tool-list" id="drawerToolList"></div>
        </div>

        <div class="rail-scroll hidden" id="leftTabPages">
          <div class="thumb-list" id="thumbList"></div>
        </div>

        <div class="rail-scroll hidden" id="leftTabSearch">
          <div class="search-box">
            <div class="search-input-wrap">
              <input id="searchInput" type="search" placeholder="Search document..." aria-label="Search document text">
              <button type="button" class="btn btn-secondary btn-sm" id="searchClearBtn">Clear</button>
            </div>
            <div class="search-nav-row">
              <span id="searchCount" class="tabular">0 matches</span>
              <div class="search-nav-buttons">
                <button type="button" class="btn btn-secondary btn-sm" id="searchPrevBtn" aria-label="Previous match">Prev</button>
                <button type="button" class="btn btn-secondary btn-sm" id="searchNextBtn" aria-label="Next match">Next</button>
              </div>
            </div>
          </div>
          <div class="search-results" id="searchResults">
            <p class="panel-empty">Type a word or phrase to jump to matches across all pages.</p>
          </div>
        </div>

        <div class="rail-scroll hidden" id="leftTabLayers">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong style="font-size:12.5px;">Active page layers</strong>
            <span id="editorLayerCount" class="tabular" style="font-size:12px;color:var(--ink-muted);">0</span>
          </div>
          <div class="layer-list" id="editorLayers">
            <p class="panel-empty">Open a page in Edit mode to inspect and toggle annotations.</p>
          </div>
        </div>
      </aside>

      <div class="center-col">
        <!-- Organize Mode -->
        <section class="organize-view" id="organizeView" aria-label="Page organizer">
          <div class="subbar">
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="toggleLeftOrg" aria-label="Toggle sidebar">Sidebar</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="undoOrganize" title="Undo (Ctrl+Z)" disabled>Undo</button>
              <button type="button" class="tool-btn" id="redoOrganize" title="Redo (Ctrl+Shift+Z)" disabled>Redo</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" data-action="rotate-left">Rotate L</button>
              <button type="button" class="tool-btn" data-action="rotate-right">Rotate R</button>
              <button type="button" class="tool-btn" data-action="duplicate">Duplicate</button>
              <button type="button" class="tool-btn" data-action="blank">Insert blank</button>
              <button type="button" class="tool-btn" data-action="crop">Crop</button>
              <button type="button" class="tool-btn danger" data-action="delete">Delete</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" data-action="merge">Merge</button>
              <button type="button" class="tool-btn" data-action="extract">Extract</button>
              <button type="button" class="tool-btn" data-action="split">Split</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="fillForm">Forms</button>
              <button type="button" class="tool-btn" id="pdfToImages">To images</button>
              <button type="button" class="tool-btn" id="pdfToText">To text</button>
              <button type="button" class="tool-btn" id="compressPdf">Compress</button>
              <button type="button" class="tool-btn" id="editDetails">Details</button>
              <button type="button" class="tool-btn" id="removeDetails">Strip metadata</button>
              <button type="button" class="tool-btn" id="comparePdf">Compare</button>
              <button type="button" class="tool-btn" id="orgReverseBtn">Reverse</button>
              <button type="button" class="tool-btn" id="orgAllToolsBtn">More tools</button>
            </div>
          </div>

          <div class="organize-scroll">
            <div class="organize-head">
              <div>
                <h1>Pages</h1>
                <p class="organize-summary tabular" id="summary">0 pages · 0 files</p>
              </div>
              <div class="organize-head-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="selectAllPages">Select all</button>
                <button type="button" class="btn btn-primary btn-sm" id="editPageButton">Edit page</button>
                <button type="button" class="btn btn-danger btn-sm" id="clearFiles">Clear all</button>
              </div>
            </div>
            <div class="pages-grid" id="pages"></div>
          </div>
        </section>

        <!-- Edit / Reader Mode -->
        <section class="edit-view hidden" id="editView" aria-label="PDF editor">
          <div class="subbar">
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="toggleLeftEdit" aria-label="Toggle pages sidebar">Sidebar</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn active" id="selectTool" title="Select (V)">Select</button>
              <button type="button" class="tool-btn" data-edit-tool="hand" title="Pan (Space+drag)">Hand</button>
              <button type="button" class="tool-btn" data-edit-tool="text" title="Edit or add text (T)">Text</button>
              <button type="button" class="tool-btn" data-edit-tool="highlight" title="Highlight (H)">Highlight</button>
              <button type="button" class="tool-btn" data-edit-tool="draw" title="Freehand draw (D)">Draw</button>
              <button type="button" class="tool-btn" data-edit-tool="shape" title="Shape (S)">Shape</button>
              <button type="button" class="tool-btn" data-edit-tool="image" title="Insert image">Image</button>
              <button type="button" class="tool-btn" data-edit-tool="sign" title="Add signature">Sign</button>
              <button type="button" class="tool-btn" id="openStampMenu" title="Add stamp or watermark">Stamp</button>
              <button type="button" class="tool-btn" data-edit-tool="whiteout" title="Cover with white box">Whiteout</button>
              <button type="button" class="tool-btn danger" data-edit-tool="redact" title="Permanent redaction on save">Redact</button>
            </div>
            <div class="subbar-divider"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="undoEdit" title="Undo (Ctrl+Z)">Undo</button>
              <button type="button" class="tool-btn" id="redoEdit" title="Redo (Ctrl+Shift+Z)">Redo</button>
            </div>
            <div class="subbar-spacer"></div>
            <div class="subbar-group">
              <button type="button" class="tool-btn" id="toggleScrollMode" title="Switch continuous or single page view">Continuous</button>
              <button type="button" class="tool-btn" id="presentEditorPage" title="Open presentation view">Present</button>
              <button type="button" class="tool-btn" id="toggleRightPanel" aria-label="Toggle inspector">Inspector</button>
            </div>
          </div>

          <div class="editor-stage" id="editorStage">
            <div class="editor-pages-stream" id="editorPagesStream"></div>
            <textarea id="textEditor" aria-label="Edit PDF text" hidden></textarea>
            <div id="canvasContextBar" class="canvas-context-bar" data-text-toolbar="true" hidden>
              <button type="button" data-format="bold" title="Bold"><strong>B</strong></button>
              <button type="button" data-format="italic" title="Italic"><em>I</em></button>
              <button type="button" data-format="left" title="Align left">L</button>
              <button type="button" data-format="center" title="Align center">C</button>
              <button type="button" data-format="right" title="Align right">R</button>
              <button type="button" data-format="delete" title="Delete selected" style="color:var(--danger);">Del</button>
            </div>
          </div>

          <div class="editor-bottom-bar">
            <div class="page-nav-inline">
              <button type="button" class="btn btn-secondary btn-sm" id="previousEditorPage" aria-label="Previous page">Prev</button>
              <span id="editorPageLabel" class="tabular">1 / 1</span>
              <button type="button" class="btn btn-secondary btn-sm" id="nextEditorPage" aria-label="Next page">Next</button>
            </div>

            <div class="zoom-controls-inline">
              <button type="button" class="btn btn-ghost btn-icon btn-sm" id="editorZoomOut" aria-label="Zoom out">−</button>
              <input id="editorZoom" type="range" min="0.5" max="3" step="0.05" value="1" aria-label="Page zoom">
              <output id="editorZoomValue" for="editorZoom" class="tabular">100%</output>
              <button type="button" class="btn btn-ghost btn-icon btn-sm" id="editorZoomIn" aria-label="Zoom in">+</button>
              <button type="button" class="btn btn-secondary btn-sm" id="editorFitWidth">Fit width</button>
              <button type="button" class="btn btn-secondary btn-sm" id="editorFitPage">Fit page</button>
            </div>

            <div style="display:flex;align-items:center;gap:6px;flex:none;">
              <button type="button" class="btn btn-primary btn-sm" id="saveEdit">Save changes</button>
            </div>
          </div>
        </section>

        <!-- Multi-Tool Pipeline Mode -->
        <section class="pipeline-view hidden" id="pipelineView" aria-label="Multi-tool pipeline builder"></section>
      </div>

      <aside class="rail rail-right" id="rightRail" aria-label="Properties and tools">
        <div class="rail-header">
          <h2>Inspector</h2>
          <button type="button" class="btn btn-ghost btn-icon btn-sm" id="closeRightRail" aria-label="Close inspector">×</button>
        </div>
        <div class="rail-scroll">
          <div class="inspector-section" data-text-toolbar="true">
            <h3 class="inspector-title">Style & properties</h3>
            <label class="field-row">Shape
              <select id="shapeType">
                <option value="rectangle">Rectangle</option>
                <option value="ellipse">Ellipse</option>
                <option value="line">Line</option>
                <option value="triangle">Triangle</option>
                <option value="arrow">Arrow</option>
                <option value="freehand">Freehand</option>
              </select>
            </label>
            <div class="field-grid-2">
              <label class="field-row">Text size
                <input id="textSize" type="number" min="6" max="96" value="18">
              </label>
              <label class="field-row">Spacing
                <input id="textSpacing" type="number" min="0" max="30" value="0">
              </label>
            </div>
            <label class="field-row">Font
              <select id="textFont">
                <option>Helvetica</option>
                <option>Times Roman</option>
                <option>Courier</option>
              </select>
            </label>
            <label class="field-row">Alignment
              <select id="textAlign">
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </label>
            <label class="field-row">Stroke / brush size
              <input id="brushSize" type="range" min="1" max="20" value="3">
            </label>
            <label class="color-row">Color
              <input id="editColor" type="color" value="#ed6a2c">
            </label>
            <div class="swatch-row" aria-label="Quick colors">
              <button type="button" class="swatch-btn" data-swatch="#2f2926" style="background:#2f2926" title="Ink"></button>
              <button type="button" class="swatch-btn" data-swatch="#ed6a2c" style="background:#ed6a2c" title="Studio Orange"></button>
              <button type="button" class="swatch-btn" data-swatch="#facc15" style="background:#facc15" title="Highlight Yellow"></button>
              <button type="button" class="swatch-btn" data-swatch="#2563eb" style="background:#2563eb" title="Blue"></button>
              <button type="button" class="swatch-btn" data-swatch="#236b45" style="background:#236b45" title="Green"></button>
              <button type="button" class="swatch-btn" data-swatch="#be3b32" style="background:#be3b32" title="Red"></button>
            </div>
            <button type="button" class="btn btn-danger btn-sm" id="deleteSelectedObject">Delete selected</button>
          </div>

          <div class="inspector-section" data-text-toolbar="true">
            <h3 class="inspector-title">Text presets</h3>
            <div class="preset-grid">
              <button type="button" class="btn btn-secondary btn-sm" data-text-preset="heading">Display heading</button>
              <button type="button" class="btn btn-secondary btn-sm" data-text-preset="body">Body text</button>
              <button type="button" class="btn btn-secondary btn-sm" data-text-preset="label">Monospace label</button>
            </div>
          </div>

          <div class="inspector-section">
            <h3 class="inspector-title">Native text layout</h3>
            <div class="inspector-actions-grid" role="group" aria-label="PDF layout mode">
              <button type="button" class="btn btn-secondary btn-sm active" id="layoutModeFixed" aria-pressed="true">Fixed layout</button>
              <button type="button" class="btn btn-secondary btn-sm" id="layoutModeReflow" aria-pressed="false">Reflowable</button>
            </div>
            <div id="nativeEditStatus" class="native-edit-status">Click existing PDF text with the Text tool to edit the real PDF stream directly.</div>
          </div>

          <div class="inspector-section">
            <h3 class="inspector-title">View & guides</h3>
            <div class="inspector-actions-grid">
              <button type="button" class="btn btn-secondary btn-sm" id="toggleEditorRulers" aria-pressed="false">Rulers</button>
              <button type="button" class="btn btn-secondary btn-sm" id="toggleEditorGuides" aria-pressed="false">Guides</button>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" id="exportEditJson">Export edit data (JSON)</button>
          </div>

          <div class="inspector-section">
            <h3 class="inspector-title">Presenter notes</h3>
            <label class="field-row">
              <textarea id="pageNotes" rows="3" placeholder="Add notes for this page..."></textarea>
            </label>
          </div>

          <div class="inspector-section">
            <h3 class="inspector-title">OCR & searchability</h3>
            <label class="toggle-row">
              <span>Run OCR on export</span>
              <input type="checkbox" id="autoOcrToggle">
            </label>
            <button type="button" class="btn btn-secondary btn-sm" id="runPageOcrBtn">Run OCR on this page</button>
          </div>

          <div class="inspector-section">
            <h3 class="inspector-title">Document tools</h3>
            <div class="inspector-actions-grid">
              <button type="button" class="btn btn-secondary btn-sm" id="inspectorForms">Forms</button>
              <button type="button" class="btn btn-secondary btn-sm" id="inspectorCompress">Compress</button>
              <button type="button" class="btn btn-secondary btn-sm" id="inspectorDetails">Details</button>
              <button type="button" class="btn btn-secondary btn-sm" id="inspectorCompare">Compare</button>
            </div>
          </div>
        </div>
      </aside>
    </div>

    <div class="drawer-backdrop hidden" id="drawerBackdrop"></div>

    <nav class="mobile-bottom-nav hidden" id="mobileBottomNav" aria-label="Mobile navigation">
      <button type="button" data-mobile-nav="files" aria-label="Files">
        ${toolIcon('files', 19)}
        <span>Files</span>
      </button>
      <button type="button" data-mobile-nav="tools" aria-label="Tools">
        ${toolIcon('tools', 19)}
        <span>Tools</span>
      </button>
      <button type="button" data-mobile-nav="pages" aria-label="Organize pages">
        ${toolIcon('pages', 19)}
        <span>Pages</span>
      </button>
      <button type="button" data-mobile-nav="edit" aria-label="Edit PDF">
        ${toolIcon('edit', 19)}
        <span>Edit</span>
      </button>
      <button type="button" data-mobile-nav="pipeline" aria-label="Pipeline">
        ${toolIcon('pipeline', 19)}
        <span>Flow</span>
      </button>
    </nav>
  </div>

  <!-- Hidden Inputs -->
  <input id="editorImage" type="file" accept="image/png,image/jpeg,image/webp" hidden>

  <!-- Floating Progress Panels -->
  <section id="importProgress" class="import-progress hidden" aria-live="polite" aria-busy="false">
    <div class="import-progress-heading">
      <div class="import-heading-copy">
        <strong>Review import order</strong>
        <span>Files import one at a time locally</span>
      </div>
      <span id="importCount" class="import-count tabular">0 / 0</span>
    </div>
    <div id="importFiles" class="import-files"></div>
    <div class="import-queue-actions">
      <button type="button" id="cancelImportBtn" class="btn btn-secondary">Cancel</button>
      <button type="button" id="startImport" class="btn btn-primary">Start import</button>
    </div>
  </section>

  <section id="downloadProgress" class="download-progress hidden" aria-live="polite">
    <div class="download-progress-heading">
      <div class="download-progress-copy">
        <strong id="downloadProgressTitle">Preparing download</strong>
        <span id="downloadProgressDetail"></span>
      </div>
      <span id="downloadProgressValue" class="download-progress-value tabular">Preparing</span>
    </div>
    <div id="downloadProgressTrack" class="download-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100">
      <span id="downloadProgressFill" class="download-progress-fill is-indeterminate"></span>
    </div>
  </section>

  <!-- Toast -->
  <div id="toast" class="toast" role="status" aria-live="polite"></div>

  <!-- Presentation Overlay -->
  <div id="presentationOverlay" class="presentation-overlay" hidden>
    <header class="presentation-header">
      <strong id="presentationLabel" class="tabular">Page 1 / 1</strong>
      <div>
        <button type="button" id="presentationPrevious">Previous</button>
        <button type="button" id="presentationNext">Next</button>
        <button type="button" id="closePresentation">Exit</button>
      </div>
    </header>
    <canvas id="presentationCanvas"></canvas>
    <div id="presentationNotes" class="presentation-notes"></div>
  </div>

  <!-- Dialogs -->
  <dialog id="compressDialog" class="compress-dialog">
    <div class="dialog-panel">
      <h3>Compress PDF</h3>
      <div class="compress-sizes">
        <div><span>Current size</span><strong id="compressOriginalSize" class="tabular">0 KB</strong></div>
        <div><span>Estimated target</span><strong id="compressRecommendedSize" class="tabular">0 KB</strong></div>
      </div>
      <div class="compression-result" id="compressionResult" hidden>
        <span>Optimized size</span>
        <strong id="compressResultSize" class="tabular">0 KB</strong>
        <small id="compressSaving"></small>
      </div>
      <label class="toggle-row">
        <span>Optimize embedded page images (smaller file)</span>
        <input type="checkbox" id="compressRasterize">
      </label>
      <label class="field-row" id="compressQualityRow" hidden>Image quality
        <input id="compressQuality" type="range" min="40" max="92" value="75">
      </label>
      <small>Default mode preserves vector text, links, and forms using structural compression. Image optimization lowers size further for image-heavy scans.</small>
      <div class="dialog-actions">
        <button type="button" id="cancelCompress" class="btn btn-secondary">Close</button>
        <button type="button" id="applyCompress" class="btn btn-primary">Compress & download</button>
      </div>
    </div>
  </dialog>

  <dialog id="detailsDialog" class="details-dialog">
    <div class="dialog-panel">
      <h3>Edit PDF details</h3>
      <label class="field-row">Title<input id="detailTitle"></label>
      <label class="field-row">Author<input id="detailAuthor"></label>
      <label class="field-row">Subject<input id="detailSubject"></label>
      <label class="field-row">Keywords (comma-separated)<input id="detailKeywords"></label>
      <div class="dialog-actions">
        <button type="button" id="cancelDetails" class="btn btn-secondary">Cancel</button>
        <button type="button" id="applyDetails" class="btn btn-primary">Save & download</button>
      </div>
    </div>
  </dialog>

  <dialog id="signDialog" class="sign-dialog">
    <div class="dialog-panel">
      <h3>Add signature</h3>
      <div class="sign-tabs">
        <button type="button" id="drawSignatureTab" class="active">Draw</button>
        <button type="button" id="uploadSignatureTab">Upload image</button>
        <button type="button" id="reuseSignatureTab" hidden>Saved</button>
      </div>
      <div id="signDrawWrap">
        <canvas id="signatureCanvas" width="560" height="200"></canvas>
      </div>
      <div id="signPreviewWrap" class="signature-preview-box" hidden>
        <img id="signaturePreviewImg" alt="Saved signature preview">
      </div>
      <input id="signatureImage" type="file" accept="image/png,image/jpeg,image/webp" hidden>
      <div class="dialog-actions">
        <button type="button" id="clearSignature" class="btn btn-ghost">Clear</button>
        <button type="button" id="cancelSignature" class="btn btn-secondary">Cancel</button>
        <button type="button" id="useSignature" class="btn btn-primary">Use signature</button>
      </div>
    </div>
  </dialog>

  <dialog id="stampDialog" class="stamp-dialog">
    <div class="dialog-panel">
      <h3 id="stampDialogTitle">Add stamp</h3>
      <label class="field-row">Type
        <select id="stampKind">
          <option value="watermark">Watermark</option>
          <option value="pageNumber">Page number</option>
          <option value="header">Header</option>
          <option value="footer">Footer</option>
          <option value="date">Date stamp</option>
        </select>
      </label>
      <label class="field-row" id="stampTextRow">Text<input id="stampText" value="CONFIDENTIAL"></label>
      <label class="field-row">Placement
        <select id="stampPlacement">
          <option value="center">Center</option>
          <option value="top">Top</option>
          <option value="bottom">Bottom</option>
          <option value="top-left">Top left</option>
          <option value="top-right">Top right</option>
          <option value="bottom-left">Bottom left</option>
          <option value="bottom-right">Bottom right</option>
        </select>
      </label>
      <div class="stamp-grid">
        <label class="field-row">Font<select id="stampFont"><option>Helvetica</option><option>Times Roman</option><option>Courier</option></select></label>
        <label class="field-row">Color<input id="stampColor" type="color" value="#2f2926"></label>
        <label class="field-row">Size<input id="stampSize" type="number" min="6" max="96" value="42"></label>
        <label class="field-row">Opacity (%)<input id="stampOpacity" type="number" min="10" max="100" value="25"></label>
        <label class="field-row">Rotation (deg)<input id="stampRotation" type="number" min="-360" max="360" value="45"></label>
        <label class="field-row">Apply to<select id="stampScope"><option value="current">Current page only</option><option value="all">All pages</option></select></label>
      </div>
      <div class="dialog-actions">
        <button type="button" id="cancelStamp" class="btn btn-secondary">Cancel</button>
        <button type="button" id="applyStamp" class="btn btn-primary">Add stamp</button>
      </div>
    </div>
  </dialog>

  <dialog id="saveOptionsDialog">
    <div class="dialog-panel">
      <h3>Save edits</h3>
      <p>Commit your visible annotations into the document. Annotations are cleared after baking so re-saving never duplicates them.</p>
      <label class="toggle-row">
        <span>Run OCR on image-only pages</span>
        <input type="checkbox" id="saveOcrCheck">
      </label>
      <div class="dialog-actions" style="flex-direction:column;align-items:stretch;">
        <button type="button" id="saveCurrentPage" class="btn btn-primary">Save edited pages</button>
        <button type="button" id="saveAllPages" class="btn btn-secondary">Copy active page edits to all pages & save</button>
        <button type="button" id="cancelSaveOptions" class="btn btn-ghost">Cancel</button>
      </div>
    </div>
  </dialog>

  <dialog id="formDialog" class="form-dialog">
    <form class="dialog-panel" id="formDialogInner">
      <h3>Fill PDF form</h3>
      <div id="formFields"></div>
      <div class="dialog-actions">
        <button type="button" id="closeForm" class="btn btn-secondary">Cancel</button>
        <button type="button" id="saveFormWorkspace" class="btn btn-secondary">Save to workspace</button>
        <button type="button" id="saveForm" class="btn btn-primary">Download filled PDF</button>
      </div>
    </form>
  </dialog>

  <dialog id="cropDialog">
    <form method="dialog" class="dialog-panel">
      <h3>Crop selected pages</h3>
      <p>Enter the percentage to trim from each edge (0–45%).</p>
      <div class="crop-grid">
        <label class="field-row">Top (%)<input id="cropTop" type="number" min="0" max="45" value="0"></label>
        <label class="field-row">Right (%)<input id="cropRight" type="number" min="0" max="45" value="0"></label>
        <label class="field-row">Bottom (%)<input id="cropBottom" type="number" min="0" max="45" value="0"></label>
        <label class="field-row">Left (%)<input id="cropLeft" type="number" min="0" max="45" value="0"></label>
      </div>
      <div class="dialog-actions">
        <button type="button" id="cancelCrop" class="btn btn-secondary">Cancel</button>
        <button type="button" id="applyCropWorkspace" class="btn btn-secondary">Apply in workspace</button>
        <button type="button" id="applyCrop" class="btn btn-primary">Download cropped</button>
      </div>
    </form>
  </dialog>

  <dialog id="shortcutsDialog">
    <div class="dialog-panel">
      <h3>Keyboard shortcuts</h3>
      <div class="shortcut-list">
        <div class="shortcut-row"><span>Search document</span><kbd>Ctrl / Cmd + F</kbd></div>
        <div class="shortcut-row"><span>Undo</span><kbd>Ctrl / Cmd + Z</kbd></div>
        <div class="shortcut-row"><span>Redo</span><kbd>Ctrl / Cmd + Shift + Z</kbd></div>
        <div class="shortcut-row"><span>Zoom in / out / reset</span><kbd>Ctrl + / − / 0</kbd></div>
        <div class="shortcut-row"><span>Pan canvas</span><kbd>Space + Drag</kbd></div>
        <div class="shortcut-row"><span>Select / Text / Highlight / Draw / Shape</span><kbd>V / T / H / D / S</kbd></div>
        <div class="shortcut-row"><span>Delete selected annotation</span><kbd>Delete</kbd></div>
        <div class="shortcut-row"><span>Commit text / cancel tool</span><kbd>Esc</kbd></div>
        <div class="shortcut-row"><span>Navigate presentation</span><kbd>← / →</kbd></div>
      </div>
      <div class="dialog-actions">
        <button type="button" id="closeShortcuts" class="btn btn-primary">Done</button>
      </div>
    </div>
  </dialog>
`;

// ==================== DOM References ====================
const appShell = document.querySelector('#appShell');
const heroWrap = document.querySelector('#heroWrap');
const hero = document.querySelector('#hero');
const studioBody = document.querySelector('#studioBody');
const drawerBackdrop = document.querySelector('#drawerBackdrop');
const modeSwitch = document.querySelector('#modeSwitch');
const modeOrganizeBtn = document.querySelector('#modeOrganize');
const modeEditBtn = document.querySelector('#modeEdit');
const modePipelineBtn = document.querySelector('#modePipeline');
const topbarAddFiles = document.querySelector('#topbarAddFiles');
const downloadPdfBtn = document.querySelector('#downloadPdf');
const organizeView = document.querySelector('#organizeView');
const editView = document.querySelector('#editView');
const pipelineView = document.querySelector('#pipelineView');
const mobileBottomNav = document.querySelector('#mobileBottomNav');
const fileInput = document.querySelector('#fileInput');
const pagesElement = document.querySelector('#pages');
const thumbList = document.querySelector('#thumbList');
const editorStage = document.querySelector('#editorStage');
const editorPagesStream = document.querySelector('#editorPagesStream');
const textEditor = document.querySelector('#textEditor');
const canvasContextBar = document.querySelector('#canvasContextBar');
const importProgress = document.querySelector('#importProgress');
const importFilesElement = document.querySelector('#importFiles');
const importCount = document.querySelector('#importCount');
const startImportButton = document.querySelector('#startImport');
const cancelImportBtn = document.querySelector('#cancelImportBtn');
const downloadProgress = document.querySelector('#downloadProgress');
const downloadProgressTitle = document.querySelector('#downloadProgressTitle');
const downloadProgressDetail = document.querySelector('#downloadProgressDetail');
const downloadProgressValue = document.querySelector('#downloadProgressValue');
const downloadProgressTrack = document.querySelector('#downloadProgressTrack');
const downloadProgressFill = document.querySelector('#downloadProgressFill');
const toastEl = document.querySelector('#toast');

// ==================== Utilities ====================
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

function showToast(message, duration = 2600, action = null) {
  clearTimeout(toastHideTimer);
  toastEl.textContent = '';
  const msgSpan = document.createElement('span');
  msgSpan.className = 'toast-msg';
  msgSpan.textContent = message;
  toastEl.appendChild(msgSpan);

  if (action && typeof action.onClick === 'function' && action.label) {
    const actBtn = document.createElement('button');
    actBtn.type = 'button';
    actBtn.className = 'toast-action';
    actBtn.textContent = action.label;
    actBtn.addEventListener('click', () => {
      clearTimeout(toastHideTimer);
      animateToast(toastEl, false);
      action.onClick();
    });
    toastEl.appendChild(actBtn);
    toastEl.classList.add('has-action');
  } else {
    toastEl.classList.remove('has-action');
  }

  animateToast(toastEl, true);
  toastHideTimer = setTimeout(() => animateToast(toastEl, false), duration);
}

function formatFileSize(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function hasFilePayload(event) {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

function isInteractiveTarget(target) {
  return target instanceof Element &&
    Boolean(target.closest('input, textarea, select, button, [contenteditable="true"]'));
}

function hexToRgb(hex) {
  const clean = (hex || '#ed6a2c').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const value = Number.parseInt(full, 16);
  if (Number.isNaN(value)) return { r: 0.93, g: 0.42, b: 0.17 };
  return { r: ((value >> 16) & 255) / 255, g: ((value >> 8) & 255) / 255, b: (value & 255) / 255 };
}

function hexToPdfRgb(hex) {
  const color = hexToRgb(hex);
  return rgb(color.r, color.g, color.b);
}

function canvasFontName(font) {
  if (font === 'Times Roman') return '"Times New Roman", Times, Georgia, serif';
  if (font === 'Courier') return '"Courier New", Courier, monospace';
  return 'Helvetica, Arial, sans-serif';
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

function sameId(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);
}

function getSource(sourceId) {
  return state.documents.find(doc => sameId(doc.id, sourceId)) || null;
}

function getPage(pageId) {
  return state.pages.find(p => p.id === pageId) || null;
}

function getActivePage() {
  return getPage(activePageId) || state.pages[0] || null;
}

function getAnnotations(pageId) {
  if (!pageAnnotations.has(pageId)) pageAnnotations.set(pageId, []);
  return pageAnnotations.get(pageId);
}

function openDialog(dialog) {
  if (!dialog.open) dialog.showModal();
  animateDialogOpen(dialog);
}

function selectedPages() {
  return state.pages.filter(page => state.selected.has(page.id));
}

function selectedSource() {
  const chosen = selectedPages()[0] || getActivePage();
  return chosen ? getSource(chosen.sourceId) : null;
}

function toArrayBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  if (bytes instanceof Uint8Array) return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Uint8Array(bytes).buffer;
}

// ==================== Persistence ====================
function workspaceSnapshot() {
  return {
    fileCounter: state.fileCounter,
    pages: state.pages,
    selected: [...state.selected],
    annotations: [...pageAnnotations.entries()],
    notes: [...pageNotes.entries()],
    activePageId,
    prefs: {
      showRulers: prefs.showRulers,
      showGuides: prefs.showGuides,
      scrollMode: prefs.scrollMode,
      autoOcrOnExport: prefs.autoOcrOnExport
    },
    savedAt: Date.now()
  };
}

function scheduleWorkspaceSave() {
  if (restoringWorkspace) return;
  workspaceDirty = true;
  workspaceRevision++;
  clearTimeout(workspaceSaveTimer);
  workspaceSaveTimer = setTimeout(persistWorkspace, 300);
}

function ensureActiveWorkId() {
  if (!activeWorkId) {
    activeWorkId = `work-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }
  return activeWorkId;
}

function deriveWorkTitle() {
  const firstName = state.documents[0]?.name || '';
  const cleaned = firstName.replace(/\.(pdf|docx|png|jpe?g|webp)$/i, '').trim();
  if (!cleaned) return 'Untitled work';
  return state.documents.length > 1 ? `${cleaned} + ${state.documents.length - 1}` : cleaned;
}

async function saveCurrentWork(statusOverride = null, showFeedback = false) {
  if (!state.documents.length || !state.pages.length) return null;
  const id = ensureActiveWorkId();
  const snapshot = workspaceSnapshot();
  const summary = await saveWorkEntry({
    id,
    title: deriveWorkTitle(),
    status: statusOverride || undefined,
    mode: prefs.mode === 'edit' ? 'edit' : 'organize',
    pageCount: state.pages.length,
    fileCount: state.documents.length,
    snapshot,
    documents: state.documents
  });
  await workbench?.refreshWorks?.();
  if (showFeedback) {
    showToast(statusOverride === 'saved' ? 'Saved to Works' : 'Draft updated in Works');
  }
  return summary;
}

function persistWorkspace() {
  const revision = workspaceRevision;
  const snapshot = workspaceSnapshot();
  const shouldSyncWork = state.documents.length > 0 && state.pages.length > 0;
  const currentDocs = shouldSyncWork ? [...state.documents] : [];
  const workId = shouldSyncWork ? ensureActiveWorkId() : null;
  const workTitle = shouldSyncWork ? deriveWorkTitle() : 'Untitled work';
  const workMode = prefs.mode === 'edit' ? 'edit' : 'organize';

  workspaceSaveTask = workspaceSaveTask.then(async () => {
    const changedSources = changedDocumentSources(state.documents, persistedDocumentSources);
    await saveDocumentSources(changedSources);
    changedSources.forEach(doc => persistedDocumentSources.set(doc.id, {
      bytes: doc.bytes,
      originalDocxBytes: doc.originalDocxBytes
    }));
    await saveWorkspaceSnapshot(snapshot);
    if (shouldSyncWork && workId) {
      await saveWorkEntry({
        id: workId,
        title: workTitle,
        mode: workMode,
        pageCount: snapshot.pages.length,
        fileCount: currentDocs.length,
        snapshot,
        documents: currentDocs
      });
    }
    if (revision === workspaceRevision) workspaceDirty = false;
  }).catch(error => {
    workspaceDirty = true;
    console.error('Could not autosave workspace.', error);
    showToast('Could not autosave this workspace. Check browser storage availability.', 5000);
  });
  return workspaceSaveTask;
}

async function resumeWorkById(workId) {
  if (!workId) return;
  restoringWorkspace = true;
  try {
    const record = await loadWorkEntry(workId);
    if (!record?.documents?.length || !record.snapshot?.pages?.length) {
      showToast('This saved work is empty or unavailable.');
      return;
    }
    const documents = await Promise.all(record.documents.map(async source => {
      const bytes = source.bytes instanceof Uint8Array ? source.bytes : new Uint8Array(source.bytes);
      const originalDocxBytes = source.originalDocxBytes
        ? source.originalDocxBytes instanceof Uint8Array ? source.originalDocxBytes : new Uint8Array(source.originalDocxBytes)
        : undefined;
      return {
        ...source,
        bytes,
        originalDocxBytes,
        revision: source.revision || 0,
        pdf: await PDFDocument.load(bytes.slice())
      };
    }));
    disconnectObservers();
    await clearPdfCache();
    const snap = record.snapshot;
    activeWorkId = record.id;
    state.documents = documents;
    state.pages = snap.pages;
    state.selected = new Set((snap.selected || []).filter(id => state.pages.some(page => page.id === id)));
    state.fileCounter = snap.fileCounter || Math.max(0, ...documents.map(doc => Number(doc.id) || 0));
    pageAnnotations.clear();
    (snap.annotations || []).forEach(([pageId, annotations]) => {
      pageAnnotations.set(pageId, annotations.map(a => ({ visible: true, ...a })));
    });
    pageNotes.clear();
    (snap.notes || []).forEach(([pageId, text]) => pageNotes.set(pageId, text));
    pageMetrics.clear();
    pageUndo.clear();
    pageRedo.clear();
    if (snap.prefs) {
      prefs.showRulers = Boolean(snap.prefs.showRulers);
      prefs.showGuides = Boolean(snap.prefs.showGuides);
      prefs.scrollMode = snap.prefs.scrollMode === 'single' ? 'single' : 'continuous';
      prefs.autoOcrOnExport = Boolean(snap.prefs.autoOcrOnExport);
    }
    activePageId = state.pages.some(p => p.id === snap.activePageId) ? snap.activePageId : state.pages[0].id;
    persistedDocumentSources = new Map(documents.map(doc => [doc.id, {
      bytes: doc.bytes,
      originalDocxBytes: doc.originalDocxBytes
    }]));
    await saveDocumentSources(documents);
    await saveWorkspaceSnapshot(snap);
    syncPrefsUI();
    enterWorkspaceView();
    setMode(record.mode === 'edit' ? 'edit' : 'organize', activePageId);
    renderOrganizeGrid();
    renderThumbRail();
    workspaceDirty = false;
    showToast(`Resumed "${record.title}"`);
  } catch (error) {
    console.error('Could not resume work.', error);
    showToast('Could not open this saved work.', 5000);
  } finally {
    restoringWorkspace = false;
  }
}

function clearPersistedWorkspace() {
  clearTimeout(workspaceSaveTimer);
  workspaceRevision++;
  workspaceDirty = false;
  workspaceSaveTask = workspaceSaveTask.then(async () => {
    await clearWorkspaceSnapshot();
    persistedDocumentSources.clear();
  }).catch(error => {
    console.error('Could not clear saved workspace.', error);
    showToast('Could not clear saved workspace from browser storage.', 5000);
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
        revision: source.revision || 0,
        pdf: await PDFDocument.load(bytes.slice())
      };
    }));
    state.documents = documents;
    state.pages = snapshot.pages;
    state.selected = new Set((snapshot.selected || []).filter(id => state.pages.some(page => page.id === id)));
    state.fileCounter = snapshot.fileCounter || Math.max(0, ...documents.map(doc => Number(doc.id) || 0));
    pageAnnotations.clear();
    (snapshot.annotations || []).forEach(([pageId, annotations]) => {
      pageAnnotations.set(pageId, annotations.map(a => ({ visible: true, ...a })));
    });
    pageNotes.clear();
    (snapshot.notes || []).forEach(([pageId, text]) => pageNotes.set(pageId, text));
    if (snapshot.prefs) {
      prefs.showRulers = Boolean(snapshot.prefs.showRulers);
      prefs.showGuides = Boolean(snapshot.prefs.showGuides);
      prefs.scrollMode = snapshot.prefs.scrollMode === 'single' ? 'single' : 'continuous';
      prefs.autoOcrOnExport = Boolean(snapshot.prefs.autoOcrOnExport);
    }
    activePageId = state.pages.some(p => p.id === snapshot.activePageId) ? snapshot.activePageId : state.pages[0].id;
    persistedDocumentSources = new Map(documents.map(doc => [doc.id, {
      bytes: doc.bytes,
      originalDocxBytes: doc.originalDocxBytes
    }]));
    syncPrefsUI();
    enterWorkspaceView();
    renderOrganizeGrid();
    renderThumbRail();
    workspaceDirty = false;
  } catch (error) {
    console.error('Could not restore workspace.', error);
    showToast('Could not restore the saved workspace.', 5000);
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

// ==================== Organize Per-View Undo / Redo ====================
function captureOrganizeSnapshot() {
  return {
    documents: state.documents.map(d => ({ ...d })),
    pages: state.pages.map(p => ({ ...p, crop: p.crop ? { ...p.crop } : undefined })),
    selected: [...state.selected],
    activePageId,
    preferredDocumentId,
    fileCounter: state.fileCounter,
    annotations: [...pageAnnotations.entries()].map(([id, list]) => [id, JSON.stringify(list)]),
    notes: [...pageNotes.entries()]
  };
}

function pushOrganizeUndo(label = 'Change') {
  organizeHistory.push(captureOrganizeSnapshot(), label);
  syncUndoRedoButtons();
}

function restoreOrganizeSnapshot(snap) {
  if (!snap) return;
  finishInlineText();
  disconnectObservers();
  state.documents = snap.documents.map(d => ({ ...d }));
  state.pages = snap.pages.map(p => ({ ...p, crop: p.crop ? { ...p.crop } : undefined }));
  state.selected = new Set((snap.selected || []).filter(id => state.pages.some(p => p.id === id)));
  state.fileCounter = Math.max(state.fileCounter, snap.fileCounter || 0);
  preferredDocumentId = snap.preferredDocumentId;
  activePageId = snap.activePageId && state.pages.some(p => p.id === snap.activePageId)
    ? snap.activePageId
    : state.pages[0]?.id || null;

  pageAnnotations.clear();
  (snap.annotations || []).forEach(([id, json]) => {
    try { pageAnnotations.set(id, JSON.parse(json)); } catch { /* ignore */ }
  });
  pageNotes.clear();
  (snap.notes || []).forEach(([id, text]) => pageNotes.set(id, text));
  pageMetrics.clear();

  if (!state.pages.length) {
    exitToHeroView();
  } else {
    enterWorkspaceView();
    renderOrganizeGrid();
    renderThumbRail();
    if (prefs.mode === 'edit') mountEditorSheets(true);
    if (prefs.mode === 'pipeline') workbench?.renderPipeline();
  }
  workbench?.refreshFiles();
  scheduleWorkspaceSave();
  syncUndoRedoButtons();
}

function undoOrganizeChange() {
  const entry = organizeHistory.undo(captureOrganizeSnapshot());
  if (!entry) {
    showToast('Nothing to undo');
    return false;
  }
  restoreOrganizeSnapshot(entry.snapshot);
  showToast(entry.label ? `Undid: ${entry.label}` : 'Undid change');
  return true;
}

function redoOrganizeChange() {
  const entry = organizeHistory.redo(captureOrganizeSnapshot());
  if (!entry) {
    showToast('Nothing to redo');
    return false;
  }
  restoreOrganizeSnapshot(entry.snapshot);
  showToast(entry.label ? `Redid: ${entry.label}` : 'Redid change');
  return true;
}

function syncUndoRedoButtons() {
  const uOrg = document.querySelector('#undoOrganize');
  const rOrg = document.querySelector('#redoOrganize');
  if (uOrg) {
    uOrg.disabled = !organizeHistory.canUndo();
    uOrg.title = organizeHistory.canUndo() ? `Undo: ${organizeHistory.peekUndoLabel()} (Ctrl+Z)` : 'Nothing to undo';
  }
  if (rOrg) {
    rOrg.disabled = !organizeHistory.canRedo();
    rOrg.title = organizeHistory.canRedo() ? `Redo: ${organizeHistory.peekRedoLabel()} (Ctrl+Shift+Z)` : 'Nothing to redo';
  }
  const uEdit = document.querySelector('#undoEdit');
  const rEdit = document.querySelector('#redoEdit');
  if (uEdit && activePageId) {
    const canUndoEdit = (pageUndo.get(activePageId)?.length || 0) > 0 ||
      (pageEditHistoryKind.get(activePageId)?.length || 0) > 0;
    uEdit.disabled = !canUndoEdit;
  }
  if (rEdit && activePageId) {
    const canRedoEdit = (pageRedo.get(activePageId)?.length || 0) > 0 ||
      (pageEditRedoKind.get(activePageId)?.length || 0) > 0;
    rEdit.disabled = !canRedoEdit;
  }
  workbench?.syncPipelineUndoButtons?.();
}

// ==================== Workspace Layout & Mode Switching ====================
function enterWorkspaceView() {
  resetMotionElement(hero);
  resetMotionElement(studioBody);
  resetMotionElement(drawerBackdrop);
  appShell.classList.add('is-workspace');
  heroWrap.classList.add('hidden');
  studioBody.classList.remove('hidden');
  modeSwitch.classList.remove('hidden');
  document.querySelector('#saveWorkBtn')?.classList.remove('hidden');
  topbarAddFiles.classList.remove('hidden');
  downloadPdfBtn.classList.remove('hidden');
  mobileBottomNav?.classList.remove('hidden');
  if (window.innerWidth <= 820 || isShortLandscape()) {
    prefs.leftOpen = false;
    prefs.rightOpen = false;
  }
  setLeftTab(prefs.leftTab || 'files', false);
  syncLayoutClasses();
  syncUndoRedoButtons();
  workbench?.refreshFiles();
  revealElement(studioBody, { y: 10, scale: 1, duration: 0.22 });
}

function exitToHeroView() {
  resetMotionElement(studioBody);
  resetMotionElement(hero);
  resetMotionElement(drawerBackdrop);
  prefs.leftOpen = false;
  prefs.rightOpen = false;
  appShell.classList.remove('is-workspace');
  studioBody.classList.add('hidden');
  heroWrap.classList.remove('hidden');
  modeSwitch.classList.add('hidden');
  document.querySelector('#saveWorkBtn')?.classList.add('hidden');
  topbarAddFiles.classList.add('hidden');
  downloadPdfBtn.classList.add('hidden');
  mobileBottomNav?.classList.add('hidden');
  drawerBackdrop.classList.add('hidden');
  syncUndoRedoButtons();
  workbench?.refreshFiles();
  workbench?.refreshWorks?.();
  workbench?.refreshCatalog?.();
  revealElement(hero, { y: 10, duration: 0.22 });
}

function isShortLandscape() {
  return window.innerHeight <= 520 && window.innerWidth > window.innerHeight;
}

function syncLayoutClasses() {
  const isEdit = prefs.mode === 'edit';
  const isPipeline = prefs.mode === 'pipeline';
  studioBody.classList.toggle('mode-organize', prefs.mode === 'organize');
  studioBody.classList.toggle('mode-edit', isEdit);
  studioBody.classList.toggle('mode-pipeline', isPipeline);
  studioBody.classList.toggle('left-collapsed', !prefs.leftOpen);
  studioBody.classList.toggle('right-collapsed', !prefs.rightOpen || !isEdit);
  organizeView.classList.toggle('hidden', prefs.mode !== 'organize');
  editView.classList.toggle('hidden', !isEdit);
  pipelineView?.classList.toggle('hidden', !isPipeline);

  modeOrganizeBtn.classList.toggle('active', prefs.mode === 'organize');
  modeOrganizeBtn.setAttribute('aria-selected', String(prefs.mode === 'organize'));
  modeEditBtn.classList.toggle('active', isEdit);
  modeEditBtn.setAttribute('aria-selected', String(isEdit));
  if (modePipelineBtn) {
    modePipelineBtn.classList.toggle('active', isPipeline);
    modePipelineBtn.setAttribute('aria-selected', String(isPipeline));
  }

  document.querySelectorAll('[data-mobile-nav]').forEach(btn => {
    const key = btn.dataset.mobileNav;
    const isActive = (key === 'pages' && prefs.mode === 'organize' && !prefs.leftOpen) ||
      (key === 'edit' && isEdit) ||
      (key === 'pipeline' && isPipeline) ||
      ((key === 'files' || key === 'tools') && prefs.leftOpen && prefs.leftTab === key);
    btn.classList.toggle('active', isActive);
  });

  const compactDrawer = window.innerWidth <= 820 || isShortLandscape();
  const mobileDrawerOpen = (compactDrawer && prefs.leftOpen) ||
    ((window.innerWidth <= 1120 || isShortLandscape()) && isEdit && prefs.rightOpen);
  drawerBackdrop.classList.toggle('hidden', !mobileDrawerOpen);
}

function setMode(nextMode, targetPageId = null) {
  if (!state.pages.length && nextMode !== 'pipeline') return;
  finishInlineText();
  prefs.mode = nextMode;
  if (nextMode !== 'pipeline' && state.pages.length) {
    if (targetPageId && getPage(targetPageId)) {
      activePageId = targetPageId;
    } else if (!activePageId || !getPage(activePageId)) {
      activePageId = selectedPages()[0]?.id || state.pages[0].id;
    }
  }
  syncLayoutClasses();
  if (nextMode === 'edit') {
    revealElement(editView, { y: 6, scale: 1, duration: 0.2 });
    mountEditorSheets(true);
    syncInspectorFromState();
    renderLayersPanel();
    updatePageLabel();
    scrollToSheet(activePageId, false);
  } else if (nextMode === 'pipeline') {
    revealElement(pipelineView, { y: 6, scale: 1, duration: 0.2 });
    workbench?.renderPipeline();
  } else {
    revealElement(organizeView, { y: 6, scale: 1, duration: 0.2 });
    renderOrganizeGrid();
  }
  renderThumbRail();
}

function setLeftTab(tab, ensureOpen = true) {
  prefs.leftTab = tab;
  if (ensureOpen && !prefs.leftOpen) {
    prefs.leftOpen = true;
    syncLayoutClasses();
  }
  const titleMap = {
    files: 'Files',
    tools: 'Tools',
    pages: 'Pages',
    search: 'Search',
    layers: 'Layers'
  };
  const titleEl = document.querySelector('#leftRailTitle');
  if (titleEl) titleEl.textContent = titleMap[tab] || 'Workspace';

  document.querySelectorAll('[data-rail-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.railTab === tab);
  });
  document.querySelector('#leftTabFiles')?.classList.toggle('hidden', tab !== 'files');
  document.querySelector('#leftTabTools')?.classList.toggle('hidden', tab !== 'tools');
  document.querySelector('#leftTabPages')?.classList.toggle('hidden', tab !== 'pages');
  document.querySelector('#leftTabSearch')?.classList.toggle('hidden', tab !== 'search');
  document.querySelector('#leftTabLayers')?.classList.toggle('hidden', tab !== 'layers');
  if (tab === 'files') workbench?.refreshFiles();
  if (tab === 'tools') workbench?.refreshTools();
  if (tab === 'layers') renderLayersPanel();
  if (tab === 'search' && ensureOpen) document.querySelector('#searchInput')?.focus();
  syncLayoutClasses();
}

function syncPrefsUI() {
  document.querySelector('#toggleEditorRulers').setAttribute('aria-pressed', String(prefs.showRulers));
  document.querySelector('#toggleEditorRulers').classList.toggle('active', prefs.showRulers);
  document.querySelector('#toggleEditorGuides').setAttribute('aria-pressed', String(prefs.showGuides));
  document.querySelector('#toggleEditorGuides').classList.toggle('active', prefs.showGuides);
  document.querySelector('#toggleScrollMode').textContent = prefs.scrollMode === 'continuous' ? 'Continuous' : 'Single page';
  document.querySelector('#autoOcrToggle').checked = prefs.autoOcrOnExport;
}

// ==================== File Import Queue & In-Browser DOCX ====================
function queueFiles(files) {
  const selection = Array.from(files || []);
  if (!selection.length) return importTask;
  const next = importTask.then(
    () => loadFiles(selection),
    () => loadFiles(selection)
  );
  importTask = next.catch(error => {
    console.error('Could not import selected files.', error);
    showToast('Could not import the selected files.');
  });
  return importTask;
}

function renderImportQueue(files) {
  importQueue = [...files].map(file => ({
    file,
    name: file.name,
    status: 'waiting',
    detail: 'Ready to import',
    percent: 0
  }));
  importCount.textContent = `0 / ${importQueue.length}`;
  importFilesElement.innerHTML = importQueue.map((file, index) => {
    const ext = file.name.split('.').pop()?.slice(0, 4).toUpperCase() || 'FILE';
    return `<article class="import-file" data-import-file="${index}">
      <span class="import-file-icon">${escapeHtml(ext)}</span>
      <div class="import-file-content">
        <div class="import-file-label"><strong title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</strong><span data-import-percent>Queued</span></div>
        <div class="import-file-track"><span class="import-file-fill" data-import-fill></span></div>
        <span class="import-file-detail" data-import-detail>${escapeHtml(file.detail)}</span>
      </div>
      <div class="import-file-actions">
        <button type="button" class="import-order-button" data-move-import="-1" aria-label="Move ${escapeHtml(file.name)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="import-order-button" data-move-import="1" aria-label="Move ${escapeHtml(file.name)} down" ${index === importQueue.length - 1 ? 'disabled' : ''}>↓</button>
        <span class="import-file-state" data-import-state aria-hidden="true"></span>
      </div>
    </article>`;
  }).join('');
  animatePanelShow(importProgress, 0, 18);
  staggerChildren(importFilesElement, '.import-file', { x: 10, y: 0, duration: 0.22, stagger: 0.04 });
}

function moveImportFile(index, direction) {
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= importQueue.length) return;
  [importQueue[index], importQueue[nextIndex]] = [importQueue[nextIndex], importQueue[index]];
  const row = importFilesElement.children[index];
  const nextRow = importFilesElement.children[nextIndex];
  if (direction < 0) importFilesElement.insertBefore(row, nextRow);
  else importFilesElement.insertBefore(nextRow, row);
  [...importFilesElement.children].forEach((item, pos) => {
    item.dataset.importFile = pos;
    item.querySelector('[data-move-import="-1"]').disabled = pos === 0;
    item.querySelector('[data-move-import="1"]').disabled = pos === importQueue.length - 1;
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
    status === 'complete' ? '100%' : status === 'error' ? 'Failed' : status === 'processing' ? 'Working' : 'Queued';
  row.querySelector('[data-import-state]').textContent =
    status === 'complete' ? '✓' : status === 'error' ? '!' : '';

  const fill = row.querySelector('[data-import-fill]');
  fill.classList.toggle('is-indeterminate', status === 'processing');
  const width = status === 'complete' ? 100 : status === 'processing' ? 38 : 0;
  if (status !== 'processing') animateWidth(fill, width);

  const completed = importQueue.filter(item => ['complete', 'error'].includes(item.status)).length;
  importCount.textContent = `${completed} / ${importQueue.length}`;
}

async function imageFileToDataUrl(file) {
  if (file.type === 'image/jpeg' || file.type === 'image/png') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.92);
}

async function loadFiles(files) {
  await workspaceRestorePromise;
  const supported = files.filter(file =>
    file.type === 'application/pdf' ||
    /\.pdf$/i.test(file.name) ||
    /\.docx$/i.test(file.name) ||
    /^image\/(?:png|jpeg|jpg|webp)$/i.test(file.type)
  );
  if (!supported.length) {
    showToast('Choose PDF, DOCX, PNG, JPG, or WebP files.');
    return;
  }

  renderImportQueue(supported);
  const action = await new Promise(resolve => {
    startImport = () => resolve('start');
    cancelImport = () => resolve('cancel');
  });
  startImport = null;
  cancelImport = null;

  if (action === 'cancel') {
    animatePanelHide(importProgress);
    return;
  }

  importProgress.setAttribute('aria-busy', 'true');
  startImportButton.disabled = true;
  cancelImportBtn.disabled = true;
  startImportButton.textContent = 'Importing...';
  importFilesElement.querySelectorAll('.import-order-button').forEach(btn => { btn.disabled = true; });

  let addedPages = 0;
  try {
    for (const [fileIndex, item] of importQueue.entries()) {
      const file = item.file;
      try {
        updateImportFile(fileIndex, 'processing', 'Reading locally...');
        if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const pdf = await PDFDocument.load(bytes.slice());
          const sourceId = ++state.fileCounter;
          state.documents.push({ id: sourceId, name: file.name, bytes, pdf, revision: 0 });
          for (let i = 0; i < pdf.getPageCount(); i++) {
            const id = crypto.randomUUID();
            state.pages.push({ id, sourceId, sourceIndex: i, rotation: 0 });
            if (!activePageId) activePageId = id;
            addedPages++;
          }
          updateImportFile(fileIndex, 'complete', `${pdf.getPageCount()} pages ready`, 100);
        } else if (/\.docx$/i.test(file.name)) {
          updateImportFile(fileIndex, 'processing', 'Converting DOCX in browser...');
          const originalBytes = new Uint8Array(await file.arrayBuffer());
          const { bytes, hasUnsupportedObjects } = await convertDocxInBrowser(originalBytes);
          const pdfBytes = new Uint8Array(bytes);
          const pdf = await PDFDocument.load(pdfBytes.slice());
          const sourceId = ++state.fileCounter;
          state.documents.push({ id: sourceId, name: file.name, bytes: pdfBytes, pdf, originalDocxBytes: originalBytes, revision: 0 });
          for (let i = 0; i < pdf.getPageCount(); i++) {
            const id = crypto.randomUUID();
            state.pages.push({ id, sourceId, sourceIndex: i, rotation: 0 });
            if (!activePageId) activePageId = id;
            addedPages++;
          }
          updateImportFile(
            fileIndex,
            'complete',
            hasUnsupportedObjects ? `${pdf.getPageCount()} pages (some vector objects simplified)` : `${pdf.getPageCount()} pages ready`,
            100
          );
          if (hasUnsupportedObjects) {
            showToast(`${file.name}: images and charts were converted; some unsupported vector objects were simplified.`, 4500);
          }
        } else {
          const dataUrl = await imageFileToDataUrl(file);
          const imageBytes = await fetch(dataUrl).then(r => r.arrayBuffer());
          const output = await PDFDocument.create();
          const image = dataUrl.startsWith('data:image/png')
            ? await output.embedPng(imageBytes)
            : await output.embedJpg(imageBytes);
          const page = output.addPage([image.width, image.height]);
          page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
          const pdfBytes = new Uint8Array(await output.save());
          const pdf = await PDFDocument.load(pdfBytes.slice());
          const sourceId = ++state.fileCounter;
          state.documents.push({ id: sourceId, name: file.name, bytes: pdfBytes, pdf, revision: 0 });
          const id = crypto.randomUUID();
          state.pages.push({ id, sourceId, sourceIndex: 0, rotation: 0 });
          if (!activePageId) activePageId = id;
          addedPages++;
          updateImportFile(fileIndex, 'complete', 'Image added as PDF page', 100);
        }
      } catch (error) {
        updateImportFile(fileIndex, 'error', error instanceof Error ? error.message : 'Unsupported file', 100);
        showToast(`Could not open ${file.name}: ${error instanceof Error ? error.message : 'invalid file'}`, 5000);
        console.error(error);
      }
    }
  } finally {
    importProgress.setAttribute('aria-busy', 'false');
    startImportButton.disabled = false;
    cancelImportBtn.disabled = false;
    startImportButton.textContent = 'Start import';
    setTimeout(() => animatePanelHide(importProgress), 650);
  }

  if (!addedPages || !state.pages.length) return;
  if (heroWrap.classList.contains('hidden') === false) {
    enterWorkspaceView();
  }
  renderOrganizeGrid();
  renderThumbRail();
  if (prefs.mode === 'edit') {
    mountEditorSheets(true);
  }
  workbench?.refreshFiles();
  workbench?.consumePendingTool();
  scheduleWorkspaceSave();
}

// ==================== Thumbnails & Organize Grid ====================
async function renderThumbnailInto(canvas, page, maxScale = 0.34) {
  const source = getSource(page.sourceId);
  if (!source || !canvas) return;
  try {
    const pdf = await getCachedPdfDocument(source);
    const pdfPage = await pdf.getPage(page.sourceIndex + 1);
    const baseRotation = (pdfPage.rotate || 0) + (page.rotation || 0);
    const viewport = pdfPage.getViewport({ scale: maxScale, rotation: baseRotation % 360 });
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfPage.render({ canvasContext: ctx, viewport }).promise;
  } catch (error) {
    console.warn('Thumbnail render failed:', error);
  }
}

let lastSelectedIndex = -1;

function renderOrganizeGrid() {
  if (!state.pages.length) {
    exitToHeroView();
    return;
  }
  pagesElement.innerHTML = state.pages.map((page, pos) => {
    const source = getSource(page.sourceId);
    const selected = state.selected.has(page.id);
    const cropTag = page.crop ? ' · Cropped' : '';
    return `<article class="page-card${selected ? ' selected' : ''}" draggable="true" data-page-id="${page.id}" data-pos="${pos}">
      <div class="page-card-head">
        <button type="button" class="select-check" aria-label="${selected ? 'Deselect' : 'Select'} page ${pos + 1}" aria-pressed="${selected}">${selected ? '✓' : ''}</button>
        <span class="page-order tabular">${pos + 1}</span>
      </div>
      <div class="page-card-canvas-wrap">
        <canvas data-org-thumb="${page.id}"></canvas>
        <div class="page-card-hover-actions">
          <button type="button" data-card-action="edit" title="Edit page">Edit</button>
          <button type="button" data-card-action="rotate" title="Rotate 90°">↻</button>
          <button type="button" data-card-action="delete" title="Delete page">×</button>
        </div>
      </div>
      <div class="page-meta">
        <strong>Page ${pos + 1}${escapeHtml(cropTag)}</strong>
        <span title="${escapeHtml(source?.name || '')}">${escapeHtml(source?.name || '')}</span>
      </div>
    </article>`;
  }).join('');

  document.querySelector('#summary').textContent =
    `${state.pages.length} ${state.pages.length === 1 ? 'page' : 'pages'} · ${state.documents.length} ${state.documents.length === 1 ? 'file' : 'files'}` +
    (state.selected.size ? ` · ${state.selected.size} selected` : '');

  state.pages.forEach(page => {
    const canvas = pagesElement.querySelector(`[data-org-thumb="${page.id}"]`);
    if (canvas) renderThumbnailInto(canvas, page, 0.34);
  });

  bindOrganizeCardEvents();
  updateSelectionUI();
  staggerChildren(pagesElement, '.page-card', { y: 10, duration: 0.2, stagger: 0.02 });
}

function bindOrganizeCardEvents() {
  pagesElement.querySelectorAll('.page-card').forEach(card => {
    const pageId = card.dataset.pageId;
    const pos = Number(card.dataset.pos);

    card.addEventListener('click', event => {
      const actionBtn = event.target.closest('[data-card-action]');
      if (actionBtn) {
        event.stopPropagation();
        const actType = actionBtn.dataset.cardAction;
        if (actType === 'edit') {
          setMode('edit', pageId);
        } else if (actType === 'rotate') {
          const page = getPage(pageId);
          if (page) {
            page.rotation = (page.rotation + 90) % 360;
            renderOrganizeGrid();
            renderThumbRail();
            scheduleWorkspaceSave();
          }
        } else if (actType === 'delete') {
          deletePageIds(new Set([pageId]));
        }
        return;
      }

      if (event.shiftKey && lastSelectedIndex >= 0) {
        const start = Math.min(lastSelectedIndex, pos);
        const end = Math.max(lastSelectedIndex, pos);
        for (let i = start; i <= end; i++) state.selected.add(state.pages[i].id);
        updateSelectionUI();
        return;
      }
      if (event.target.closest('.select-check') || event.ctrlKey || event.metaKey) {
        state.selected.has(pageId) ? state.selected.delete(pageId) : state.selected.add(pageId);
        lastSelectedIndex = pos;
        updateSelectionUI();
        return;
      }
      state.selected = new Set([pageId]);
      activePageId = pageId;
      lastSelectedIndex = pos;
      updateSelectionUI();
    });

    card.addEventListener('dblclick', () => setMode('edit', pageId));

    card.addEventListener('dragstart', event => {
      event.dataTransfer.setData('application/x-pdf-studio-page', pageId);
      event.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('dragover', event => {
      if (event.dataTransfer.types.includes('application/x-pdf-studio-page')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
    });
    card.addEventListener('drop', event => {
      if (!event.dataTransfer.types.includes('application/x-pdf-studio-page')) return;
      event.preventDefault();
      event.stopPropagation();
      const fromId = event.dataTransfer.getData('application/x-pdf-studio-page');
      reorderPage(fromId, pageId);
    });
  });
}

function renderThumbRail() {
  if (!state.pages.length) {
    thumbList.innerHTML = '';
    return;
  }
  thumbList.innerHTML = state.pages.map((page, pos) => {
    const source = getSource(page.sourceId);
    const active = page.id === activePageId;
    const selected = state.selected.has(page.id);
    return `<div class="thumb-item${active ? ' active' : ''}${selected ? ' selected' : ''}" draggable="true" data-thumb-id="${page.id}">
      <canvas data-rail-thumb="${page.id}"></canvas>
      <div class="thumb-item-meta">
        <strong class="tabular">${pos + 1}</strong>
        <span title="${escapeHtml(source?.name || '')}">${escapeHtml(source?.name || '')}</span>
      </div>
    </div>`;
  }).join('');

  state.pages.forEach(page => {
    const canvas = thumbList.querySelector(`[data-rail-thumb="${page.id}"]`);
    if (canvas) renderThumbnailInto(canvas, page, 0.24);
  });

  thumbList.querySelectorAll('.thumb-item').forEach(item => {
    const pageId = item.dataset.thumbId;
    item.addEventListener('click', () => {
      activePageId = pageId;
      thumbList.querySelectorAll('.thumb-item').forEach(el => el.classList.toggle('active', el.dataset.thumbId === pageId));
      if (prefs.mode === 'edit') {
        if (prefs.scrollMode === 'single') {
          mountEditorSheets(true);
        } else {
          scrollToSheet(pageId, true);
        }
        highlightActiveSheet();
        renderLayersPanel();
        syncInspectorFromState();
        updatePageLabel();
      } else {
        state.selected = new Set([pageId]);
        updateSelectionUI();
        const card = pagesElement.querySelector(`[data-page-id="${pageId}"]`);
        card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    item.addEventListener('dragstart', event => {
      event.dataTransfer.setData('application/x-pdf-studio-page', pageId);
      event.dataTransfer.effectAllowed = 'move';
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', () => item.classList.remove('dragging'));
    item.addEventListener('dragover', event => {
      if (event.dataTransfer.types.includes('application/x-pdf-studio-page')) {
        event.preventDefault();
      }
    });
    item.addEventListener('drop', event => {
      if (!event.dataTransfer.types.includes('application/x-pdf-studio-page')) return;
      event.preventDefault();
      event.stopPropagation();
      reorderPage(event.dataTransfer.getData('application/x-pdf-studio-page'), pageId);
    });
  });
}

function reorderPage(fromId, toId) {
  const from = state.pages.findIndex(p => p.id === fromId);
  const to = state.pages.findIndex(p => p.id === toId);
  if (from < 0 || to < 0 || from === to) return;
  pushOrganizeUndo('Reorder page');
  const [moved] = state.pages.splice(from, 1);
  state.pages.splice(to, 0, moved);
  renderOrganizeGrid();
  renderThumbRail();
  if (prefs.mode === 'edit') mountEditorSheets(true);
  scheduleWorkspaceSave();
}

function updateSelectionUI() {
  pagesElement.querySelectorAll('.page-card').forEach(card => {
    const selected = state.selected.has(card.dataset.pageId);
    card.classList.toggle('selected', selected);
    const checkbox = card.querySelector('.select-check');
    if (checkbox) {
      checkbox.textContent = selected ? '✓' : '';
      checkbox.setAttribute('aria-pressed', String(selected));
    }
  });
  const allSelected = state.pages.length > 0 && state.pages.every(p => state.selected.has(p.id));
  const btn = document.querySelector('#selectAllPages');
  btn.textContent = allSelected ? 'Clear selection' : 'Select all';
  btn.setAttribute('aria-pressed', String(allSelected));
  const summaryEl = document.querySelector('#summary');
  if (summaryEl) {
    summaryEl.textContent =
      `${state.pages.length} ${state.pages.length === 1 ? 'page' : 'pages'} · ${state.documents.length} ${state.documents.length === 1 ? 'file' : 'files'}` +
      (state.selected.size ? ` · ${state.selected.size} selected` : '');
  }
  scheduleWorkspaceSave();
}

function deletePageIds(ids, { skipUndo = false, silent = false } = {}) {
  const idSet = ids instanceof Set ? ids : new Set(ids);
  if (!idSet.size) return;
  if (!skipUndo) pushOrganizeUndo(idSet.size === 1 ? 'Delete page' : `Delete ${idSet.size} pages`);
  state.pages = state.pages.filter(p => !idSet.has(p.id));
  idSet.forEach(id => {
    state.selected.delete(id);
    pageAnnotations.delete(id);
    pageNotes.delete(id);
    pageMetrics.delete(id);
    pageUndo.delete(id);
    pageRedo.delete(id);
  });
  if (!state.pages.length) {
    activePageId = null;
    if (!silent) {
      exitToHeroView();
      showToast('All pages removed', 5000, { label: 'Undo', onClick: undoOrganizeChange });
    }
    scheduleWorkspaceSave();
    return;
  }
  if (idSet.has(activePageId)) activePageId = state.pages[0].id;
  renderOrganizeGrid();
  renderThumbRail();
  if (prefs.mode === 'edit') mountEditorSheets(true);
  scheduleWorkspaceSave();
  if (!silent) {
    showToast(idSet.size === 1 ? 'Page deleted' : `${idSet.size} pages deleted`, 4500, { label: 'Undo', onClick: undoOrganizeChange });
  }
}

// ==================== Continuous Multi-Page Editor ====================
function getSheet(pageId) {
  return editorPagesStream.querySelector(`[data-sheet-page="${pageId}"]`);
}

function updatePageLabel() {
  const idx = state.pages.findIndex(p => p.id === activePageId);
  const label = document.querySelector('#editorPageLabel');
  label.textContent = state.pages.length ? `${Math.max(1, idx + 1)} / ${state.pages.length}` : '0 / 0';
}

function highlightActiveSheet() {
  editorPagesStream.querySelectorAll('.editor-sheet').forEach(sheet => {
    sheet.classList.toggle('is-active', sheet.dataset.sheetPage === activePageId);
  });
  thumbList.querySelectorAll('.thumb-item').forEach(el => {
    el.classList.toggle('active', el.dataset.thumbId === activePageId);
  });
  updatePageLabel();
}

function scrollToSheet(pageId, smooth = true) {
  const sheet = getSheet(pageId);
  if (!sheet) return;
  sheet.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
}

function syncZoomUI() {
  const slider = document.querySelector('#editorZoom');
  const output = document.querySelector('#editorZoomValue');
  slider.value = String(prefs.zoom.toFixed(2));
  output.textContent = `${Math.round(prefs.zoom * 100)}%`;
}

async function computeFitZoom(fitMode) {
  const active = getActivePage();
  if (!active) return 1;
  const source = getSource(active.sourceId);
  if (!source) return 1;
  const pdf = await getCachedPdfDocument(source);
  const pdfPage = await pdf.getPage(active.sourceIndex + 1);
  const rotation = ((pdfPage.rotate || 0) + (active.rotation || 0)) % 360;
  const natural = pdfPage.getViewport({ scale: 1, rotation });
  const stageStyle = getComputedStyle(editorStage);
  const padX = parseFloat(stageStyle.paddingLeft) + parseFloat(stageStyle.paddingRight);
  const padY = parseFloat(stageStyle.paddingTop) + parseFloat(stageStyle.paddingBottom);
  const availW = Math.max(260, editorStage.clientWidth - padX - (prefs.showRulers ? 24 : 0));
  const availH = Math.max(260, editorStage.clientHeight - padY - 32);
  if (fitMode === 'page') {
    return Math.max(0.5, Math.min(3, Math.min(availW / natural.width, availH / natural.height)));
  }
  return Math.max(0.5, Math.min(3, availW / natural.width));
}

async function setZoom(nextZoom, fitMode = 'custom') {
  finishInlineText();
  prefs.zoom = Math.max(0.5, Math.min(3, nextZoom));
  prefs.fitMode = fitMode;
  syncZoomUI();
  await mountEditorSheets(false);
}

function disconnectObservers() {
  pageObserver?.disconnect();
  activeObserver?.disconnect();
  pageObserver = null;
  activeObserver = null;
}

function mountEditorSheets(forceResetMetrics = false) {
  disconnectObservers();
  if (forceResetMetrics) pageMetrics.clear();
  syncZoomUI();
  // Park shared inline controls outside stream before rebuilding DOM
  if (textEditor.parentElement !== editorStage) editorStage.appendChild(textEditor);
  if (canvasContextBar.parentElement !== editorStage) editorStage.appendChild(canvasContextBar);

  const pagesToShow = prefs.scrollMode === 'single'
    ? (getActivePage() ? [getActivePage()] : [])
    : state.pages;

  editorPagesStream.innerHTML = pagesToShow.map(page => {
    const pos = state.pages.findIndex(p => p.id === page.id) + 1;
    const isActive = page.id === activePageId;
    return `<div class="editor-page-shell" data-shell-page="${page.id}">
      <span class="editor-page-caption tabular">Page ${pos}${page.crop ? ' · Cropped' : ''}</span>
      <div class="editor-sheet${isActive ? ' is-active' : ''}" data-sheet-page="${page.id}">
        <canvas class="page-pdf-canvas" data-pdf-canvas="${page.id}"></canvas>
        <div class="editor-text-layer textLayer${editorTool && editorTool !== 'text' ? ' is-disabled' : ''}" data-text-layer="${page.id}"></div>
        <canvas class="page-overlay-canvas" data-overlay-canvas="${page.id}" tabindex="0" aria-label="PDF page ${pos}"></canvas>
        ${prefs.showRulers ? '<div class="page-ruler-x" aria-hidden="true"></div><div class="page-ruler-y" aria-hidden="true"></div>' : ''}
        ${prefs.showGuides ? '<div class="page-guide-overlay" aria-hidden="true"></div>' : ''}
      </div>
    </div>`;
  }).join('');

  pageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const pageId = entry.target.dataset.sheetPage;
      renderEditorSheet(pageId);
    }
  }, { root: editorStage, rootMargin: '600px 0px' });

  activeObserver = new IntersectionObserver(entries => {
    let best = null;
    for (const entry of entries) {
      if (entry.isIntersecting && (!best || entry.intersectionRatio > best.intersectionRatio)) {
        best = entry;
      }
    }
    if (best) {
      const id = best.target.dataset.sheetPage;
      if (id && id !== activePageId) {
        activePageId = id;
        highlightActiveSheet();
        renderLayersPanel();
        syncInspectorFromState();
      }
    }
  }, { root: editorStage, threshold: [0.25, 0.5, 0.75] });

  editorPagesStream.querySelectorAll('.editor-sheet').forEach(sheet => {
    // Seed placeholder size quickly so scrolling doesn't jump
    sheet.style.width = `${Math.round(595 * prefs.zoom)}px`;
    sheet.style.height = `${Math.round(842 * prefs.zoom)}px`;
    bindSheetEvents(sheet);
    pageObserver.observe(sheet);
    activeObserver.observe(sheet);
  });

  // Render active page immediately for zero perceived lag
  if (activePageId && getSheet(activePageId)) {
    renderEditorSheet(activePageId);
  }
}

async function renderEditorSheet(pageId) {
  const page = getPage(pageId);
  const sheet = getSheet(pageId);
  if (!page || !sheet) return;
  const source = getSource(page.sourceId);
  if (!source) return;

  try {
    const pdf = await getCachedPdfDocument(source);
    const pdfPage = await pdf.getPage(page.sourceIndex + 1);
    const rotation = ((pdfPage.rotate || 0) + (page.rotation || 0)) % 360;
    const viewport = pdfPage.getViewport({ scale: prefs.zoom, rotation });
    const renderScale = Math.min(Math.max(window.devicePixelRatio || 1, 1.75), 3);

    sheet.style.width = `${viewport.width}px`;
    sheet.style.height = `${viewport.height}px`;

    const pdfCanvas = sheet.querySelector('[data-pdf-canvas]');
    const overlayCanvas = sheet.querySelector('[data-overlay-canvas]');
    const textLayerEl = sheet.querySelector('[data-text-layer]');
    if (!pdfCanvas || !overlayCanvas || !textLayerEl) return;

    pdfCanvas.width = Math.ceil(viewport.width * renderScale);
    pdfCanvas.height = Math.ceil(viewport.height * renderScale);
    pdfCanvas.style.width = `${viewport.width}px`;
    pdfCanvas.style.height = `${viewport.height}px`;

    overlayCanvas.width = Math.ceil(viewport.width * renderScale);
    overlayCanvas.height = Math.ceil(viewport.height * renderScale);
    overlayCanvas.style.width = `${viewport.width}px`;
    overlayCanvas.style.height = `${viewport.height}px`;

    const pdfCtx = pdfCanvas.getContext('2d', { alpha: false });
    pdfCtx.fillStyle = '#ffffff';
    pdfCtx.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
    await pdfPage.render({
      canvasContext: pdfCtx,
      viewport,
      transform: [renderScale, 0, 0, renderScale, 0, 0]
    }).promise;

    const textContent = await pdfPage.getTextContent();
    textLayerEl.replaceChildren();
    textLayerEl.style.setProperty('--scale-factor', String(viewport.scale));
    const textLayerInstance = new pdfjsLib.TextLayer({
      textContentSource: textContent,
      container: textLayerEl,
      viewport
    });
    await textLayerInstance.render();

    const textRects = extractTextRects(textContent, pdfPage, viewport);
    const textBlocks = buildEditorTextBlocks(textRects);
    let nativeModel = null;
    try {
      const extracted = await pdfEngine.extractPageModel(source, page.sourceIndex, viewport);
      nativeModel = extracted.model;
    } catch (nativeErr) {
      console.warn('Native PDF content inspection fallback:', nativeErr);
    }

    pageMetrics.set(pageId, {
      viewport,
      renderScale,
      textRects,
      textBlocks,
      nativeModel,
      textContent
    });

    redrawOverlay(pageId);
  } catch (error) {
    console.error('Failed to render page sheet:', error);
  }
}

function extractTextRects(textContent, page, viewport) {
  const result = [];
  let pendingSpace = false;
  let pendingEOL = false;

  for (const item of textContent.items || []) {
    const rawStr = typeof item.str === 'string' ? item.str : '';
    if (!rawStr) {
      if (item.hasEOL) pendingEOL = true;
      continue;
    }
    if (!rawStr.trim()) {
      pendingSpace = true;
      if (item.hasEOL) pendingEOL = true;
      continue;
    }

    const leadingSpace = pendingSpace || /^\s/.test(rawStr);
    const hasTrailingSpace = /\s$/.test(rawStr);
    const hadEOLBefore = pendingEOL;
    pendingSpace = hasTrailingSpace;
    pendingEOL = Boolean(item.hasEOL);

    const point = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const transformScale = Math.hypot(item.transform[0], item.transform[1]) || Math.abs(item.transform[3]) || 1;
    const fontSize = Math.max(6, transformScale * viewport.scale);

    // Trust PDF.js exact advance width whenever provided; inflating narrow glyphs with 0.52*len swallows spaces!
    const rawWidth = Number(item.width) > 0
      ? item.width * viewport.scale
      : rawStr.length * fontSize * 0.42;
    const width = Math.max(1, rawWidth);
    const height = Math.max(fontSize, Math.abs(item.height || 0) * viewport.scale || fontSize);

    const [va, vb, vc, vd] = viewport.transform;
    const bvx = va * item.transform[0] + vc * item.transform[1];
    const bvy = vb * item.transform[0] + vd * item.transform[1];
    const rotation = Math.atan2(bvy, bvx) * 180 / Math.PI;

    let x;
    let y;
    let boxHeight = height * 1.15;
    if (Math.abs(rotation) < 0.5) {
      x = point[0];
      y = point[1] - fontSize * 0.90;
      boxHeight = fontSize * 1.18;
    } else {
      const angle = rotation * Math.PI / 180;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      const nx = -dy, ny = dx;
      x = point[0] + dx * width / 2 - nx * height / 2 - width / 2;
      y = point[1] + dy * width / 2 - ny * height / 2 - height / 2;
    }

    const fontStyle = textContent.styles?.[item.fontName] || {};
    const fontObj = page.commonObjs?.has(item.fontName) ? page.commonObjs.get(item.fontName) : {};
    const desc = `${item.fontName || ''} ${fontObj.name || ''} ${fontObj.loadedName || ''} ${fontStyle.fontFamily || ''}`;
    const font = /mono|courier/i.test(desc)
      ? 'Courier'
      : /times|georgia|garamond|palatino|cambria|minion|(?:^|[\s,])serif(?:$|[\s,])/i.test(desc)
        ? 'Times Roman'
        : 'Helvetica';
    const bold = Boolean(fontObj.bold || fontObj.black || fontStyle.fontWeight === 'bold' ||
      Number(fontStyle.fontWeight) >= 600 || /\b(?:bold|black|demi|semibold)\b/i.test(desc));
    const italic = Boolean(fontObj.italic || /italic|oblique/i.test(fontStyle.fontStyle || '') ||
      /\b(?:italic|oblique|slanted)\b/i.test(desc));

    result.push({
      x,
      y,
      baselineX: point[0],
      baselineY: point[1],
      width,
      height: boxHeight,
      rotation,
      fontSize,
      font,
      bold,
      italic,
      leadingSpace,
      hadEOLBefore,
      text: rawStr
    });
  }
  return result;
}

function dominantStyle(items) {
  const fontCounts = new Map();
  let boldChars = 0;
  let italicChars = 0;
  let totalChars = 0;
  for (const item of items) {
    const len = (item.text || '').trim().length || 1;
    totalChars += len;
    fontCounts.set(item.font, (fontCounts.get(item.font) || 0) + len);
    if (item.bold) boldChars += len;
    if (item.italic) italicChars += len;
  }
  let bestFont = 'Helvetica';
  let bestCount = -1;
  for (const [font, count] of fontCounts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestFont = font;
    }
  }
  return {
    font: bestFont,
    bold: totalChars > 0 && boldChars / totalChars >= 0.5,
    italic: totalChars > 0 && italicChars / totalChars >= 0.5
  };
}

function buildEditorTextBlocks(rects) {
  const horizontal = rects.filter(r => Math.abs(r.rotation || 0) < 0.5);
  const rotated = rects.filter(r => Math.abs(r.rotation || 0) >= 0.5);
  return [...buildHorizontalTextBlocks(horizontal), ...rotated.map(r => ({ ...r, lineHeight: r.fontSize * 1.2, align: 'left' }))];
}

function buildHorizontalTextBlocks(rects) {
  const lines = [];
  [...rects].sort((a, b) => a.baselineY - b.baselineY || a.x - b.x).forEach(rect => {
    const fontSize = rect.fontSize || rect.height;
    const line = [...lines].reverse().find(c =>
      Math.abs(c.baselineY - rect.baselineY) <= Math.max(1.8, Math.min(c.fontSize, fontSize) * 0.35) &&
      rect.x - c.right <= Math.max(24, fontSize * 2.5) &&
      rect.x >= c.x - fontSize * 0.5
    );
    if (!line) {
      lines.push({
        x: rect.x, y: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height,
        baselineY: rect.baselineY, fontSize, items: [rect]
      });
      return;
    }
    line.items.push(rect);
    line.x = Math.min(line.x, rect.x);
    line.y = Math.min(line.y, rect.y);
    line.right = Math.max(line.right, rect.x + rect.width);
    line.bottom = Math.max(line.bottom, rect.y + rect.height);
    line.fontSize = Math.max(line.fontSize, fontSize);
  });

  const orderedLines = lines.map(line => {
    const items = line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = items[0]?.x || 0;
    let prevFontSize = items[0]?.fontSize || line.fontSize;

    items.forEach((item, idx) => {
      const piece = item.text;
      if (idx > 0) {
        const gap = item.x - prevEnd;
        const spaceThreshold = Math.max(1.4, Math.min(prevFontSize, item.fontSize) * 0.19);
        const alreadyHasSpace = /\s$/.test(text) || /^\s/.test(piece);
        // Only insert a space when an explicit whitespace item separated runs OR the visual gap genuinely exceeds kerning
        const needsSpace = !alreadyHasSpace && (item.leadingSpace || gap > spaceThreshold);
        if (needsSpace) text += ' ';
      }
      text += piece;
      prevEnd = Math.max(prevEnd, item.x + item.width);
      prevFontSize = item.fontSize;
    });

    const cleanedText = text.replace(/\s+/g, ' ').trim();
    const style = dominantStyle(items);
    return {
      ...line,
      ...style,
      width: line.right - line.x,
      height: line.bottom - line.y,
      text: cleanedText
    };
  }).filter(l => l.text).sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);

  const blocks = [];
  orderedLines.forEach(line => {
    const block = [...blocks].reverse().find(c =>
      line.baselineY > c.lastBaselineY &&
      line.baselineY - c.lastBaselineY <= Math.max(10, Math.max(c.fontSize, line.fontSize) * 1.75) &&
      areTextLinesCompatible(line, c)
    );
    if (!block) {
      blocks.push({
        x: line.x,
        y: line.y,
        width: line.width,
        height: line.bottom - line.y,
        baselineY: line.baselineY,
        lastBaselineY: line.baselineY,
        baselines: [line.baselineY],
        fontSize: line.fontSize,
        lineHeight: line.fontSize * 1.22,
        font: line.font,
        bold: line.bold,
        italic: line.italic,
        align: 'left',
        rotation: 0,
        items: [...line.items],
        text: line.text
      });
      return;
    }
    const right = Math.max(block.x + block.width, line.x + line.width);
    block.x = Math.min(block.x, line.x);
    block.width = right - block.x;
    block.height = line.bottom - block.y;
    block.lastBaselineY = line.baselineY;
    block.baselines.push(line.baselineY);
    block.fontSize = Math.max(block.fontSize, line.fontSize);
    block.items.push(...line.items);
    const mergedStyle = dominantStyle(block.items);
    block.font = mergedStyle.font;
    block.bold = mergedStyle.bold;
    block.italic = mergedStyle.italic;
    block.text += `\n${line.text}`;
  });

  // Compute real median baseline-to-baseline line height for each block so inline editing matches the PDF vertically
  return blocks.map(block => {
    let lineHeight = block.fontSize * 1.22;
    if (block.baselines && block.baselines.length > 1) {
      const diffs = [];
      for (let i = 1; i < block.baselines.length; i++) {
        const d = block.baselines[i] - block.baselines[i - 1];
        if (d > block.fontSize * 0.8 && d < block.fontSize * 2.2) diffs.push(d);
      }
      if (diffs.length) {
        diffs.sort((a, b) => a - b);
        lineHeight = diffs[Math.floor(diffs.length / 2)];
      }
    }
    return { ...block, lineHeight };
  });
}

function isBlockCoveredByMask(pageId, metrics, blockVp) {
  if (!blockVp || !metrics) return false;
  const lb = viewportRectToLogical(metrics, blockVp);
  const cx = lb.x + lb.width / 2;
  const cy = lb.y + lb.height / 2;
  return getAnnotations(pageId).some(a =>
    a.type === 'whiteout' &&
    a.visible !== false &&
    cx >= a.x - 2 && cx <= a.x + a.width + 2 &&
    cy >= a.y - 2 && cy <= a.y + a.height + 2
  );
}

function findUnmaskedTextBlockAt(pageId, metrics, vpPoint, padding = 3) {
  const candidates = (metrics?.textBlocks || []).filter(b => !isBlockCoveredByMask(pageId, metrics, b));
  return findTextBlockAt(candidates, vpPoint, padding);
}

function samplePageBackground(pageId, rectLogical) {
  const sheet = getSheet(pageId);
  const metrics = pageMetrics.get(pageId);
  const pdfCanvas = sheet?.querySelector('[data-pdf-canvas]');
  if (!pdfCanvas || !metrics) return '#ffffff';
  try {
    const ctx = pdfCanvas.getContext('2d');
    const scale = metrics.viewport.scale * metrics.renderScale;
    const sx = Math.max(0, Math.min(pdfCanvas.width - 1, Math.round((rectLogical.x - 2) * scale)));
    const sy = Math.max(0, Math.min(pdfCanvas.height - 1, Math.round((rectLogical.y + rectLogical.height / 2) * scale)));
    const data = ctx.getImageData(sx, sy, 1, 1).data;
    const toHex = n => n.toString(16).padStart(2, '0');
    return `#${toHex(data[0])}${toHex(data[1])}${toHex(data[2])}`;
  } catch {
    return '#ffffff';
  }
}

// ==================== Coordinate Helpers (PDF-Space Normalization) ====================
// Annotations are stored normalized to unscaled PDF viewport (scale = 1) coordinates so zoom changes stay crystal-sharp!
function pointToLogical(pageId, event) {
  const sheet = getSheet(pageId);
  const metrics = pageMetrics.get(pageId);
  if (!sheet || !metrics) return { x: 0, y: 0 };
  const rect = sheet.getBoundingClientRect();
  return screenToPageCoords(event.clientX, event.clientY, rect, { x: 0, y: 0 }, metrics.viewport.scale);
}

function viewportRectToLogical(metrics, rect) {
  const s = metrics?.viewport?.scale || 1;
  return { x: rect.x / s, y: rect.y / s, width: rect.width / s, height: rect.height / s };
}

function getAnnotationBounds(ctx, annotation) {
  if (annotation.type === 'text') {
    const size = annotation.size || 18;
    ctx.save();
    ctx.font = `${annotation.italic ? 'italic ' : ''}${annotation.bold ? 'bold ' : ''}${size}px ${canvasFontName(annotation.font)}`;
    const lines = String(annotation.text || '').split('\n');
    const measured = Math.max(...lines.map(l => ctx.measureText(l).width), 28);
    ctx.restore();
    const width = annotation.width || measured;
    const height = annotation.height || Math.max(size * 1.3, lines.length * (annotation.lineHeight || size * 1.25));
    return { x: annotation.x, y: annotation.y, width, height };
  }
  if (annotation.points?.length) {
    const xs = annotation.points.map(p => p.x);
    const ys = annotation.points.map(p => p.y);
    return {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(4, Math.max(...xs) - Math.min(...xs)),
      height: Math.max(4, Math.max(...ys) - Math.min(...ys))
    };
  }
  if (annotation.type === 'stamp') {
    const size = annotation.size || 24;
    ctx.save();
    ctx.font = `${size}px ${canvasFontName(annotation.font)}`;
    const width = Math.max(24, ctx.measureText(resolveStampText(annotation)).width);
    ctx.restore();
    return { x: annotation.x - width / 2, y: annotation.y - size / 2, width, height: size };
  }
  return {
    x: annotation.x || 0,
    y: annotation.y || 0,
    width: annotation.width || 24,
    height: annotation.height || 24
  };
}

function resolveStampText(annotation) {
  if (annotation.text === '{{date}}') return new Date().toLocaleDateString();
  return String(annotation.text || '').replaceAll('{{page}}', String(annotation.pageNumber || 1));
}

function wrappedTextLines(ctx, text, maxWidth) {
  const lines = [];
  const limit = maxWidth + 2;
  String(text || '').split('\n').forEach(paragraph => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      return;
    }
    let line = '';
    words.forEach(word => {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > limit) {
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

// ==================== Overlay Rendering (Including Live Images & Search Hits!) ====================
function drawSmoothPolyline(ctx, points) {
  if (!points || points.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function drawAnnotation(ctx, annotation, pageId) {
  if (annotation.visible === false) return;
  if (annotation.type === 'text' && editingTextPageId === pageId && annotation.id === editingTextId) return;

  ctx.save();
  const color = annotation.color || '#ed6a2c';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = annotation.brushSize || 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (annotation.type === 'highlight') {
    ctx.globalAlpha = annotation.opacity ?? 0.35;
    ctx.fillRect(annotation.x, annotation.y, annotation.width, annotation.height);
  } else if (annotation.type === 'whiteout' || annotation.type === 'redact') {
    ctx.globalAlpha = 1;
    ctx.fillStyle = annotation.type === 'redact' ? '#171412' : (annotation.color || '#ffffff');
    const cx = annotation.x + annotation.width / 2;
    const cy = annotation.y + annotation.height / 2;
    ctx.translate(cx, cy);
    ctx.rotate((annotation.rotation || 0) * Math.PI / 180);
    ctx.fillRect(-annotation.width / 2, -annotation.height / 2, annotation.width, annotation.height);
    if (annotation.type === 'redact') {
      ctx.strokeStyle = '#be3b32';
      ctx.lineWidth = 1;
      ctx.strokeRect(-annotation.width / 2, -annotation.height / 2, annotation.width, annotation.height);
    }
  } else if (annotation.type === 'draw') {
    drawSmoothPolyline(ctx, annotation.points);
  } else if (annotation.type === 'shape') {
    const { x, y, width: w, height: h } = annotation;
    if (annotation.shape === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, Math.abs(w) / 2), Math.max(1, Math.abs(h) / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (annotation.shape === 'line' || annotation.shape === 'arrow') {
      const sx = annotation.startX ?? x;
      const sy = annotation.startY ?? (y + h);
      const ex = annotation.endX ?? (x + w);
      const ey = annotation.endY ?? y;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      if (annotation.shape === 'arrow') {
        const angle = Math.atan2(ey - sy, ex - sx);
        const head = Math.max(10, (annotation.brushSize || 2.5) * 3.5);
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - head * Math.cos(angle - 0.45), ey - head * Math.sin(angle - 0.45));
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - head * Math.cos(angle + 0.45), ey - head * Math.sin(angle + 0.45));
        ctx.stroke();
      }
    } else if (annotation.shape === 'triangle') {
      ctx.beginPath();
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      ctx.stroke();
    } else if (annotation.shape === 'freehand') {
      drawSmoothPolyline(ctx, annotation.points);
    } else {
      ctx.strokeRect(x, y, w, h);
    }
  } else if (annotation.type === 'image' && annotation.dataUrl) {
    // FIXED: Live image & signature rendering inside editor overlay!
    const img = getCachedImage(annotation.dataUrl, () => redrawOverlay(pageId));
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.globalAlpha = annotation.opacity ?? 1;
      ctx.drawImage(img, annotation.x, annotation.y, annotation.width, annotation.height);
    } else {
      ctx.fillStyle = 'rgba(237, 106, 44, 0.08)';
      ctx.fillRect(annotation.x, annotation.y, annotation.width, annotation.height);
    }
  } else if (annotation.type === 'text') {
    const size = annotation.size || 18;
    const lineHeight = annotation.lineHeight || size * 1.25;
    ctx.fillStyle = annotation.color || '#2f2926';
    ctx.font = `${annotation.italic ? 'italic ' : ''}${annotation.bold ? 'bold ' : ''}${size}px ${canvasFontName(annotation.font)}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = annotation.align || 'left';
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${annotation.spacing || 0}px`;
    const bounds = getAnnotationBounds(ctx, annotation);
    ctx.translate(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    ctx.rotate((annotation.rotation || 0) * Math.PI / 180);
    const anchorX = annotation.align === 'center' ? 0 : annotation.align === 'right' ? bounds.width / 2 : -bounds.width / 2;
    wrappedTextLines(ctx, annotation.text, bounds.width).forEach((line, idx) => {
      ctx.fillText(line, anchorX, -bounds.height / 2 + idx * lineHeight);
    });
  } else if (annotation.type === 'stamp') {
    ctx.globalAlpha = annotation.opacity ?? 1;
    ctx.fillStyle = annotation.color || '#2f2926';
    ctx.font = `700 ${annotation.size || 24}px ${canvasFontName(annotation.font)}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(annotation.x, annotation.y);
    ctx.rotate((annotation.rotation || 0) * Math.PI / 180);
    ctx.fillText(resolveStampText(annotation), 0, 0);
  }
  ctx.restore();
}

function drawSelectionHandles(ctx, bounds, rotation = 0, includeRotate = false) {
  ctx.save();
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate((rotation || 0) * Math.PI / 180);
  ctx.strokeStyle = '#ed6a2c';
  ctx.lineWidth = 1.25 / prefs.zoom;
  ctx.setLineDash([4 / prefs.zoom, 3 / prefs.zoom]);
  ctx.strokeRect(-bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
  ctx.setLineDash([]);

  const hs = 8 / prefs.zoom;
  ctx.fillStyle = '#ffffff';
  const corners = [
    [-bounds.width / 2, -bounds.height / 2],
    [bounds.width / 2, -bounds.height / 2],
    [-bounds.width / 2, bounds.height / 2],
    [bounds.width / 2, bounds.height / 2]
  ];
  corners.forEach(([x, y]) => {
    ctx.fillRect(x - hs / 2, y - hs / 2, hs, hs);
    ctx.strokeRect(x - hs / 2, y - hs / 2, hs, hs);
  });

  if (includeRotate) {
    const stem = 24 / prefs.zoom;
    ctx.beginPath();
    ctx.moveTo(0, -bounds.height / 2);
    ctx.lineTo(0, -bounds.height / 2 - stem);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -bounds.height / 2 - stem, 5 / prefs.zoom, 0, Math.PI * 2);
    ctx.fillStyle = '#ed6a2c';
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function redrawOverlay(pageId = activePageId) {
  const sheet = getSheet(pageId);
  const metrics = pageMetrics.get(pageId);
  if (!sheet || !metrics) return;
  const canvas = sheet.querySelector('[data-overlay-canvas]');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const scale = metrics.viewport.scale * metrics.renderScale;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  // Search highlight overlays
  if (searchState.matches.length) {
    searchState.matches.forEach((match, idx) => {
      if (match.pageId !== pageId) return;
      const isCurrent = idx === searchState.activeIndex;
      ctx.fillStyle = isCurrent ? 'rgba(237, 106, 44, 0.42)' : 'rgba(250, 204, 21, 0.35)';
      (match.rects || []).forEach(r => {
        ctx.fillRect(r.x, r.y, r.width, r.height);
      });
    });
  }

  // Active text mask during inline editing
  if (editingTextPageId === pageId && activeTextMask) {
    ctx.save();
    ctx.fillStyle = activeTextMask.color || '#ffffff';
    ctx.fillRect(activeTextMask.x, activeTextMask.y, activeTextMask.width, activeTextMask.height);
    ctx.restore();
  }

  // Page annotations: keep whiteout masks underneath, honor user layer order for all other annotations
  const list = getAnnotations(pageId);
  const sorted = [
    ...list.filter(a => a.type === 'whiteout'),
    ...list.filter(a => a.type !== 'whiteout')
  ];
  sorted.forEach(a => drawAnnotation(ctx, a, pageId));

  // Transient preview while drawing
  if (drawingState && drawingState.pageId === pageId) {
    drawAnnotation(ctx, drawingState.preview, pageId);
  }

  // Hover indicator for detected PDF text block
  if (textEditor.hidden && pageId === activePageId && editorTool === 'text' && hoveredTextBlock) {
    const lb = viewportRectToLogical(metrics, hoveredTextBlock);
    ctx.save();
    ctx.strokeStyle = '#ed6a2c';
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1 / prefs.zoom;
    ctx.setLineDash([3 / prefs.zoom, 3 / prefs.zoom]);
    ctx.strokeRect(lb.x, lb.y, lb.width, lb.height);
    ctx.restore();
  }

  // Magnetic snap lines
  if (pageId === activePageId && activeSnapLines.length) {
    ctx.save();
    ctx.strokeStyle = '#ed6a2c';
    ctx.lineWidth = 1 / prefs.zoom;
    activeSnapLines.forEach(line => {
      ctx.beginPath();
      if (line.axis === 'x') {
        ctx.moveTo(line.position, line.start);
        ctx.lineTo(line.position, line.end);
      } else {
        ctx.moveTo(line.start, line.position);
        ctx.lineTo(line.end, line.position);
      }
      ctx.stroke();
    });
    ctx.restore();
  }

  // Selection outline & handles
  if (pageId === activePageId && selectedAnnotation && list.includes(selectedAnnotation)) {
    const bounds = getAnnotationBounds(ctx, selectedAnnotation);
    drawSelectionHandles(ctx, bounds, selectedAnnotation.rotation || 0, selectedAnnotation.type === 'stamp');
  }

  ctx.restore();
  if (pageId === activePageId) updateCanvasContextBar();
}

function redrawAllVisibleOverlays() {
  editorPagesStream.querySelectorAll('.editor-sheet').forEach(sheet => {
    redrawOverlay(sheet.dataset.sheetPage);
  });
}

// ==================== Undo / Redo Per Page ====================
function pushHistory(pageId = activePageId) {
  if (!pageId) return;
  const list = getAnnotations(pageId);
  const stack = pageUndo.get(pageId) || [];
  stack.push(JSON.stringify(list));
  if (stack.length > 50) stack.shift();
  pageUndo.set(pageId, stack);
  pageRedo.set(pageId, []);
  const kinds = pageEditHistoryKind.get(pageId) || [];
  kinds.push('overlay');
  if (kinds.length > 50) kinds.shift();
  pageEditHistoryKind.set(pageId, kinds);
  pageEditRedoKind.set(pageId, []);
  syncUndoRedoButtons();
}

async function restoreNativeBytes(pageId, targetBytes) {
  const page = getPage(pageId);
  const source = page ? getSource(page.sourceId) : null;
  if (!source || !targetBytes) return;
  source.bytes = targetBytes.slice();
  source.pdf = await pdfEngine.loadPdfDocument(source.bytes);
  source.revision = (source.revision || 0) + 1;
  pdfEngine.invalidateSource(source.id);
  await invalidatePdfDocument(source.id);
  await renderEditorSheet(pageId);
  renderThumbRail();
  scheduleWorkspaceSave();
}

function undoEditorChange() {
  if (!activePageId) return;
  finishInlineText();
  const kinds = pageEditHistoryKind.get(activePageId) || [];
  const lastKind = kinds[kinds.length - 1];
  if (lastKind === 'native') {
    const page = getPage(activePageId);
    const source = page ? getSource(page.sourceId) : null;
    const undoBytesStack = source ? (docUndoStack.get(source.id) || []) : [];
    if (source && undoBytesStack.length) {
      kinds.pop();
      const redoKinds = pageEditRedoKind.get(activePageId) || [];
      redoKinds.push('native');
      pageEditRedoKind.set(activePageId, redoKinds);
      const redoBytes = docRedoStack.get(source.id) || [];
      redoBytes.push(source.bytes.slice());
      docRedoStack.set(source.id, redoBytes);
      const prevBytes = undoBytesStack.pop();
      restoreNativeBytes(activePageId, prevBytes);
      showToast('Undid native PDF text edit');
      return;
    }
  }
  const stack = pageUndo.get(activePageId) || [];
  if (!stack.length) return showToast('Nothing to undo');
  if (lastKind === 'overlay') {
    kinds.pop();
    const redoKinds = pageEditRedoKind.get(activePageId) || [];
    redoKinds.push('overlay');
    pageEditRedoKind.set(activePageId, redoKinds);
  }
  const redo = pageRedo.get(activePageId) || [];
  redo.push(JSON.stringify(getAnnotations(activePageId)));
  pageRedo.set(activePageId, redo);
  pageAnnotations.set(activePageId, JSON.parse(stack.pop()));
  selectedAnnotation = null;
  redrawOverlay(activePageId);
  renderLayersPanel();
  scheduleWorkspaceSave();
  syncUndoRedoButtons();
}

function redoEditorChange() {
  if (!activePageId) return;
  finishInlineText();
  const redoKinds = pageEditRedoKind.get(activePageId) || [];
  const nextKind = redoKinds[redoKinds.length - 1];
  if (nextKind === 'native') {
    const page = getPage(activePageId);
    const source = page ? getSource(page.sourceId) : null;
    const redoBytesStack = source ? (docRedoStack.get(source.id) || []) : [];
    if (source && redoBytesStack.length) {
      redoKinds.pop();
      const kinds = pageEditHistoryKind.get(activePageId) || [];
      kinds.push('native');
      pageEditHistoryKind.set(activePageId, kinds);
      const undoBytes = docUndoStack.get(source.id) || [];
      undoBytes.push(source.bytes.slice());
      docUndoStack.set(source.id, undoBytes);
      const nextBytes = redoBytesStack.pop();
      restoreNativeBytes(activePageId, nextBytes);
      showToast('Redid native PDF text edit');
      return;
    }
  }
  const redo = pageRedo.get(activePageId) || [];
  if (!redo.length) return showToast('Nothing to redo');
  if (nextKind === 'overlay') {
    redoKinds.pop();
    const kinds = pageEditHistoryKind.get(activePageId) || [];
    kinds.push('overlay');
    pageEditHistoryKind.set(activePageId, kinds);
  }
  const stack = pageUndo.get(activePageId) || [];
  stack.push(JSON.stringify(getAnnotations(activePageId)));
  pageUndo.set(activePageId, stack);
  pageAnnotations.set(activePageId, JSON.parse(redo.pop()));
  selectedAnnotation = null;
  redrawOverlay(activePageId);
  renderLayersPanel();
  scheduleWorkspaceSave();
  syncUndoRedoButtons();
}

// ==================== Layers Panel ====================
function annotationLabel(annotation) {
  if (annotation.type === 'text') return `Text: ${(annotation.text || '').slice(0, 20) || 'Empty'}`;
  if (annotation.type === 'stamp') return `Stamp: ${resolveStampText(annotation).slice(0, 18)}`;
  if (annotation.type === 'image') return 'Image / Signature';
  if (annotation.type === 'shape') return `Shape (${annotation.shape || 'rectangle'})`;
  if (annotation.type === 'draw') return 'Freehand drawing';
  if (annotation.type === 'highlight') return 'Highlight';
  if (annotation.type === 'whiteout') return 'Whiteout';
  if (annotation.type === 'redact') return 'Redaction';
  return 'Layer';
}

function renderLayersPanel() {
  const container = document.querySelector('#editorLayers');
  const countEl = document.querySelector('#editorLayerCount');
  if (!activePageId) {
    countEl.textContent = '0';
    container.innerHTML = '<p class="panel-empty">Select a page to inspect annotations.</p>';
    return;
  }
  const list = getAnnotations(activePageId);
  countEl.textContent = String(list.length);
  if (!list.length) {
    container.innerHTML = '<p class="panel-empty">No annotations on this page yet.</p>';
    return;
  }

  // Show top-most first
  const reversed = list.map((annotation, idx) => ({ annotation, idx })).reverse();
  container.innerHTML = reversed.map(({ annotation, idx }) => {
    const selected = annotation === selectedAnnotation;
    const hidden = annotation.visible === false;
    return `<div class="layer-row${selected ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}" data-layer-idx="${idx}">
      <button type="button" class="layer-select-btn" data-layer-action="select">${escapeHtml(annotationLabel(annotation))}</button>
      <div class="layer-actions">
        <button type="button" data-layer-action="toggle" title="${hidden ? 'Show layer' : 'Hide layer'}">${hidden ? 'Off' : 'On'}</button>
        <button type="button" data-layer-action="up" title="Bring forward" ${idx === list.length - 1 ? 'disabled' : ''}>↑</button>
        <button type="button" data-layer-action="down" title="Send backward" ${idx === 0 ? 'disabled' : ''}>↓</button>
        <button type="button" data-layer-action="delete" title="Delete layer" style="color:var(--danger);">×</button>
      </div>
    </div>`;
  }).join('');

  container.querySelectorAll('.layer-row').forEach(row => {
    const idx = Number(row.dataset.layerIdx);
    row.querySelectorAll('[data-layer-action]').forEach(btn => {
      btn.addEventListener('click', () => {
        const list = getAnnotations(activePageId);
        const item = list[idx];
        if (!item) return;
        const action = btn.dataset.layerAction;
        if (action === 'select') {
          selectedAnnotation = item;
          syncInspectorFromState();
          redrawOverlay(activePageId);
          renderLayersPanel();
        } else if (action === 'toggle') {
          pushHistory(activePageId);
          item.visible = item.visible === false;
          redrawOverlay(activePageId);
          renderLayersPanel();
          scheduleWorkspaceSave();
        } else if (action === 'up' && idx < list.length - 1) {
          pushHistory(activePageId);
          [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
          redrawOverlay(activePageId);
          renderLayersPanel();
          scheduleWorkspaceSave();
        } else if (action === 'down' && idx > 0) {
          pushHistory(activePageId);
          [list[idx], list[idx - 1]] = [list[idx - 1], list[idx]];
          redrawOverlay(activePageId);
          renderLayersPanel();
          scheduleWorkspaceSave();
        } else if (action === 'delete') {
          pushHistory(activePageId);
          list.splice(idx, 1);
          if (item.type === 'text' && item.id) {
            for (let i = list.length - 1; i >= 0; i--) {
              if (list[i].type === 'whiteout' && list[i].ownerTextId === item.id) list.splice(i, 1);
            }
          }
          if (selectedAnnotation === item) selectedAnnotation = null;
          redrawOverlay(activePageId);
          renderLayersPanel();
          scheduleWorkspaceSave();
        }
      });
    });
  });
}

// ==================== Floating Context Bar & Inline Text Editor ====================
function updateCanvasContextBar() {
  if (!activePageId) {
    canvasContextBar.hidden = true;
    return;
  }
  const sheet = getSheet(activePageId);
  const metrics = pageMetrics.get(activePageId);
  if (!sheet || !metrics) {
    canvasContextBar.hidden = true;
    return;
  }
  let targetBounds = null;
  let isText = false;
  if (!textEditor.hidden && editingTextPageId === activePageId) {
    targetBounds = {
      x: parseFloat(textEditor.style.left) || 0,
      y: parseFloat(textEditor.style.top) || 0,
      width: parseFloat(textEditor.style.width) || 60,
      height: parseFloat(textEditor.style.height) || 24
    };
    isText = true;
  } else if (selectedAnnotation && getAnnotations(activePageId).includes(selectedAnnotation)) {
    const canvas = sheet.querySelector('[data-overlay-canvas]');
    if (!canvas) return;
    const raw = getAnnotationBounds(canvas.getContext('2d'), selectedAnnotation);
    const s = metrics.viewport.scale;
    targetBounds = { x: raw.x * s, y: raw.y * s, width: raw.width * s, height: raw.height * s };
    isText = selectedAnnotation.type === 'text';
  }
  if (!targetBounds) {
    canvasContextBar.hidden = true;
    return;
  }
  if (canvasContextBar.parentElement !== sheet) sheet.appendChild(canvasContextBar);
  canvasContextBar.hidden = false;
  canvasContextBar.querySelectorAll('[data-format]').forEach(btn => {
    const fmt = btn.dataset.format;
    if (fmt === 'delete') return;
    btn.hidden = !isText;
    if (isText && textEditor.hidden && selectedAnnotation) {
      btn.classList.toggle('active',
        (fmt === 'bold' && Boolean(selectedAnnotation.bold)) ||
        (fmt === 'italic' && Boolean(selectedAnnotation.italic)) ||
        (['left', 'center', 'right'].includes(fmt) && (selectedAnnotation.align || 'left') === fmt)
      );
    } else if (isText && !textEditor.hidden) {
      btn.classList.toggle('active',
        (fmt === 'bold' && textEditor.dataset.bold === 'true') ||
        (fmt === 'italic' && textEditor.dataset.italic === 'true') ||
        (['left', 'center', 'right'].includes(fmt) && textEditor.dataset.align === fmt)
      );
    }
  });
  const barW = canvasContextBar.offsetWidth || 160;
  const barH = canvasContextBar.offsetHeight || 36;
  const left = Math.max(4, Math.min(metrics.viewport.width - barW - 4, targetBounds.x + targetBounds.width / 2 - barW / 2));
  const top = targetBounds.y > barH + 10
    ? targetBounds.y - barH - 6
    : Math.min(metrics.viewport.height - barH - 4, targetBounds.y + targetBounds.height + 6);
  canvasContextBar.style.left = `${left}px`;
  canvasContextBar.style.top = `${Math.max(4, top)}px`;
}

function ensureInlineHistory(pageId) {
  if (inlineHistoryPushed) return;
  if (!activeNativeEdit) pushHistory(pageId);
  inlineHistoryPushed = true;
}

function updateNativeEditStatus(message, tone = 'info') {
  const el = document.querySelector('#nativeEditStatus');
  if (!el) return;
  el.textContent = message;
  el.dataset.tone = tone;
}

function findNativeParagraphForBlock(metrics, detectedBlockVp) {
  const paragraphs = metrics?.nativeModel?.paragraphs;
  if (!paragraphs?.length || !detectedBlockVp || !metrics?.viewport) return null;
  const cx = detectedBlockVp.x + detectedBlockVp.width / 2;
  const cy = detectedBlockVp.y + detectedBlockVp.height / 2;
  const [pdfX, pdfY] = metrics.viewport.convertToPdfPoint(cx, cy);

  let best = null;
  let bestDist = Infinity;
  for (const p of paragraphs) {
    if (!p.editable || !p.opIndices?.length) continue;
    const r = p.pdfRect;
    const inside = pdfX >= r.x - 10 && pdfX <= r.x + r.width + 10 && pdfY >= r.y - 10 && pdfY <= r.y + r.height + 10;
    const d = Math.hypot((r.x + r.width / 2) - pdfX, (r.y + r.height / 2) - pdfY);
    if (inside && d < bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}

function beginInlineText(pageId, logicalPoint, detectedBlockVp = null, existingAnnotation = null) {
  const sheet = getSheet(pageId);
  const metrics = pageMetrics.get(pageId);
  if (!sheet || !metrics) return;
  if (!textEditor.hidden) finishInlineText();

  activePageId = pageId;
  editingTextPageId = pageId;
  inlineHistoryPushed = false;
  const s = metrics.viewport.scale;
  const page = getPage(pageId);
  const nativeParagraph = (!existingAnnotation && detectedBlockVp)
    ? findNativeParagraphForBlock(metrics, detectedBlockVp)
    : null;

  const detected = detectedBlockVp ? viewportRectToLogical(metrics, detectedBlockVp) : null;
  const size = existingAnnotation?.size ?? nativeParagraph?.fontSize ?? (detectedBlockVp ? detectedBlockVp.fontSize / s : Number(document.querySelector('#textSize').value) || 18);
  const font = existingAnnotation?.font ?? nativeParagraph?.family ?? detectedBlockVp?.font ?? document.querySelector('#textFont').value;
  const bold = existingAnnotation?.bold ?? nativeParagraph?.bold ?? Boolean(detectedBlockVp?.bold);
  const italic = existingAnnotation?.italic ?? nativeParagraph?.italic ?? Boolean(detectedBlockVp?.italic);
  const spacing = existingAnnotation?.spacing ?? nativeParagraph?.charSpacing ?? 0;
  const align = existingAnnotation?.align ?? nativeParagraph?.align ?? detectedBlockVp?.align ?? 'left';
  const color = existingAnnotation?.color ?? nativeParagraph?.fillColor ?? (detected ? '#2f2926' : document.querySelector('#editColor').value);

  const left = existingAnnotation?.x ?? detected?.x ?? (nativeParagraph ? nativeParagraph.pdfRect.x : undefined) ?? logicalPoint.x;
  const top = existingAnnotation?.y ?? detected?.y ?? Math.max(0, logicalPoint.y - size * 0.6);
  const width = existingAnnotation?.width ?? (detected ? detected.width + 6 : nativeParagraph ? Math.max(40, nativeParagraph.pdfRect.width + 6) : Math.max(150, size * 8));
  const lineHeight = existingAnnotation?.lineHeight ?? nativeParagraph?.lineHeight ?? (detectedBlockVp?.lineHeight ? detectedBlockVp.lineHeight / s : size * 1.25);
  const height = existingAnnotation?.height ?? detected?.height ?? lineHeight * 1.4;
  const originalText = existingAnnotation?.text ?? nativeParagraph?.text ?? detectedBlockVp?.text ?? '';

  if (nativeParagraph && page) {
    activeNativeEdit = {
      pageId,
      sourceId: page.sourceId,
      paragraph: nativeParagraph,
      originalText
    };
    const conf = Math.round((nativeParagraph.confidence || 0.9) * 100);
    const notes = nativeParagraph.confidenceReasons?.length ? ` (${nativeParagraph.confidenceReasons.join(', ')})` : '';
    const subsetFlag = nativeParagraph.fontInfo?.isSubset ? ' · Subset font' : '';
    updateNativeEditStatus(`Native edit · ${nativeParagraph.family}${subsetFlag} · ${conf}% match${notes}`, nativeParagraph.fontInfo?.isSubset ? 'warn' : 'ok');
  } else {
    activeNativeEdit = null;
    updateNativeEditStatus(existingAnnotation ? 'Editing standalone text annotation.' : 'Adding new standalone text box.', 'info');
  }

  textEditorAnnotation = existingAnnotation || null;
  if (existingAnnotation) existingAnnotation.id ||= crypto.randomUUID();
  editingTextId = existingAnnotation?.id || crypto.randomUUID();
  selectedAnnotation = existingAnnotation || null;

  if (textEditor.parentElement !== sheet) sheet.appendChild(textEditor);
  textEditor.hidden = false;
  textEditor.style.left = `${left * s}px`;
  textEditor.style.top = `${top * s}px`;
  textEditor.style.width = `${Math.max(40, width * s)}px`;
  textEditor.style.height = `${Math.max(lineHeight * s, height * s)}px`;
  textEditor.style.fontSize = `${size * s}px`;
  textEditor.style.lineHeight = `${lineHeight * s}px`;
  textEditor.style.fontFamily = canvasFontName(font);
  textEditor.style.letterSpacing = `${spacing * s}px`;
  textEditor.style.fontWeight = bold ? 'bold' : 'normal';
  textEditor.style.fontStyle = italic ? 'italic' : 'normal';
  textEditor.style.textAlign = align;
  textEditor.style.color = color;
  textEditor.dataset.left = String(left);
  textEditor.dataset.top = String(top);
  textEditor.dataset.width = String(width);
  textEditor.dataset.size = String(size);
  textEditor.dataset.lineHeight = String(lineHeight);
  textEditor.dataset.font = font;
  textEditor.dataset.bold = String(bold);
  textEditor.dataset.italic = String(italic);
  textEditor.dataset.spacing = String(spacing);
  textEditor.dataset.align = align;
  textEditor.dataset.color = color;
  textEditor.dataset.originalText = originalText;
  textEditor.dataset.minHeight = String(lineHeight * s);
  textEditor.value = originalText;
  inlineTextValue = originalText;

  if (detected) {
    const bgColor = samplePageBackground(pageId, detected);
    const pad = 1.5;
    // Temporary preview mask strictly while actively editing — NEVER written to the PDF!
    activeTextMask = {
      x: Math.max(0, detected.x - pad),
      y: Math.max(0, detected.y - pad),
      width: detected.width + pad * 2,
      height: detected.height + pad * 2,
      color: bgColor
    };
    textEditor.dataset.maskX = String(activeTextMask.x);
    textEditor.dataset.maskY = String(activeTextMask.y);
    textEditor.dataset.maskW = String(activeTextMask.width);
    textEditor.dataset.maskH = String(activeTextMask.height);
    textEditor.dataset.maskColor = bgColor;
    textEditor.style.background = bgColor;
  } else {
    textEditor.dataset.maskW = '0';
    textEditor.dataset.maskColor = '#ffffff';
    textEditor.style.background = 'rgba(255, 255, 255, 0.98)';
    activeTextMask = null;
  }

  fitTextareaToContent(textEditor, lineHeight * s);
  syncInspectorFromState();
  redrawOverlay(pageId);
  requestAnimationFrame(() => {
    textEditor.focus();
    textEditor.setSelectionRange(textEditor.value.length, textEditor.value.length);
  });
}

async function commitNativeEditFromEditor(nativeEdit, editPayload) {
  const page = getPage(nativeEdit.pageId);
  const source = page ? getSource(page.sourceId) : null;
  if (!page || !source) return;

  try {
    const prevBytes = source.bytes.slice();
    const result = await pdfEngine.commitNativeTextEdits(
      source.bytes,
      page.sourceIndex,
      [{
        paragraphId: nativeEdit.paragraph.id,
        text: editPayload.text,
        family: editPayload.font,
        bold: editPayload.bold,
        italic: editPayload.italic,
        fontSize: editPayload.size,
        lineHeight: editPayload.lineHeight,
        charSpacing: editPayload.spacing,
        align: editPayload.align,
        color: editPayload.color,
        width: editPayload.width
      }],
      { mode: prefs.layoutMode, pdfjsLib }
    );

    if (!result.validation.valid) {
      const msg = result.validation.issues.map(i => i.message).join(' ');
      updateNativeEditStatus(`Validation warning: ${msg}`, 'warn');
      showToast(`Could not validate native edit: ${msg}`, 4500);
      return;
    }

    // Push real byte-exact undo snapshot
    const undoStack = docUndoStack.get(source.id) || [];
    undoStack.push(prevBytes);
    if (undoStack.length > 20) undoStack.shift();
    docUndoStack.set(source.id, undoStack);
    docRedoStack.set(source.id, []);
    const kinds = pageEditHistoryKind.get(nativeEdit.pageId) || [];
    kinds.push('native');
    if (kinds.length > 50) kinds.shift();
    pageEditHistoryKind.set(nativeEdit.pageId, kinds);
    pageEditRedoKind.set(nativeEdit.pageId, []);

    source.bytes = result.bytes;
    source.pdf = result.doc;
    source.revision = (source.revision || 0) + 1;
    pdfEngine.invalidateSource(source.id);
    await invalidatePdfDocument(source.id);
    await renderEditorSheet(nativeEdit.pageId);
    renderThumbRail();
    scheduleWorkspaceSave();

    const notices = [
      ...result.warnings,
      ...(result.overflowDetected ? ['Text overflows page boundary in Fixed layout mode. Switch to Reflowable mode or adjust text.'] : []),
      ...result.collisions.map(c => c.message)
    ];
    if (notices.length) {
      updateNativeEditStatus(notices.join(' · '), 'warn');
      showToast(notices[0], 5000);
    } else {
      updateNativeEditStatus('Saved directly to PDF content stream (no whiteout mask).', 'ok');
      showToast('PDF text updated natively');
    }
  } catch (err) {
    console.error('Native PDF content edit failed:', err);
    updateNativeEditStatus(`Native edit failed: ${err.message}`, 'warn');
    showToast('Could not rewrite PDF content stream cleanly.');
  }
}

function finishInlineText(cancel = false) {
  if (textEditor.hidden || !editingTextPageId) return;
  const pageId = editingTextPageId;
  const metrics = pageMetrics.get(pageId);
  const s = metrics?.viewport?.scale || 1;
  const text = textEditor.value.replace(/\r/g, '').replace(/\n+$/, '');
  const list = getAnnotations(pageId);
  const hasMask = Number(textEditor.dataset.maskW) > 0;
  const unchanged = text === textEditor.dataset.originalText && !inlineHistoryPushed;
  const pendingNative = activeNativeEdit;

  const editPayload = {
    left: Number(textEditor.dataset.left),
    top: Number(textEditor.dataset.top),
    width: Math.max(28, (parseFloat(textEditor.style.width) || 120) / s),
    height: Math.max(Number(textEditor.dataset.size) * 1.25, (textEditor.scrollHeight || 24) / s),
    size: Number(textEditor.dataset.size) || 18,
    lineHeight: Number(textEditor.dataset.lineHeight) || 22,
    font: textEditor.dataset.font || 'Helvetica',
    bold: textEditor.dataset.bold === 'true',
    italic: textEditor.dataset.italic === 'true',
    spacing: Number(textEditor.dataset.spacing) || 0,
    align: textEditor.dataset.align || 'left',
    color: textEditor.dataset.color || '#2f2926',
    text
  };

  if (!cancel && pendingNative && !unchanged) {
    // Native PDF content-stream edit — ZERO whiteout rectangles!
    commitNativeEditFromEditor(pendingNative, editPayload);
  } else if (!cancel && !pendingNative && !(hasMask && unchanged)) {
    const payload = {
      type: 'text',
      id: editingTextId || crypto.randomUUID(),
      visible: true,
      x: editPayload.left,
      y: editPayload.top,
      width: editPayload.width,
      height: editPayload.height,
      rotation: textEditorAnnotation?.rotation || 0,
      size: editPayload.size,
      lineHeight: editPayload.lineHeight,
      font: editPayload.font,
      bold: editPayload.bold,
      italic: editPayload.italic,
      spacing: editPayload.spacing,
      align: editPayload.align,
      color: editPayload.color,
      text
    };

    if (textEditorAnnotation) {
      if (!text) {
        ensureInlineHistory(pageId);
        const idx = list.indexOf(textEditorAnnotation);
        if (idx >= 0) list.splice(idx, 1);
        selectedAnnotation = null;
      } else {
        ensureInlineHistory(pageId);
        Object.assign(textEditorAnnotation, payload);
        selectedAnnotation = textEditorAnnotation;
      }
    } else if (text) {
      ensureInlineHistory(pageId);
      list.push(payload);
      selectedAnnotation = payload;
    }
  }

  activeNativeEdit = null;
  textEditor.hidden = true;
  textEditor.value = '';
  editingTextPageId = null;
  editingTextId = null;
  textEditorAnnotation = null;
  activeTextMask = null;
  activeTextBounds = null;
  inlineHistoryPushed = false;
  redrawOverlay(pageId);
  renderLayersPanel();
  scheduleWorkspaceSave();
}

textEditor.addEventListener('input', () => {
  if (!editingTextPageId) return;
  inlineTextValue = textEditor.value;
  ensureInlineHistory(editingTextPageId);
  fitTextareaToContent(textEditor, Number(textEditor.dataset.minHeight) || 20);
  updateCanvasContextBar();
});
textEditor.addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    finishInlineText(true);
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    finishInlineText(false);
  }
});
textEditor.addEventListener('blur', event => {
  if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-text-toolbar="true"]')) return;
  finishInlineText();
});
['pointerdown', 'mousedown', 'click', 'dblclick'].forEach(ev => {
  textEditor.addEventListener(ev, event => event.stopPropagation());
});

document.addEventListener('pointerdown', event => {
  if (textEditor.hidden) return;
  if (textEditor.contains(event.target) || event.target.closest?.('[data-text-toolbar="true"]')) return;
  finishInlineText();
}, true);

// ==================== Sheet Pointer Interactions ====================
function hitTestResizeHandle(annotation, bounds, point, zoom) {
  const tol = 10 / zoom;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const angle = (annotation.rotation || 0) * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const rotPt = (lx, ly) => ({ x: cx + lx * cos - ly * sin, y: cy + lx * sin + ly * cos });

  if (annotation.type === 'stamp') {
    const rot = rotPt(0, -bounds.height / 2 - 24 / zoom);
    if (Math.hypot(point.x - rot.x, point.y - rot.y) <= tol + 4 / zoom) return 'rotate';
  }
  const handles = {
    nw: rotPt(-bounds.width / 2, -bounds.height / 2),
    ne: rotPt(bounds.width / 2, -bounds.height / 2),
    sw: rotPt(-bounds.width / 2, bounds.height / 2),
    se: rotPt(bounds.width / 2, bounds.height / 2)
  };
  const found = Object.entries(handles).find(([, pt]) => Math.hypot(point.x - pt.x, point.y - pt.y) <= tol);
  return found ? found[0] : null;
}

function hitTestAnnotation(ctx, annotation, point, zoom) {
  if (annotation.visible === false) return false;
  const bounds = getAnnotationBounds(ctx, annotation);
  const pad = Math.max(4, 6 / zoom);
  return isPointInLayer(point.x, point.y, { ...bounds, rotation: annotation.rotation || 0 }, pad);
}

function bindSheetEvents(sheet) {
  const pageId = sheet.dataset.sheetPage;
  const overlay = sheet.querySelector('[data-overlay-canvas]');
  const textLayer = sheet.querySelector('[data-text-layer]');

  // Text layer fallback click (overlay sits above textLayer so annotations are always clickable)
  textLayer.addEventListener('pointerdown', event => {
    if (editorTool !== 'text' || spacePanActive) return;
    const metrics = pageMetrics.get(pageId);
    if (!metrics) return;
    const point = pointToLogical(pageId, event);
    const vpPoint = { x: point.x * metrics.viewport.scale, y: point.y * metrics.viewport.scale };
    const hitBlock = findUnmaskedTextBlockAt(pageId, metrics, vpPoint, 3);
    if (hitBlock) {
      event.preventDefault();
      event.stopPropagation();
      beginInlineText(pageId, point, hitBlock, null);
    }
  });

  overlay.addEventListener('pointermove', event => {
    const metrics = pageMetrics.get(pageId);
    if (!metrics) return;
    const point = pointToLogical(pageId, event);

    if (editorTool === 'text' && !annotationAction && !drawingState) {
      const ctx = overlay.getContext('2d');
      const existingHit = [...getAnnotations(pageId)].reverse().find(a => a.type === 'text' && hitTestAnnotation(ctx, a, point, prefs.zoom));
      const vpPoint = { x: point.x * metrics.viewport.scale, y: point.y * metrics.viewport.scale };
      const block = existingHit ? null : findUnmaskedTextBlockAt(pageId, metrics, vpPoint, 3);
      if (block !== hoveredTextBlock) {
        hoveredTextBlock = block;
        redrawOverlay(pageId);
      }
      return;
    }

    if (annotationAction && annotationAction.pageId === pageId) {
      const { annotation, mode, handle, start, original, originalSize, rotationStartAngle, rotationStart } = annotationAction;
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      if (!annotationAction.moved && Math.hypot(dx, dy) < 2) return;
      if (!annotationAction.historyPushed) {
        pushHistory(pageId);
        annotationAction.historyPushed = true;
      }
      annotationAction.moved = true;
      activeSnapLines = [];

      if (mode === 'rotate') {
        const currentAngle = Math.atan2(point.y - annotation.y, point.x - annotation.x) * 180 / Math.PI;
        annotation.rotation = Math.round(rotationStart + (currentAngle - rotationStartAngle));
      } else if (mode === 'resize') {
        if (annotation.type === 'stamp') {
          const distStart = Math.max(16, Math.hypot(start.x - annotation.x, start.y - annotation.y));
          const distNow = Math.hypot(point.x - annotation.x, point.y - annotation.y);
          annotation.size = Math.max(8, Math.min(180, originalSize * distNow / distStart));
        } else {
          let nw = Math.max(16, original.width + (handle.includes('e') ? dx : handle.includes('w') ? -dx : 0));
          let nh = Math.max(12, original.height + (handle.includes('s') ? dy : handle.includes('n') ? -dy : 0));
          // Lock aspect ratio when resizing images/signatures unless Shift is held
          if (annotation.type === 'image' && !event.shiftKey && original.height > 0) {
            const aspect = original.width / original.height;
            if (Math.abs(dx) >= Math.abs(dy)) nh = Math.max(12, nw / aspect);
            else nw = Math.max(16, nh * aspect);
          }
          const nx = handle.includes('w') ? original.x + (original.width - nw) : original.x;
          const ny = handle.includes('n') ? original.y + (original.height - nh) : original.y;
          annotation.x = nx;
          annotation.y = ny;
          annotation.width = nw;
          annotation.height = nh;
          if (annotation.type === 'text') {
            const scale = Math.max(0.4, Math.min(4, nh / Math.max(1, original.height)));
            annotation.size = Math.max(6, Math.round(originalSize * scale));
            annotation.lineHeight = annotation.size * 1.25;
          }
        }
      } else {
        // Move with magnetic snap
        const stepX = point.x - annotationAction.lastPoint.x;
        const stepY = point.y - annotationAction.lastPoint.y;
        annotationAction.lastPoint = point;
        if (annotation.points?.length) {
          annotation.points.forEach(pt => { pt.x += stepX; pt.y += stepY; });
        } else if (annotation.type === 'shape' && (annotation.shape === 'line' || annotation.shape === 'arrow')) {
          annotation.x += stepX;
          annotation.y += stepY;
          annotation.startX += stepX;
          annotation.startY += stepY;
          annotation.endX += stepX;
          annotation.endY += stepY;
        } else {
          annotation.x += stepX;
          annotation.y += stepY;
        }
        const ctx = overlay.getContext('2d');
        const bounds = getAnnotationBounds(ctx, annotation);
        const others = getAnnotations(pageId).filter(a => a !== annotation && a.visible !== false).map(a => getAnnotationBounds(ctx, a));
        const pageW = metrics.viewport.width / metrics.viewport.scale;
        const pageH = metrics.viewport.height / metrics.viewport.scale;
        const snap = computeMagneticSnap(bounds, others, pageW, pageH, 6 / prefs.zoom);
        const sdx = snap.x - bounds.x;
        const sdy = snap.y - bounds.y;
        if (annotation.points?.length) {
          annotation.points.forEach(pt => { pt.x += sdx; pt.y += sdy; });
        } else if (annotation.type === 'shape' && (annotation.shape === 'line' || annotation.shape === 'arrow')) {
          annotation.x += sdx;
          annotation.y += sdy;
          annotation.startX += sdx;
          annotation.startY += sdy;
          annotation.endX += sdx;
          annotation.endY += sdy;
        } else {
          annotation.x += sdx;
          annotation.y += sdy;
        }
        activeSnapLines = snap.snapLines;
      }
      redrawOverlay(pageId);
      return;
    }

    if (drawingState && drawingState.pageId === pageId) {
      const color = document.querySelector('#editColor').value;
      const brushSize = Number(document.querySelector('#brushSize').value) || 3;
      const shape = document.querySelector('#shapeType').value;
      if (drawingState.tool === 'draw' || (drawingState.tool === 'shape' && shape === 'freehand')) {
        drawingState.points.push(point);
        drawingState.preview = {
          type: drawingState.tool === 'draw' ? 'draw' : 'shape',
          shape: 'freehand',
          points: drawingState.points,
          color,
          brushSize
        };
      } else {
        const sx = drawingState.start.x;
        const sy = drawingState.start.y;
        const x = Math.min(sx, point.x);
        const y = Math.min(sy, point.y);
        drawingState.preview = {
          type: drawingState.tool,
          shape: drawingState.tool === 'shape' ? shape : undefined,
          x,
          y,
          width: Math.abs(point.x - sx),
          height: Math.abs(point.y - sy),
          startX: sx,
          startY: sy,
          endX: point.x,
          endY: point.y,
          color,
          brushSize
        };
      }
      redrawOverlay(pageId);
    }
  });

  overlay.addEventListener('pointerdown', event => {
    if (spacePanActive || editorTool === 'hand' || event.button !== 0) return;
    const metrics = pageMetrics.get(pageId);
    if (!metrics) return;
    activePageId = pageId;
    highlightActiveSheet();
    const point = pointToLogical(pageId, event);
    const ctx = overlay.getContext('2d');
    const list = getAnnotations(pageId);

    overlay.setPointerCapture(event.pointerId);

    // Select / resize / move existing annotation
    if (!editorTool || editorTool === 'text') {
      const hit = [...list].reverse().find(a => hitTestAnnotation(ctx, a, point, prefs.zoom));
      if (hit) {
        const bounds = getAnnotationBounds(ctx, hit);
        const handle = hitTestResizeHandle(hit, bounds, point, prefs.zoom);
        selectedAnnotation = hit;
        syncInspectorFromState();
        renderLayersPanel();
        if (editorTool === 'text' && hit.type === 'text' && !handle) {
          beginInlineText(pageId, point, null, hit);
          return;
        }
        annotationAction = {
          pageId,
          annotation: hit,
          mode: handle === 'rotate' ? 'rotate' : handle ? 'resize' : 'move',
          handle,
          start: point,
          lastPoint: point,
          original: { ...bounds },
          originalSize: hit.size || 18,
          rotationStartAngle: Math.atan2(point.y - hit.y, point.x - hit.x) * 180 / Math.PI,
          rotationStart: hit.rotation || 0,
          moved: false,
          historyPushed: false
        };
        redrawOverlay(pageId);
        return;
      }

      if (editorTool === 'text') {
        const vpPoint = { x: point.x * metrics.viewport.scale, y: point.y * metrics.viewport.scale };
        const block = findUnmaskedTextBlockAt(pageId, metrics, vpPoint, 3);
        beginInlineText(pageId, point, block, null);
        return;
      }

      selectedAnnotation = null;
      redrawOverlay(pageId);
      renderLayersPanel();
      return;
    }

    if (editorTool === 'sign') {
      if (!state.signatureDataUrl) {
        openSignDialog();
        return;
      }
      placeImageAnnotation(pageId, state.signatureDataUrl, point.x, point.y, 170, 64);
      setActiveTool(null);
      return;
    }

    // Start drawing/creating annotation (DO NOT push history until non-trivial gesture completes!)
    drawingState = {
      pageId,
      tool: editorTool,
      start: point,
      points: [point],
      preview: {
        type: editorTool,
        x: point.x,
        y: point.y,
        width: 0,
        height: 0,
        points: [point],
        color: document.querySelector('#editColor').value,
        brushSize: Number(document.querySelector('#brushSize').value) || 3
      }
    };
  });

  overlay.addEventListener('pointerup', () => {
    if (annotationAction) {
      const changed = annotationAction.moved;
      annotationAction = null;
      activeSnapLines = [];
      redrawOverlay(pageId);
      if (changed) {
        renderLayersPanel();
        scheduleWorkspaceSave();
      }
      return;
    }

    if (!drawingState || drawingState.pageId !== pageId) return;
    const { tool, preview, points } = drawingState;
    drawingState = null;

    // Ignore accidental single-clicks so we don't pollute undo stack or canvas
    const isFreehand = tool === 'draw' || (tool === 'shape' && preview.shape === 'freehand');
    const valid = isFreehand ? points.length >= 2 : (preview.width >= 5 || preview.height >= 5);
    if (!valid) {
      redrawOverlay(pageId);
      return;
    }

    pushHistory(pageId);
    const created = { id: crypto.randomUUID(), visible: true, ...preview };
    if (isFreehand) created.points = [...points];
    getAnnotations(pageId).push(created);
    selectedAnnotation = created;
    redrawOverlay(pageId);
    renderLayersPanel();
    scheduleWorkspaceSave();
  });

  overlay.addEventListener('pointercancel', () => {
    annotationAction = null;
    drawingState = null;
    activeSnapLines = [];
    redrawOverlay(pageId);
  });

  overlay.addEventListener('dblclick', event => {
    const point = pointToLogical(pageId, event);
    const ctx = overlay.getContext('2d');
    const hit = [...getAnnotations(pageId)].reverse().find(a => hitTestAnnotation(ctx, a, point, prefs.zoom));
    if (hit?.type === 'stamp') {
      openStampEditor(hit, pageId);
      return;
    }
    if (hit?.type === 'text') {
      beginInlineText(pageId, point, null, hit);
      return;
    }
    const metrics = pageMetrics.get(pageId);
    if (metrics) {
      const vpPoint = { x: point.x * metrics.viewport.scale, y: point.y * metrics.viewport.scale };
      const block = findUnmaskedTextBlockAt(pageId, metrics, vpPoint, 3);
      if (block) beginInlineText(pageId, point, block, null);
    }
  });
}

function placeImageAnnotation(pageId, dataUrl, centerX, centerY, width, height) {
  pushHistory(pageId);
  const annotation = {
    type: 'image',
    id: crypto.randomUUID(),
    visible: true,
    x: Math.max(8, centerX - width / 2),
    y: Math.max(8, centerY - height / 2),
    width,
    height,
    dataUrl,
    opacity: 1
  };
  getAnnotations(pageId).push(annotation);
  selectedAnnotation = annotation;
  getCachedImage(dataUrl, () => redrawOverlay(pageId));
  redrawOverlay(pageId);
  renderLayersPanel();
  scheduleWorkspaceSave();
  showToast('Placed on page — drag corners to resize');
}

function setActiveTool(tool) {
  finishInlineText();
  editorTool = tool;
  document.querySelector('#selectTool').classList.toggle('active', tool === null);
  document.querySelectorAll('[data-edit-tool]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.editTool === tool);
  });
  editorPagesStream.querySelectorAll('.editor-text-layer').forEach(layer => {
    layer.classList.toggle('is-disabled', Boolean(tool && tool !== 'text'));
  });
  editorPagesStream.querySelectorAll('.page-overlay-canvas').forEach(canvas => {
    canvas.style.cursor =
      tool === 'hand' ? 'grab' :
      tool === 'text' ? 'text' :
      tool ? 'crosshair' : 'default';
  });
}

function syncInspectorFromState() {
  const page = getActivePage();
  const notesEl = document.querySelector('#pageNotes');
  notesEl.value = page ? (pageNotes.get(page.id) || '') : '';

  if (selectedAnnotation) {
    if (selectedAnnotation.color) document.querySelector('#editColor').value = selectedAnnotation.color;
    if (selectedAnnotation.size) document.querySelector('#textSize').value = String(Math.round(selectedAnnotation.size));
    if (selectedAnnotation.font) document.querySelector('#textFont').value = selectedAnnotation.font;
    if (selectedAnnotation.align) document.querySelector('#textAlign').value = selectedAnnotation.align;
    if (selectedAnnotation.spacing !== undefined) document.querySelector('#textSpacing').value = String(selectedAnnotation.spacing);
    if (selectedAnnotation.brushSize) document.querySelector('#brushSize').value = String(selectedAnnotation.brushSize);
    if (selectedAnnotation.shape) document.querySelector('#shapeType').value = selectedAnnotation.shape;
  }
}

// ==================== Search Across All Pages ====================
async function runSearch(query) {
  searchState.query = query.trim();
  const runId = ++searchState.runId;
  const resultsEl = document.querySelector('#searchResults');
  const countEl = document.querySelector('#searchCount');

  if (!searchState.query) {
    searchState.matches = [];
    searchState.activeIndex = -1;
    countEl.textContent = '0 matches';
    resultsEl.innerHTML = '<p class="panel-empty">Type a word or phrase to jump to matches across all pages.</p>';
    redrawAllVisibleOverlays();
    return;
  }

  const needle = searchState.query.toLowerCase();
  const matches = [];
  for (let pos = 0; pos < state.pages.length; pos++) {
    const page = state.pages[pos];
    const source = getSource(page.sourceId);
    if (!source) continue;
    try {
      const pdf = await getCachedPdfDocument(source);
      const pdfPage = await pdf.getPage(page.sourceIndex + 1);
      const content = await pdfPage.getTextContent();
      const vp1 = pdfPage.getViewport({ scale: 1, rotation: ((pdfPage.rotate || 0) + (page.rotation || 0)) % 360 });
      const items = content.items.filter(item => item.str?.trim());
      for (const item of items) {
        const lower = item.str.toLowerCase();
        let startIdx = 0;
        while ((startIdx = lower.indexOf(needle, startIdx)) !== -1) {
          const [px, py] = vp1.convertToViewportPoint(item.transform[4], item.transform[5]);
          const h = Math.max(8, Math.abs(item.height || item.transform[3] || 10));
          const w = Math.max(10, item.width || item.str.length * h * 0.52);
          const ratioStart = startIdx / Math.max(1, item.str.length);
          const ratioLen = needle.length / Math.max(1, item.str.length);
          const rect = {
            x: px + w * ratioStart,
            y: py - h * 0.9,
            width: Math.max(8, w * ratioLen),
            height: h * 1.15
          };
          const snippetStart = Math.max(0, startIdx - 22);
          const snippetEnd = Math.min(item.str.length, startIdx + needle.length + 28);
          matches.push({
            pageId: page.id,
            pagePos: pos + 1,
            snippet: item.str.slice(snippetStart, snippetEnd),
            matchText: item.str.slice(startIdx, startIdx + needle.length),
            matchOffset: startIdx - snippetStart,
            rects: [rect]
          });
          startIdx += needle.length;
        }
      }
    } catch (error) {
      console.warn('Search skipped page:', error);
    }
    if (runId !== searchState.runId) return;
  }

  searchState.matches = matches;
  searchState.activeIndex = matches.length ? 0 : -1;
  renderSearchResults();
  if (matches.length && prefs.mode === 'edit') {
    jumpToSearchMatch(0);
  } else {
    redrawAllVisibleOverlays();
  }
}

function renderSearchResults() {
  const resultsEl = document.querySelector('#searchResults');
  const countEl = document.querySelector('#searchCount');
  const total = searchState.matches.length;
  countEl.textContent = total ? `${searchState.activeIndex + 1} / ${total}` : '0 matches';

  if (!total) {
    resultsEl.innerHTML = `<p class="panel-empty">No matches found for "${escapeHtml(searchState.query)}".</p>`;
    return;
  }

  resultsEl.innerHTML = searchState.matches.map((m, idx) => {
    const before = escapeHtml(m.snippet.slice(0, m.matchOffset));
    const hit = escapeHtml(m.snippet.slice(m.matchOffset, m.matchOffset + m.matchText.length));
    const after = escapeHtml(m.snippet.slice(m.matchOffset + m.matchText.length));
    return `<button type="button" class="search-result-item${idx === searchState.activeIndex ? ' active' : ''}" data-match-idx="${idx}">
      <span class="search-result-page tabular">Page ${m.pagePos}</span>
      <span class="search-result-snippet">${before}<mark>${hit}</mark>${after}</span>
    </button>`;
  }).join('');

  resultsEl.querySelectorAll('[data-match-idx]').forEach(btn => {
    btn.addEventListener('click', () => jumpToSearchMatch(Number(btn.dataset.matchIdx)));
  });
}

function jumpToSearchMatch(index) {
  if (!searchState.matches.length) return;
  const wrapped = ((index % searchState.matches.length) + searchState.matches.length) % searchState.matches.length;
  searchState.activeIndex = wrapped;
  const match = searchState.matches[wrapped];
  if (prefs.mode !== 'edit') {
    setMode('edit', match.pageId);
  } else if (prefs.scrollMode === 'single' && activePageId !== match.pageId) {
    activePageId = match.pageId;
    mountEditorSheets(false);
  } else {
    activePageId = match.pageId;
    scrollToSheet(match.pageId, true);
    highlightActiveSheet();
  }
  renderSearchResults();
  redrawAllVisibleOverlays();
  const activeResult = document.querySelector(`[data-match-idx="${wrapped}"]`);
  activeResult?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ==================== Progress & Download Helpers ====================
function showDownloadProgress(name) {
  clearTimeout(downloadHideTimer);
  downloadProgressTitle.textContent = 'Preparing download';
  downloadProgressDetail.textContent = `${name} is being prepared locally`;
  downloadProgressValue.textContent = 'Preparing';
  downloadProgressTrack.removeAttribute('aria-valuenow');
  downloadProgressFill.classList.add('is-indeterminate');
  downloadProgressFill.style.width = '';
  animatePanelShow(downloadProgress, 0, 14);
}

function updateDownloadProgress(name, current, total) {
  const pct = Math.round(current / Math.max(1, total) * 100);
  downloadProgressDetail.textContent = `${name} · page ${current} of ${total}`;
  downloadProgressValue.textContent = `${pct}%`;
  downloadProgressTrack.setAttribute('aria-valuenow', String(pct));
  downloadProgressFill.classList.remove('is-indeterminate');
  animateWidth(downloadProgressFill, pct);
}

function completeDownloadProgress(name) {
  downloadProgressTitle.textContent = 'Download ready';
  downloadProgressDetail.textContent = `${name} saved to your device`;
  downloadProgressValue.textContent = 'Done';
  downloadProgressTrack.setAttribute('aria-valuenow', '100');
  downloadProgressFill.classList.remove('is-indeterminate');
  animateWidth(downloadProgressFill, 100);
  downloadHideTimer = setTimeout(() => animatePanelHide(downloadProgress), 2200);
}

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

async function addOcrToOutput(outputDocument) {
  const bytes = await outputDocument.save({ useObjectStreams: true });
  const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
  let worker = null;
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const pdfPage = await pdf.getPage(pageNumber);
      const tc = await pdfPage.getTextContent();
      if (tc.items.some(item => item.str?.trim())) continue;
      if (!worker) worker = await createWorker('eng', 1);
      downloadProgressDetail.textContent = `Running OCR · page ${pageNumber} of ${pdf.numPages}`;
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
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfJsPage.render({ canvasContext: ctx, viewport }).promise;
  const { data } = await worker.recognize(canvas);
  const font = await outputDocument.embedFont(StandardFonts.Helvetica);
  for (const word of data.words || []) {
    const clean = sanitizePdfText(word.text?.trim());
    const b = word.bbox;
    if (!clean || !b || b.x1 <= b.x0 || b.y1 <= b.y0) continue;
    const [x, y] = viewport.convertToPdfPoint(b.x0, b.y1);
    const size = Math.max(4, (b.y1 - b.y0) / viewport.scale);
    try {
      outputPage.drawText(clean, { x, y, size, font, opacity: 0 });
    } catch {
      // Skip individual unencodable OCR glyph cleanly
    }
  }
}

async function downloadPdf(output, name, runOcr = prefs.autoOcrOnExport) {
  showDownloadProgress(name);
  try {
    if (runOcr) {
      await addOcrToOutput(output);
    }
    const bytes = await output.save({ useObjectStreams: true, addDefaultPage: false });
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), name);
    completeDownloadProgress(name);
    return bytes;
  } catch (error) {
    animatePanelHide(downloadProgress);
    showToast(`Could not prepare ${name}: ${error instanceof Error ? error.message : 'Unknown error'}`, 5500);
    console.error(error);
    throw error;
  }
}

async function newPdfFromPages(pagesToCopy, cropOverride = null, onProgress = null) {
  const output = await PDFDocument.create();
  const cache = new Map();
  for (let i = 0; i < pagesToCopy.length; i++) {
    const pageRef = pagesToCopy[i];
    let sourcePdf = cache.get(pageRef.sourceId);
    if (!sourcePdf) {
      const doc = getSource(pageRef.sourceId);
      sourcePdf = await PDFDocument.load(toArrayBuffer(doc.bytes));
      cache.set(pageRef.sourceId, sourcePdf);
    }
    const [copied] = await output.copyPages(sourcePdf, [pageRef.sourceIndex]);
    if (pageRef.rotation) {
      copied.setRotation(degrees((copied.getRotation().angle + pageRef.rotation) % 360));
    }
    const crop = cropOverride || pageRef.crop;
    if (crop) {
      const box = copied.getCropBox();
      const left = box.width * (crop.left || 0) / 100;
      const right = box.width * (crop.right || 0) / 100;
      const top = box.height * (crop.top || 0) / 100;
      const bottom = box.height * (crop.bottom || 0) / 100;
      copied.setCropBox(box.x + left, box.y + bottom, Math.max(10, box.width - left - right), Math.max(10, box.height - top - bottom));
    }
    output.addPage(copied);
    onProgress?.(i + 1, pagesToCopy.length);
  }
  const uniqueSources = new Set(pagesToCopy.map(p => p.sourceId));
  if (uniqueSources.size === 1) {
    const srcPdf = cache.get(pagesToCopy[0].sourceId);
    if (srcPdf?.getTitle()) output.setTitle(srcPdf.getTitle());
    if (srcPdf?.getAuthor()) output.setAuthor(srcPdf.getAuthor());
    if (srcPdf?.getSubject()) output.setSubject(srcPdf.getSubject());
    if (srcPdf?.getKeywords()) output.setKeywords(srcPdf.getKeywords());
  }
  return output;
}

// ==================== Atomic Save Edited PDF (Zero Double-Baking!) ====================
async function bakeAnnotationsIntoPdf(applyActiveToAll = false) {
  finishInlineText();
  const active = getActivePage();
  if (!active) return;

  if (applyActiveToAll) {
    const template = JSON.parse(JSON.stringify(getAnnotations(active.id)));
    state.pages.forEach(p => {
      if (p.id !== active.id) {
        pageAnnotations.set(p.id, template.map(a => ({ ...a, id: crypto.randomUUID(), pageNumber: state.pages.indexOf(p) + 1 })));
      }
    });
  }

  const runOcr = document.querySelector('#saveOcrCheck').checked;
  const affectedPages = state.pages.filter(p => getAnnotations(p.id).some(a => a.visible !== false));
  if (!affectedPages.length) {
    showToast('No visible edits to save.');
    return;
  }

  document.querySelector('#saveOptionsDialog').close();
  showDownloadProgress('Saving edits to workspace');

  // Group pages by source document
  const bySource = new Map();
  affectedPages.forEach(p => {
    const list = bySource.get(p.sourceId) || [];
    list.push(p);
    bySource.set(p.sourceId, list);
  });

  let ocrWorker = null;
  try {
    for (const [sourceId, pages] of bySource.entries()) {
      const source = getSource(sourceId);
      if (!source) continue;
      const output = await PDFDocument.load(toArrayBuffer(source.bytes));
      const sourcePdfJs = await getCachedPdfDocument(source);

      const fonts = {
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

      for (const pageRef of pages) {
        const list = getAnnotations(pageRef.id).filter(a => a.visible !== false);
        const pdfJsPage = await sourcePdfJs.getPage(pageRef.sourceIndex + 1);
        const rotation = ((pdfJsPage.rotate || 0) + (pageRef.rotation || 0)) % 360;
        const vp1 = pdfJsPage.getViewport({ scale: 1, rotation });
        const redactions = list.filter(a => a.type === 'redact');
        let targetPage = output.getPage(pageRef.sourceIndex);

        // Securely flatten pages with redactions so covered source text cannot be extracted
        if (redactions.length) {
          const vp2 = pdfJsPage.getViewport({ scale: 2, rotation });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(vp2.width);
          canvas.height = Math.ceil(vp2.height);
          const ctx = canvas.getContext('2d', { alpha: false });
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await pdfJsPage.render({ canvasContext: ctx, viewport: vp2 }).promise;
          ctx.fillStyle = '#000000';
          redactions.forEach(r => ctx.fillRect(r.x * 2, r.y * 2, r.width * 2, r.height * 2));
          const jpgBytes = await fetch(canvas.toDataURL('image/jpeg', 0.92)).then(r => r.arrayBuffer());
          const jpg = await output.embedJpg(jpgBytes);
          output.removePage(pageRef.sourceIndex);
          targetPage = output.insertPage(pageRef.sourceIndex, [vp1.width, vp1.height]);
          targetPage.drawImage(jpg, { x: 0, y: 0, width: vp1.width, height: vp1.height });
          pageRef.rotation = 0;

          if (runOcr) {
            if (!ocrWorker) ocrWorker = await createWorker('eng', 1);
            const { data } = await ocrWorker.recognize(canvas);
            for (const word of data.words || []) {
              const clean = sanitizePdfText(word.text?.trim());
              const b = word.bbox;
              if (!clean || !b || b.x1 <= b.x0 || b.y1 <= b.y0) continue;
              const [ox, oy] = vp2.convertToPdfPoint(b.x0, b.y1);
              try {
                targetPage.drawText(clean, { x: ox, y: oy, size: Math.max(4, (b.y1 - b.y0) / 2), font: fonts.Helvetica, opacity: 0 });
              } catch { /* ignore unencodable */ }
            }
          }
        }

        // Helper mapping logical (scale=1, top-left rotated) coords to PDF user-space
        const toPdfPt = (lx, ly) => {
          if (redactions.length) {
            return [lx, vp1.height - ly];
          }
          return vp1.convertToPdfPoint(lx, ly);
        };

        const ordered = [
          ...list.filter(a => a.type === 'whiteout'),
          ...list.filter(a => a.type !== 'whiteout' && a.type !== 'redact')
        ];

        for (const a of ordered) {
          const color = hexToPdfRgb(a.color || '#ed6a2c');
          if (a.type === 'highlight') {
            const [x1, y1] = toPdfPt(a.x, a.y + a.height);
            targetPage.drawRectangle({
              x: x1,
              y: y1,
              width: a.width,
              height: a.height,
              color,
              opacity: a.opacity ?? 0.35
            });
          } else if (a.type === 'whiteout') {
            const [x1, y1] = toPdfPt(a.x, a.y + a.height);
            targetPage.drawRectangle({
              x: x1,
              y: y1,
              width: a.width,
              height: a.height,
              color: hexToPdfRgb(a.color || '#ffffff')
            });
          } else if (a.type === 'draw' || (a.type === 'shape' && a.shape === 'freehand')) {
            const pts = (a.points || []).map(pt => {
              const [px, py] = toPdfPt(pt.x, pt.y);
              return { x: px, y: py };
            });
            for (let i = 1; i < pts.length; i++) {
              targetPage.drawLine({ start: pts[i - 1], end: pts[i], color, thickness: a.brushSize || 2 });
            }
          } else if (a.type === 'shape') {
            if (a.shape === 'ellipse') {
              const [cx, cy] = toPdfPt(a.x + a.width / 2, a.y + a.height / 2);
              targetPage.drawEllipse({ x: cx, y: cy, xScale: Math.max(1, a.width / 2), yScale: Math.max(1, a.height / 2), borderColor: color, borderWidth: a.brushSize || 2 });
            } else if (a.shape === 'line' || a.shape === 'arrow') {
              const [sx, sy] = toPdfPt(a.startX ?? a.x, a.startY ?? (a.y + a.height));
              const [ex, ey] = toPdfPt(a.endX ?? (a.x + a.width), a.endY ?? a.y);
              targetPage.drawLine({ start: { x: sx, y: sy }, end: { x: ex, y: ey }, color, thickness: a.brushSize || 2 });
              if (a.shape === 'arrow') {
                const ang = Math.atan2(ey - sy, ex - sx);
                const head = Math.max(10, (a.brushSize || 2) * 3.5);
                targetPage.drawLine({ start: { x: ex, y: ey }, end: { x: ex - head * Math.cos(ang - 0.45), y: ey - head * Math.sin(ang - 0.45) }, color, thickness: a.brushSize || 2 });
                targetPage.drawLine({ start: { x: ex, y: ey }, end: { x: ex - head * Math.cos(ang + 0.45), y: ey - head * Math.sin(ang + 0.45) }, color, thickness: a.brushSize || 2 });
              }
            } else if (a.shape === 'triangle') {
              const [tx, ty] = toPdfPt(a.x + a.width / 2, a.y);
              const [lx, ly] = toPdfPt(a.x, a.y + a.height);
              const [rx, ry] = toPdfPt(a.x + a.width, a.y + a.height);
              targetPage.drawLine({ start: { x: tx, y: ty }, end: { x: lx, y: ly }, color, thickness: a.brushSize || 2 });
              targetPage.drawLine({ start: { x: lx, y: ly }, end: { x: rx, y: ry }, color, thickness: a.brushSize || 2 });
              targetPage.drawLine({ start: { x: rx, y: ry }, end: { x: tx, y: ty }, color, thickness: a.brushSize || 2 });
            } else {
              const [x1, y1] = toPdfPt(a.x, a.y + a.height);
              targetPage.drawRectangle({ x: x1, y: y1, width: a.width, height: a.height, borderColor: color, borderWidth: a.brushSize || 2 });
            }
          } else if (a.type === 'image' && a.dataUrl) {
            const bytes = await fetch(a.dataUrl).then(r => r.arrayBuffer());
            const img = a.dataUrl.startsWith('data:image/png')
              ? await output.embedPng(bytes)
              : await output.embedJpg(bytes);
            const [x1, y1] = toPdfPt(a.x, a.y + a.height);
            targetPage.drawImage(img, { x: x1, y: y1, width: a.width, height: a.height, opacity: a.opacity ?? 1 });
          } else if (a.type === 'text') {
            const fontKey = pdfFontKey(a);
            const font = fonts[fontKey] || fonts.Helvetica;
            const size = a.size || 18;
            const lineHeight = a.lineHeight || size * 1.25;
            const spacing = Number(a.spacing) || 0;
            const measureLine = str => {
              const base = font.widthOfTextAtSize(str, size);
              return spacing && str.length > 1 ? base + spacing * (str.length - 1) : base;
            };
            const maxW = (a.width || 9999) + 2;
            const safe = sanitizePdfText(a.text);
            const lines = [];
            safe.split('\n').forEach(par => {
              const words = par.split(/\s+/).filter(Boolean);
              if (!words.length) return lines.push('');
              let cur = '';
              words.forEach(w => {
                const cand = cur ? `${cur} ${w}` : w;
                if (cur && measureLine(cand) > maxW) {
                  lines.push(cur);
                  cur = w;
                } else cur = cand;
              });
              lines.push(cur);
            });
            lines.forEach((line, idx) => {
              if (!line) return;
              const tw = measureLine(line);
              const alignX = a.align === 'center' ? ((a.width || tw) - tw) / 2 : a.align === 'right' ? (a.width || tw) - tw : 0;
              const baselineY = a.y + size * 0.88 + idx * lineHeight;
              if (spacing) {
                let cx = a.x + alignX;
                for (const ch of line) {
                  const [tx, ty] = toPdfPt(cx, baselineY);
                  targetPage.drawText(ch, { x: tx, y: ty, size, font, color, rotate: degrees(-(a.rotation || 0)) });
                  cx += font.widthOfTextAtSize(ch, size) + spacing;
                }
              } else {
                const [tx, ty] = toPdfPt(a.x + alignX, baselineY);
                targetPage.drawText(line, { x: tx, y: ty, size, font, color, rotate: degrees(-(a.rotation || 0)) });
              }
            });
          } else if (a.type === 'stamp') {
            const text = sanitizePdfText(resolveStampText(a));
            const font = fonts[a.font] || fonts.HelveticaBold;
            const size = a.size || 24;
            const tw = font.widthOfTextAtSize(text, size);
            const [cx, cy] = toPdfPt(a.x, a.y);
            targetPage.drawText(text, {
              x: cx - tw / 2,
              y: cy - size * 0.35,
              size,
              font,
              color,
              opacity: a.opacity ?? 1,
              rotate: degrees(a.rotation || 0)
            });
          }
        }
      }

      const savedBytes = new Uint8Array(await output.save({ useObjectStreams: true }));
      source.bytes = savedBytes;
      source.pdf = await PDFDocument.load(savedBytes.slice());
      source.revision = (source.revision || 0) + 1;
      await invalidatePdfDocument(source.id);

      // CRITICAL FIX: Clear baked annotations on saved pages so re-saving never duplicates them!
      pages.forEach(p => {
        const remainingHidden = getAnnotations(p.id).filter(a => a.visible === false);
        pageAnnotations.set(p.id, remainingHidden);
        pageUndo.delete(p.id);
        pageRedo.delete(p.id);
      });
    }

    selectedAnnotation = null;
    completeDownloadProgress('Edits saved to workspace');
    renderOrganizeGrid();
    renderThumbRail();
    mountEditorSheets(true);
    renderLayersPanel();
    scheduleWorkspaceSave();
    showToast('Edits saved into the document. Click Download to export.');
  } catch (error) {
    animatePanelHide(downloadProgress);
    console.error(error);
    showToast(`Could not save edits: ${error instanceof Error ? error.message : 'Unknown error'}`, 5000);
  } finally {
    if (ocrWorker) await ocrWorker.terminate();
  }
}

// ==================== Presentation Overlay ====================
async function renderPresentationSlide() {
  const page = state.pages[presentationIndex];
  if (!page) return;
  const source = getSource(page.sourceId);
  if (!source) return;
  document.querySelector('#presentationLabel').textContent = `Page ${presentationIndex + 1} / ${state.pages.length}`;
  document.querySelector('#presentationNotes').textContent = pageNotes.get(page.id) || '';
  const canvas = document.querySelector('#presentationCanvas');
  const pdf = await getCachedPdfDocument(source);
  const pdfPage = await pdf.getPage(page.sourceIndex + 1);
  const rotation = ((pdfPage.rotate || 0) + (page.rotation || 0)) % 360;
  const vp = pdfPage.getViewport({ scale: 1.8, rotation });
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
}

function openPresentation() {
  if (!state.pages.length) return;
  presentationIndex = Math.max(0, state.pages.findIndex(p => p.id === activePageId));
  document.querySelector('#presentationOverlay').hidden = false;
  renderPresentationSlide();
}

function closePresentation() {
  document.querySelector('#presentationOverlay').hidden = true;
}

// ==================== Sign Dialog (Fixed!) ====================
const signatureCanvas = document.querySelector('#signatureCanvas');
const signatureCtx = signatureCanvas.getContext('2d');
let signMode = 'draw';
let signDrawing = false;
let signPoints = [];
let hasDrawnSignature = false;

signatureCtx.lineWidth = 3;
signatureCtx.lineCap = 'round';
signatureCtx.lineJoin = 'round';
signatureCtx.strokeStyle = '#2f2926';

function signPoint(event) {
  const rect = signatureCanvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * signatureCanvas.width / rect.width,
    y: (event.clientY - rect.top) * signatureCanvas.height / rect.height
  };
}

signatureCanvas.addEventListener('pointerdown', event => {
  signDrawing = true;
  signPoints = [signPoint(event)];
  signatureCanvas.setPointerCapture(event.pointerId);
});
signatureCanvas.addEventListener('pointermove', event => {
  if (!signDrawing) return;
  const pt = signPoint(event);
  signPoints.push(pt);
  hasDrawnSignature = true;
  if (signPoints.length >= 3) {
    const a = signPoints[signPoints.length - 3];
    const b = signPoints[signPoints.length - 2];
    const c = signPoints[signPoints.length - 1];
    signatureCtx.beginPath();
    signatureCtx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
    signatureCtx.quadraticCurveTo(b.x, b.y, (b.x + c.x) / 2, (b.y + c.y) / 2);
    signatureCtx.stroke();
  }
});
const stopSignDraw = () => { signDrawing = false; signPoints = []; };
signatureCanvas.addEventListener('pointerup', stopSignDraw);
signatureCanvas.addEventListener('pointercancel', stopSignDraw);
signatureCanvas.addEventListener('pointerleave', stopSignDraw);

function setSignTab(tab) {
  signMode = tab;
  document.querySelector('#drawSignatureTab').classList.toggle('active', tab === 'draw');
  document.querySelector('#uploadSignatureTab').classList.toggle('active', tab === 'upload');
  document.querySelector('#reuseSignatureTab').classList.toggle('active', tab === 'reuse');
  document.querySelector('#signDrawWrap').hidden = tab !== 'draw';
  document.querySelector('#signPreviewWrap').hidden = tab === 'draw';
  document.querySelector('#clearSignature').hidden = tab !== 'draw';
}

function openSignDialog() {
  const reuseTab = document.querySelector('#reuseSignatureTab');
  if (state.signatureDataUrl) {
    reuseTab.hidden = false;
    document.querySelector('#signaturePreviewImg').src = state.signatureDataUrl;
    setSignTab('reuse');
  } else {
    reuseTab.hidden = true;
    setSignTab('draw');
  }
  openDialog(document.querySelector('#signDialog'));
}

// ==================== Stamp Dialog ====================
function openStampEditor(stamp, pageId = activePageId) {
  editingStamp = stamp;
  editingStampPageId = pageId;
  document.querySelector('#stampDialogTitle').textContent = 'Edit stamp';
  document.querySelector('#applyStamp').textContent = 'Update stamp';
  document.querySelector('#stampKind').value = stamp.stampKind || 'watermark';
  document.querySelector('#stampText').value = stamp.text || '';
  document.querySelector('#stampTextRow').hidden = !['watermark', 'header', 'footer'].includes(stamp.stampKind || 'watermark');
  document.querySelector('#stampPlacement').value = stamp.placement || 'center';
  document.querySelector('#stampFont').value = stamp.font || 'Helvetica';
  document.querySelector('#stampColor').value = stamp.color || '#2f2926';
  document.querySelector('#stampSize').value = String(stamp.size || 24);
  document.querySelector('#stampOpacity').value = String(Math.round((stamp.opacity ?? 0.25) * 100));
  document.querySelector('#stampRotation').value = String(stamp.rotation || 0);
  document.querySelector('#stampScope').value = 'current';
  openDialog(document.querySelector('#stampDialog'));
}

function computeStampPosition(placement, width, height) {
  const yMap = { center: 0.5, top: 0.1, bottom: 0.9, 'top-left': 0.1, 'top-right': 0.1, 'bottom-left': 0.9, 'bottom-right': 0.9 };
  const xMap = { center: 0.5, top: 0.5, bottom: 0.5, 'top-left': 0.12, 'top-right': 0.88, 'bottom-left': 0.12, 'bottom-right': 0.88 };
  return { x: width * (xMap[placement] ?? 0.5), y: height * (yMap[placement] ?? 0.5) };
}

// ==================== Forms Dialog (Safe & Complete!) ====================
let activeFormSourceId = null;

async function openFormsDialog() {
  const source = selectedSource();
  if (!source) return showToast('Select a page first');
  activeFormSourceId = source.id;
  try {
    const pdf = await PDFDocument.load(toArrayBuffer(source.bytes));
    const descriptors = describeFormFields(pdf);
    renderFormFieldElements(document.querySelector('#formFields'), descriptors);
    document.querySelector('#saveForm').disabled = !descriptors.length;
    document.querySelector('#saveFormWorkspace').disabled = !descriptors.length;
    openDialog(document.querySelector('#formDialog'));
  } catch (error) {
    console.error(error);
    showToast('Could not read form fields from this PDF.');
  }
}

// ==================== Wire Event Listeners ====================
function goHome(event) {
  if (event) event.preventDefault();
  finishInlineText();
  if (state.documents.length && state.pages.length) {
    saveCurrentWork().catch(() => {});
  }
  if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
    window.history.pushState(null, '', '/');
  }
  exitToHeroView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.querySelector('#brandHome').addEventListener('click', goHome);
document.querySelector('#homeNavBtn')?.addEventListener('click', goHome);
document.querySelector('#railHomeBtn')?.addEventListener('click', goHome);
document.querySelector('#saveWorkBtn')?.addEventListener('click', () => {
  saveCurrentWork('saved', true).catch(() => {
    showToast('Could not save work to browser storage.');
  });
});
window.addEventListener('popstate', () => {
  if (window.location.pathname === '/') {
    exitToHeroView();
  }
});
modeOrganizeBtn.addEventListener('click', () => setMode('organize'));
modeEditBtn.addEventListener('click', () => setMode('edit'));

document.querySelector('#chooseFiles').addEventListener('click', () => fileInput.click());
topbarAddFiles.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  queueFiles(fileInput.files);
  fileInput.value = '';
});
startImportButton.addEventListener('click', () => startImport?.());
cancelImportBtn.addEventListener('click', () => cancelImport?.());
importFilesElement.addEventListener('click', event => {
  const btn = event.target.closest('[data-move-import]');
  if (!btn || importProgress.getAttribute('aria-busy') === 'true') return;
  moveImportFile(Number(btn.closest('[data-import-file]').dataset.importFile), Number(btn.dataset.moveImport));
});

// Drag & Drop filtered strictly to FILES so reordering page cards never triggers upload!
document.body.addEventListener('dragover', event => {
  if (!hasFilePayload(event)) return;
  event.preventDefault();
  hero.classList.add('dragover');
  if (!studioBody.classList.contains('hidden')) studioBody.classList.add('drag-file-active');
});
document.body.addEventListener('dragleave', event => {
  if (event.relatedTarget !== null) return;
  hero.classList.remove('dragover');
  studioBody.classList.remove('drag-file-active');
});
document.body.addEventListener('drop', event => {
  if (!hasFilePayload(event)) return;
  event.preventDefault();
  hero.classList.remove('dragover');
  studioBody.classList.remove('drag-file-active');
  queueFiles(event.dataTransfer.files);
});

// Sidebars & tabs
const toggleLeft = () => {
  prefs.leftOpen = !prefs.leftOpen;
  syncLayoutClasses();
};
document.querySelector('#toggleLeftOrg').addEventListener('click', toggleLeft);
document.querySelector('#toggleLeftEdit').addEventListener('click', toggleLeft);
document.querySelector('#toggleRightPanel').addEventListener('click', () => {
  prefs.rightOpen = !prefs.rightOpen;
  syncLayoutClasses();
});
document.querySelector('#closeRightRail').addEventListener('click', () => {
  prefs.rightOpen = false;
  syncLayoutClasses();
});
drawerBackdrop.addEventListener('click', () => {
  if (window.innerWidth <= 820 || isShortLandscape()) prefs.leftOpen = false;
  if (window.innerWidth <= 1120 || isShortLandscape()) prefs.rightOpen = false;
  syncLayoutClasses();
});
document.querySelector('#closeLeftRailBtn')?.addEventListener('click', () => {
  prefs.leftOpen = false;
  syncLayoutClasses();
});
document.querySelectorAll('[data-rail-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.railTab;
    if (prefs.leftOpen && prefs.leftTab === tab) {
      prefs.leftOpen = false;
      syncLayoutClasses();
    } else {
      setLeftTab(tab);
    }
  });
});
document.querySelector('#railPipelineBtn')?.addEventListener('click', () => setMode('pipeline'));
modePipelineBtn?.addEventListener('click', () => setMode('pipeline'));
document.querySelector('#orgReverseBtn')?.addEventListener('click', () => workbench?.launchTool('reverse-pages'));
document.querySelector('#orgAllToolsBtn')?.addEventListener('click', () => setLeftTab('tools'));
document.querySelectorAll('[data-mobile-nav]').forEach(btn => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.mobileNav;
    if (key === 'files' || key === 'tools') {
      if (prefs.leftOpen && prefs.leftTab === key) {
        prefs.leftOpen = false;
        syncLayoutClasses();
      } else {
        setLeftTab(key);
      }
    } else if (key === 'pages') {
      prefs.leftOpen = false;
      setMode('organize');
    } else if (key === 'edit') {
      prefs.leftOpen = false;
      setMode('edit');
    } else if (key === 'pipeline') {
      prefs.leftOpen = false;
      setMode('pipeline');
    }
  });
});

// Organize actions
document.querySelector('#selectAllPages').addEventListener('click', () => {
  const all = state.pages.length > 0 && state.pages.every(p => state.selected.has(p.id));
  state.selected = all ? new Set() : new Set(state.pages.map(p => p.id));
  updateSelectionUI();
});
document.querySelector('#editPageButton').addEventListener('click', () => {
  const target = selectedPages()[0]?.id || activePageId || state.pages[0]?.id;
  setMode('edit', target);
});

document.querySelector('#undoOrganize')?.addEventListener('click', undoOrganizeChange);
document.querySelector('#redoOrganize')?.addEventListener('click', redoOrganizeChange);

// FIXED: Clear all crash (`persistedDocumentSources`, not `persistedSourceIds`) + undoable
document.querySelector('#clearFiles').addEventListener('click', async () => {
  if (!state.documents.length && !state.pages.length) return;
  try {
    await saveCurrentWork(null, false);
  } catch {
    // Best-effort draft save before clearing desk
  }
  pushOrganizeUndo('Clear workspace');
  finishInlineText();
  disconnectObservers();
  activeWorkId = null;
  state.documents = [];
  state.pages = [];
  state.selected.clear();
  activePageId = null;
  preferredDocumentId = null;
  selectedAnnotation = null;
  pageAnnotations.clear();
  pageNotes.clear();
  pageMetrics.clear();
  pageUndo.clear();
  pageRedo.clear();
  searchState.query = '';
  searchState.matches = [];
  searchState.activeIndex = -1;
  document.querySelector('#searchInput').value = '';
  document.querySelector('#searchCount').textContent = '0 matches';
  document.querySelector('#searchResults').innerHTML = '<p class="panel-empty">Type a word or phrase to jump to matches across all pages.</p>';
  persistedDocumentSources.clear();
  clearPersistedWorkspace();
  await clearPdfCache();
  exitToHeroView();
  showToast('Draft kept in Works · Workspace cleared', 5500, { label: 'Undo', onClick: undoOrganizeChange });
});

async function runOrganizeAction(action) {
  const chosen = selectedPages();
  if (!chosen.length && action !== 'blank') return showToast('Select one or more pages first');

  if (action === 'rotate-left' || action === 'rotate-right') {
    pushOrganizeUndo(action === 'rotate-right' ? 'Rotate right' : 'Rotate left');
    chosen.forEach(p => { p.rotation = (p.rotation + (action === 'rotate-right' ? 90 : 270)) % 360; });
    renderOrganizeGrid();
    renderThumbRail();
    scheduleWorkspaceSave();
  } else if (action === 'delete') {
    deletePageIds(new Set(chosen.map(p => p.id)));
  } else if (action === 'duplicate') {
    pushOrganizeUndo(chosen.length === 1 ? 'Duplicate page' : `Duplicate ${chosen.length} pages`);
    const copies = chosen.map(p => ({ ...p, id: crypto.randomUUID() }));
    const insertAt = state.pages.findIndex(p => p.id === chosen[chosen.length - 1].id) + 1;
    state.pages.splice(insertAt, 0, ...copies);
    renderOrganizeGrid();
    renderThumbRail();
    scheduleWorkspaceSave();
    showToast(copies.length === 1 ? 'Page duplicated' : `${copies.length} pages duplicated`);
  } else if (action === 'blank') {
    pushOrganizeUndo('Insert blank page');
    const blankDoc = await PDFDocument.create();
    blankDoc.addPage([595.28, 841.89]);
    const bytes = new Uint8Array(await blankDoc.save());
    const sourceId = ++state.fileCounter;
    state.documents.push({ id: sourceId, name: 'blank.pdf', bytes, pdf: blankDoc, revision: 0 });
    const id = crypto.randomUUID();
    const afterIdx = chosen.length ? state.pages.findIndex(p => p.id === chosen[chosen.length - 1].id) + 1 : state.pages.length;
    state.pages.splice(afterIdx, 0, { id, sourceId, sourceIndex: 0, rotation: 0 });
    renderOrganizeGrid();
    renderThumbRail();
    scheduleWorkspaceSave();
    workbench?.refreshFiles();
    showToast('Blank page inserted');
  } else if (action === 'merge') {
    const out = await newPdfFromPages(chosen);
    await downloadPdf(out, 'pdf-studio-merged.pdf');
  } else if (action === 'extract') {
    const out = await newPdfFromPages(chosen);
    await downloadPdf(out, 'pdf-studio-extracted.pdf');
  } else if (action === 'split') {
    for (let i = 0; i < chosen.length; i++) {
      const out = await newPdfFromPages([chosen[i]]);
      await downloadPdf(out, `page-${i + 1}.pdf`, false);
    }
    showToast(`${chosen.length} pages downloaded separately`);
  } else if (action === 'crop') {
    openDialog(document.querySelector('#cropDialog'));
  }
}

document.querySelectorAll('[data-action]').forEach(btn => {
  btn.addEventListener('click', () => runOrganizeAction(btn.dataset.action));
});

// Download all/selected
downloadPdfBtn.addEventListener('click', async () => {
  const list = selectedPages().length && prefs.mode === 'organize' ? selectedPages() : state.pages;
  if (!list.length) return showToast('Add a PDF or image first');
  if (prefs.mode === 'edit' && state.pages.some(p => getAnnotations(p.id).some(a => a.visible !== false))) {
    await bakeAnnotationsIntoPdf(false);
  }
  showDownloadProgress('pdf-studio-download.pdf');
  const out = await newPdfFromPages(list, null, (cur, total) => updateDownloadProgress('pdf-studio-download.pdf', cur, total));
  await downloadPdf(out, 'pdf-studio-download.pdf', prefs.autoOcrOnExport);
});

// PDF to Text (honors selected/ordered pages!)
document.querySelector('#pdfToText').addEventListener('click', async () => {
  const list = selectedPages().length ? selectedPages() : state.pages;
  if (!list.length) return showToast('Add a PDF first');
  const parts = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const source = getSource(p.sourceId);
    const pdf = await getCachedPdfDocument(source);
    const pdfPage = await pdf.getPage(p.sourceIndex + 1);
    const content = await pdfPage.getTextContent();
    parts.push(`--- Page ${i + 1} (${source.name}) ---\n${content.items.map(it => it.str).join(' ')}`);
  }
  triggerDownload(new Blob([parts.join('\n\n')], { type: 'text/plain;charset=utf-8' }), 'pdf-studio-text.txt');
  showToast('Text exported');
});

// PDF to Images (honors selected/ordered/rotated pages!)
document.querySelector('#pdfToImages').addEventListener('click', async () => {
  const list = selectedPages().length ? selectedPages() : state.pages;
  if (!list.length) return showToast('Add a PDF first');
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const source = getSource(p.sourceId);
    const pdf = await getCachedPdfDocument(source);
    const pdfPage = await pdf.getPage(p.sourceIndex + 1);
    const rot = ((pdfPage.rotate || 0) + (p.rotation || 0)) % 360;
    const vp = pdfPage.getViewport({ scale: 2, rotation: rot });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    triggerDownload(blob, `pdf-studio-page-${i + 1}.png`);
  }
  showToast(`${list.length} ${list.length === 1 ? 'page' : 'pages'} exported as PNG`);
});

// Crop dialog
document.querySelector('#cancelCrop').addEventListener('click', () => document.querySelector('#cropDialog').close());
const readCrop = () => {
  const crop = {
    top: Number(document.querySelector('#cropTop').value),
    right: Number(document.querySelector('#cropRight').value),
    bottom: Number(document.querySelector('#cropBottom').value),
    left: Number(document.querySelector('#cropLeft').value)
  };
  if (Object.values(crop).some(v => !Number.isFinite(v) || v < 0 || v > 45)) {
    showToast('Crop values must be between 0% and 45%.');
    return null;
  }
  return crop;
};
document.querySelector('#applyCropWorkspace').addEventListener('click', () => {
  const crop = readCrop();
  if (!crop) return;
  pushOrganizeUndo('Crop pages');
  selectedPages().forEach(p => { p.crop = crop; });
  document.querySelector('#cropDialog').close();
  renderOrganizeGrid();
  scheduleWorkspaceSave();
  showToast('Crop margins applied for export');
});
document.querySelector('#applyCrop').addEventListener('click', async () => {
  const crop = readCrop();
  if (!crop) return;
  const out = await newPdfFromPages(selectedPages(), crop);
  document.querySelector('#cropDialog').close();
  await downloadPdf(out, 'pdf-studio-cropped.pdf', false);
});

// Compress dialog
const openCompress = () => {
  const source = selectedSource();
  if (!source) return showToast('Select a page first');
  const size = source.bytes.byteLength;
  document.querySelector('#compressOriginalSize').textContent = formatFileSize(size);
  document.querySelector('#compressRecommendedSize').textContent = formatFileSize(Math.round(size * 0.65));
  document.querySelector('#compressionResult').hidden = true;
  openDialog(document.querySelector('#compressDialog'));
};
document.querySelector('#compressPdf').addEventListener('click', openCompress);
document.querySelector('#inspectorCompress').addEventListener('click', openCompress);
document.querySelector('#cancelCompress').addEventListener('click', () => document.querySelector('#compressDialog').close());
document.querySelector('#compressRasterize').addEventListener('change', event => {
  document.querySelector('#compressQualityRow').hidden = !event.target.checked;
});
document.querySelector('#applyCompress').addEventListener('click', async () => {
  const source = selectedSource();
  if (!source) return;
  const rasterize = document.querySelector('#compressRasterize').checked;
  const quality = Number(document.querySelector('#compressQuality').value) / 100;
  let output;
  if (rasterize) {
    output = await PDFDocument.create();
    const pdf = await getCachedPdfDocument(source);
    for (let i = 1; i <= pdf.numPages; i++) {
      const pdfPage = await pdf.getPage(i);
      const vp = pdfPage.getViewport({ scale: 1.4 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
      const jpgBytes = await fetch(canvas.toDataURL('image/jpeg', quality)).then(r => r.arrayBuffer());
      const img = await output.embedJpg(jpgBytes);
      const nat = pdfPage.getViewport({ scale: 1 });
      const page = output.addPage([nat.width, nat.height]);
      page.drawImage(img, { x: 0, y: 0, width: nat.width, height: nat.height });
    }
  } else {
    output = await PDFDocument.load(toArrayBuffer(source.bytes));
  }
  const bytes = await downloadPdf(output, source.name.replace(/\.pdf$/i, '') + '-compressed.pdf', false);
  const savedPct = Math.max(0, Math.round((1 - bytes.byteLength / source.bytes.byteLength) * 100));
  document.querySelector('#compressResultSize').textContent = formatFileSize(bytes.byteLength);
  document.querySelector('#compressSaving').textContent = savedPct
    ? `${savedPct}% smaller than original`
    : 'Already structurally compact';
  document.querySelector('#compressionResult').hidden = false;
});

// Metadata dialogs
const openDetails = () => {
  const source = selectedSource();
  if (!source) return showToast('Select a page first');
  document.querySelector('#detailTitle').value = source.pdf.getTitle() || '';
  document.querySelector('#detailAuthor').value = source.pdf.getAuthor() || '';
  document.querySelector('#detailSubject').value = source.pdf.getSubject() || '';
  document.querySelector('#detailKeywords').value = source.pdf.getKeywords() || '';
  openDialog(document.querySelector('#detailsDialog'));
};
document.querySelector('#editDetails').addEventListener('click', openDetails);
document.querySelector('#inspectorDetails').addEventListener('click', openDetails);
document.querySelector('#cancelDetails').addEventListener('click', () => document.querySelector('#detailsDialog').close());
document.querySelector('#applyDetails').addEventListener('click', async () => {
  const source = selectedSource();
  if (!source) return;
  const out = await PDFDocument.load(toArrayBuffer(source.bytes));
  out.setTitle(document.querySelector('#detailTitle').value);
  out.setAuthor(document.querySelector('#detailAuthor').value);
  out.setSubject(document.querySelector('#detailSubject').value);
  out.setKeywords(document.querySelector('#detailKeywords').value.split(',').map(v => v.trim()).filter(Boolean));
  await downloadPdf(out, source.name.replace(/\.pdf$/i, '') + '-details.pdf', false);
  document.querySelector('#detailsDialog').close();
});
document.querySelector('#removeDetails').addEventListener('click', async () => {
  const source = selectedSource();
  if (!source) return showToast('Select a page first');
  const out = await PDFDocument.load(toArrayBuffer(source.bytes));
  out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setKeywords([]); out.setProducer(''); out.setCreator('');
  await downloadPdf(out, source.name.replace(/\.pdf$/i, '') + '-clean.pdf', false);
});

// Compare opens the unified Visual PDF compare (side by side, diff overlay, and text diff)
const openCompare = () => workbench?.launchTool('visual-compare');
document.querySelector('#comparePdf').addEventListener('click', openCompare);
document.querySelector('#inspectorCompare').addEventListener('click', openCompare);

// Forms dialog
document.querySelector('#fillForm').addEventListener('click', openFormsDialog);
document.querySelector('#inspectorForms').addEventListener('click', openFormsDialog);
document.querySelector('#closeForm').addEventListener('click', () => document.querySelector('#formDialog').close());
const saveFormValues = async (downloadFile) => {
  const source = getSource(activeFormSourceId);
  if (!source) return;
  const output = await PDFDocument.load(toArrayBuffer(source.bytes));
  applyFormFieldValues(output, document.querySelector('#formFields'));
  if (downloadFile) {
    await downloadPdf(output, source.name.replace(/\.pdf$/i, '') + '-filled.pdf', false);
  } else {
    const savedBytes = new Uint8Array(await output.save({ useObjectStreams: true }));
    source.bytes = savedBytes;
    source.pdf = await PDFDocument.load(savedBytes.slice());
    source.revision = (source.revision || 0) + 1;
    await invalidatePdfDocument(source.id);
    renderOrganizeGrid();
    renderThumbRail();
    if (prefs.mode === 'edit') mountEditorSheets(true);
    scheduleWorkspaceSave();
    showToast('Form values saved into workspace');
  }
  document.querySelector('#formDialog').close();
};
document.querySelector('#saveForm').addEventListener('click', () => saveFormValues(true));
document.querySelector('#saveFormWorkspace').addEventListener('click', () => saveFormValues(false));

// Sign dialog
document.querySelector('#drawSignatureTab').addEventListener('click', () => setSignTab('draw'));
document.querySelector('#reuseSignatureTab').addEventListener('click', () => setSignTab('reuse'));
document.querySelector('#uploadSignatureTab').addEventListener('click', () => document.querySelector('#signatureImage').click());
document.querySelector('#clearSignature').addEventListener('click', () => {
  signatureCtx.clearRect(0, 0, signatureCanvas.width, signatureCanvas.height);
  hasDrawnSignature = false;
});
document.querySelector('#cancelSignature').addEventListener('click', () => document.querySelector('#signDialog').close());
document.querySelector('#signatureImage').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  state.signatureDataUrl = await imageFileToDataUrl(file);
  document.querySelector('#signaturePreviewImg').src = state.signatureDataUrl;
  document.querySelector('#reuseSignatureTab').hidden = false;
  setSignTab('upload');
});
document.querySelector('#useSignature').addEventListener('click', () => {
  if (signMode === 'draw') {
    if (!hasDrawnSignature) return showToast('Draw a signature first');
    state.signatureDataUrl = signatureCanvas.toDataURL('image/png');
  }
  if (!state.signatureDataUrl) return showToast('Draw or upload a signature first');
  document.querySelector('#signDialog').close();
  setActiveTool('sign');
  showToast('Click anywhere on the page to place your signature');
});

// Stamp dialog
document.querySelector('#openStampMenu').addEventListener('click', () => {
  editingStamp = null;
  editingStampPageId = activePageId;
  document.querySelector('#stampDialogTitle').textContent = 'Add stamp';
  document.querySelector('#applyStamp').textContent = 'Add stamp';
  openDialog(document.querySelector('#stampDialog'));
});
document.querySelector('#cancelStamp').addEventListener('click', () => {
  editingStamp = null;
  document.querySelector('#stampDialog').close();
});
document.querySelector('#stampKind').addEventListener('change', event => {
  const kind = event.target.value;
  document.querySelector('#stampTextRow').hidden = !['watermark', 'header', 'footer'].includes(kind);
  if (kind === 'pageNumber') {
    document.querySelector('#stampPlacement').value = 'bottom';
    document.querySelector('#stampSize').value = '12';
    document.querySelector('#stampRotation').value = '0';
    document.querySelector('#stampOpacity').value = '100';
  } else if (kind === 'date') {
    document.querySelector('#stampPlacement').value = 'top-right';
    document.querySelector('#stampSize').value = '12';
    document.querySelector('#stampRotation').value = '0';
    document.querySelector('#stampOpacity').value = '100';
  }
});
document.querySelector('#applyStamp').addEventListener('click', () => {
  const kind = document.querySelector('#stampKind').value;
  const placement = document.querySelector('#stampPlacement').value;
  const scope = document.querySelector('#stampScope').value;
  const text = kind === 'pageNumber' ? 'Page {{page}}' : kind === 'date' ? '{{date}}' : document.querySelector('#stampText').value.trim();
  if (!text) return showToast('Enter stamp text');
  const font = document.querySelector('#stampFont').value;
  const color = document.querySelector('#stampColor').value;
  const size = Number(document.querySelector('#stampSize').value) || 24;
  const opacity = Math.min(1, Math.max(0.1, (Number(document.querySelector('#stampOpacity').value) || 25) / 100));
  const rotation = Number(document.querySelector('#stampRotation').value) || 0;

  if (editingStamp && editingStampPageId) {
    pushHistory(editingStampPageId);
    Object.assign(editingStamp, { stampKind: kind, text, placement, font, color, size, opacity, rotation });
    redrawOverlay(editingStampPageId);
    editingStamp = null;
    document.querySelector('#stampDialog').close();
    renderLayersPanel();
    scheduleWorkspaceSave();
    showToast('Stamp updated');
    return;
  }

  const targets = scope === 'all' ? state.pages : [getActivePage()].filter(Boolean);
  targets.forEach(pageRef => {
    const posIdx = state.pages.indexOf(pageRef) + 1;
    const metrics = pageMetrics.get(pageRef.id);
    const pw = metrics ? metrics.viewport.width / metrics.viewport.scale : 595;
    const ph = metrics ? metrics.viewport.height / metrics.viewport.scale : 842;
    const pos = computeStampPosition(placement, pw, ph);
    pushHistory(pageRef.id);
    const stamp = {
      type: 'stamp',
      id: crypto.randomUUID(),
      visible: true,
      stampKind: kind,
      text,
      placement,
      x: pos.x,
      y: pos.y,
      font,
      size,
      opacity,
      rotation,
      color,
      pageNumber: posIdx
    };
    getAnnotations(pageRef.id).push(stamp);
    if (pageRef.id === activePageId) selectedAnnotation = stamp;
    redrawOverlay(pageRef.id);
  });
  document.querySelector('#stampDialog').close();
  renderLayersPanel();
  scheduleWorkspaceSave();
  showToast(scope === 'all' ? 'Stamp added to all pages' : 'Stamp added');
});

// Editor toolbar buttons
document.querySelector('#selectTool').addEventListener('click', () => setActiveTool(null));
document.querySelectorAll('[data-edit-tool]').forEach(btn => {
  btn.addEventListener('click', () => {
    const tool = btn.dataset.editTool;
    if (tool === 'image') {
      document.querySelector('#editorImage').click();
      return;
    }
    if (tool === 'sign') {
      openSignDialog();
      return;
    }
    setActiveTool(tool);
  });
});

document.querySelector('#editorImage').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || !activePageId) return;
  try {
    const dataUrl = await imageFileToDataUrl(file);
    const img = new Image();
    img.onload = () => {
      const metrics = pageMetrics.get(activePageId);
      const pw = metrics ? metrics.viewport.width / metrics.viewport.scale : 595;
      const ph = metrics ? metrics.viewport.height / metrics.viewport.scale : 842;
      const maxDim = Math.min(pw * 0.45, ph * 0.45, 300);
      const ratio = Math.min(1, maxDim / Math.max(1, img.naturalWidth, img.naturalHeight));
      placeImageAnnotation(activePageId, dataUrl, pw / 2, ph / 2, Math.round(img.naturalWidth * ratio), Math.round(img.naturalHeight * ratio));
    };
    img.src = dataUrl;
  } catch (error) {
    console.error(error);
    showToast('Could not read the selected image.');
  }
});

// Save Edit options
document.querySelector('#saveEdit').addEventListener('click', () => {
  const hasAny = state.pages.some(p => getAnnotations(p.id).some(a => a.visible !== false));
  if (!hasAny) return showToast('Make an edit first');
  document.querySelector('#saveOcrCheck').checked = prefs.autoOcrOnExport;
  openDialog(document.querySelector('#saveOptionsDialog'));
});
document.querySelector('#cancelSaveOptions').addEventListener('click', () => document.querySelector('#saveOptionsDialog').close());
document.querySelector('#saveCurrentPage').addEventListener('click', () => bakeAnnotationsIntoPdf(false));
document.querySelector('#saveAllPages').addEventListener('click', () => bakeAnnotationsIntoPdf(true));

// Undo / Redo / Scroll mode / Present
document.querySelector('#undoEdit').addEventListener('click', undoEditorChange);
document.querySelector('#redoEdit').addEventListener('click', redoEditorChange);
document.querySelector('#toggleScrollMode').addEventListener('click', () => {
  prefs.scrollMode = prefs.scrollMode === 'continuous' ? 'single' : 'continuous';
  syncPrefsUI();
  mountEditorSheets(false);
  scheduleWorkspaceSave();
});
document.querySelector('#presentEditorPage').addEventListener('click', openPresentation);
document.querySelector('#closePresentation').addEventListener('click', closePresentation);
document.querySelector('#presentationPrevious').addEventListener('click', () => {
  if (presentationIndex > 0) { presentationIndex--; renderPresentationSlide(); }
});
document.querySelector('#presentationNext').addEventListener('click', () => {
  if (presentationIndex < state.pages.length - 1) { presentationIndex++; renderPresentationSlide(); }
});

// Page nav & Zoom controls (ALL wired!)
const navigateRelative = offset => {
  const idx = state.pages.findIndex(p => p.id === activePageId);
  const next = state.pages[idx + offset];
  if (!next) return;
  activePageId = next.id;
  if (prefs.scrollMode === 'single') mountEditorSheets(false);
  else scrollToSheet(next.id, true);
  highlightActiveSheet();
  renderLayersPanel();
  syncInspectorFromState();
};
document.querySelector('#previousEditorPage').addEventListener('click', () => navigateRelative(-1));
document.querySelector('#nextEditorPage').addEventListener('click', () => navigateRelative(1));
document.querySelector('#editorZoomOut').addEventListener('click', () => setZoom(prefs.zoom - 0.15));
document.querySelector('#editorZoomIn').addEventListener('click', () => setZoom(prefs.zoom + 0.15));
document.querySelector('#editorZoom').addEventListener('input', event => {
  setZoom(Number(event.target.value));
});
document.querySelector('#editorFitWidth').addEventListener('click', async () => setZoom(await computeFitZoom('width'), 'width'));
document.querySelector('#editorFitPage').addEventListener('click', async () => setZoom(await computeFitZoom('page'), 'page'));

// Inspector style controls & presets (ALL wired!)
const applyStyleToActive = mutator => {
  if (!textEditor.hidden && editingTextPageId) {
    ensureInlineHistory(editingTextPageId);
    mutator(null, textEditor);
    fitTextareaToContent(textEditor, Number(textEditor.dataset.minHeight) || 20);
    updateCanvasContextBar();
    return;
  }
  if (selectedAnnotation && activePageId) {
    pushHistory(activePageId);
    mutator(selectedAnnotation, null);
    redrawOverlay(activePageId);
    scheduleWorkspaceSave();
  }
};

document.querySelector('#textFont').addEventListener('change', e => applyStyleToActive((ann, ed) => {
  if (ed) { ed.dataset.font = e.target.value; ed.style.fontFamily = canvasFontName(e.target.value); }
  else if (ann) ann.font = e.target.value;
}));
document.querySelector('#textSize').addEventListener('change', e => {
  const size = Math.max(6, Math.min(96, Number(e.target.value) || 18));
  const scale = pageMetrics.get(editingTextPageId || activePageId)?.viewport?.scale || 1;
  applyStyleToActive((ann, ed) => {
    if (ed) {
      ed.dataset.size = String(size);
      ed.dataset.lineHeight = String(size * 1.25);
      ed.style.fontSize = `${size * scale}px`;
      ed.style.lineHeight = `${size * 1.25 * scale}px`;
    } else if (ann) {
      ann.size = size;
      if (ann.type === 'text') ann.lineHeight = size * 1.25;
    }
  });
});
document.querySelector('#textSpacing').addEventListener('change', e => {
  const sp = Math.max(0, Number(e.target.value) || 0);
  const scale = pageMetrics.get(editingTextPageId || activePageId)?.viewport?.scale || 1;
  applyStyleToActive((ann, ed) => {
    if (ed) { ed.dataset.spacing = String(sp); ed.style.letterSpacing = `${sp * scale}px`; }
    else if (ann) ann.spacing = sp;
  });
});
document.querySelector('#textAlign').addEventListener('change', e => applyStyleToActive((ann, ed) => {
  if (ed) { ed.dataset.align = e.target.value; ed.style.textAlign = e.target.value; }
  else if (ann) ann.align = e.target.value;
}));
document.querySelector('#editColor').addEventListener('input', e => applyStyleToActive((ann, ed) => {
  if (ed) { ed.dataset.color = e.target.value; ed.style.color = e.target.value; }
  else if (ann) ann.color = e.target.value;
}));
document.querySelectorAll('[data-swatch]').forEach(btn => {
  btn.addEventListener('click', () => {
    const color = btn.dataset.swatch;
    document.querySelector('#editColor').value = color;
    applyStyleToActive((ann, ed) => {
      if (ed) { ed.dataset.color = color; ed.style.color = color; }
      else if (ann) ann.color = color;
    });
  });
});
document.querySelector('#brushSize').addEventListener('input', e => {
  const bs = Number(e.target.value) || 3;
  if (selectedAnnotation && activePageId) {
    selectedAnnotation.brushSize = bs;
    redrawOverlay(activePageId);
  }
});
document.querySelector('#deleteSelectedObject').addEventListener('click', () => {
  if (!selectedAnnotation || !activePageId) return;
  const list = getAnnotations(activePageId);
  const idx = list.indexOf(selectedAnnotation);
  if (idx < 0) return;
  const removed = selectedAnnotation;
  pushHistory(activePageId);
  list.splice(idx, 1);
  if (removed.type === 'text' && removed.id) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].type === 'whiteout' && list[i].ownerTextId === removed.id) list.splice(i, 1);
    }
  }
  selectedAnnotation = null;
  redrawOverlay(activePageId);
  renderLayersPanel();
  scheduleWorkspaceSave();
});

// Floating context bar buttons
canvasContextBar.addEventListener('pointerdown', e => e.preventDefault());
canvasContextBar.querySelectorAll('[data-format]').forEach(btn => {
  btn.addEventListener('click', () => {
    const fmt = btn.dataset.format;
    if (fmt === 'delete') {
      document.querySelector('#deleteSelectedObject').click();
      return;
    }
    applyStyleToActive((ann, ed) => {
      if (ed) {
        if (fmt === 'bold') { const b = ed.dataset.bold !== 'true'; ed.dataset.bold = String(b); ed.style.fontWeight = b ? 'bold' : 'normal'; }
        else if (fmt === 'italic') { const i = ed.dataset.italic !== 'true'; ed.dataset.italic = String(i); ed.style.fontStyle = i ? 'italic' : 'normal'; }
        else { ed.dataset.align = fmt; ed.style.textAlign = fmt; }
      } else if (ann && ann.type === 'text') {
        if (fmt === 'bold') ann.bold = !ann.bold;
        else if (fmt === 'italic') ann.italic = !ann.italic;
        else ann.align = fmt;
      }
    });
  });
});

// Text Presets (WIRED!)
const TEXT_PRESETS = {
  heading: { font: 'Helvetica', size: 28, bold: true, italic: false, spacing: 0, text: 'Heading text' },
  body: { font: 'Helvetica', size: 13, bold: false, italic: false, spacing: 0, text: 'Body paragraph text' },
  label: { font: 'Courier', size: 11, bold: true, italic: false, spacing: 1, text: 'LABEL TEXT' }
};
document.querySelectorAll('[data-text-preset]').forEach(btn => {
  btn.addEventListener('click', () => {
    const preset = TEXT_PRESETS[btn.dataset.textPreset];
    if (!preset || !activePageId) return;
    if (!textEditor.hidden && editingTextPageId) {
      const s = pageMetrics.get(editingTextPageId)?.viewport?.scale || 1;
      applyStyleToActive((_, ed) => {
        ed.dataset.font = preset.font;
        ed.dataset.size = String(preset.size);
        ed.dataset.bold = String(preset.bold);
        ed.dataset.italic = String(preset.italic);
        ed.dataset.spacing = String(preset.spacing);
        ed.style.fontFamily = canvasFontName(preset.font);
        ed.style.fontSize = `${preset.size * s}px`;
        ed.style.fontWeight = preset.bold ? 'bold' : 'normal';
        ed.style.letterSpacing = `${preset.spacing * s}px`;
      });
      return;
    }
    if (selectedAnnotation?.type === 'text') {
      pushHistory(activePageId);
      Object.assign(selectedAnnotation, { font: preset.font, size: preset.size, bold: preset.bold, italic: preset.italic, spacing: preset.spacing, lineHeight: preset.size * 1.25 });
      redrawOverlay(activePageId);
      syncInspectorFromState();
      scheduleWorkspaceSave();
      return;
    }
    pushHistory(activePageId);
    const ann = {
      type: 'text',
      id: crypto.randomUUID(),
      visible: true,
      x: 56,
      y: 72,
      width: 240,
      height: preset.size * 1.6,
      rotation: 0,
      size: preset.size,
      lineHeight: preset.size * 1.25,
      font: preset.font,
      bold: preset.bold,
      italic: preset.italic,
      spacing: preset.spacing,
      align: 'left',
      color: document.querySelector('#editColor').value,
      text: preset.text
    };
    getAnnotations(activePageId).push(ann);
    selectedAnnotation = ann;
    redrawOverlay(activePageId);
    renderLayersPanel();
    scheduleWorkspaceSave();
    showToast('Preset added — double-click to edit');
  });
});

// Native PDF Layout Mode toggle (Fixed vs Reflowable)
const setLayoutMode = mode => {
  prefs.layoutMode = mode === 'reflow' ? 'reflow' : 'fixed';
  document.querySelector('#layoutModeFixed')?.classList.toggle('active', prefs.layoutMode === 'fixed');
  document.querySelector('#layoutModeFixed')?.setAttribute('aria-pressed', String(prefs.layoutMode === 'fixed'));
  document.querySelector('#layoutModeReflow')?.classList.toggle('active', prefs.layoutMode === 'reflow');
  document.querySelector('#layoutModeReflow')?.setAttribute('aria-pressed', String(prefs.layoutMode === 'reflow'));
  updateNativeEditStatus(
    prefs.layoutMode === 'reflow'
      ? 'Reflowable mode: expanding paragraphs can shift content across pages.'
      : 'Fixed layout mode: preserves page dimensions and flags overflow.',
    'info'
  );
  scheduleWorkspaceSave();
};
document.querySelector('#layoutModeFixed')?.addEventListener('click', () => setLayoutMode('fixed'));
document.querySelector('#layoutModeReflow')?.addEventListener('click', () => setLayoutMode('reflow'));

// Rulers, Guides, Export JSON, Notes, OCR Toggle & Manual OCR (ALL wired!)
document.querySelector('#toggleEditorRulers').addEventListener('click', () => {
  prefs.showRulers = !prefs.showRulers;
  syncPrefsUI();
  mountEditorSheets(false);
  scheduleWorkspaceSave();
});
document.querySelector('#toggleEditorGuides').addEventListener('click', () => {
  prefs.showGuides = !prefs.showGuides;
  syncPrefsUI();
  mountEditorSheets(false);
  scheduleWorkspaceSave();
});
document.querySelector('#exportEditJson').addEventListener('click', () => {
  const payload = {
    exportedAt: new Date().toISOString(),
    pages: state.pages.map((p, i) => ({
      order: i + 1,
      source: getSource(p.sourceId)?.name || '',
      rotation: p.rotation,
      crop: p.crop || null,
      notes: pageNotes.get(p.id) || '',
      annotations: getAnnotations(p.id)
    }))
  };
  triggerDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), 'pdf-studio-edits.json');
  showToast('Edit data exported as JSON');
});
document.querySelector('#pageNotes').addEventListener('input', event => {
  if (!activePageId) return;
  pageNotes.set(activePageId, event.target.value);
  scheduleWorkspaceSave();
});
document.querySelector('#autoOcrToggle').addEventListener('change', event => {
  prefs.autoOcrOnExport = event.target.checked;
  scheduleWorkspaceSave();
});
document.querySelector('#runPageOcrBtn').addEventListener('click', async () => {
  const page = getActivePage();
  if (!page) return;
  const sheet = getSheet(page.id);
  const canvas = sheet?.querySelector('[data-pdf-canvas]');
  if (!canvas) return showToast('Open a page in Edit mode first');
  let worker = null;
  showDownloadProgress('Running OCR on active page');
  try {
    worker = await createWorker('eng', 1);
    const { data } = await worker.recognize(canvas);
    const count = (data.words || []).filter(w => w.text?.trim()).length;
    const prev = pageNotes.get(page.id) || '';
    if (data.text?.trim() && !prev) {
      pageNotes.set(page.id, data.text.trim());
      syncInspectorFromState();
      scheduleWorkspaceSave();
    }
    completeDownloadProgress(`Recognized ${count} words`);
    showToast(`OCR recognized ${count} words on this page${!prev ? ' (copied to Presenter Notes)' : ''}.`, 4000);
  } catch (error) {
    animatePanelHide(downloadProgress);
    showToast('OCR failed — check network connection for Tesseract language data.', 4500);
    console.error(error);
  } finally {
    if (worker) await worker.terminate();
  }
});

// Search events
document.querySelector('#searchInput').addEventListener('input', event => {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => runSearch(event.target.value), 200);
});
document.querySelector('#searchInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    jumpToSearchMatch(searchState.activeIndex + (event.shiftKey ? -1 : 1));
  }
});
document.querySelector('#searchClearBtn').addEventListener('click', () => {
  document.querySelector('#searchInput').value = '';
  runSearch('');
});
document.querySelector('#searchPrevBtn').addEventListener('click', () => jumpToSearchMatch(searchState.activeIndex - 1));
document.querySelector('#searchNextBtn').addEventListener('click', () => jumpToSearchMatch(searchState.activeIndex + 1));

// Night mode toggle
const THEME_STORAGE_KEY = 'pdf-studio-theme';
const themeToggleBtn = document.querySelector('#themeToggleBtn');

function getActiveTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme, persist = false) {
  const isDark = theme === 'dark';
  if (isDark) document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isDark ? '#000000' : '#fffaf5');

  if (themeToggleBtn) {
    themeToggleBtn.setAttribute('aria-pressed', String(isDark));
    const label = isDark ? 'Switch to day mode' : 'Switch to night mode';
    themeToggleBtn.setAttribute('title', label);
    themeToggleBtn.setAttribute('aria-label', label);
    const labelEl = themeToggleBtn.querySelector('.theme-label');
    if (labelEl) labelEl.textContent = isDark ? 'Day' : 'Night';
  }

  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
}

applyTheme(getActiveTheme(), false);
themeToggleBtn?.addEventListener('click', () => {
  const nextTheme = getActiveTheme() === 'dark' ? 'light' : 'dark';
  animateThemeTransition({
    originEl: themeToggleBtn,
    nextTheme,
    applyThemeFn: () => applyTheme(nextTheme, true)
  });
});

// Shortcuts dialog
document.querySelector('#shortcutsBtn').addEventListener('click', () => openDialog(document.querySelector('#shortcutsDialog')));
document.querySelector('#closeShortcuts').addEventListener('click', () => document.querySelector('#shortcutsDialog').close());

// Panning with Space+drag or Hand tool + Ctrl/pinch zoom
document.addEventListener('keydown', event => {
  if (event.code === 'Space' && prefs.mode === 'edit' && !isInteractiveTarget(event.target) && !spacePanActive) {
    spacePanActive = true;
    editorStage.classList.add('is-panning');
    event.preventDefault();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && state.pages.length) {
    event.preventDefault();
    setLeftTab('search');
    return;
  }
  if (!document.querySelector('#presentationOverlay').hidden) {
    if (event.key === 'Escape') closePresentation();
    else if (event.key === 'ArrowRight' && presentationIndex < state.pages.length - 1) { presentationIndex++; renderPresentationSlide(); }
    else if (event.key === 'ArrowLeft' && presentationIndex > 0) { presentationIndex--; renderPresentationSlide(); }
    return;
  }
  if (isInteractiveTarget(event.target)) return;

  // Per-view Undo / Redo (Organize, Edit, Pipeline, or Home after removing last file)
  if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y')) {
    const isRedo = event.key.toLowerCase() === 'y' || event.shiftKey;
    const heroVisible = !heroWrap.classList.contains('hidden');
    if (heroVisible) {
      if (!isRedo && organizeHistory.canUndo()) {
        event.preventDefault();
        undoOrganizeChange();
      } else if (isRedo && organizeHistory.canRedo()) {
        event.preventDefault();
        redoOrganizeChange();
      }
      return;
    }
    event.preventDefault();
    if (prefs.mode === 'pipeline') {
      isRedo ? workbench?.redoPipeline?.() : workbench?.undoPipeline?.();
    } else if (prefs.mode === 'edit') {
      isRedo ? redoEditorChange() : undoEditorChange();
    } else {
      isRedo ? redoOrganizeChange() : undoOrganizeChange();
    }
    return;
  }

  if (prefs.mode !== 'edit') return;

  if (event.ctrlKey || event.metaKey) {
    if (event.key === '=' || event.key === '+') {
      event.preventDefault();
      setZoom(prefs.zoom + 0.15);
    } else if (event.key === '-') {
      event.preventDefault();
      setZoom(prefs.zoom - 0.15);
    } else if (event.key === '0') {
      event.preventDefault();
      setZoom(1);
    }
    return;
  }

  const key = event.key.toLowerCase();
  if (key === 'v') setActiveTool(null);
  else if (key === 't') setActiveTool('text');
  else if (key === 'h') setActiveTool('highlight');
  else if (key === 'd') setActiveTool('draw');
  else if (key === 's') setActiveTool('shape');
  else if (key === 'escape') {
    finishInlineText();
    setActiveTool(null);
    selectedAnnotation = null;
    redrawAllVisibleOverlays();
    renderLayersPanel();
  } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedAnnotation) {
    event.preventDefault();
    document.querySelector('#deleteSelectedObject').click();
  }
});

document.addEventListener('keyup', event => {
  if (event.code === 'Space') {
    spacePanActive = false;
    panGesture = null;
    editorStage.classList.remove('is-panning');
  }
});
window.addEventListener('blur', () => {
  spacePanActive = false;
  panGesture = null;
  editorStage.classList.remove('is-panning');
});

editorStage.addEventListener('pointerdown', event => {
  if ((!spacePanActive && editorTool !== 'hand') || event.button !== 0) return;
  panGesture = { x: event.clientX, y: event.clientY, left: editorStage.scrollLeft, top: editorStage.scrollTop };
  editorStage.setPointerCapture(event.pointerId);
  editorStage.classList.add('is-panning');
  event.preventDefault();
});
editorStage.addEventListener('pointermove', event => {
  if (!panGesture) return;
  editorStage.scrollLeft = panGesture.left - (event.clientX - panGesture.x);
  editorStage.scrollTop = panGesture.top - (event.clientY - panGesture.y);
});
editorStage.addEventListener('pointerup', () => {
  panGesture = null;
  if (!spacePanActive) editorStage.classList.remove('is-panning');
});
editorStage.addEventListener('wheel', event => {
  if (!event.ctrlKey || prefs.mode !== 'edit') return;
  event.preventDefault();
  setZoom(prefs.zoom * Math.exp(-event.deltaY * 0.002));
}, { passive: false });

let wasCompactViewport = window.innerWidth <= 820 || isShortLandscape();
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    const isCompactNow = window.innerWidth <= 820 || isShortLandscape();
    if (isCompactNow && !wasCompactViewport) {
      prefs.leftOpen = false;
      prefs.rightOpen = false;
    }
    wasCompactViewport = isCompactNow;
    if (!studioBody.classList.contains('hidden')) syncLayoutClasses();
  });
});

// ==================== Workbench Integration ====================
workbench = initWorkbench({
  pdfjsLib,
  formatFileSize,
  triggerDownload,
  showToast,
  setMode,
  setLeftTab,
  getState: () => state,
  getActiveWorkId: () => activeWorkId,
  resumeWorkById,
  onWorkDeleted: deletedId => {
    if (activeWorkId && activeWorkId === deletedId) {
      activeWorkId = null;
    }
  },
  onLocalDataCleared: () => {
    activeWorkId = null;
    preferredDocumentId = null;
    state.documents = [];
    state.pages = [];
    state.selected = new Set();
    pageAnnotations.clear();
    pageNotes.clear();
    pageUndo.clear();
    pageRedo.clear();
    pageEditHistoryKind.clear();
    pageEditRedoKind.clear();
    pageMetrics.clear();
    clearPdfCache();
    activePageId = null;
    applyTheme('light', false);
    if (typeof goHome === 'function') goHome();
  },
  getActiveDocument: () => {
    if (preferredDocumentId !== null && preferredDocumentId !== undefined) {
      const found = state.documents.find(d => sameId(d.id, preferredDocumentId));
      if (found) return found;
    }
    const active = getPage(activePageId);
    if (active) return getSource(active.sourceId) || state.documents[0] || null;
    return state.documents[0] || null;
  },
  openPipelineMode() {
    prefs.mode = 'pipeline';
    enterWorkspaceView();
    revealElement(pipelineView, { y: 6, scale: 1, duration: 0.2 });
  },
  openFilesPicker: () => fileInput.click(),
  closeMobileLeftDrawer: () => {
    prefs.leftOpen = false;
    syncLayoutClasses();
  },
  async getActiveWorkspaceBytes() {
    if (!state.pages.length) return null;
    const output = await newPdfFromPages(state.pages);
    const bytes = await output.save({ useObjectStreams: true });
    const baseName = (state.documents[0]?.name || 'document').replace(/\.pdf$/i, '') || 'document';
    return { bytes: new Uint8Array(bytes), baseName };
  },
  async replaceWorkspaceWithPdf(bytes, name = 'document.pdf') {
    if (state.pages.length) pushOrganizeUndo(`Replace with ${name}`);
    const arr = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
    const pdf = await PDFDocument.load(arr, { ignoreEncryption: true });
    const newId = ++state.fileCounter;
    const docEntry = { id: newId, name, bytes: arr, pdf, revision: 1 };
    state.documents = [docEntry];
    preferredDocumentId = newId;
    state.pages = pdf.getPageIndices().map(sourceIndex => ({
      id: crypto.randomUUID(),
      sourceId: newId,
      sourceIndex,
      rotation: 0
    }));
    state.selected = new Set();
    pageAnnotations.clear();
    pageNotes.clear();
    pageUndo.clear();
    pageRedo.clear();
    pageEditHistoryKind.clear();
    pageEditRedoKind.clear();
    pageMetrics.clear();
    clearPdfCache();
    activePageId = state.pages[0]?.id || null;
    enterWorkspaceView();
    renderOrganizeGrid();
    renderThumbRail();
    if (prefs.mode === 'edit') mountEditorSheets(true);
    if (prefs.mode === 'pipeline') workbench?.renderPipeline();
    workbench?.refreshFiles();
    scheduleWorkspaceSave();
    syncUndoRedoButtons();
  },
  async importPdfBytesAsNew(bytes, name = 'document.pdf') {
    await workspaceRestorePromise;
    if (state.pages.length) pushOrganizeUndo(`Import ${name}`);
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const pdf = await PDFDocument.load(raw.slice());
    const sourceId = ++state.fileCounter;
    state.documents.push({ id: sourceId, name, bytes: raw, pdf, revision: 0 });
    const count = pdf.getPageCount();
    let firstId = null;
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID();
      if (!firstId) firstId = id;
      state.pages.push({ id, sourceId, sourceIndex: i, rotation: 0 });
    }
    if (!activePageId && firstId) activePageId = firstId;
    if (heroWrap.classList.contains('hidden') === false) {
      enterWorkspaceView();
    }
    renderOrganizeGrid();
    renderThumbRail();
    if (prefs.mode === 'edit') {
      mountEditorSheets(true);
    }
    if (prefs.mode === 'pipeline') {
      workbench?.renderPipeline();
    }
    workbench?.refreshFiles();
    scheduleWorkspaceSave();
    syncUndoRedoButtons();
  },
  reverseWorkspacePages() {
    if (!state.pages.length) return;
    pushOrganizeUndo(state.selected.size >= 2 ? 'Reverse selected pages' : 'Reverse all pages');
    if (state.selected.size >= 2) {
      const selectedIndices = [];
      state.pages.forEach((p, idx) => {
        if (state.selected.has(p.id)) selectedIndices.push(idx);
      });
      const reversed = selectedIndices.map(i => state.pages[i]).reverse();
      selectedIndices.forEach((idx, rIdx) => { state.pages[idx] = reversed[rIdx]; });
      showToast(`Reversed ${selectedIndices.length} selected pages.`);
    } else {
      state.pages.reverse();
      showToast('Reversed all pages.');
    }
    renderOrganizeGrid();
    renderThumbRail();
    if (prefs.mode === 'edit') mountEditorSheets(true);
    scheduleWorkspaceSave();
  },
  removePageIndices(indices) {
    const toRemove = new Set(indices);
    const ids = state.pages.filter((_, idx) => toRemove.has(idx)).map(p => p.id);
    if (ids.length) {
      deletePageIds(new Set(ids));
      workbench?.refreshFiles();
    }
  },
  selectDocumentById(docId) {
    const doc = state.documents.find(d => sameId(d.id, docId));
    if (!doc) return;
    preferredDocumentId = doc.id;
    const firstPage = state.pages.find(p => sameId(p.sourceId, doc.id));
    if (firstPage) {
      activePageId = firstPage.id;
      state.selected = new Set([firstPage.id]);
      updateSelectionUI();
      if (prefs.mode === 'edit') scrollToSheet(firstPage.id, true);
    }
  },
  async downloadDocumentById(docId) {
    const doc = state.documents.find(d => sameId(d.id, docId));
    if (!doc) return;
    const docPages = state.pages.filter(p => sameId(p.sourceId, doc.id));
    if (!docPages.length) {
      triggerDownload(new Blob([doc.bytes], { type: 'application/pdf' }), doc.name);
      return;
    }
    const output = await newPdfFromPages(docPages);
    const bytes = await output.save({ useObjectStreams: true });
    triggerDownload(new Blob([bytes], { type: 'application/pdf' }), doc.name);
  },
  removeDocumentById(docId) {
    const doc = state.documents.find(d => sameId(d.id, docId));
    if (!doc) return;
    const removedName = doc.name || 'file';
    pushOrganizeUndo(`Remove ${removedName}`);
    const ids = state.pages.filter(p => sameId(p.sourceId, doc.id)).map(p => p.id);
    if (ids.length) {
      deletePageIds(new Set(ids), { skipUndo: true, silent: true });
    }
    state.documents = state.documents.filter(d => !sameId(d.id, doc.id));
    if (sameId(preferredDocumentId, doc.id)) {
      preferredDocumentId = state.documents[0]?.id ?? null;
    }
    if (!state.pages.length) {
      activePageId = null;
      exitToHeroView();
    } else {
      renderOrganizeGrid();
      renderThumbRail();
      if (prefs.mode === 'edit') mountEditorSheets(true);
      if (prefs.mode === 'pipeline') workbench?.renderPipeline();
    }
    workbench?.refreshFiles();
    scheduleWorkspaceSave();
    syncUndoRedoButtons();
    showToast(`Removed ${removedName}`, 5500, { label: 'Undo', onClick: undoOrganizeChange });
  },
  openExistingTool(id) {
    if (id === 'sign') { setMode('edit'); openSignDialog(); }
    else if (id === 'stamp') { setMode('edit'); document.querySelector('#openStampMenu')?.click(); }
    else if (id === 'crop') { setMode('organize'); runOrganizeAction('crop'); }
    else if (id === 'redact') { setMode('edit'); setActiveTool('redact'); showToast('Drag over sensitive content to add a redaction.'); }
    else if (id === 'forms') openFormsDialog();
    else if (id === 'details') openDetails();
    else if (id === 'compress') openCompress();
    else if (id === 'compare') openCompare();
    else if (id === 'pdf-to-images') document.querySelector('#pdfToImages')?.click();
    else if (id === 'pdf-to-text') document.querySelector('#pdfToText')?.click();
  }
});

// ==================== Boot ====================
syncPrefsUI();
revealElement(hero, { y: 12, duration: 0.35 });
workspaceRestorePromise = restoreWorkspace().then(() => {
  workbench?.refreshFiles();
});
