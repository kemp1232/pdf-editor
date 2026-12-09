# PDF engine decision

Status: decided (chunk A2, Milestone 0 gate), 2026-12-07.

The editor runs entirely in the browser. It edits text genuinely: the original glyphs are
removed from the content stream operators and the replacement is written as real text
operators. It never uses masks, white boxes, overlays, annotations, rasterisation or
incremental updates.

## Decision

- **Editing engine:** pdf-lib 1.17.1 (object model, parsing, writing, font embedding) plus our
  own content-stream tokenizer, interpreter and rewriter (`src/lib/pdf/content/`).
- **Fonts:** @pdf-lib/fontkit 1.1.1 parses embedded font programs and subsets the fallback
  fonts. @pdf-lib/standard-fonts 1.0.0 supplies the Standard-14 metrics and encodings.
- **Fallback fonts:** Liberation Sans, Serif and Mono 2.1.5 (SIL OFL 1.1), served from
  `/fonts`.
- **Viewer and independent checker:** pdfjs-dist 6.5.438 renders and extracts text. The tests
  use it to verify every edit independently of the engine.
- **Interface:** the engine sits behind `PdfEditEngine` / `EngineDocument`
  (`src/lib/pdf/engine/types.ts`), so it can be replaced. The current implementation is
  `createPdfLibEngine()` / `openPdfLibDocument()` in `pdflib-engine.ts`.
- **Browser-only:** there is no server component. All parsing, editing and verification run
  locally (in a Web Worker from chunk C on).

## Libraries evaluated

| Library                         | Role                                            | Outcome                                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pdf-lib 1.17.1 (MIT)            | Parse, modify and write PDFs; embed TTF subsets | **Chosen.** Pure JS, runs in the browser. It has no text-editing API, so text editing is built on its object model.                                                                                                    |
| pdfjs-dist 6.5.438 (Apache-2.0) | Rendering and text extraction                   | **Chosen** for viewing and as the independent extractor and renderer in tests. It cannot write PDFs.                                                                                                                   |
| @pdf-lib/fontkit 1.1.1 (MIT)    | Font parsing and subsetting                     | **Chosen.** Proves glyph existence in embedded FontFile2 programs and subsets the Liberation fallback fonts.                                                                                                           |
| Apache PDFBox                   | Java PDF library                                | Not used. It needs a JVM (server-side or a heavy port), which conflicts with the browser-only, no-network requirement. Not evaluated hands-on.                                                                         |
| pypdf                           | Python PDF library                              | Not used. It needs a Python runtime (a server, or Pyodide in the browser), which conflicts with the browser-only requirement and the bundle budget. Not evaluated hands-on.                                            |
| PDFium                          | C++ renderer and editor                         | Not used as the backend. There is no maintained browser (wasm) build of its editing API among our pinned dependencies. A custom wasm toolchain would add a large build and maintenance burden. Not evaluated hands-on. |
| MuPDF / mupdf.js                | Renderer and editor                             | **Excluded by licence** (AGPL-3.0 or commercial). The project allows only MIT, Apache-2.0, BSD and ISC, plus the documented exceptions.                                                                                |

## Licence verification (from the installed `package.json` files)

| Package                           | Version                                     | Licence field                           |
| --------------------------------- | ------------------------------------------- | --------------------------------------- |
| pdf-lib                           | 1.17.1                                      | `MIT`                                   |
| pdfjs-dist                        | 6.5.438                                     | `Apache-2.0`                            |
| @pdf-lib/fontkit                  | 1.1.1                                       | `MIT`                                   |
| @pdf-lib/standard-fonts           | 1.0.0                                       | `MIT`                                   |
| @napi-rs/canvas (dev, tests only) | 1.2.1                                       | `MIT`                                   |
| pako (transitive, pdf-lib)        | 1.0.11                                      | `(MIT AND Zlib)`, an accepted exception |
| tslib (transitive, pdf-lib)       | 1.14.1                                      | `0BSD`, an accepted exception           |
| Liberation fonts                  | 2.1.5 (Debian `fonts-liberation` 1:2.1.5-3) | SIL OFL 1.1 (`public/fonts/OFL.txt`)    |

## How an edit is applied

