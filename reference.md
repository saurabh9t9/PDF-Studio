# Canvasia Studio — Architecture, Core Functions & Tooling Guide (`working.md`)

This document explains the complete internal workings, mathematical algorithms, state management, export pipelines, and key code snippets that power **Canvasia Studio**.

---

## 1. Core Tech Stack & Libraries

| Tool / Package | Role in Architecture | Why It Is Used |
| :--- | :--- | :--- |
| **React 19 + TypeScript + Vite** | UI Shell & Strict Coordinate Typing | Provides strongly typed affine transforms (`x, y, width, height, rotation`), fast builds, and modular UI state synchronization. |
| **HTML5 2D Canvas (`devicePixelRatio`)** | High-DPI Vector & Bitmap Renderer | Renders artboards, vector shapes, wrapped typography, selection handles, and magnetic snap guides at 60–120 FPS with Retina sharpness. |
| **DOM-Over-Canvas `<textarea>` Overlay** | Hybrid Inline Text Editor | Mounts a pixel-matched HTML `<textarea>` over rotated canvas coordinates on double-click, enabling native browser caret placement, text selection, copy/paste, and live keystroke sync. |
| **Zustand (`zustand`)** | Central Reactive Store | Holds the multi-page `StudioDocument` JSON tree, selection state, active tool, and viewport pan/zoom with minimal re-render overhead. |
| **Zundo (`zundo`)** | Temporal Undo / Redo Middleware | Wraps the Zustand store with a `temporal` history stack (`pastStates`, `futureStates`) partialized strictly to document mutations (`Ctrl+Z` / `Ctrl+Y`). |
| **IndexedDB (`idb-keyval`)** | Offline Auto-Save Persistence | Automatically serializes and saves the document schema to the browser's IndexedDB 280ms after any edit and hydrates it on startup. |
| **`pdf-lib`** | Native Selectable Vector PDF Compiler | Compiles canvas text layers (`drawText`), rectangles (`drawRectangle`), ellipses (`drawEllipse`), and lines (`drawLine`) into true searchable, text-selectable PDF files—never flattening pages into blurry screenshots. |
| **`pdfjs-dist`** | PDF-to-Editable-Canvas Importer | Parses uploaded PDF files, extracts text items with their transformation matrices (`[scaleX, skewY, skewX, scaleY, tx, ty]`), merges adjacent spans, and converts them into live, movable canvas layers. |

---

## 2. Modular Folder Structure

```text
src/
├── types/
│   └── schema.ts                # Central JSON Document, Page, Layer & Snap Guide types
├── engine/
│   ├── snapEngine.ts            # Magnetic snapping, equal-spacing math, coordinate transforms & hit-testing
│   ├── snapEngine.test.ts       # Node unit test suite (node:test) for geometry & snapping rules
│   ├── canvasRenderer.ts        # High-DPI 2D canvas renderer (shapes, text wrapping, handles, snap lines)
│   └── useInlineTextOverlay.ts  # DOM-over-Canvas controlled <textarea> synchronizer hook
├── store/
│   ├── templates.ts             # Pre-built multi-page templates, font pairings & color swatches
│   └── useStudioStore.ts        # Zustand store + Zundo undo/redo + idb-keyval auto-save
├── exporters/
│   ├── pdfExporter.ts           # Native vector PDF compiler (pdf-lib) & 1x/2x/3x PNG/JPEG rasterizer
│   └── pdfImporter.ts           # PDF-to-Editable-Layers parser (pdfjs-dist + stream fallback)
└── components/
    ├── TopBar.tsx               # Header & Contextual Object Property Toolbar
    ├── LeftSidebar.tsx          # Asset Rail & Drawer (Templates, Elements, Text, Uploads, Draw, Layers)
    ├── CanvasWorkspace.tsx      # Interactive Retina Canvas Viewport, Pinch-Zoom, Pan & Inline Editor
    ├── BottomBar.tsx            # Multi-Page Thumbnail Carousel, Reordering, Grid View & Zoom Slider
    ├── ExportModal.tsx          # Vector PDF, 1x/2x/3x Raster & JSON Export Dialog
    └── ArchitectureModal.tsx    # Live JSON Schema & System Blueprint Inspector
```

---

## 3. Central JSON Document Schema (`src/types/schema.ts`)

Every design in the studio is represented by a serializable `StudioDocument` JSON tree. Pages contain an ordered array of `StudioLayer` objects (ordered back-to-front in Z-index).

