# Live Views

A standalone `@raycast/api` extension that compiles pasted developer data (**Error Logs** or **Nested Webhook JSON**) through **one Zod-validated schema and renderer** into distinct keyboard-first Raycast interactions, with capability-gated actions and byte-for-byte raw-input preservation.

## Fresh Checkout Setup & Verification

Requires Node.js `22.23.4` (see root `.nvmrc`).

```bash
npm ci
npm test
npm run typecheck
npm run build -- --output ./dist
```

## Shortest Reproducible Native Demo (Verified on macOS)

Verified on macOS using **Deterministic Local Only** mode (no network or API keys). The optional OpenAI-compatible/Ollama live-model planner path was outside this native smoke test and is covered only via locally stubbed unit tests.

1. Start dev mode and create a disposable export directory:
   ```bash
   mkdir -p /tmp/live-views-demo-exports
   pbcopy < fixtures/sample-error-logs.log
   npm run dev
   ```
2. In Raycast, search **`Open Live View`** → **`⌘K`** → **`Configure Extension`** (`⌥⌘,`):
   - Set **Planner Mode** = `Deterministic Local Only (Zero Network)`
   - Set **Allowed Export Directory** = `/tmp/live-views-demo-exports`
3. **Journey 1 — Error Logs Triage:**
   - Open **`Open Live View`** (`↩`) → confirm **6 grouped incidents**.
   - Press **`⌘P`** → **`HTTP 5xx Failures`** (3 rows) → type **`payments`** (1 visible row: `payments-api`, HTTP `502`, `×3`).
   - Press **`⌘E`** (**Export Filtered Incidents (CSV)**) → inspect `/tmp/live-views-demo-exports/incident-triage.csv` and confirm it contains only the single `payments-api` `502` row (`occurrences = 3`).
4. **Journey 2 — Nested Webhook JSON (Exact 3-Field Export):**
   - Press **`⌘K`** → **`Load Sample: Nested Webhook JSON (Inspector)`** (`↩`, starts at `0 selected`).
   - Select exactly 3 fields with `↩`: `id`, `data.object.customer.email`, `data.object.lines[].price_id`.
   - Press **`⌘E`** (CSV), **`⌘⇧E`** (JSON), and **`⌘⇧C`** (Copy Selected Projection) → confirm all three outputs contain only those 3 fields for both records.
5. **Journey 3 — Blocked-Action Empty-State Recovery:**
   - Still on the webhook view (do not click Retry), press **`⌘⇧T`** (**Test Failure: Inject Invalid Actions**) → confirm both `run_shell` and `export_csv` (`../../.ssh/id_rsa`) are rejected.
   - Type **`zzzz-no-match`** → confirm **`No Matching Rows`** appears alongside **`Blocked Disallowed Actions`** and **`⌘K`** offers all four recovery actions: **Clear Search and Filter**, **Inspect Raw Input** (`⌘R`), **Copy Raw Input** (`⌘⇧R`), and **Reload from Clipboard** (`⌘L`).
   - Run **`⌘R`** and **`⌘⇧R`** to confirm raw payload integrity, then invoke **Clear Search and Filter** → confirm all 21 webhook rows return while both blocked-action diagnostics remain intact and zero extra export files were written.
