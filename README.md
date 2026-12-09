# PDF Editor

A browser-only PDF text editor. You open a PDF, select text on the page, change, restyle,
move, add or delete it, and download a new PDF. The editing is genuine: the original glyphs
are removed from the page's content stream and the new text is written as real PDF text
operators. The editor never uses white boxes, masks, overlays, annotations, rasterisation or
incremental updates.

Everything runs locally in the browser. There is no server component, the PDF never leaves
the machine, and the app makes no network requests other than to its own origin.

![Upload screen](docs/screenshots/upload.png)
![A document open in the editor](docs/screenshots/editor.png)
![Editing a line inline, with the formatting toolbar](docs/screenshots/editing.png)

## Features

- Open a PDF by drag and drop or with the file picker (up to 50 MB and 100 pages).
  Password-protected PDFs open view-only after you enter the password.
- Viewer: lazy, cancellable page rendering, thumbnails, page navigation, zoom (25%–400%),
  fit width, fit page.
- Select text by word, line or block. Text that cannot be edited explains why.
- Edit text inline (double-click, the Edit tool or Enter), delete it (Delete / Backspace),
  add new text (Add text tool), change the font family (original, sans, serif, mono), size,
  colour, bold and italic, drag to move, resize the box with optional wrapping.
- Undo / redo for every change. A warning before leaving with unsaved edits.
- The page preview is rendered from the engine's real output, not from an HTML overlay.
- Download as `<name>-edited.pdf` (the name can be changed), with an optional read-only
  preview of the exported file. Signed PDFs ask for confirmation first, because saving
  invalidates the signature.
- Download as images: in the same dialog, choose PNG or JPEG, the current page or all pages,
  and 72, 150 or 300 dpi. One page saves a single image; several pages save a ZIP with one
  image per page. The images are rendered from the same checked export, so they include the
  edits, but they are pictures: their text cannot be searched or selected. Downloading
  images does not mark the edits as saved.
- Keyboard shortcuts: Ctrl/Cmd+O open, Ctrl/Cmd+S download, Ctrl/Cmd+Z undo,
  Ctrl/Cmd+Shift+Z or Ctrl+Y redo, Ctrl/Cmd+= / + / − / 0 zoom, Enter edit, Escape cancel,
  Delete / Backspace delete. Editing shortcuts are ignored while typing in a text field.

## Architecture

- **UI**: React 19, Vite, strict TypeScript, Tailwind CSS v4, components written by hand on
  radix-ui (shadcn style), Lucide icons, Zustand for the editor state (`src/stores/`).
- **Viewer**: PDF.js (pdfjs-dist 6.5) renders pages to canvases. Its worker, wasm decoders,
  CMaps, standard fonts and ICC profile are served from the same origin (`/pdfjs/`, copied
  from `node_modules` by `scripts/copy-pdfjs-assets.mjs`).
- **Engine interface**: `PdfEditEngine` / `EngineDocument` in
  `src/lib/pdf/engine/types.ts` (open, extract a page's text model, plan fonts, measure,
  validate, apply). The engine can be replaced behind this interface.
- **Engine implementation**: pdf-lib for the object model, parsing and writing, plus this
  project's own content-stream tokenizer, interpreter and rewriter
  (`src/lib/pdf/content/`), @pdf-lib/fontkit for font parsing and subsetting.
- **Worker**: the engine runs in a dedicated Web Worker (`src/workers/engine.worker.ts`), one
  per document, behind a promise RPC (`src/lib/pdf/engine/client.ts`). Closing or replacing a
  document terminates its workers.
- **Content-stream editing**: removed glyphs become TJ adjustments so the neighbouring
  glyphs keep their exact positions; replacement text is inserted right after the text
  object it replaces, so it keeps the z-order, transform and clipping; added text goes at the
  end of the page. Unchanged operators are copied byte for byte.
- **Full rewrite with garbage collection**: every export starts from the immutable original
  bytes, applies all edits, deletes every object that is no longer reachable from the
  document trailer (so old text streams and older incremental revisions are dropped) and
  writes a complete new file. The output is re-parsed and verified (page count, sizes,
  rotation, every unedited glyph in place, exactly the new text added) before it can be
  downloaded.
