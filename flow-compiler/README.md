# Flow Compiler

An independent v1 `@raycast/api` extension that records or imports an observed local 4-step pipeline, lets you choose which inputs vary vs. stay fixed, and compiles a standalone **zero-model-call Raycast Script Command (`.mjs`)** with Step 1 validation parity and Step 4 write-safety diagnostics.

## Fresh Checkout Setup & Verification

Requires Node.js `22.23.4` (see root `.nvmrc`).

```bash
npm ci
npm test
npm run typecheck
npm run build -- --output ./dist
```

## Payload Privacy & Artifact Behavior

- **When `rawJsonInput` varies (default):** The recorded source JSON is retained in the local `.observed.json` recording under `recordings/`, and is **omitted** from both the compiled manifest (`*.compiled.json`) and the emitted executable Script Command (`scripts/*.mjs`).
- **When `rawJsonInput` is explicitly locked Fixed:** The UI warns that the recorded JSON payload will be embedded directly into the compiled manifest and `.mjs` script (`embedsRecordedJson: true`).

## Shortest Reproducible Native Demo (Verified on macOS)

Verified on macOS using a disposable Script Commands directory and a fresh output directory:

1. Start dev mode with a fresh disposable output directory:
   ```bash
   mkdir -p /tmp/flow-compiler-demo-out
   npm run dev
   ```
2. In Raycast, search **`Open Flow Compiler`** → **`⌘K`** → **`Configure Extension`** (`⌥⌘,`):
   - Set **Compiled Scripts & Output Directory** = `/tmp/flow-compiler-demo-out`.
3. **Record & compile:**
   - Open **`Open Flow Compiler`** (`↩`) → press **`⌘N`** (**Record New Observed Local Pipeline**).
   - Point **JSON File Path** at a synthetic local JSON file (for example, `fixtures/fresh-payments.json` or a disposable baseline file), keep **`Input JSON Payload` (`rawJsonInput`)** marked **`Varies`**, and press **`⌘B`** (**Compile to Executable Raycast Script Command**).
   - Confirm the recorded payload is present in `/tmp/flow-compiler-demo-out/recordings/*.observed.json` and absent from both `/tmp/flow-compiler-demo-out/*.compiled.json` and `/tmp/flow-compiler-demo-out/scripts/*.mjs`.
4. **Install & run from Root Search:**
   - Open Raycast Settings (`⌘,`) → **Extensions** → **Script Commands** → add `/tmp/flow-compiler-demo-out/scripts`.
   - Find the compiled command in Root Search. Because Raycast Script Commands expose at most **three argument fields** (`@raycast.argument1..3`), when all 4 slots vary the fields map to `JSON file path or clipboard`, `filterValue`, and `reportTitle`, while the output filename uses the compiled default (e.g., `observed-report.md`).
   - **Fresh Run #1:** Pass `fixtures/fresh-payments.json` (with `high` and a report title) → confirm `ok: true`, `modelCalls: 0`, and the written Markdown report in `/tmp/flow-compiler-demo-out/outputs/`.
   - **Handling `OUTPUT_EXISTS` for Fresh Run #2:** Running the second fixture immediately against the same default filename triggers Step 4 **`OUTPUT_EXISTS`** (`wroteToDisk: false`), protecting Run #1’s report from unintended overwrite. To preserve the first report and run the second fixture (`fixtures/fresh-ios.json`), either:
     - Move or rename the first report out of `outputs/` (e.g., `mv observed-report.md payments-report.md`) and run the second fixture, **or**
     - Lock `filterValue` or `reportTitle` as **Fixed** before compiling so `outputFilename` occupies one of Raycast’s 3 argument slots (or pass `--output-filename=...` when invoking the `.mjs` directly from CLI).
   - **Malformed Input Run:** Pass a malformed JSON file (broken syntax or an `items` entry containing `null`) → confirm the visible diagnostic names Step 1 (`parse_json_items`, `MALFORMED_JSON` / `MALFORMED_ITEM`), `modelCalls: 0`, and `wroteToDisk: false` (no report written).
