# Raycast Prototypes

Three independently runnable `@raycast/api` extensions demonstrating structured AI-era workflows for Raycast v2 using 100% public APIs, synthetic local fixtures, and explicit failure recovery:

1. **`live-views/` — Live Views**: Compiles pasted error logs or nested webhook JSON through one Zod-validated schema and renderer into distinct keyboard-first Raycast interactions, with strict action capability blocking and raw-input recovery.
2. **`scoped-flight-recorder/` — Scoped Flight Recorder**: Local MCP `stdio` file-edit server, 2-phase WAL journal, and SHA-256 conflict-aware Undo scoped strictly to one approved project root.
3. **`flow-compiler/` — Flow Compiler**: Records or imports a local 4-step pipeline, lets you choose fixed vs. varying inputs, and compiles a standalone zero-model-call Raycast Script Command (`.mjs`) with strict Step 1 validation and Step 4 write-safety diagnostics.

---

## Fresh Checkout Setup

Node.js is pinned to `22.23.4` in `.nvmrc`. Use that version (e.g., via `nvm use` or `mise use`) and install locked dependencies in each project:

```bash
node --version   # expected: v22.23.4

for dir in live-views scoped-flight-recorder flow-compiler; do
  (cd "$dir" && npm ci)
done
```

## Local Verification Commands

Run in each project directory (`live-views`, `scoped-flight-recorder`, `flow-compiler`):

```bash
npm test
npm run typecheck
npm run build -- --output ./dist
```

---

## Native Walkthroughs (Verified on macOS)

All three native walkthroughs below were verified on macOS with Raycast Free tier, Spotlight (`⌘Space`) unchanged, Open at Login off, no paid plan, and no remote model APIs. See each project README for step-by-step details:

- **`live-views/README.md`** — Verified on macOS in **Deterministic Local Only** mode: error-log triage (`HTTP 5xx Failures` + `payments` search + CSV export), nested webhook 3-field selection (`id`, `data.object.customer.email`, `data.object.lines[].price_id` + CSV, JSON, and copied projection), and blocked-action empty-state recovery (`⌘⇧T` → `zzzz-no-match` → `No Matching Rows` + all four recovery actions + `Clear Search and Filter`). The optional live-model path was outside this smoke test.
- **`scoped-flight-recorder/README.md`** — Verified on macOS against a **disposable project root** with a real MCP `stdio` server and separate MCP client editing 3 files in a dirty working tree: manually editing 1 file before triggering `⌘Z` Undo in Raycast restores the 2 untouched files byte-for-byte (including pre-existing uncommitted edits) and preserves the 3rd file as `Partially reverted` (no `Force Revert`).
- **`flow-compiler/README.md`** — Verified on macOS using a **disposable Script Commands folder** and **fresh output directory**: records a synthetic local file, marks `rawJsonInput` varying (omitted from compiled `.mjs` and `.compiled.json`, retained only in local `.observed.json`), runs the installed Script Command from Root Search across two fresh inputs (documenting Raycast’s 3-argument limit, `OUTPUT_EXISTS` protection, and how to preserve the first report before running the second), and verifies Step 1 malformed-input failure with `modelCalls: 0` and `wroteToDisk: false`.
