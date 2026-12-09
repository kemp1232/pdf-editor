# Implementation plan

The persistent reference for implementer sessions. The developer approved it (2026-12-07).
Update the checklist at the end when a chunk is complete.

## Goal and hard constraints (summary)

- Browser-only, local-first PDF text editor: React + Vite + strict TypeScript + Tailwind v4 +
  shadcn-style components (written by hand on radix-ui) + Lucide + Zustand + PDF.js.
- Genuine editing: remove the original text operators from content streams and insert real
  text. No masks, overlays, annotations, rasterization or incremental updates. Unsupported
  structures are rejected with a reason.
- Licenses: MIT / Apache-2.0 / BSD / ISC, plus these accepted exceptions: pako (MIT AND Zlib)
  and tslib (0BSD), both transitive dependencies of pdf-lib, and the SIL OFL 1.1 Liberation
  fonts. No GPL, AGPL or MuPDF.
- Privacy: no network at runtime. The PDF.js worker, cmaps, standard fonts and wasm are served
  from the same origin. No telemetry, and PDF contents are never logged.
- The engine sits behind `PdfEditEngine`, so it can be replaced.

## Research findings (verified on pdf-lib 1.17.1 / pdfjs-dist 6.5.438)

- `PDFDocument.save()` writes **every** indirect object in the context, including unreachable
  ones (`PDFWriter.computeBufferSize` iterates `enumerateIndirectObjects()`). `PDFParser` scans
  the whole body and does not apply free xref entries, so objects from older incremental
  revisions survive too. **Every export must run a reachability GC** from the trailer Root and
  Info (walk PDFRef/PDFDict/PDFArray/stream `.dict`) and call `context.delete()` on each
  unreachable object. A PoC confirmed this: before GC, the old text stream was still in the
  file; after GC, no old text stream remained and PDF.js opened the file.
- `decodePDFRawStream` (exported) handles the Flate, LZW, ASCII85, ASCIIHex and RunLength
  filters. Encode new streams with `context.flateStream()`.
- `embedFont(ttf, { subset: true })` with @pdf-lib/fontkit produces Type0 / Identity-H /
  CIDFontType2 **with a /ToUnicode CMap**. PDF.js extracted accented Latin, Greek and ligatures
  correctly.
- `PDFDocument.load` throws `EncryptedPDFError` on encrypted files, so they are view-only
  (PDF.js with a password) and editing is blocked.
- Use `PDFDocument.load(bytes, { updateMetadata: false })` and
  `save({ updateFieldAppearances: false })`.
- pdfjs-dist 6.5 has **no `isEvalSupported` option** and no eval or `new Function` in its build.
  Enforce this through the CSP instead. PDF.js wasm (openjpeg, qcms, jbig2) needs
  `'wasm-unsafe-eval'`.
- `getDocument({ data })` detaches the buffer, so always pass `bytes.slice()`.
- PDF.js in Node needs a local `standardFontDataUrl`, and @napi-rs/canvas for rendering.
- Pin TypeScript to 5.9.3, because typescript-eslint 8.74 requires `<6.1` (TS 7 is the native
  compiler).

## Engine design

