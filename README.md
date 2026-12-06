# Raycast Prototypes

Five independently runnable `@raycast/api` extensions demonstrating structured AI-era workflows for Raycast v2 using 100% public APIs, synthetic local fixtures, and verifiable local proofs:

1. **`live-views/` — Live Views**: Compiles pasted error logs or nested webhook JSON through one Zod-validated schema and renderer into distinct keyboard-first Raycast interactions, with strict action capability blocking and raw-input recovery.
2. **`scoped-flight-recorder/` — Scoped Flight Recorder**: Local MCP `stdio` file-edit server, 2-phase WAL journal, and SHA-256 conflict-aware Undo scoped strictly to one approved project root.
3. **`flow-compiler/` — Flow Compiler**: Records or imports a local 4-step pipeline, lets you choose fixed vs. varying inputs, and compiles a standalone zero-model-call Raycast Script Command (`.mjs`) with strict Step 1 validation and Step 4 write-safety diagnostics.
4. **`test-automation/` — Test Automation**: Dry-run rehearsal runner designed beside `Run Automation Now` in Manage Automations; rehearses saved inbox scenarios locally, enforces scenario-specific exact call counts and recipient checks, shows call-level and field-level before/after diffs, and verifies zero external writes.
5. **`review-context/` — Review Context Before Sending**: Editable Screen Awareness attachment review UI separating screenshot, pasted logs, selected text, and focused field; masks the known secret region in the bundled synthetic PNG, rejects unchecked custom screenshots until dropped, keeps per-run evidence directories, and verifies the exact payload received by an independent loopback (`127.0.0.1`) receiver.

---

## Verified Baseline (Node `22.23.4`)

All five projects are verified against pinned Node.js `22.23.4` (`.nvmrc`) with **45 passing tests, 5 clean typechecks, and 5 clean `ray build` outputs**:

| Project | Tests | Typecheck | Build |
|---|---:|---|---|
| `live-views` | 15 / 15 | Pass (`tsc --noEmit`) | Pass (`ray build --output ./dist`) |
| `scoped-flight-recorder` | 12 / 12 | Pass (`tsc --noEmit`) | Pass (`ray build --output ./dist`) |
| `flow-compiler` | 5 / 5 | Pass (`tsc --noEmit`) | Pass (`ray build --output ./dist`) |
| `review-context` | 6 / 6 | Pass (`tsc --noEmit`) | Pass (`ray build --output ./dist`) |
| `test-automation` | 7 / 7 | Pass (`tsc --noEmit`) | Pass (`ray build --output ./dist`) |
| **Total** | **45 / 45** | **5 / 5** | **5 / 5** |

---

## Fresh Checkout Setup

Node.js is pinned to `22.23.4` in `.nvmrc`. Activate that version (e.g., via `nvm use` or `mise use`) and install locked dependencies in each project:

```bash
node --version   # expected: v22.23.4

for dir in live-views scoped-flight-recorder flow-compiler review-context test-automation; do
  (cd "$dir" && npm ci)
done
```

## Local Verification Commands

Run in each project directory (`live-views`, `scoped-flight-recorder`, `flow-compiler`, `review-context`, `test-automation`):

```bash
npm test
npm run typecheck
npm run build -- --output ./dist
```

---

## Native Walkthroughs (macOS)

All walkthroughs run locally on macOS with Raycast Free tier, Spotlight (`⌘Space`) unchanged, Open at Login off, no paid plan, and no remote model APIs. See each project README for step-by-step details:

- **`live-views/README.md`** *(Verified on macOS)* — Deterministic Local Only mode: error-log triage (`HTTP 5xx Failures` + `payments` search + CSV export), nested webhook 3-field selection (`id`, `data.object.customer.email`, `data.object.lines[].price_id` + CSV, JSON, and copied projection), and blocked-action empty-state recovery (`⌘⇧T` → `zzzz-no-match` → `No Matching Rows` + all four recovery actions + `Clear Search and Filter`). The optional live-model path was outside this smoke test.
- **`scoped-flight-recorder/README.md`** *(Verified on macOS)* — Disposable project root with a real MCP `stdio` server and separate MCP client editing 3 files in a dirty working tree: manually editing 1 file before triggering `⌘Z` Undo in Raycast restores the 2 untouched files byte-for-byte (including pre-existing uncommitted edits) and preserves the 3rd file as `Partially reverted` (no `Force Revert`).
- **`flow-compiler/README.md`** *(Verified on macOS)* — Disposable Script Commands folder and fresh output directory: records a synthetic local file, marks `rawJsonInput` varying (omitted from compiled `.mjs` and `.compiled.json`, retained only in local `.observed.json`), runs the installed Script Command from Root Search across two fresh inputs (documenting Raycast’s 3-argument limit, `OUTPUT_EXISTS` protection, and how to preserve the first report before running the second), and verifies Step 1 malformed-input failure with `modelCalls: 0` and `wroteToDisk: false`.
- **`review-context/README.md`** — Masks the known synthetic API key region in the bundled PNG (`fixtures/debug-screen.png`) alongside pasted logs (`⌘R` → `⌘↵`) while preserving surrounding debugging pixels; rejects unchecked custom screenshots (`unchecked_image`) until dropped (`⌘⇧D` / `Enter`), allowing text-only verification (`0 known secret occurrences in received text`); saves each run into its own per-run evidence directory (`<outputDir>/<runId>/`) so dropped-image runs never retain stale PNGs.
- **`test-automation/README.md`** — Rehearses saved inbox scenarios (`fixtures/release-triage-scenarios.json`) locally with zero external writes: the native `v1 → v2` walkthrough transitions from `2/3` (catching forbidden `send_message`) to `3/3` (`⌘⇧F` draft-only fix) with diff inspection (`⌘D`) and JSON export (`⌘E`). The VIP scenario requires exactly one `create_draft` call addressed to `ops@vanguard.io`; automated runner tests (`7/7`) verify that duplicate drafts and wrong recipients fail and appear in the per-call and field-level diff.