```ts
export interface BaseLayer {
  id: string;
  name: string;
  type: 'text' | 'rect' | 'circle' | 'triangle' | 'star' | 'line' | 'path' | 'image' | 'badge';
  x: number;          // Top-left X in unscaled artboard pixels
  y: number;          // Top-left Y in unscaled artboard pixels
  width: number;      // Bounding box width
  height: number;     // Bounding box height
  rotation: number;   // Rotation in degrees around center (x + width/2, y + height/2)
  opacity: number;    // 0.0 to 1.0
  visible: boolean;
  locked: boolean;
  fill: string;
  stroke: string;
  strokeWidth: number;
  cornerRadius?: number;
}

export interface TextLayer extends BaseLayer {
  type: 'text';
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number | 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  textDecoration: 'none' | 'underline';
  textAlign: 'left' | 'center' | 'right';
  lineHeight: number;
  letterSpacing: number;
}
```

---

## 4. Core Engine Functions & How They Work

### A. Coordinate Transformation & Rotated Hit-Testing (`src/engine/snapEngine.ts`)

#### 1. `screenToPageCoords(clientX, clientY, canvasRect, pan, zoom)`
- **Purpose**: Converts a mouse/pointer event from browser viewport pixels `(clientX, clientY)` into artboard-local coordinates `(pageX, pageY)`.
- **How it works**: Subtracts the canvas DOM offset and the current `pan` translation, then divides by the `zoom` scale factor.

```ts
export function screenToPageCoords(
  clientX: number,
  clientY: number,
  canvasRect: { left: number; top: number },
  pan: { x: number; y: number },
  zoom: number
): { x: number; y: number } {
  return {
    x: (clientX - canvasRect.left - pan.x) / zoom,
    y: (clientY - canvasRect.top - pan.y) / zoom,
  };
}
```

#### 2. `isPointInLayer(pageX, pageY, layer)`
- **Purpose**: Determines whether a user's click at `(pageX, pageY)` falls inside a layer—even if that layer is rotated at an arbitrary angle.
- **How it works**: Finds the layer's center `(cx, cy)`, applies an **inverse rotation** (`-layer.rotation` in radians) to the test point around `(cx, cy)`, and checks if the resulting unrotated local point `(localX, localY)` lies within `[layer.x, layer.x + layer.width]` and `[layer.y, layer.y + layer.height]`.

```ts
export function isPointInLayer(pageX: number, pageY: number, layer: StudioLayer): boolean {
  if (!layer.visible) return false;
  const cx = layer.x + layer.width / 2;
  const cy = layer.y + layer.height / 2;

  // Inverse rotate test point around the layer center
  const rad = (-layer.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = pageX - cx;
  const dy = pageY - cy;

  const localX = dx * cos - dy * sin + cx;
  const localY = dx * sin + dy * cos + cy;

  const padding = Math.max(4, (layer.strokeWidth || 0) / 2);
  return (
    localX >= layer.x - padding &&
    localX <= layer.x + layer.width + padding &&
    localY >= layer.y - padding &&
    localY <= layer.y + layer.height + padding
  );
}
```

---

### B. Magnetic Snapping & Equal-Spacing Math (`src/engine/snapEngine.ts`)

#### `computeMagneticSnap(movingRect, otherLayers, pageWidth, pageHeight, snapThreshold)`
- **Purpose**: Calculates magnetic alignment when dragging an object across the canvas. Returns the snapped `(x, y)` coordinates along with `snapLines` (center/edge guidelines) and `spacingGuides` (equal gap indicators).
- **How it works**:
  1. **Target Collection**: Builds arrays of vertical (`X`) and horizontal (`Y`) snap targets from:
     - Artboard centerlines (`pageWidth / 2`, `pageHeight / 2`)
     - Artboard edges (`0`, `pageWidth`, `pageHeight`) and 5% safe margins
     - Every visible static layer's `left`, `centerX`, `right` and `top`, `centerY`, `bottom`.
  2. **Minimum Delta Matching**: Compares the moving object's 3 X-anchors (`left`, `centerX`, `right`) and 3 Y-anchors (`top`, `centerY`, `bottom`) against all targets. If `Math.abs(point - target) <= snapThreshold`, it snaps `snappedX` / `snappedY` to the closest match and emits a `SnapLine`.
  3. **3-Element Equal Spacing Detection**: Sorts horizontally overlapping elements from left to right (and vertically overlapping elements from top to bottom). For every triplet `(A, B, C)`, it computes `gap1 = B.left - A.right` and `gap2 = C.left - B.right`. When `Math.abs(gap1 - gap2) <= snapThreshold`, it locks the middle item to the exact equidistant position and renders pink `SpacingGuide` distance callouts.