- `src/lib/pdf/content/`
  - `tokenizer.ts`: byte level. Keeps each operator's raw byte range and treats inline images
    (BI/ID/EI) as raw data.
  - `interpreter.ts`: graphics and text state (q/Q/cm, Tm/Td/TD/T*/TL, Tc/Tw/Tz/Ts/Tf/Tr, the
    ' and " operators, colour, BDC/EMC). Recurses into Form XObjects through Do.
  - `serialize.ts`
- `src/lib/pdf/fonts/`
  - `font-model.ts`: Standard/WinAnsi/MacRoman/Differences encodings, a glyph list (with BSD-3
    notice), a ToUnicode parser, Identity-H, widths, and Standard-14 metrics from
    @pdf-lib/standard-fonts.
  - `font-reuse.ts`, `fallback.ts`
- `src/lib/pdf/engine/`: `types.ts`, `pdflib-engine.ts`, `extract.ts`, `grouping.ts`,
  `apply.ts`, `gc.ts`, `validate.ts`, `detect.ts`
- `src/lib/pdf/viewer/`: `assets.ts`, `pdfjs.ts`, `render-queue.ts`
- `src/lib/geometry/`: `matrix.ts`, `viewport.ts`
- `src/workers/engine.worker.ts` and `src/lib/pdf/engine/client.ts` (promise RPC with
  transferables)
- `src/stores/editor-store.ts`, `src/features/{document,viewer,editor,toolbar}/`,
  `src/components/ui/`, `src/hooks/`, `src/types/`
- `scripts/generate-fixtures.ts`, `scripts/copy-pdfjs-assets.mjs`
- `tests/{fixtures,integration,e2e,helpers}`

### How edits are applied

Each export works from a fresh load of the immutable original bytes.

- **Delete:** rewrite the Tj/TJ/'/" operand as a TJ array in which the removed codes become a
  numeric adjustment. The adjustment comes from widths, Tc, Tw (only for single-byte code 32),
  Tz and Tfs, so following glyphs keep their exact positions. Expand ' and " into T*/Tw/Tc
  first. Reject when Tfs is 0.
- **Insert:** emit `q BT /Fx s Tf r g b rg <Tm> Tm <hex> Tj ET Q` right after the ET of the text
  object that contained the target. This keeps the z-order, CTM and clip, and Q restores the
  state. Added text goes at the end of the page content.
- **Write the page:**
  - Copy unchanged operators byte for byte.
  - The page gets one new stream in /Contents, and the GC drops the old streams.
  - A stream shared by several pages is copied for the edited page.
  - Text inside Form XObjects is extracted but read-only in v1, so shared resources are never
    modified.
- **Font for replacement text:** reuse the original font only when every character maps to a
  code **and** the glyph is proven to exist. Proof means one of:
  - the code is already shown with that font, or
  - fontkit parses FontFile2/3 and finds a real glyph, or
  - the font is a non-embedded Standard-14 font.

  Otherwise use the Liberation fallback (Sans, Serif or Mono, chosen from the original family;
  real Bold and Italic files) and notify the user. If no available font has the glyph, reject
  the edit. Never synthesise glyphs.

- **Reject with a reason:**
  - Type3 fonts
  - vertical writing (WMode 1 or Identity-V)
  - non-Identity CID CMaps
  - unmapped encodings
  - marked content carrying /ActualText or /Alt
  - text in Form XObjects
  - invisible text (Tr 3)
  - zero font size
  - encrypted files
  - parse errors
- **Do not reflow:** a longer replacement in the middle of a line only produces an overlap
  warning.
- **Validate:** reparse the output and run the engine extraction again. The target text must be
  gone and the replacement present, and page count, sizes and rotation must be unchanged. With
  no edits, return the original bytes unchanged.
- **Stated limitation:** this is not redaction. Old text may remain in bookmarks, metadata or
  the structure tree.

### Interface

```ts
type Matrix = [number, number, number, number, number, number];
type Point = { x: number; y: number };
type Rect = { x: number; y: number; width: number; height: number };
type Quad = [Point, Point, Point, Point]; // page user space
type RGB = { r: number; g: number; b: number }; // 0..1
type Unsupported = {
  code:
    | 'TYPE3_FONT'
    | 'VERTICAL'
    | 'UNMAPPED_ENCODING'
    | 'CID_CMAP'
    | 'FORM_XOBJECT'
    | 'ACTUALTEXT'
    | 'INVISIBLE_TEXT'
    | 'ZERO_FONT_SIZE'
    | 'ENCRYPTED'
    | 'PARSE_ERROR';
  message: string;
};
interface GlyphRef {
  streamKey: string;
  opIndex: number;
  operandIndex: number;
  glyphIndex: number;
}
interface Glyph {
  unicode: string;
  code: Uint8Array;
  quad: Quad;
  advance: number;
  ref: GlyphRef;
}
interface TextRun {
  id: string; // deterministic, e.g. "p3:o41:a0"
  pageIndex: number;
  text: string;
  glyphs: Glyph[];
  bbox: Rect;
  baselineOrigin: Point;
  angle: number;
  font: {
    resourceName: string;
    baseFont: string;
    kind: 'simple' | 'type0' | 'type3';
    embedded: boolean;
  };
  fontSize: number;
  fill: RGB | null;
  textMatrix: Matrix;
  ctm: Matrix;
  renderMode: number;
  editable: true | Unsupported;
}
interface GlyphSpan {
  runId: string;
  start: number;
  end: number;
}
interface TextUnit {
  id: string;
  kind: 'word' | 'line' | 'block';
  pageIndex: number;
  text: string;
  bbox: Rect;
  spans: GlyphSpan[];
  editable: true | Unsupported;
}
interface PageTextModel {
  pageIndex: number;
  runs: TextRun[];
  words: TextUnit[];
  lines: TextUnit[];
  blocks: TextUnit[];
  imageOnly: boolean;
}
interface PageInfo {
  width: number;
  height: number;
  mediaBox: Rect;
  cropBox: Rect;
  rotate: 0 | 90 | 180 | 270;
}
interface DocumentInfo {
  pageCount: number;
  pages: PageInfo[];
  encrypted: boolean;
  signed: boolean;
  editable: true | Unsupported;
  warnings: string[];
}
interface TextStyle {
  family: 'original' | 'sans' | 'serif' | 'mono';
  bold: boolean;
  italic: boolean;
  size: number;
  color: RGB;
}
type EditOperation =
  | {
      kind: 'replace';
      id: string;
      pageIndex: number;
      target: GlyphSpan[];
      text: string;
      style?: Partial<TextStyle>;
      origin?: Point;
      box?: { width: number; wrap: boolean };
    }
  | { kind: 'delete'; id: string; pageIndex: number; target: GlyphSpan[] }
  | {
      kind: 'add';
      id: string;
      pageIndex: number;
      text: string;
      style: TextStyle;
      origin: Point;
      box?: { width: number; wrap: boolean };
    };
interface FontPlan {
  source: 'original' | 'fallback';
  fontLabel: string;
  notice?: string;
  missing?: string[];
}
interface OpIssue {
  opId: string;
  severity: 'error' | 'warning';
  code: string;
  message: string;
}
interface PdfEditEngine {
  open(bytes: Uint8Array): Promise<EngineDocument>;
}
interface EngineDocument {
  info: DocumentInfo;
  extractPage(pageIndex: number): Promise<PageTextModel>;
  planFont(
    pageIndex: number,
    spans: GlyphSpan[] | null,
    text: string,
    style: TextStyle,
  ): Promise<FontPlan>;
  measure(
    text: string,
    style: TextStyle,
    plan: FontPlan,
  ): Promise<{ width: number; ascent: number; descent: number }>;
  validate(ops: EditOperation[]): Promise<OpIssue[]>;
  apply(ops: EditOperation[]): Promise<{ bytes: Uint8Array; issues: OpIssue[] }>; // [] => original bytes
  dispose(): void;
}
```

### As implemented in A1

The source of truth is `src/lib/pdf/engine/types.ts`. Additions to the sketch above:

- `Glyph.origin`: the baseline origin of each glyph in page user space.
- `PageTextModel.editable`: page-level `PARSE_ERROR` (for example a broken content stream) or
  `ENCRYPTED`.
- `EngineDocumentReader` (`info`, `extractPage`, `dispose`) is implemented by
  `PdfLibDocument`, created with `openPdfLibDocument(bytes)` in `pdflib-engine.ts`.
  `EngineDocument` extends it with the A2 editing methods.
- `EngineError` codes: `NOT_A_PDF`, `PARSE_ERROR`, `PAGE_OUT_OF_RANGE`.
- Run ids: `p<page>:c:o<op>` for page content and `p<page>:x<num>.<gen>#<invocation>:o<op>` for
  Form XObjects. `GlyphRef.opIndex` indexes the operator list of the concatenated page
  content. The streams in an array /Contents are joined with `\n`; see
  `pageContentBytes`.
- Unit ids: `<firstRunId>:w|l|b<firstGlyphIndex>`.
- Interpreter (`content/interpreter.ts`): pure. pdf-lib lookups go through `ContentResources`
  (`extract.ts` implements them).
- Fixtures: `npm run fixtures` writes 17 files to `tests/fixtures`:
  - simple, multipage, embedded-font (Identity-H subset), identity-h-no-tounicode
  - fragmented (TJ kerning, split Tj, ' and ", Tc/Tz/Ts, Differences)
  - duplicates, colored-background (gray, RGB, CMYK), images (XObject, vector paths, inline
    image)
  - image-only, rotated (/Rotate 90 + CropBox; /Rotate 180 + MediaBox offset; 45° text)
  - type3, form-xobject (shared by 2 pages), actualtext, signed
  - encrypted (RC4 40-bit, user password `test`), corrupt (truncated), not-a-pdf

  An integration test rebuilds them twice and requires identical bytes.

### As implemented in A2

`docs/pdf-engine-decision.md` records the decision, the observed PoC results and the
limitations. Interface changes compared with the sketch:

- `PdfLibDocument` now implements the full `EngineDocument`.
  - Open it with `openPdfLibDocument(bytes, { fontLoader })` or
    `createPdfLibEngine({ fontLoader }).open(bytes)`.
  - `FontLoader = (file) => Promise<Uint8Array>`. The default is
    `createFetchFontLoader('/')`, which fetches `/fonts/<file>` from the same origin. Node
    tests pass `diskFontLoader` (`tests/helpers/edit-harness.ts`).
- `FontPlan.fontKey` (opaque) is new. Pass the plan back to `measure`.
- `apply` returns `ApplyResult = { bytes: Uint8Array | null; issues }`. `bytes` is null when
  any error issue is reported. `apply([])` returns the original bytes unchanged.
- `OpIssue.code` values are listed in `types.ts`. Document-level issues use the opId
  `document`, for example the `SIGNED` warning.
- Replace ops: style fields left undefined keep the original font's family, weight and
  slant. An empty replacement text acts as a delete.
- Add ops: the text is upright for the page `/Rotate`, and `origin` is the baseline origin
  in user space.
- Interpreter `TextShowEvent` gained `charSpacing`, `wordSpacing`, `hScale` and
  `fillColorOps`.
- `FontModel` gained `standardName` and `glyphName(code)`.
- `extract.ts` exposes `analyzePage` (operations, events and resources per page), which
  `apply` uses.
- New modules:
  - `content/rewrite.ts`: TJ removal maths;
  - `fonts/font-reuse.ts`, `fonts/fallback.ts`;
  - `engine/font-plan.ts`, `engine/layout.ts`, `engine/apply.ts`, `engine/gc.ts`,
    `engine/validate.ts`.
- `detect.ts` is unchanged from A1 (signature and encryption detection already existed).
- Unit tests that need Node APIs live in `tests/unit/`, because `tsconfig.app.json` has no
  Node types.

### As implemented in B

- **Limits** live in `src/config/limits.ts` (`LIMITS`: 50 MB, 100 pages, 1024-byte header
  search, 16.7 Mpx canvas cap; `ZOOM` steps 25%–400%). Zoom 1 = 100% = PDF.js scale
  `96/72` (`PDF_TO_CSS_UNITS`).
- **Upload validation** (`src/features/document/validate-file.ts`): extension / MIME, empty
  file, size, `%PDF-` header (`src/lib/pdf/pdf-header.ts`, shared with the engine's
  `detect.ts`, which now re-exports it so the UI bundle stays free of pdf-lib), page limit.
- **Loading flow** (`src/features/document/load-document.ts`, dependencies injected;
  browser wiring in `browser-deps.ts` and `use-document-controller.ts`): validate → read
  bytes once → PDF.js open (password prompt through `onPassword`, `PasswordDialog.tsx`) →
  page limit → page sizes → publish → engine worker open in the background. Engine failure
  keeps the document viewable (`engine.status = 'failed'` with a reason). A failed upload
  keeps the document that is already open. Stale loads are discarded.
- **Session** (`src/features/document/session.ts`): `DocumentSession` holds the immutable
  original bytes (`originalBytes()` returns a copy), the PDF.js document, the engine client
  (`session.engine`) and a per-page cache `pageModel(i)` over `extractPage`.
  `replaceActiveSession` disposes the previous session (engine worker terminated, PDF.js
  loading task destroyed). `useDocumentSession()` returns the session for `document.id`.
- **Engine worker**: `src/workers/engine.worker.ts`, protocol and worker-side handler in
  `src/lib/pdf/engine/rpc.ts`, client `src/lib/pdf/engine/client.ts` (`EngineClient`
  implements `EngineDocument`; one worker per document; bytes are transferred; `dispose()`
  terminates the worker and rejects pending calls with `EngineDisposedError`). Fonts are
  fetched from `<origin><BASE_URL>fonts/`. Tests use `tests/helpers/fake-engine-worker.ts`.
- **PDF.js** (`src/lib/pdf/viewer/pdfjs.ts`): worker via `pdf.worker.min.mjs?url`, assets
  from `/pdfjs/` as absolute same-origin URLs, `enableXfa: false`,
  `disableWorkerRendering: true`, errors-only verbosity, canvas rendering with
  `AnnotationMode.ENABLE` and no DOM layers. PDF.js v6 has no `PDFDocumentProxy.destroy`;
  the loading task is destroyed instead. `render-queue.ts`: at most 2 concurrent renders,
  pages before thumbnails, cancellable.
- **Viewer** (`src/features/viewer/`): `Viewer.tsx` (placeholders sized from the viewport,
  current page = most visible page, navigation requests, scroll anchor kept on zoom, fit
  width / fit page via ResizeObserver), `PageView.tsx` (IntersectionObserver: render within
  one viewport height, release the canvas beyond three; devicePixelRatio aware; image-only
  badge from `extractPage().imageOnly`), `ThumbnailSidebar.tsx`, `zoom.ts` (pure layout
  maths), `render-scheduler.ts`.
- **Geometry** (`src/lib/geometry/viewport.ts`): `createViewport`, `pageViewport(PageInfo,
zoom)`, `viewBoxFromPageInfo` (CropBox ∩ MediaBox), point / rect / quad conversions in
  both directions. Identical to `PDFPageProxy.getViewport` (integration test on rotated.pdf).
- **Store** (`src/stores/editor-store.ts`): `createEditorStore()` / `editorStore` /
  `useEditorStore`; state `status`, `loadingFileName`, `error`, `document` (meta + engine
  state, no bytes), `currentPage`, `zoom`, `fitMode`, `navigation`, `sidebarOpen`;
  `selectEditingAvailability` (password-protected or engine-unsupported → view only).
- **UI** (`src/app/App.tsx`, `src/features/toolbar/{TopBar,StatusBar}.tsx`,
  `src/features/document/{UploadScreen,DocumentNotices}.tsx`, `src/components/ui/`
  button / input / alert / dialog, `src/lib/utils.ts` `cn()`).
- **Tests**: unit (validation, limits, viewport, zoom, store, loader, render queue, engine
  client), jsdom component tests (`UploadScreen`, `PasswordDialog`), integration
  (`tests/integration/engine-client.test.ts`: real engine over the worker protocol and
  viewport vs PDF.js), e2e `tests/e2e/viewer.spec.ts` (asserts no request leaves
  127.0.0.1:4173 and no page errors).
- Not covered by an automated test: canvas release far offscreen and lazy rendering with
  many pages (no large fixture yet; chunk F adds the 100-page perf smoke test).

### As implemented in C

- **Pure geometry and hit testing** (`src/features/editor/text-units.ts`):
  `buildOverlayUnits(model, granularity)` turns the engine's words / lines / blocks into
  `OverlayUnit`s in PDF user space, in paint order. Upright text uses the engine bbox as its
  quad; other angles get an oriented rectangle around the glyph quads along the run angle
  (`orientedQuad`), so 45° text is a rotated box. `hitTest(units, point)` (convex
  point-in-quad; the smallest unit wins, then the topmost) runs in **PDF user space**: the
  pointer is converted with `viewportToPdfPoint`, so zoom, /Rotate and CropBox offsets need
  no special cases. `unitCssBox(unit, viewport)` gives the CSS box (top-left corner,
  width, height, clockwise rotation around the top-left corner) and its axis-aligned
  bounds. Also `selectionLabel`, `blockedReason` (document reason > page reason > unit
  reason), `displayFontName` (drops the subset prefix).
- **Overlay** (`src/features/editor/TextOverlay.tsx`): one absolutely positioned layer
  (`inset-0`) per page above the canvas, with a single pointer handler (move / leave /
  click / double-click) and hit testing; it draws only the hover box and the selection box
  (`pointer-events: none`), plus a popover for unsupported text. Wheel events are not
  handled, so scrolling is unchanged. `PageView` loads `session.pageModel(i)` once the page
  is within one viewport height and gets the `PageInfo` (CropBox, MediaBox, /Rotate) from
  `session.engine.info.pages`; the viewport is `pageViewport(pageInfo, zoom)`.
- **Unsupported text**: units whose `editable` is not `true`, units on a page with a
  page-level problem, and every unit of a document that cannot be edited (password, engine
  failure, encryption; `selectEditingAvailability`) get a hatched grey hover style and the
  `not-allowed` cursor. Click or double-click shows the reason in a popover next to the unit
  and in the status bar, and never selects. A click on a non-editable page outside any unit
  shows the reason in the status bar only. Image-only pages have no units (the B badge stays).
- **Store** (`src/stores/editor-store.ts`): `granularity` ('word' | 'line' | 'block',
  default 'line'), `mode` ('select' | 'edit'), `selection` (`{ pageIndex, unitId,
granularity, label }`), `hover` (`{ pageIndex, unitId, editable }`), `editingTargetId`,
  `notice` (`{ pageIndex, unitId | null, message }`). Actions: `setGranularity` (clears the
  selection), `setHover` (no-op when unchanged), `selectUnit` (leaves edit mode unless the
  unit is the one being edited), `beginEdit` (double-click: selects, `mode = 'edit'`,
  `editingTargetId = unitId`), `showNotice`, `clearSelection`. `documentLoaded` and
  `closeDocument` clear the selection state (the granularity is kept). **Chunk D** renders
  the editor when `mode === 'edit'`, using `editingTargetId` and the unit's spans from
  `session.pageModel(selection.pageIndex)`.
- **Escape** (`src/features/editor/use-selection-shortcuts.ts`, mounted by `Viewer`):
  clears the selection, the edit intent and any notice in one step; ignored when the
  target is an input, textarea, select or contentEditable (`isTextInputTarget`, reusable
  by chunk E). Chunk D may make the first Escape cancel the editor only.
- **UI**: `GranularityControl.tsx` (Word / Line / Block toggle group in the top bar,
  `data-testid="granularity-<g>"`); status bar `selection-status` shows e.g.
  "Line selected · Helvetica 12pt" (" · Editing" in edit mode) or "Not editable: <reason>"
  (`data-state` = none | selected | editing | unsupported).
- **Test ids**: `text-overlay` (`data-page-index`, `data-unit-count`, `data-granularity`),
  `hover-box` / `selection-box` (`data-unit-id`, `data-kind`, `data-editable`,
  `data-editing`, `data-pdf-bbox` = "x,y,width,height" in PDF user space),
  `unsupported-popover`.
- **Tests**: `src/features/editor/text-units.test.ts` (units, oriented quads, hit testing
  through the viewport at /Rotate 0/90/180/270 with a CropBox offset and zoom 50/100/200%,
  CSS boxes at those zooms and rotations), `src/features/editor/TextOverlay.test.tsx`
  (jsdom: hover, click, double-click, Escape, unsupported popover, document reason),
  store selection tests in `src/stores/editor-store.test.ts`, e2e
  `tests/e2e/selection.spec.ts` (simple.pdf hover / select / granularity / zoom alignment /
  double-click / Escape; rotated.pdf /Rotate 90 + CropBox alignment and the 45° box;
  type3.pdf and form-xobject.pdf explanations; image-only.pdf has no units; no off-origin
  requests). The e2e alignment check restates the viewport transform independently and
  compares the selection box's DOM rect with its `data-pdf-bbox` within 1 px.
- Not covered: keyboard access to text units (units are pointer-only in this chunk; chunk E
  adds shortcuts), and a selection on a page whose canvas was released (the overlay keeps
  working, it does not depend on the canvas).

### As implemented in D

- **Store** (`src/stores/editor-store.ts`), new state: `tool` ('select' | 'edit' | 'add'),
  `textStyle` (style for new text), `ops` (ordered `EditOperation[]`, ids `op-<n>` from
  `nextOpId`, stable across edits and history), `history` (`past` / `future` snapshots of
  the op list; op objects are shared immutably, never bytes), `savedOps` + `dirty`
  (`markSaved()` for chunk E), `gesture` (op list before a drag / resize), `draft` (the
  inline editor's working copy: `op`, `committed`, `originalText`, `base`, `error`,
  `notice`), `opIssues` (engine issues of the latest preview by op id), `processing`
  (`idle | applying | error` + message). `TextSelection` gained `opId` (an edited / added
  element is selected) and `element` (`text`, `spans`, `base`: what the commands need, so
  no engine round trip). Actions: `openDraft`, `updateDraft`, `setDraftStatus`,
  `cancelDraft`, `commitDraft` (one entry per editor session; unchanged text => no entry;
  an emptied replace becomes a delete op with the same id; emptied added text is removed;
  blocked while `draft.error`), `commitOps`, `deleteSelection`, `applyStyleToOp`,
  `beginGesture` / `updateGesture` / `endGesture` / `cancelGesture` (one entry per gesture,
  none when nothing changed), `undo` / `redo` (close the editor and clear the selection),
  `setOpIssues`, `setProcessing`, `setTool`, `setTextStyle`. Any new entry clears redo.
  `selectCanUndo`, `selectCanRedo`, `opErrors`.
- **Pure modules** (`src/features/editor/`): `edit-ops.ts` (op builders; targets are the
  unit's own glyph spans, so duplicates are distinct; `textBaseOf` = first glyph origin,
  run angle, original style with bold / italic guessed from the font name;
  `effectiveStyle`; `claimedSpans` / `spansOverlap`; colour helpers), `edit-geometry.ts`
  (element box from origin / angle / metrics with the engine's `LINE_HEIGHT`, drag
  constraint `constrainDelta` against the CropBox ∩ MediaBox, resize limits `rayExit` /
  `maxWidthWithinPage` / `resizedWidth`, `originForClick`), `text-css.ts`.
  `describeFontName` moved to `src/lib/pdf/fonts/font-names.ts` (pure; re-exported by
  `fallback.ts`) so the UI bundle does not load fontkit.
- **Commands** (`edit-commands.ts`): `openEditorForSelection` (double-click, Edit tool
  click, Enter), `startAddText` (Add tool click; the click is the top-left corner, text is
  upright for the page /Rotate), `applyFormatting` (draft → part of the session; selected
  op → one entry; selected original text → a replace op with the same text, one entry;
  nothing selected → `textStyle`), `setWrap`.
- **Overlay** (`TextOverlay.tsx`): units whose glyphs are claimed by a replace / delete op
  are hidden (not selectable); replace / add ops are hit-testable elements (selecting
  one sets `opId`; editing it modifies the same op). Renders the `InlineEditor` for a
  draft on its page and the `ElementFrame` (drag handle; resize handle for ops) for the
  selection. Clicks are ignored while a draft or gesture is open.
- **Element geometry** (`use-op-elements.ts`, `op-layout.ts`): each text op is measured
  through the engine (`planFont` + `measure`, cached per engine and request; wrapped text
  uses the engine's `layoutLines` with per-character widths). Until measured, the box is
  estimated from the text.
- **Inline editor** (`InlineEditor.tsx`): a textarea positioned and rotated with the
  element / unit box, font family / size / weight / slant / colour from the effective
  style (Liberation faces declared with `@font-face` in `index.css`), `field-sizing:
content`; fixed width and soft wrap when the box wraps. Ctrl/Cmd+Enter, Confirm or a
  pointerdown outside `[data-editor-chrome]` (the editor and the edit toolbar) confirm;
  Escape / Cancel close without changes (the selection stays; a second Escape clears
  it); Enter inserts a line break. While typing, a debounced `planFont` shows the
  fallback notice (`font-notice`) or blocks confirming when no font has a glyph
  (`editor-error`).
- **Drag / resize** (`ElementFrame.tsx`): pointer listeners on `window`; the drag offset is
  converted to PDF user space and clamped so the element's bounds stay on the page; resize
  changes `box.width` (wrap on unless the user turned it off) between one em and the page
  edge along the baseline. Moving original text creates a replace op with the same text
  and a new origin (the new op is selected at gesture start). Font size is never changed
  by a resize.
- **Preview** (`preview.ts`, `PreviewController`, one per session, created by `Viewer`):
  200 ms after the op list changes (not during a gesture) it calls `engine.apply(ops)` in
  the worker, opens the bytes with PDF.js and gives the pages that carry ops a
  `PreviewSource` (`PageView` renders them from it, `data-preview="edited"`); other pages
  render from the original. The per-page key is a hash of that page's ops, so unchanged
  pages keep their canvas. Ops with error issues are marked invalid (issues in
  `opIssues`), left out and the rest applied again; a document-level failure keeps the
  last good preview and sets `processing` to error. At most two preview PDF.js documents
  stay alive. On simple.pdf an apply + reopen is well under a second, so the HTML editor
  is only shown while typing. Thumbnails keep rendering the original (chunk E may switch
  them).
- **Toolbar** (`src/features/toolbar/EditToolbar.tsx`, second row under the top bar,
  `data-editor-chrome`): tools (`tool-select|edit|add`), `undo`, `redo`,
  `delete-selection`, family (`family-original|sans|serif|mono`; Original only for
  replacements), size (`font-size`, `font-size-decrease|increase`), `bold`, `italic`,
  `text-color` (applied on the native change event), `wrap`, `preview-status`
  (`data-status`). `EditIssues` lists the selected op's engine issues (`op-issue`,
  `data-code`: FONT_FALLBACK, OVERLAP, OVERFLOW, OUTSIDE_PAGE warnings; errors as "This
  edit cannot be applied").
- **Shortcuts** (`use-selection-shortcuts.ts`, `editShortcut`): Escape, Delete / Backspace
  (delete selection), Enter (edit selection), Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y;
  ignored in inputs, text areas, selects, contentEditable and dialogs.
- **Unsaved changes**: `useBeforeUnload(dirty)` (`src/hooks/use-before-unload.ts`) and
  `UnsavedChangesDialog` (`src/features/document/`), shown by `App` before opening
  another file (picker or drop) or closing while dirty.
- **Test hook** (`test-hooks.ts`): with `?e2e` in the URL, `window.__pdfEditorTest`
  exposes `exportBytes()` (engine apply of the pending ops, as a number array) and `ops()`.
  Chunk E's download replaces the export part.
- **Tests**: unit `src/stores/editor-history.test.ts` (sessions, gestures, undo / redo of
  every change kind, redo cleared, dirty, no bytes in history),
  `src/features/editor/edit-ops.test.ts`, `edit-geometry.test.ts`,
  `use-selection-shortcuts.test.ts`, `preview.test.ts`, jsdom `InlineEditor.test.tsx`,
  `src/features/toolbar/EditToolbar.test.tsx`; integration
  `tests/integration/ui-edit-ops.test.ts` (UI-built ops through the real engine, duplicate
  targets, store session + formatting + move + add, wrapped measuring); e2e
  `tests/e2e/editing.spec.ts` (edit / delete / add / formatting / drag / resize / moving
  original text / fallback notice and blocked glyphs / unsaved-changes dialog and
  beforeunload, undo / redo, exported bytes checked with PDF.js and pdf-lib in Node, no
  off-origin requests). `selection.spec.ts`: the first Escape after a double-click now
  closes the editor, the second clears the selection.
- Known limits: a unit partly covered by an op (e.g. a line after editing one of its
  words) is hidden at that granularity; switch to word granularity to select the rest.
  An invalid op keeps its element box while the preview shows the original glyphs; its
  error is listed when it is selected. Element boxes of wrapped text use per-character
  widths (kerning ignored); the preview itself is exact.

### As implemented in E

- **Export pipeline** (`src/features/export/export-pipeline.ts`, pure): `buildExport` →
  no ops: the original bytes (`session.originalBytes()`), unchanged, no engine call; with
  ops: `engine.validate` (error issues → `blocked` with one `ExportProblem` per issue:
  `describeOp` subject such as 'Edited text “…” (page 2)' or 'Document', code, message) →
  `engine.apply` on the original bytes in the worker (error issues → `blocked`; null or
  empty bytes → `failed`; thrown errors → `failed`) → `countPages(bytes)` with an
  independent parser (PDF.js on the main thread, from a copy) must equal the document's
  page count, otherwise `failed`. Warnings are returned with the bytes.
- **Export flow** (`export-controller.ts`, `createExportController(deps)`, its own vanilla
  Zustand store, so the bytes never enter the editor store or history): steps `idle →
[confirm-signed] → running → ready (file name, optional preview) → idle`, or `blocked` /
  `failed`. `start()` ignores repeats while busy and during a gesture, commits an open
  inline editor first (a blocked draft fails with its reason), asks for confirmation on a
  signed document **only when there are edits**, and drops results for a document that
  was closed meanwhile. A blocked export calls `focusOp` for the first op (navigate +
  select; replace ops get their base from `session.pageModel`). `download(name)` sanitises
  the name, downloads, calls `markSaved(exportedOps)` (the store's `markSaved` now takes the
  exported op list, so edits made during the export stay dirty), shows a toast and records
  `saved` for the status bar. Browser wiring and the singleton `exportController` live in
  `browser-export.ts` (`countPagesWithPdfjs`, `downloadBytes`, `focusOp`).
- **File names** (`filename.ts`): `defaultExportFileName(original)` = last path segment,
  `.pdf` stripped case-insensitively, cleaned, `-edited.pdf`; `sanitizeFileName(input,
fallback)` for typed names: NFC, tabs / line breaks → space, C0 / C1 controls, bidi
  overrides / isolates, zero-width characters and BOM removed, `\ / : * ? " < > |` → `_`,
  leading dots and trailing dots / spaces trimmed, Windows device names prefixed with `_`,
  at most 120 code points (no split surrogate pairs), exactly one `.pdf`, fallback when
  empty. Unicode letters are kept.
- **Download** (`download.ts`): Blob (`application/pdf`) + object URL + temporary hidden
  `<a download>`; the URL is revoked 1 s after the click.
- **Dialogs** (`ExportDialogs.tsx`, mounted by `App`): `signed-export-dialog`
  (`signed-cancel` / `signed-confirm`), `export-error-dialog` (`export-problem` with
  `data-op-id` / `data-code`, or `export-error`; `export-error-close`), `export-dialog`
  (`export-file-name` prefilled and base name selected, `export-warnings`,
  `export-cancel`, `export-preview-toggle`, `export-download`), `toast` (4 s), and
  `export-progress` over the workspace while running. **Preview export**
  (`ExportPreview.tsx`) opens the exported bytes with PDF.js in the dialog
  (`export-preview`, `data-page-count`; pages `export-preview-page` rendered lazily at
  560 px, `data-rendered`), read-only; the loading task is destroyed and canvases released
  when it closes.
- **Shortcuts** (`src/features/editor/use-selection-shortcuts.ts`): one global handler,
  `useKeyboardShortcuts({ onOpen, onExport })`, mounted by `App` (replaces
  `useSelectionShortcuts` in `Viewer`). `resolveShortcut(event)` → `{ kind: 'run',
shortcut }`, `{ kind: 'suppress' }` (only `preventDefault`) or null. App shortcuts
  (Ctrl/Cmd+O open, +S export, += / ++ zoom in, +- zoom out, +0 reset) run everywhere
  except dialogs, where they are only suppressed; they always prevent the browser
  default; save / zoom do nothing without a document. Editing shortcuts (`editShortcut`:
  Ctrl+Z, Ctrl+Shift+Z / Ctrl+Y, Delete / Backspace, Enter, Escape) never fire in inputs,
  text areas, selects, contentEditable or dialogs, so Ctrl+Z in the inline editor is the
  text field's own undo. Ctrl+S inside the inline editor commits it and exports.
- **UI shell**: `TopBar` (thumbnail toggle `sidebar-toggle`, app name, Open PDF, file name
  - `dirty-indicator`, size, granularity, `undo` / `redo` (moved from the edit toolbar),
    `download` "Download PDF" with spinner, close); `EditToolbar` (Select / Edit / Add text
    tools, `delete-selection`, family, size, bold, italic, colour, wrap); `StatusBar`
    (page navigation, selection status, `edit-status` with `data-state` none | unsaved |
    saved | processing | error from the pure `src/features/toolbar/edit-status.ts`;
    it wraps `preview-status` (`data-status`, used by the D tests); zoom −, %, +, fit width,
    fit page, `zoom-reset`). Tooltips: `Hint` (`src/components/ui/tooltip.tsx`, radix
    Tooltip with its own provider, shortcut shown as `kbd`; `wrap` for radix toggles so
    their `data-state` is kept; tooltips never take pointer events, see `index.css`). Icon
    buttons keep their `aria-label`; `title` attributes on buttons were replaced by hints.
    The sidebar has a "Pages" header with the count.
- **Preview sharing**: `usePreviewController(session)` (`src/features/editor/use-preview.ts`)
  is created in `App` and passed to `Viewer` and `ThumbnailSidebar`; thumbnails of edited
  pages render from the preview source (`data-preview`, `data-rendered`).
- **Test hook**: `exportBytes()` is kept (the D editing tests inspect the engine output
  without a download); `commitOps(ops)` was added to inject an op the UI cannot build (an
  engine-rejected one).
- **Tests**: unit `src/features/export/filename.test.ts`, `export-controller.test.ts`
  (no-edit identity without engine call, validate + apply + page-count check, blocked by
  validation with focus, null bytes with / without issue, page-count mismatch, unparsable
  output, worker failure, missing engine, signed confirm / cancel, signed without edits,
  open editor committed / blocked draft, edits after export stay dirty, busy and closed
  document), `download.test.ts`, `src/features/toolbar/edit-status.test.ts`,
  `use-selection-shortcuts.test.ts` (key mapping, text-field and dialog guards, the hook:
  handlers, `preventDefault`, Ctrl+Z in a text area untouched); e2e
  `tests/e2e/export.spec.ts` (button download of simple.pdf checked with the project engine,
  PDF.js and the raw decoded-stream scan, default name, dirty / status / toast; Ctrl+S from
  inside the editor with edits on pages 1 and 3 of multipage.pdf and a custom Unicode name;
  no-edit download byte-identical to the fixture; signed.pdf confirmation and cancel;
  engine-rejected op blocks with its reason and is selected; preview export then cancel /
  download; Ctrl+O file chooser, Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z, Ctrl+= / Ctrl++ / Ctrl+-
  / Ctrl+0, Ctrl+Z inside the editor; sidebar collapse; no off-origin requests, no page
  errors). Downloads are saved under `test-results/`.
- Not covered: the browser's own zoom / save being suppressed is asserted via
  `defaultPrevented` in unit tests only (headless Chromium has no browser UI); the toast's
  auto-dismiss timing.

### As implemented in F

- **CSP** (`scripts/csp-policy.ts`: `CSP_DIRECTIVES`, `META_CSP`, `HEADER_CSP`): a
  build-only Vite plugin in `vite.config.ts` (`contentSecurityPolicy`, `apply: 'build'`)
  injects `<meta http-equiv="Content-Security-Policy">` as the first element of `<head>`;
  `preview.headers` sends `HEADER_CSP` (adds `frame-ancestors 'none'`, which a meta policy
  ignores), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. The dev
  server has no CSP (React Fast Refresh needs an inline preamble).
- **CSP guard for every e2e spec** (`tests/e2e/csp-guard.ts`, `watchCsp(page)`): records
  `securitypolicyviolation` events (init script) and every console message mentioning the
  Content Security Policy (page and workers); each spec's `afterEach` requires none.
- **Shipped PDF.js assets** (`scripts/copy-pdfjs-assets.mjs`): no longer copies
  `standard_fonts/LiberationSans-*.ttf` + `LICENSE_LIBERATION` (Liberation **1.07, GPL-2.0
  with a font exception**; PDF.js only fetches them when `useSystemFonts` is false, never in
  a browser) nor `wasm/quickjs-eval.*` (the scripting sandbox's JS engine; the app never
  runs PDF JavaScript). The plan's earlier note that pdfjs-dist ships "OFL (Liberation)"
  was wrong for those files.
- **Untrusted input**: no scripting manager / sandbox / annotation layer / XFA is ever
  created (`pdfjs.ts` renders to canvas only, `enableXfa: false`); verified in the build
  (no `pdf.sandbox` / QuickJS code in `dist/assets`).
- **Performance**:
  - `PdfLibDocument.verify` skips re-extraction for unedited pages whose decoded content
    bytes are identical in the output (`sameContent`); any other page is still compared
    glyph by glyph.
  - `readPageMeta` (load-document.ts) requests the page sizes concurrently.
  - Thumbnails release their canvas beyond three sidebar heights (`RETAIN_MARGIN`), like
    the main pages.
  - Vendor code split into `pdfjs`, `react` and `vendor` chunks
    (`build.rolldownOptions.output.codeSplitting.groups`); no chunk warning remains
    (index 97 kB, vendor 134 kB, react 218 kB, pdfjs 443 kB; the engine worker, 1.2 MB, is
    a separate worker bundle).
- **Large document**: `buildLargeDocument()` / `buildPageCountDocument(n)` in
  `scripts/fixtures/build-fixtures.ts` (not part of `buildFixtures`; generated on the fly by
  the tests, never committed): 100 pages, each with text and its own incompressible
  384×384 RGB image, 44,283,675 bytes (about 42 MB).
- **Measured** (this machine, Chromium headless via Playwright, preview build; single
  runs): 100 placeholders shown 1.13 s after choosing the file, first page rendered 1.18 s,
  engine text model ready 1.35 s; edit preview of page 50 (apply + reopen + render) 0.96 s;
  export (validate + apply + page-count check) 1.01 s; at most 4 page canvases and 14
  thumbnail canvases alive while scrolling through all 100 pages. Node engine: open 71 ms,
  apply 278 ms (repeat 190 ms; before the verification change 427 / 249 ms).
- **Tests**: e2e `tests/e2e/security.spec.ts` (meta + header policy; inline script and
  string evaluation refused and seen by the guard; PDF.js worker + qcms wasm + ICC + a
  predefined CMap + embedded font + engine worker + fallback font fetch under the CSP with
  no violations, no failed responses and no request for the excluded Liberation 1.07
  files; a PDF with OpenAction / page AA JavaScript, an external URI link, a Launch action
  and an attachment stays inert: no anchors, no dialogs, no popups, no navigation, no
  request to the external host), `tests/e2e/performance.spec.ts` (open / first render /
  engine timings and bounded page + thumbnail canvases while scrolling the 100-page
  document, edit + export of page 50 verified with pdf-lib and PDF.js in Node, 51 MB file
  rejected, 101 pages rejected and 100 accepted, workers terminated on replace and close,
  counted with `page.workers()`); integration `tests/integration/large-document.test.ts`
  (one edit on the large document; the 99 other pages keep byte-identical content).

### As implemented in G

- **E2E coverage** of the ticket flows: launch, upload (picker, and drag and drop new in
  `viewer.spec.ts`), render, select, edit, format, reposition, add, delete, undo / redo,
  zoom / navigation, download, reopening the exported PDF in Node (engine, PDF.js, raw
  stream scan), unsupported structures (Type3, Form XObject, and new: `/ActualText` / `/Alt`
  and Identity-H without ToUnicode in `selection.spec.ts`; encrypted, corrupt, not-a-PDF,
  image-only, signed in `viewer.spec.ts`), no off-origin requests and no CSP violations in
  every spec.
- **Integration**: new rotated-page test in `tests/integration/ui-edit-ops.test.ts`
  (editor session + add tool through the store on the /Rotate 90 + CropBox page; PDF.js
  origin and direction checks; pixels unchanged outside the edited regions). The
  rendered-page comparisons outside edited regions from A2 are in
  `tests/integration/editing.test.ts` (`expectPixelsOnlyChangedInside`).
- **Licence audit**: `scripts/license-audit.mjs`, `npm run license:check` (copies the PDF.js
  assets, then audits). Production dependencies: resolved from package.json
  `dependencies` through the installed tree (Node resolution), `license` field of each
  package.json against the allowlist. Assets: every file under `public/` must match a known
  asset group with an allowed licence and its licence text; GPL-family licence texts fail.
  Result: 94 packages (84 MIT, 6 0BSD, 2 Apache-2.0, 1 ISC, 1 MIT AND Zlib), 207 asset
  files, OK.
- **Screenshots**: `tests/e2e/screenshots.spec.ts` (skipped unless `SCREENSHOTS=1`; run with
  `npm run docs:screenshots`) writes `docs/screenshots/upload.png`, `editor.png`,
  `editing.png` at 1440×900.
- **README.md**: overview, architecture, prerequisites, install / run / build / preview,
  test commands, supported and unsupported structures, limitations, privacy and security,
  licensing.

### Fix round 1 (independent review)

- **Undecodable unedited pages** no longer block export: `PdfLibDocument.sameContent`
  falls back to comparing the encoded stream bytes and `/Filter` / `/DecodeParms`
  (`pageContentStreams` in extract.ts) when a content stream cannot be decoded.
- **Malformed Form XObjects** (undecodable stream in `PdfResources.xobject`, content syntax
  error in `Interpreter.runForm`) are skipped like a missing form; the page's own text
  stays editable and the form stream is copied unchanged. No page warning is added.
- **measure() spacing**: `EngineDocument.measure(text, style, plan, target?)` takes an
  optional `MeasureTarget` (`pageIndex` + `spans`); for a replacement it measures with the
  run's Tc / Tw / Tz through `replacementSpacing()` (font-plan.ts), the same helper
  `planEdits` uses. The client, the RPC request and `op-layout.ts` pass the target.
- **Export during edits**: when the ops changed while the export ran, the ready dialog
  lists `EDITS_DURING_EXPORT_WARNING` (the file holds the snapshot; the edits stay unsaved).
- **File names**: the base is capped at 120 code points **and** 200 UTF-8 bytes
  (`MAX_BASE_BYTES`, whole code points only); Windows device names are reserved before the
  first dot (`aux.final` → `_aux.final.pdf`).
- **Tokenizer**: an unescaped CR or CRLF inside a literal string reads as one LF.
- **Tests**: integration (damaged page 2 stream, broken forms, OVERLAP / OVERFLOW,
  letter-spaced measure vs export), unit (controller warning, file names, tokenizer, RPC
  target), e2e (font family Original → Serif; overlap warning shown to the user).
- **Not changed (noted)**: `codesInUse` in font-plan.ts still scans the whole document.

## Chunks (one implementer session each)

- **A0 – tooling (M1, partial)**
  - package.json with pinned versions, strict tsconfig, ESLint flat config, Prettier.
  - Vitest projects `unit` and `integration`; Playwright running against build + preview on
    127.0.0.1:4173.
  - Vite + React + Tailwind placeholder; pdfjs asset copy script; Liberation fonts with OFL.
  - Proof: typecheck, lint, test and build pass.
- **A1 – M0 part 1**
  - Deterministic fixture generator (`npm run fixtures`, output committed under
    `tests/fixtures`). Fixtures:
    - simple; multipage; embedded TTF subset; fragmented text (TJ with kerning, a word split
      over 3 Tj); duplicates; coloured background; images
    - rotated (/Rotate 90 plus a CropBox offset)
    - encrypted (RC4 40-bit R2 in JS using node:crypto md5, password `test`)
    - corrupt (truncated), image-only, signed (/Sig field with /V)
    - Type3, Form XObject used on 2 pages, Identity-H, ActualText
    - all with fixed dates
  - Tokenizer, interpreter, font model, extraction and grouping, with unit tests and an
    integration test that cross-checks bboxes against PDF.js.
- **A2 – M0 part 2 + M5**
  - `apply.ts`, `gc.ts`, font reuse and fallback, `validate.ts`, `detect.ts`, integration
    tests.
  - `docs/pdf-engine-decision.md` with the actual PoC results.
  - **Gate:** if replacement fails on the fragmented, embedded-font or rotated fixtures,
    escalate before any UI work.
- **B – M2**
  - Upload by drag-drop and picker, with validation: `%PDF-` header, 50 MB limit, 100-page
    limit.
  - Password prompt for encrypted files (no bypass).
  - PDF.js viewer: local worker and assets, lazy and cancellable rendering, thumbnails,
    navigation, zoom, fit width, fit page, reset.
  - Error states for invalid, corrupt, image-only and unsupported files.
- **C – M3**
  - Engine worker and client; coordinate conversions through the PDF.js viewport transform
    (rotation, CropBox, zoom).
  - Overlay with hover, click select, double-click edit and Escape.
  - Word / line / block granularity; disabled units show their reason.
- **D – M6 then M4**
  - Zustand store with undo/redo as op-list snapshots: one entry per edit session or drag, no
    PDF bytes in history. Dirty state, beforeunload.
  - Inline editor: modify, confirm, cancel, delete, add.
  - Formatting: family, size, colour, bold, italic.
  - Drag, resize handles, page-bounds constraints, optional wrapping, overflow and overlap
    warnings, font fallback notice.
- **E – M7 + M8**
  - Export: validate, apply, reparse, then download `<name>-edited.pdf` (customisable name).
    Optional preview. Signed-file confirmation. Unsafe edits block export.
  - Top toolbar, edit toolbar, collapsible thumbnail sidebar, status bar.
  - Shortcuts that ignore text inputs and contentEditable.
- **F – M9**
  - Production CSP via a build-only Vite plugin:
    `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:;
style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob: data:;
connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'`.
  - Canvas-only annotation rendering (`AnnotationMode.ENABLE`, no annotation-layer DOM, so no
    clickable links).
  - Object URL cleanup, worker and document disposal, perf smoke test (100 pages / ~50 MB).
- **G – M10 e2e + M11**
  - Playwright e2e against `vite preview`, screenshots in `docs/screenshots`, README, license
    audit.

## Test plan

- **Unit** (`src/**/*.test.ts`, `tests/unit`):
  - tokenizer: strings, escapes, hex, inline images, comments
  - interpreter: each text and CTM operator
  - font model: WinAnsi, Differences, ToUnicode bfchar/bfrange, Identity-H
  - TJ removal adjustment (Tc, Tw, Tz)
  - word / line / block grouping
  - matrix and viewport conversions at 0/90/180/270 with a CropBox offset, and zoom
  - font reuse decision and fallback choice
  - undo/redo and coalescing
  - filename sanitising and input validation
- **Integration** (`tests/integration`, Node):
  - Operations: replace, delete, add; shorter and longer replacements; several edits on one
    page; edits across pages; one occurrence among duplicates; partial-run edit that keeps
    neighbours; fragmented TJ / split Tj.
  - Fonts and structures: embedded font reused vs fallback with notice; Identity-H; rotated
    page; Form XObject rejected (shared resource untouched); Type3, ActualText and encrypted
    rejected; corrupt file gives a clear error; signed file gives a warning; image-only has no
    runs.
  - Every case is verified by:
    - PDF.js extraction: old text absent at its bbox, new text present
    - a raw scan of all decoded streams: old string absent (the "not merely hidden" regression)
    - page count, size, rotation and image count preserved
    - a pixel diff with @napi-rs/canvas outside the padded edit bbox
    - no edits returns identical bytes
- **E2E** (`tests/e2e`, Playwright on the preview build):
  - Flows: launch, upload, render, select, edit, format, reposition, add, delete, undo/redo,
    zoom and navigation, download.
  - Reopen the exported file in Node and inspect its content.
  - Unsupported-structure messages are shown.
  - Only same-origin, blob: or data: requests are made.
  - No CSP violations.

### Scripts

| Script                              | Command                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------ |
| dev / build                         | `vite` / `tsc -b && vite build` (both run `copy-pdfjs-assets.mjs` first) |
| preview                             | `vite preview --host 127.0.0.1 --port 4173 --strictPort`                 |
| typecheck                           | `tsc -b --noEmit`                                                        |
| lint                                | `eslint .`                                                               |
| format / format:check               | `prettier --write .` / `prettier --check .`                              |
| test / test:unit / test:integration | `vitest run` (`--project unit` / `--project integration`)                |
| test:e2e                            | `playwright test`                                                        |
| fixtures                            | `tsx scripts/generate-fixtures.ts`                                       |

## Decisions and assumptions

- Accepted: pako (MIT AND Zlib) and tslib (0BSD) as transitive dependencies of pdf-lib.
- Accepted: the Liberation fonts 2.1.5 (Debian `fonts-liberation`) in `public/fonts/`, with
  `OFL.txt`.
- A signed PDF gets a warning and explicit confirmation before export, not a block.
- Text inside Form XObjects is read-only in v1. Longer replacements are not reflowed (warning
  only).
- Annotations, JavaScript and attachments are left untouched in the output and are never
  executed or rendered interactively.
- shadcn components are written by hand on radix-ui, because the shadcn CLI needs its network
  registry.
- Playwright: use the cached browsers if their revision matches; otherwise
  `npx playwright install chromium` is approved.

## Dependencies (pinned)

**Runtime:**

| Package                  | Version | License    |
| ------------------------ | ------- | ---------- |
| react, react-dom         | 19.3.1  | MIT        |
| zustand                  | 5.1.0   | MIT        |
| pdfjs-dist               | 6.5.438 | Apache-2.0 |
| pdf-lib                  | 1.17.1  | MIT        |
| @pdf-lib/fontkit         | 1.1.1   | MIT        |
| @pdf-lib/standard-fonts  | 1.0.0   | MIT        |
| lucide-react             | 1.88.0  | ISC        |
| radix-ui                 | 1.8.3   | MIT        |
| class-variance-authority | 0.7.1   | Apache-2.0 |
| clsx                     | 2.1.1   | MIT        |
| tailwind-merge           | 3.7.3   | MIT        |

pdfjs-dist ships wasm and assets under BSD (PDFium jbig2, openjpeg), MIT (qcms, quickjs), BSD
(Foxit fonts, Adobe CMaps), CC0 (ICC profiles) and **GPL-2.0 with a font exception**
(Liberation 1.07 in `standard_fonts`, not OFL as first noted). Since chunk F the Liberation
1.07 files and QuickJS are not copied into the app (see "As implemented in F").

**Dev:**

| Package                        | Version | License    |
| ------------------------------ | ------- | ---------- |
| typescript                     | 5.9.3   | Apache-2.0 |
| vite                           | 8.4.1   | MIT        |
| @vitejs/plugin-react           | 6.3.1   | MIT        |
| tailwindcss, @tailwindcss/vite | 4.3.5   | MIT        |
| vitest                         | 5.1.2   | MIT        |
| jsdom                          | 31.0.1  | MIT        |
| @testing-library/react         | 16.3.3  | MIT        |
| @playwright/test               | 1.65.2  | Apache-2.0 |
| @napi-rs/canvas                | 1.2.1   | MIT        |
| eslint                         | 10.16.0 | MIT        |
| @eslint/js                     | 10.0.1  | MIT        |
| typescript-eslint              | 8.74.0  | MIT        |
| eslint-plugin-react-hooks      | 7.1.1   | MIT        |
| globals                        | 17.15.0 | MIT        |
| prettier                       | 3.10.2  | MIT        |
| tsx                            | 4.23.15 | MIT        |
| @types/react                   | 19.3.3  | MIT        |
| @types/react-dom               | 19.3.0  | MIT        |
| @types/node                    | 26.6.11 | MIT        |

## Milestone checklist

- [x] A0 tooling scaffold (typecheck, lint, test and build passed)
- [x] A1 fixtures + extraction (typecheck, lint, test:unit and test:integration passed)
- [x] A2 edit engine + decision doc (M0 gate passed: fragmented, embedded-font and rotated
      replacement verified; typecheck, lint, test:unit, test:integration and build passed)
- [x] B upload + viewer (M2) (typecheck, lint, test:unit, test:integration, build and
      test:e2e passed; module paths in "As implemented in B")
- [x] C selection + coordinates (M3) (typecheck, lint, test:unit, test:integration, build
      and test:e2e passed; module paths in "As implemented in C")
- [x] D store + inline editing (M6, M4) (typecheck, lint, test:unit, test:integration, build
      and test:e2e passed; module paths in "As implemented in D")
- [x] E export + UI shell + shortcuts (M7, M8) (typecheck, lint, test:unit, test:integration,
      build and test:e2e passed; module paths in "As implemented in E")
- [x] F performance + security (M9) (typecheck, lint, format:check, test:unit,
      test:integration, build, test:e2e passed; module paths in "As implemented in F")
- [x] G e2e, screenshots, README (M10, M11) (test:e2e and license:check passed; README.md,
      docs/screenshots; module paths in "As implemented in G")

### Final checklist

- [x] Genuine content-stream editing, GC full rewrite, verification of the output
- [x] Upload limits (50 MB, 100 pages) enforced with clear errors (e2e)
- [x] Production CSP (meta + preview header), zero violations across the e2e suite
- [x] No off-origin requests in any e2e test; no telemetry, no storage
- [x] PDF JavaScript, links, launch actions and attachments inert (e2e)
- [x] Workers, PDF.js loading tasks, preview documents and object URLs released
- [x] 100-page / ~42 MB performance smoke test with bounded canvases
- [x] Licence audit passing (`npm run license:check`); GPL Liberation 1.07 from pdfjs-dist
      not shipped
- [x] README, screenshots, engine decision document