- **Fonts**: the original font is reused only when every character is proven to have a
  glyph in it; otherwise a Liberation font (Sans, Serif or Mono, with real bold and italic
  files) is embedded as a subset and the UI shows a notice. Glyphs are never synthesised.

The engine decision, the alternatives considered and the measured proof-of-concept results
are in [docs/pdf-engine-decision.md](docs/pdf-engine-decision.md). The implementation plan
and per-chunk notes are in [docs/implementation-plan.md](docs/implementation-plan.md).

## Prerequisites

- Node.js 22.13 or newer (`engines` in package.json). Developed and tested with Node 26.6.0
  and npm 11.18.0 on Ubuntu 24.04.5 LTS.
- For the end-to-end tests: Playwright's Chromium (see below).

## Install and run

```sh
npm install
npx playwright install chromium   # only needed for the e2e tests and screenshots
npm run dev                       # http://127.0.0.1:5173
```

Production build and local preview:

```sh
npm run build                     # type-checks, then builds into dist/
npm run preview                   # serves dist/ on http://127.0.0.1:4173
```

`dist/` is a static site; any static file server can host it. The Content Security Policy is
injected into `dist/index.html` as a `<meta>` tag. `npm run preview` also sends it as an HTTP
header together with `frame-ancestors 'none'`, which a `<meta>` policy cannot express; send
the same header from your own server (see `scripts/csp-policy.ts` for the exact strings).

## Tests and checks

