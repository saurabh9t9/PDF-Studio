# PDF Studio

PDF Studio is a browser-based PDF workspace that processes files entirely on the device. It supports organizing pages, editing PDF content, converting files, and completing common PDF tasks without accounts or uploads.

## Features

- Merge, split, reorder, rotate, duplicate, extract, insert, delete, and crop pages
- Add text, images, highlights, drawings, shapes, signatures, form fields, and stamps
- Select original PDF text directly in the page editor without switching modes
- Edit detected text blocks inline with a controlled textarea, auto-commit on outside click, and double-click to reopen
- Restore the last workspace from IndexedDB, with debounced and 30-second autosaves plus unsaved-change protection
- Render editor overlays at high DPI while keeping interaction geometry in CSS pixels
- Preserve source PDF pages and metadata on full-document exports; add an invisible searchable OCR text layer to scanned/image-only pages on every PDF download
- Compress PDFs without rasterizing pages or removing their selectable text and interactive features
- Redact content and save edited PDFs locally
- Convert PDFs to images or text
- Compress PDFs and inspect before/after file sizes
- Edit PDF metadata, remove metadata, and compare PDFs
- Import PDF and DOCX documents, plus PNG, JPEG, or WebP images
- Convert DOCX documents to PDF locally with LibreOffice or Microsoft Word on Windows, preserving the original DOCX for download
- Show an animated, per-file import queue and preserve the selected file order
- Update page selection without rerendering previews

## Privacy

PDF Studio processes documents locally in the browser. Files are not uploaded to a server.

## Requirements

- Node.js 18 or newer
- npm
- LibreOffice or (on Windows) Microsoft Word for DOCX import; set `LIBREOFFICE_PATH` if `soffice` is not on `PATH`

See [REQUIREMENTS.md](REQUIREMENTS.md) for the complete functional requirements and acceptance criteria. Development prompt history is documented in [PROMPTS.md](PROMPTS.md).

## Run locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.
If PDF Studio was already running when these changes were installed, stop the old server and run `npm run dev` again so the local DOCX conversion endpoint is loaded.

## Production build

```bash
npm run build
npm run preview
```

The production output is generated in `dist/`. Run the Vite preview server to use its local DOCX conversion endpoint; serving `dist/` as static files alone does not provide DOCX conversion.

## Main technologies

- PDF.js — PDF rendering and text access
- pdf-lib — PDF creation, editing, and export
- Tesseract.js — local text recognition support
- LibreOffice or Microsoft Word — local DOCX-to-PDF conversion for tables, lists, drawings, charts, and images
- Vite — development and production tooling

## Editor architecture blueprint

The current application is a Vite app whose UI, state, PDF operations, and editor live in `src.js`. The editor already uses PDF.js for the original page and its text layer, uses a high-resolution canvas preview, and writes added text as native PDF text with pdf-lib. The design below is the migration target. It does not claim that every item in the target design is already implemented.

### Project modules

Move one responsibility at a time. Keep `src.js` as the bootstrap until each extracted module has a build and browser check.

```text
src/
  app.js
  core/
    document-store.js       # Documents, pages, selection, dirty state
    commands.js             # Apply, undo, and redo page edits
    ids.js
  editor/
    coordinates.js          # PDF points <-> viewport CSS pixels
    page-renderer.js        # PDF.js page and text layer
    text-editor.js          # DOM overlay and rich-text runs
    interaction-controller.js # Pointer, keyboard, pan, zoom, snap
    annotations.js          # Shapes, images, signatures, stamps
  pdf/
    export.js               # Native text and vector annotation output
    redaction.js            # Sanitizing redaction adapter and checks
  persistence/
    snapshots.js            # IndexedDB save and restore
  workers/
    export.worker.js        # Optional pdf-lib export worker
```

Keep application data serializable. Do not store PDF.js page objects, canvases, DOM nodes, workers, or `PDFDocument` instances in state.

```js
export function createProject() {
  return {
    revision: 0,
    documents: [], // { id, name, bytes: Uint8Array }
    pages: [], // { id, documentId, sourceIndex, rotation }
    annotationsByPage: {}, // pageId -> annotation[]
    selection: { pageId: null, annotationIds: [] },
    history: { past: [], future: [] },
    dirty: false
  };
}
```

Store annotation geometry in PDF user-space points, not canvas pixels. Convert to viewport pixels only while drawing or editing. This keeps edits stable when users resize, zoom, or reopen a document.

```js
export function viewportRectToPdf(viewport, rect) {
  const first = viewport.convertToPdfPoint(rect.x, rect.y);
  const last = viewport.convertToPdfPoint(rect.x + rect.width, rect.y + rect.height);
  return {
    x: Math.min(first[0], last[0]),
    y: Math.min(first[1], last[1]),
    width: Math.abs(last[0] - first[0]),
    height: Math.abs(last[1] - first[1])
  };
}
```