1. **Plan** (`apply.ts` `planEdits`): validate the operations against the read-only document
   (`validate.ts`), resolve the target glyphs to their operators (`GlyphRef`), choose a font
   (`font-plan.ts`) and lay out the lines (`layout.ts`).
2. **Remove** (`content/rewrite.ts`): rewrite each affected `Tj` / `TJ` / `'` / `"` as a `TJ`
   array. Each removed glyph becomes the number
   `n = -(w0*Tfs + Tc + Tw') * 1000 / Tfs`, where `Tw'` is applied only for the single-byte
   code 32. A TJ number moves by `-n/1000 * Tfs * Th`, so `Tz` cancels out and every
   remaining glyph keeps its exact position. `'` and `"` are expanded into `T*` (and
   `Tw`/`Tc`) first.
3. **Insert:** a `q <fill colour ops> BT /F size Tf Tc Tw Tz 0 Ts Tr <Tm> <hex> Tj … ET Q`
   block goes right after the `ET` of the target's text object, so it keeps the z-order, CTM
   and clip.
   - `Tm = [cos sin -sin cos x y] × CTM⁻¹`, so the baseline origin and angle are exact in page
     space, including rotated pages and 45° text.
   - Added text goes at the end of the page. The original content is wrapped in `q … Q`
     (with extra `Q`s for unbalanced `q`), and added text is upright for the page `/Rotate`.
   - Unless the user changes the colour, the original fill colour operators are re-emitted
     verbatim (gray, RGB, CMYK, `cs`/`scn`).
4. **Write** (`writeEdits`):
   - Load the immutable original bytes fresh with `updateMetadata: false`.
   - Copy unchanged operator bytes verbatim, give the page one new content stream, and use a
     page-private `/Resources` copy when fallback fonts are added. Shared streams and
     resources are never modified.
   - Embed the fallback fonts as deterministic subsets (Type0 / Identity-H with a ToUnicode
     CMap).
5. **GC and save** (`gc.ts`): `flush()`, then delete every object that cannot be reached from
   the trailer `/Root`, `/Info` and `/Encrypt`, then
   `save({ useObjectStreams: true, updateFieldAppearances: false })`.
6. **Verify** (`validate.ts` `verifyPage` / `verifyDocumentShape`): re-parse the output with
   pdf-lib and run the engine extraction again. The checks:
   - Page count, sizes and rotation are unchanged.
   - A page without edits whose decoded content bytes are identical to the original is
     accepted without re-extraction (its resources are never modified). Any other page is
     re-extracted and compared glyph by glyph (chunk F).
   - Every unedited glyph is still at the same origin (±0.01 pt).
   - The only new glyphs are exactly the inserted text.
   - Each inserted line starts at its planned origin (±0.05 pt).

   On any failure `apply` returns `bytes: null` with a `VERIFICATION_FAILED` issue.
   `apply([])` returns the original bytes unchanged.

### Font choice

The original font is reused only when every character maps to a code **and** a glyph is
proven. Proof means one of:

- the code is already shown with that font in the document;
- fontkit parses FontFile2/FontFile3 and finds the glyph (via CIDToGIDMap for CIDFontType2,
  via cmap for simple TrueType);
- the font is a non-embedded Standard-14 font whose AFM metrics contain the encoding's glyph
  name.

Otherwise the engine uses Liberation:

- Sans, Serif or Mono, guessed from the font name;
- real Bold, Italic and BoldItalic files;
- another family if needed;
- a `FONT_FALLBACK` warning (`FontPlan.notice`).

If no font has a glyph, the edit is rejected (`NO_GLYPH`). Glyphs are never synthesised. A
`FontLoader` abstraction loads the fonts: the browser fetches them from the same origin
(`createFetchFontLoader`), and the Node tests read `public/fonts` from disk.

## PoC results (observed)

All results below were observed in this repository on 2026-12-07 (Node 26.6.0, vitest 5.1.2)
with the fixtures from `npm run fixtures`. Every successful edit in
`tests/integration/editing.test.ts` is checked in four ways:

- PDF.js text extraction (new text present, old text gone);
- a raw scan of every stream body in the output file, inflated with node:zlib and without
  using pdf-lib, for the old text (literal bytes and hex forms; for Identity-H the old glyph
  codes);