---

### C. DOM-Over-Canvas Hybrid Inline Text Engine (`src/engine/useInlineTextOverlay.ts`)

#### `useInlineTextOverlay({ activeLayer, zoom, pan, onLiveChange, onCommit })`
- **Purpose**: Synchronizes an HTML `<textarea>` directly over a canvas text layer so users get native browser caret placement, text selection, keyboard navigation, and live formatting.
- **How it works**:
  1. **Canvas Suppression**: When `editingTextId` is set, `renderStudioViewport` skips drawing that text layer on the `<canvas>` so there is no double/ghost text.
  2. **Screen-Space Projection**: Computes the exact CSS pixel position and scaled typography metrics from the artboard state:
     ```ts
     const screenX = pan.x + activeLayer.x * zoom;
     const screenY = pan.y + activeLayer.y * zoom;
     const screenWidth = Math.max(60, activeLayer.width * zoom);
     const scaledFontSize = activeLayer.fontSize * zoom;
     const scaledLetterSpacing = (activeLayer.letterSpacing || 0) * zoom;
     ```
  3. **Live Keystroke & Auto-Height Sync (`handleChange`)**: On every keystroke, resets `el.style.height = 'auto'`, reads `el.scrollHeight`, divides by `zoom` to convert back to artboard coordinates, and calls `onLiveChange(id, el.value, measuredUnscaledHeight)`.
  4. **Event Isolation (`handleKeyDown` & `handleBlur`)**:
     - Calls `e.stopPropagation()` on `onKeyDown`, `onMouseDown`, `onClick`, and `onDoubleClick` so pressing `Backspace` or `Space` edits text instead of deleting the layer or panning the viewport.
     - Checks `e.relatedTarget?.closest('[data-text-toolbar="true"]')` in `handleBlur` so clicking Font Size, Bold, Italic, or Color in the Top Property Bar formats the text live without closing the editor.

---

### D. High-DPI Retina Canvas Renderer (`src/engine/canvasRenderer.ts`)

#### 1. `renderStudioViewport(opts)`
- **Purpose**: Draws the workspace grid, page shadow, artboard background, all visible layers, hover outlines, 8-point selection handles + rotation knob, magnetic snap lines, and marquee box.
- **Retina Scaling**: Scales the root transformation matrix by `dpr = window.devicePixelRatio || 1` (`ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`), then applies `ctx.translate(pan.x, pan.y)` and `ctx.scale(zoom, zoom)`. All UI overlays (selection strokes, handle squares, snap lines) divide their stroke width by `zoom` (`lineWidth = 1.75 / zoom`) so handles stay crisp and constant-sized regardless of zoom level.

#### 2. `wrapCanvasText(ctx, text, maxWidth, letterSpacing)`
- **Purpose**: Splits paragraphs and words into wrapped lines that match the HTML `<textarea>` wrapping width, accounting for custom character tracking (`letterSpacing`).

```ts
export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  letterSpacing = 0
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  const measureWithTracking = (str: string) => {
    if (!str) return 0;
    return ctx.measureText(str).width + Math.max(0, str.length - 1) * letterSpacing;
  };

  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let currentLine = words[0] || '';
    for (let i = 1; i < words.length; i++) {
      const word = words[i];
      const testLine = `${currentLine} ${word}`;
      if (measureWithTracking(testLine) <= maxWidth + 2) {
        currentLine = testLine;
      } else {
        lines.push(currentLine);
        currentLine = word;
      }
    }
    lines.push(currentLine);
  }
  return lines.length > 0 ? lines : [''];
}
```

---

## 5. State Management, Undo/Redo & Auto-Save (`src/store/useStudioStore.ts`)