| Command                    | What it runs                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run typecheck`        | `tsc -b --noEmit`                                                                         |
| `npm run lint`             | ESLint                                                                                    |
| `npm run format:check`     | Prettier (`npm run format` rewrites)                                                      |
| `npm run test:unit`        | Vitest unit and jsdom component tests                                                     |
| `npm run test:integration` | Vitest integration tests: the real engine on the fixtures, checked with PDF.js and pixels |
| `npm test`                 | both Vitest projects                                                                      |
| `npm run test:e2e`         | Playwright (Chromium) against the production build served by `vite preview`               |
| `npm run license:check`    | licence audit of production dependencies and shipped assets                               |
| `npm run fixtures`         | regenerates the deterministic test PDFs in `tests/fixtures/`                              |
| `npm run docs:screenshots` | regenerates `docs/screenshots/*.png`                                                      |

The e2e suite fails on any request that leaves the app origin, any page error and any
Content Security Policy violation. The performance tests generate a 100-page, about 42 MB
PDF on the fly into `test-results/` (it is not committed).

## Supported PDF structures

- Content streams: a single stream or an array, with the Flate, LZW, ASCII85, ASCIIHex or
  RunLength filters; inline images; marked content without `/ActualText` or `/Alt`.
- Text operators `Tj`, `TJ`, `'` and `"`, with `Tc`, `Tw`, `Tz`, `TL`, `Ts` and render modes
  0–2.
- Simple fonts (Type1, TrueType and the Standard 14, embedded or not) with the Standard,
  WinAnsi or MacRoman encodings, `/Differences` and `/ToUnicode`; Type0 fonts with
  Identity-H and a `/ToUnicode` map.
- `/Rotate` 0, 90, 180 and 270, CropBox and MediaBox offsets, rotated or skewed text.
- Shared content streams and resources (left intact for the other pages that use them).
- Signed documents (a warning and a confirmation; the signature becomes invalid).

## Unsupported (shown with a reason, never edited)

- Type3 fonts.
- Text with `/ActualText` or `/Alt` replacement text.
- Text inside Form XObjects (read-only in this version).
- Vertical writing (Identity-V, WMode 1) and CID CMaps other than Identity-H.
- Fonts without a Unicode mapping, for example Identity-H without `/ToUnicode`.
- Invisible text (render mode 3 or 7, such as OCR layers) and zero font size.
- Editing encrypted / password-protected PDFs (they can be viewed with the password).
- Damaged content streams; files that cannot be parsed open with a clear error.
- Characters that no available font can draw.
- Image-only (scanned) pages have no editable text; they are flagged as image-only.

## Known limitations

- **This is not a redaction tool.** Old text is removed from the page content streams and
  unreachable objects are dropped, but the same text may remain in bookmarks, document
  metadata (Info and XMP), the structure tree, annotations, form fields, embedded files and
  Form XObjects.
- No reflow: a longer replacement in the middle of a line can overlap its neighbours (the
  engine reports an overlap warning on that edit). Text overflowing a box that does not wrap
  gets an overflow warning.
- Word, line and block grouping is heuristic and may not match the visual layout of every
  document.
- Bold and italic of the original font are guessed from its name. When the original font
  cannot draw the new text, a Liberation font is substituted, so the look can change.
  Kerning inside replacement text uses the font's advance widths only.
- A text unit that is partly covered by an edit is hidden at that granularity; switch to
  word granularity to select the rest.
- Saving a signed PDF invalidates its signature.
- Limits: 50 MB per file and 100 pages per document.

## Privacy and security

- **Local only.** Files are read with the File API and processed in the page and in Web
  Workers. There is no backend, no telemetry, no analytics, and no storage of documents
  (no localStorage, IndexedDB or service worker). PDF contents are never logged.
- **No external network.** All code, fonts, CMaps, wasm and ICC files are served from the
  app's own origin. The e2e tests assert that every request stays on the origin (or is a
  `blob:` / `data:` URL).
- **Content Security Policy** in the production build:
  `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:;
style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' blob: data:;
connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'`
  (plus `frame-ancestors 'none'` as a header). No `'unsafe-eval'`: `eval`, `new Function`
  and string timers are refused, as are inline scripts. `'wasm-unsafe-eval'` is needed by
  PDF.js's wasm image and colour decoders. The dev server has no CSP.
- **PDFs are treated as untrusted input:**
  - PDF JavaScript is never executed: PDF.js's scripting sandbox is not used and its QuickJS
    engine is not even shipped (`/OpenAction`, `/AA` and other JavaScript actions are
    ignored).
  - Pages are rendered to a canvas only, without the annotation, text or XFA layers, so
    links, launch actions and form widgets cannot be clicked; XFA is disabled.
  - Attachments are never opened or extracted.
  - The e2e test `tests/e2e/security.spec.ts` opens a PDF with JavaScript actions, an
    external link, a launch action and an attachment and checks that nothing happens.
- **What the app cannot control:** browser extensions can read page content; the operating
  system, the browser and its download manager handle the downloaded file (where it is
  saved, scanned or synced); the dev server (`npm run dev`) runs without the CSP.

## Dependency licensing

`npm run license:check` walks the installed production dependency tree and fails on any
licence outside MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, Zlib, MIT AND Zlib
and OFL-1.1. It also checks every shipped file under `public/` against a table of known asset
licences and fails on GPL-family licence texts. Latest result: 94 production packages (84
MIT, 6 0BSD, 2 Apache-2.0, 1 ISC, 1 MIT AND Zlib), 207 asset files, no failures.

- Main runtime dependencies: React, React DOM, Zustand, radix-ui, clsx, tailwind-merge
  (MIT); pdfjs-dist, class-variance-authority (Apache-2.0); pdf-lib, @pdf-lib/fontkit,
  @pdf-lib/standard-fonts (MIT); lucide-react (ISC).
- Accepted exceptions: pako (MIT AND Zlib) and tslib (0BSD), transitive dependencies of
  pdf-lib; tslib (0BSD) is also used by some radix-ui helpers.
- Shipped assets:
  - Liberation Sans, Serif and Mono 2.1.5, SIL OFL 1.1 (`public/fonts/OFL.txt`);
  - PDF.js runtime assets (`public/pdfjs/`, copied from pdfjs-dist): Adobe CMaps
    (BSD-3-Clause), Foxit standard fonts from PDFium (BSD-3-Clause), JBIG2 decoder (PDFium
    BSD-3-Clause and PDF.js Apache-2.0), OpenJPEG decoder (BSD-2-Clause), qcms (MIT) and an
    ICC profile (CC0-1.0), each with its licence file;
  - not shipped: the Liberation 1.07 fonts bundled in pdfjs-dist's `standard_fonts`
    (GPL-2.0 with a font exception; PDF.js only uses them when system fonts are disabled,
    which never happens in a browser) and the QuickJS scripting engine.