- page count, sizes, rotation and image counts (image XObjects, `Do` / inline `BI`) unchanged;
- for the listed fixtures, a PDF.js + @napi-rs/canvas rendering at 2×. No pixel may differ
  (tolerance 48/255 per channel) outside the changed glyph boxes padded by 6 px, and some
  pixels must differ inside them.

`npx vitest run --project integration --reporter=verbose tests/integration/editing.test.ts`:

```
✓ replace, delete and add > replaces with shorter text and removes the old string from every stream
✓ replace, delete and add > replaces with longer text
✓ replace, delete and add > deletes text without leaving it anywhere in the file
✓ replace, delete and add > adds new real text that PDF.js can extract
✓ replace, delete and add > wraps added text into several lines inside the box width
✓ replace, delete and add > applies style changes and moves the replacement to a new origin
✓ several edits > applies multiple edits on the same page
✓ several edits > edits several pages and leaves the others untouched
✓ several edits > edits one of several duplicates and keeps the others
✓ fragmented operators keep their neighbours in place > edits inside a kerned TJ, a split Tj sequence and the quote operators
✓ fragmented operators keep their neighbours in place > removes part of a word that spans several Tj operators
✓ fonts > reuses the embedded Identity-H subset when every glyph is present
✓ fonts > falls back to Liberation with a notice when the subset lacks glyphs
✓ fonts > plans and measures fonts through the engine interface
✓ fonts > rejects text that no available font can draw
✓ rotated pages and colours > replaces text on a /Rotate 90 page with a CropBox offset at the original spot
✓ rotated pages and colours > replaces 45-degree text along its baseline and adds upright text on rotated pages
✓ rotated pages and colours > keeps the original fill colour (RGB, gray, CMYK) and the coloured backgrounds
✓ rotated pages and colours > preserves images, vector paths and inline images
✓ shared structures > copies nothing shared: a content stream used by two pages stays intact for the other page
✓ shared structures > edits page text next to a shared Form XObject without touching the form
✓ rejected and special documents > type3.pdf: "ABC" is rejected with TYPE3_FONT
✓ rejected and special documents > actualtext.pdf: "Visible glyphs" is rejected with ACTUALTEXT
✓ rejected and special documents > actualtext.pdf: "Alt described" is rejected with ACTUALTEXT
✓ rejected and special documents > form-xobject.pdf: "Shared header text" is rejected with FORM_XOBJECT
✓ rejected and special documents > rejects Identity-H text without ToUnicode
✓ rejected and special documents > rejects edits on encrypted documents
✓ rejected and special documents > cannot open a corrupt document for editing
✓ rejected and special documents > rejects invalid targets, overlaps and pages
✓ rejected and special documents > edits a signed document with a warning
✓ output guarantees > returns the original bytes unchanged when there are no edits
✓ output guarantees > is deterministic and never modifies the original bytes
✓ output guarantees > drops orphaned objects left by an incremental update
Tests  33 passed (33)
```

Gate results (Milestone 0):

- **Fragmented operators: pass.** The fixture covers a kerned `TJ`, a word split over three
  `Tj`, `'`, `"`, and `Tc 2` with `Tz 90`. After five edits on one page, every unedited glyph
  origin matched its original within 0.01 pt (engine extraction). PDF.js read the expected
  lines in reading order, for example `HelloEarth`, `Partiondone` and `Spaced&scaled`. The
  raw scan found none of `orld`, `via`, `(ti)` or `and`, and the pixels outside the edit
  boxes were unchanged.
- **Embedded fonts: pass.**
  - Replacing "Embedded" with "Seeded" in the Identity-H subset reused `EMBDAA+LiberationSans`
    (fontkit proof) with no fallback notice. The old 2-byte code sequence was gone from every
    stream.
  - "Quizzy" (Q, u, z are not in the subset) used a `XXXXXX+LiberationSans-Regular` Type0
    subset with a `FONT_FALLBACK` notice, and PDF.js extracted `Quizzy line here`.
  - The Identity-H font without ToUnicode was rejected with `UNMAPPED_ENCODING`.
- **Rotated pages: pass.**
  - On the `/Rotate 90` page with the CropBox at (50, 40), PDF.js placed the replacement
    "Main" at the original glyph origin (±0.01).
  - The 45° text replacement had PDF.js direction (0.7071, 0.7071) at origin (200, 300).
  - On the `/Rotate 180` page with the MediaBox offset (100, 100), "Shifted" landed at
    (172, 800).
  - Added text on the 90° page ran along +y, which reads upright.
  - The pixels outside the edit boxes were unchanged on both pages.