### DOM text editing over the PDF preview

The live editor uses a controlled, absolutely positioned `<textarea>` over the PDF.js page. Each input or typography change resets the textarea height before measuring its content, so it grows and shrinks with the text; the page wrapper applies zoom and pan to both the page and the textarea. The original source text is masked while editing, and an active annotation's canvas text pass is skipped so the glyphs are not doubled. Clicking elsewhere commits the change; double-clicking the text or selecting it and pressing Enter reopens it. The sizing helper is in `src/engine/inlineTextOverlay.js`.

The editor currently stores overlay geometry in page CSS pixels and maps it through the PDF.js viewport during export. Its pointer conversion reverses the shared pan/zoom transform; rotated text hit tests inverse-rotate the pointer around the text box center.

```js
function clientToPage(event, overlay, view) {
  const rect = overlay.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / view.zoom,
    y: (event.clientY - rect.top) / view.zoom
  };
}

function inverseRotateHit(point, box, rotation) {
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const angle = -rotation * Math.PI / 180;
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const x = dx * Math.cos(angle) - dy * Math.sin(angle);
  const y = dx * Math.sin(angle) + dy * Math.cos(angle);
  return Math.abs(x) <= box.width / 2 && Math.abs(y) <= box.height / 2;
}
```

The textarea stops mouse and keyboard events from reaching canvas tools, and Escape or Ctrl/Cmd+Enter commits. The formatting controls carry `data-text-toolbar="true"` so using them does not close the editor. Ctrl+trackpad-wheel zooms at the cursor; Space+drag pans unless focus is in an input control. Font family, weight, and slant are inferred from PDF.js metadata when available; browser font substitution means an HTML font name alone cannot guarantee identical glyph widths.

Coordinate transforms and rotated hit testing are shared through `src/engine/coordinates.js`; snapping uses `src/engine/snapEngine.js`. The canvas backing stores use the editor's capped device-pixel ratio while annotation positions, selection bounds, and toolbar placement remain in logical CSS pixels. Workspace source bytes, page order, annotations, and editor undo/redo history are stored through `src/persistence/workspacePersistence.js`. Changes are saved after a short debounce, every 30 seconds while dirty, and when the page is hidden. Startup restores the last workspace before processing a newly selected file.

Formatting controls currently apply to the whole text object. Partial-range rich-text runs, composition-specific handling, and exact matching of custom embedded fonts remain follow-up work; do not describe them as implemented.

```js
export function applyMarks(runs, start, end, marks) {
  let position = 0;
  const result = [];
  for (const run of runs) {
    const runStart = position;
    const runEnd = runStart + run.text.length;
    position = runEnd;
    const from = Math.max(start, runStart);
    const to = Math.min(end, runEnd);
    if (from >= to) {
      result.push(run);
      continue;
    }
    const localStart = from - runStart;
    const localEnd = to - runStart;
    if (localStart) result.push({ ...run, text: run.text.slice(0, localStart) });
    result.push({ ...run, text: run.text.slice(localStart, localEnd), ...marks });
    if (localEnd < run.text.length) result.push({ ...run, text: run.text.slice(localEnd) });
  }
  return result.filter(run => run.text.length);
}
```

For production text replacement, layout the edited runs once and use that same line-breaking result for the DOM preview and PDF export. Map each run to an embedded font and draw each line at a PDF point position. Add `@pdf-lib/fontkit` only if the app must embed custom fonts. The current standard-font path has a smaller character set than arbitrary Unicode fonts.

### Native PDF export and redaction limits

For pages without redactions, keep the source page as the base and add text, paths, shapes, and images as PDF objects. Do not rasterize the DOM or the page canvas. Keep an edit operation list so undo, autosave, and PDF export use the same source of truth.

```js
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function exportPdf(sourceBytes, edits) {
  const output = await PDFDocument.load(sourceBytes);
  const regular = await output.embedFont(StandardFonts.Helvetica);
  const bold = await output.embedFont(StandardFonts.HelveticaBold);
  for (const edit of edits) {
    const page = output.getPage(edit.sourceIndex);
    if (edit.type !== 'text') continue;
    for (const line of edit.layout.lines) {
      page.drawText(line.text, {
        x: line.x,
        y: line.y,
        size: line.size,
        font: line.bold ? bold : regular,
        color: rgb(line.color.r, line.color.g, line.color.b)
      });
    }
  }
  return output.save();
}
```

The sample shows native text addition only. `pdf-lib` does not provide a supported API to locate and remove arbitrary existing text operators from a PDF page content stream. Drawing a white rectangle over old text changes its appearance, not its bytes. It is not secure redaction and the covered text can remain searchable or extractable.

