# raycast-prototypes

[Watch the 2:49 demo](https://drive.google.com/file/d/1LXLNGnCxYT21uZcX7kkgZExsGSPU2v1N/view)

Five small Raycast extensions I built to explore practical AI workflows on macOS. Everything runs locally using the public `@raycast/api`, synthetic fixtures, and no paid plans or remote API keys.

## The five extensions

### [scoped-flight-recorder](./scoped-flight-recorder/README.md)
Local MCP `stdio` server + Raycast UI for undoing multi-file agent turns. It keeps a 2-phase WAL journal and checks SHA-256 hashes before reverting, so if you edited one of the files yourself after the agent finished, pressing `⌘Z` reverts the other files and leaves your manual edit untouched with a diff. Tested live in Raycast on a disposable repo (3-file turn + 1 manual edit -> 2 reverted, 1 preserved).

### [live-views](./live-views/README.md)
Turns pasted error logs or nested webhook JSON into a keyboard-driven Raycast list instead of a wall of chat text. You can filter 5xx incidents, pick exact nested fields to copy or export as CSV/JSON, and always get back to the raw input (`⌘R` / `⌘⇧R`) even when disallowed actions are blocked or a search matches zero rows. The macOS walkthrough uses Deterministic Local Only mode; the optional model endpoint is covered by stubbed tests.

### [flow-compiler](./flow-compiler/README.md)
Records or imports a 4-step local pipeline, lets you choose which inputs vary, and compiles it into a standalone Raycast Script Command (`.mjs`) that runs from Root Search with zero model calls. Varying JSON payloads are left out of the compiled script, existing reports are protected (`OUTPUT_EXISTS`), and malformed input fails at Step 1 without writing to disk. Note that Raycast Script Commands expose three argument fields, so the filename uses the compiled default.

### [test-automation](./test-automation/README.md)
A dry-run test runner meant to sit next to `Run Automation Now` in Manage Automations. It rehearses a release-triage automation against three saved inbox scenarios through an intercepted tool gateway with zero external writes. The native demo starts on a regressed `v1` config (`2/3` passing, catching an unwanted `send_message`), flips to a draft-only `v2` fix (`⌘⇧F` -> `3/3`), and shows call-level and field-level diffs (`⌘D`). The VIP scenario requires a single `create_draft` to `ops@vanguard.io`; extra drafts and wrong recipients are covered in the automated test suite.

### [review-context](./review-context/README.md)
A review step before sending Screen Awareness context (screenshot, pasted logs, selected text, focused prompt). You can drop sources (`⌘⇧D`) or redact a synthetic key once across both pasted logs and the known region in the bundled screenshot (`⌘R`), then send (`⌘↵`) to a local `127.0.0.1` receiver that writes each run into its own evidence folder. Custom screenshots don't have a region picker in this prototype, so an unchecked custom image fails verification until you drop it (which lets the text-only check pass).

## Running locally

Node is pinned to `22.23.4` in `.nvmrc`.

```bash
node --version   # v22.23.4

for dir in live-views scoped-flight-recorder flow-compiler review-context test-automation; do
  (cd "$dir" && npm ci)
done
```

Inside any of the five folders:

```bash
npm test
npm run typecheck
npm run build -- --output ./dist
```

Current baseline on Node `22.23.4`: 45 tests passing across all five projects (`live-views` 15, `scoped-flight-recorder` 12, `flow-compiler` 5, `review-context` 6, `test-automation` 7), 5 clean `tsc --noEmit` runs, and 5 clean `ray build` outputs.

See each extension's README for the shortest macOS demo steps.

## Interactive browser walkthrough

After installing the dependencies in all five folders, run the following from the repository root.

```sh
scoped-flight-recorder/node_modules/.bin/tsx replay/server.ts
```

Open [the walkthrough](http://127.0.0.1:4567/). Use 1–5 to select a sample, Enter to run, the arrow keys to inspect rows and Escape to reset.

The browser UI is a separate presentation of the extension logic. Each action runs a fixed fixture in a new temporary directory. The server binds to loopback and removes that directory after returning the results. The context example verifies a known synthetic screenshot region and text locally. It does not perform general OCR. The automation runner intercepts proposed actions. No personal clipboard, live account or Raycast installation is required for the walkthrough.