- **GC:** in the incremental-update test, the input file still contained the orphaned old
  stream ("quick brown" was found by the raw scan). After `apply` it was absent, and PDF.js
  showed only `Revision three`. In a separate probe, replacing a page's content and calling
  `collectGarbage` removed the replaced stream (7 objects in the context before, 6 after).
- Output sizes and apply times from the probe (Node, single run, includes verification):

  | Edit                            | Input   | Output   | Time  |
  | ------------------------------- | ------- | -------- | ----- |
  | fragmented.pdf, replace "World" | 857 B   | 906 B    | 12 ms |
  | embedded-font.pdf, reuse        | 8,252 B | 8,311 B  | 7 ms  |
  | embedded-font.pdf, fallback     | 8,252 B | 12,221 B | 62 ms |
  | rotated.pdf                     | 886 B   | 942 B    | 5 ms  |

- The output is deterministic: the same operations give byte-identical output, whether
  applied twice on the same document or after reopening it.

## Supported structures

- Content streams:
  - single or array `/Contents`, with any of the filters pdf-lib decodes (Flate, LZW,
    ASCII85, ASCIIHex, RunLength);
  - inline images (copied verbatim);
  - marked content without `/ActualText` or `/Alt`.
- Text operators:
  - `Tj`, `TJ`, `'` and `"`;
  - `Tc`, `Tw` (single-byte code 32 only), `Tz`, `TL`, `Ts`;
  - `Tr` 0–2.
- Fonts:
  - simple fonts (Type1, TrueType and Standard-14, embedded or not), with Standard, WinAnsi
    or MacRoman encodings, Differences and ToUnicode;
  - Type0 Identity-H with ToUnicode (CIDFontType2 with Identity or stream CIDToGIDMap).
- Pages:
  - `/Rotate` 0, 90, 180 and 270;
  - CropBox or MediaBox offsets;
  - any CTM or text matrix (rotated or skewed baselines keep their angle).
- Documents:
  - shared content streams and resources (left intact for other pages);
  - signed documents (`SIGNED` warning; the signature becomes invalid).

## Rejected (with an `OpIssue` reason)

- Type3 fonts.
- Vertical writing (Identity-V or WMode 1) and CMaps other than Identity-H.
- Unmapped encodings (including Identity-H without ToUnicode).
- `/ActualText` and `/Alt`.
- Text inside Form XObjects (read-only in v1).
- Invisible text (Tr 3 or 7). For replacements also text objects used as a clipping path
  (Tr 4–6), and `cm`, `q` or `Q` between the target and its `ET` (the replacement could not
  be inserted after the `ET` in the same graphics state).
- Zero font size or zero horizontal scaling, and a degenerate CTM.
- Encrypted documents (view-only).
- Damaged content streams (`PARSE_ERROR` on the page or document).
- Overlapping targets, unknown runs or pages, control characters, and characters no
  available font has.

## Known limitations

- **This is not a redaction tool.** Old text is removed from page content streams, and
  unreachable objects are dropped. It may still remain in bookmarks (outlines), document
  metadata (Info and XMP), the structure tree (`/Alt`, `/ActualText`, `/E`), annotations,
  form fields, embedded files and Form XObjects.
- There is no reflow. A longer replacement in the middle of a line overlaps its neighbours
  and only raises an `OVERLAP` warning. `OVERFLOW` warns when text exceeds a box that does
  not wrap.
- Replacement text uses the style of the first target glyph. Kerning inside the replacement
  comes only from the font's advance widths: GPOS and kern adjustments are not written.
- Fallback fonts are Type0 / Identity-H, so `Tw` has no effect on them.
- Corrupt files that pdf-lib cannot open are reported as `PARSE_ERROR` when opened, so
  editing never starts.
- Bold and italic detection for the original font relies on its name.
- Apply time grows with the file size: every apply loads the original, writes the whole
  file and re-parses it. On the generated 100-page, 42 MB document (chunk F,
  `tests/integration/large-document.test.ts`) one edit took about 280 ms in Node (190 ms
  when repeated), down from 427 / 249 ms before unedited pages skipped re-extraction.
