# Raycast Prototypes

Five small, working `@raycast/api` extensions I built around a single question: **how do we make AI-era workflows inside Raycast feel safe, keyboard-first, and fast enough to actually trust every day?**

Everything here runs strictly locally with public Raycast APIs, synthetic fixtures, and real verification (no paid plans, no live model keys required, no hand-wavy mocks).

---

## What's Inside

1. **`scoped-flight-recorder/` — Scoped Flight Recorder**
   When an MCP coding agent edits three files in your repo and you want to undo that turn, `git` is often too blunt and you might have already touched one of those files yourself. This ships a real local MCP `stdio` server, a 2-phase WAL journal, and `⌘Z` Undo inside Raycast—reverting untouched files cleanly while detecting SHA-256 hash mismatches and preserving your manual edits with a diff instead of clobbering them.

2. **`live-views/` — Live Views**
   Pasting messy server logs or nested webhook JSON into chat usually gives you a static wall of text. Live Views compiles those payloads through a single Zod-validated schema into a native Raycast `List` + `Detail` UI where you can filter, pick exact nested fields with the keyboard, and export clean CSV/JSON—while blocking disallowed actions and always keeping raw input one shortcut away (`⌘R` / `⌘⇧R`).

3. **`flow-compiler/` — Flow Compiler**
   AI commands are flexible, but running a model every time for the same 4-step workflow is slow and non-deterministic. Flow Compiler lets you record or import a small pipeline, mark which inputs vary, and compile it into a standalone, zero-model-call Raycast Script Command (`.mjs`) that runs straight from Root Search in milliseconds—omitting varying payloads from the compiled script and failing cleanly at Step 1 on malformed input without touching disk.

4. **`test-automation/` — Test Automation**
   A dry-run rehearsal view designed right beside `Run Automation Now` in Manage Automations. It runs a release-triage automation against three saved inbox scenarios through an intercepted tool gateway (verified `0` external writes), catches a `v1` regression where the automation tries to `send_message` instead of drafting, lets you flip to the draft-only `v2` fix (`⌘⇧F`) to go from `2/3` to `3/3`, and surfaces per-call and field-level diffs (`⌘D`)—including duplicate drafts and wrong recipients.

5. **`review-context/` — Review Context Before Sending**
   An editable check before sending Screen Awareness context to AI Chat or Quick AI. It breaks out `Screenshot`, `Pasted Logs`, `Selected Text`, and `Focused Prompt Field` separately so you can drop sources (`⌘⇧D`) or redact a secret once across both logs and the known region in the bundled synthetic PNG (`⌘R`). Sending (`⌘↵`) posts to an independent local loopback (`127.0.0.1`) receiver and saves per-run evidence so you can verify what the receiver actually got. *(Custom PNGs have no region selector in this prototype, so leaving an unchecked custom image attached fails verification until you drop it.)*

---

## Quick Setup & Checks

Node is pinned to `22.23.4` in `.nvmrc`. Once you're on `22.23.4`:

```bash
node --version   # v22.23.4

for dir in live-views scoped-flight-recorder flow-compiler review-context test-automation; do
  (cd "$dir" && npm ci)
done
```

Inside any of the five folders, run:

```bash
npm test
npm run typecheck
npm run build -- --output ./dist
```

### Verified Local Baseline (Node `22.23.4`)

| Project | Tests | Typecheck | Build |
|---|---:|---|---|
| `live-views` | 15 / 15 | Pass | Pass |
| `scoped-flight-recorder` | 12 / 12 | Pass | Pass |
| `flow-compiler` | 5 / 5 | Pass | Pass |
| `review-context` | 6 / 6 | Pass | Pass |
| `test-automation` | 7 / 7 | Pass | Pass |
| **Total** | **45 / 45** | **5 / 5** | **5 / 5** |

---

## Trying Them in Raycast (macOS)

Each folder has its own short README with the exact keystrokes and scope notes:

- **`scoped-flight-recorder/README.md`** *(Verified on macOS)* — Disposable project root + real MCP `stdio` 3-file turn + manual edit on one file → `⌘Z` restores two files and preserves the third (`Partially reverted`, no force-revert).
- **`live-views/README.md`** *(Verified on macOS)* — Runs in **Deterministic Local Only** mode: 5xx log triage + CSV export, 3-field nested webhook projection (copy/CSV/JSON), and blocked-action empty-state recovery (`⌘⇧T` → `zzzz-no-match` → `Clear Search and Filter`). *(The optional live-model path was covered by stubbed tests, outside the native smoke test.)*
- **`flow-compiler/README.md`** *(Verified on macOS)* — Disposable Script Commands folder + fresh output directory: compiles a zero-model-call `.mjs` Script Command (respecting Raycast's 3-argument limit and `OUTPUT_EXISTS`), runs fresh fixtures from Root Search, and fails cleanly on malformed JSON (`modelCalls: 0`, `wroteToDisk: false`).
- **`test-automation/README.md`** — Rehearses saved inbox scenarios locally (`v1` `2/3` → `⌘⇧F` → `v2` `3/3`, `0` external writes, `⌘D` diff, `⌘E` JSON export). VIP exact-1 draft and wrong-recipient/duplicate-draft cases are covered by the `7/7` automated runner tests.
- **`review-context/README.md`** — Redacts the bundled synthetic key once across logs and `fixtures/debug-screen.png` (`⌘R` → `⌘↵`), isolates each run's evidence under `<outputDir>/<runId>/`, fails unchecked custom screenshots until dropped, and allows clean text-only verification (`0 known secret occurrences in received text`).