Secure redaction and a strict "never rasterize" rule conflict with the current browser libraries. The existing app rasterizes pages that contain redactions so covered source content cannot be restored, then OCRs the masked page. Keep that security behavior unless it is replaced by a PDF engine with a documented content-sanitizing redaction API. Do not describe a whiteout or a rectangle as cryptographic redaction. A no-rasterization policy can apply to pages without redactions.

### Canvas interactions

Use one transform for zoom and pan. The page renderer continues to render at its normal PDF.js viewport scale. The interaction transform changes only the visible page wrapper. Convert pointer coordinates back through the same transform before hit testing.

```js
export function zoomAt(view, stageRect, clientX, clientY, nextScale) {
  const scale = Math.max(0.5, Math.min(4, nextScale));
  const pointerX = clientX - stageRect.left;
  const pointerY = clientY - stageRect.top;
  const pageX = (pointerX - view.x) / view.scale;
  const pageY = (pointerY - view.y) / view.scale;
  return {
    ...view,
    scale,
    x: pointerX - pageX * scale,
    y: pointerY - pageY * scale
  };
}

export function clientToPage(point, stageRect, view) {
  return {
    x: (point.x - stageRect.left - view.x) / view.scale,
    y: (point.y - stageRect.top - view.y) / view.scale
  };
}
```

Use `wheel` zoom only when `event.ctrlKey` indicates trackpad pinch. Use spacebar plus pointer drag for panning, except when focus is in an input, textarea, or contenteditable. Snap against page edges, centers, and other annotation bounds within a 6 CSS-pixel threshold. Draw snap guides in the transient overlay, not in the saved annotation list. The existing page cards already support reordering; a collapsible thumbnail sidebar can reuse the same page array and reorder command.

Show a small toolbar beside the selected text object. Keep delete, layer order, color, and font actions as commands so they share undo, redo, and autosave behavior. The active text editor toolbar should apply formatting to the selected run range, not silently format the whole object.

### Signatures and workers

The current signature pad draws straight segments. For a small dependency-free improvement, draw quadratic segments through consecutive pointer midpoints and use pointer pressure or sampled speed to vary stroke width. A dedicated signature library is only needed if the product needs its full smoothing and serialization behavior.

PDF.js and Tesseract.js already use workers for their heavy rendering and OCR work. Keep those worker-backed paths. Move pdf-lib export into a module worker only after measuring export time; transfer a copy of the input `ArrayBuffer` and return output bytes. Do not transfer the only copy of a document that remains in application state.

### IndexedDB snapshots

Persist source bytes, page order, edit operations, and undo/redo data. Do not persist rendered canvases or live library objects. Store a version number so future schema changes can reject or migrate old snapshots.

```js
const databaseName = 'pdf-studio';

function openSnapshotDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('snapshots');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveSnapshot(snapshot) {
  const db = await openSnapshotDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('snapshots', 'readwrite');
    transaction.objectStore('snapshots').put(
      { version: 1, savedAt: Date.now(), ...snapshot },
      'current'
    );
    transaction.oncomplete = () => { db.close(); resolve(); };
    transaction.onerror = () => { db.close(); reject(transaction.error); };
    transaction.onabort = () => { db.close(); reject(transaction.error); };
  });
}
```

The current app saves after a short debounce and also runs an autosave timer every 30 seconds while the workspace is dirty. It saves when the page becomes hidden and surfaces IndexedDB write failures in the UI. A `beforeunload` handler warns about unsaved changes, but it cannot guarantee completion of an asynchronous database write, so do not rely on that event as the only save path.

```js
const autosaveTimer = window.setInterval(() => {
  if (project.dirty) saveSnapshot(serializeProject(project)).catch(showAutosaveError);
}, 30_000);

window.addEventListener('beforeunload', event => {
  if (!project.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});
```

### Integration order

1. Extract coordinate conversion and the pure edit-command model from `src.js`.
2. Keep PDF.js as the page renderer. Move the current inline text editor into `editor/text-editor.js` and store replacements as edit operations.
3. Use a shared line layout for DOM preview and native PDF text output. Add a test PDF with mixed fonts, multiple lines, Unicode text, and rotated pages.
4. Add zoom, pan, snapping, and the contextual toolbar to the editor interaction controller. Test pointer coordinates at multiple zoom levels and device pixel ratios.
5. Add IndexedDB snapshots and recovery before changing page-management UI.
6. Preserve the existing masked-page redaction behavior until a sanitizing PDF engine replaces it. Test that redacted words do not appear in text extraction from the saved PDF.

Acceptance checks should cover text selection and replacement, multiline wrapping, undo and redo, pointer hit tests at zoom levels 0.5 and 4, DPR 1 and 2, recovery after reload, PDF text extraction after export, and redaction extraction checks. Do not label the export fully secure until a test proves the removed source text is absent from the saved PDF.