### Zustand + `zundo` Temporal History + `idb-keyval`
- **Temporal Undo/Redo**: The store is wrapped in `temporal(..., { partialize: (state) => ({ doc: state.doc, activePageId: state.activePageId }), limit: 60 })`. This ensures transient UI interactions (like panning, zooming, or hovering) do not pollute the Undo/Redo stack—only actual document or page mutations are recorded.
- **Debounced IndexedDB Persistence**:
  ```ts
  function persistDocToIDB(
    doc: StudioDocument,
    onStatus: (status: 'saving' | 'saved', time: string) => void
  ) {
    onStatus('saving', '');
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(async () => {
      await idbSet('canvasia-studio-document-v1', doc);
      onStatus('saved', new Date().toLocaleTimeString());
    }, 280);
  }
  ```

---

## 6. Native Vector PDF & Multi-Format Export/Import Pipeline

### A. Native Selectable Vector PDF Export (`src/exporters/pdfExporter.ts`)

#### `compileNativeVectorPdf(doc)`
- **Purpose**: Compiles every page and layer of `StudioDocument` into a true vector PDF document using `pdf-lib`.
- **Coordinate Flip Math**: HTML5 Canvas uses a **top-left origin** `(0, 0)` where `Y` increases downward, whereas the PDF specification uses a **bottom-left origin** `(0, 0)` where `Y` increases upward. Every shape and text baseline is converted via:
  ```ts
  // For rectangles & images:
  const pdfY = pageHeight - shape.y - shape.height;

  // For text baselines:
  const topY = textLayer.y + lineIndex * lineHeightPx;
  const baselinePdfY = pageHeight - topY - fontSize * 0.84;
  ```
- **Vector Operator Mapping**:
  - `rect` / `badge` $\rightarrow$ `page.drawRectangle({ x, y: pdfY, width, height, color, borderColor })`
  - `circle` $\rightarrow$ `page.drawEllipse({ x: cx, y: pageHeight - cy, xScale: width / 2, yScale: height / 2 })`
  - `line` / `path` $\rightarrow$ `page.drawLine({ start, end, thickness, color })`
  - `text` $\rightarrow$ `page.drawText(safeLine, { x: drawX, y: baselinePdfY, size: fontSize, font: pdfFont, color })`

### B. High-Res Raster Export (`exportPageAsRaster`)
- Creates an offscreen `<canvas>` scaled to `page.width * scale` and `page.height * scale` (`1x`, `2x`, or `3x`), applies `ctx.scale(scale, scale)`, optionally skips the background fill when `transparentBackground` is checked for PNGs, renders all layers via `renderSingleLayer`, and exports via `offscreen.toDataURL(mimeType, 0.95)`.

### C. PDF Import-to-Editable-Canvas (`src/exporters/pdfImporter.ts`)
- **`importPdfToEditablePages(file)`**: Loads the uploaded PDF via `pdfjs-dist`, reads each page's `viewport` dimensions, calls `page.getTextContent()`, extracts the 6-element PDF transformation matrix `tx = [scaleX, skewY, skewX, scaleY, translateX, translateY]`, computes `fontSize = Math.hypot(tx[0], tx[1])`, flips `translateY` from bottom-left PDF space to top-left Canvas space, merges adjacent text spans on the same horizontal baseline, and appends them as editable `TextLayer` objects.

---

## 7. Interactive Workspace Tools Summary

| Tool / Area | Shortcut / Trigger | Behavior |
| :--- | :--- | :--- |
| **Select & Transform** | `Select` button / Default | Click to select, Shift+Click or drag marquee on empty space to multi-select, drag 8 handles to resize (corner handles scale text proportionally), drag top stem to rotate (snaps to 45° increments). |
| **Inline Text Edit** | Double-click text / Click selected text / `Enter` | Hides canvas text pass and mounts the live-synced `<textarea>` overlay over the exact rotated bounding box. |
| **Pan Viewport** | Hold `Spacebar` + Drag / Two-finger scroll / `Pan` tool | Translates `pan.x` and `pan.y` smoothly across the infinite workspace backdrop. |
| **Pinch-to-Zoom** | `Ctrl`/`Cmd` + Mousewheel / Bottom Zoom Slider | Zooms between `15%` and `300%` anchored directly around the cursor position. |
| **Freehand Draw** | `Draw` tab or floating `Draw` button | Captures pointer points and renders smoothed quadratic Bézier ink paths (`quadraticCurveTo`). |
| **Undo / Redo** | `Ctrl+Z` / `Ctrl+Y` (`Cmd+Z` / `Cmd+Shift+Z`) | Traverses the `zundo` temporal state stack and syncs the restored state to IndexedDB. |
