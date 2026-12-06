# Review Context Before Sending

Prototype of an editable **Screen Awareness** attachment review surface for Raycast AI Chat and Quick AI. Displays each explicitly supplied source separately (`Screenshot`, `Pasted Logs`, `Selected Text`, `Focused Prompt Field`), redacts a detected synthetic secret once across text and the known region in the bundled screenshot PNG, enforces explicit verification for custom screenshots, isolates each run's evidence files in a distinct directory, and proves what an **independent loopback (`127.0.0.1`) local receiver** actually gets.

---

## Verified Scope

- **Bundled synthetic PNG masking**: Masks the known synthetic API key region (`rk_demo_8f42c9a1e7b305d6f2a8c4e1`) in `fixtures/debug-screen.png` with opaque pixels while keeping surrounding debugging context (`502 Bad Gateway`, `tr_9941_eu`, `payments-api`) pixel-identical.
- **Unchecked custom screenshots fail verification**: Custom PNGs loaded through the explicit input form (`⌘⇧U`) have no region-marking UI in this prototype and evaluate as `unchecked_image` (`allChecksPassed: false`) even after text redaction. Dropping the custom screenshot allows text-only verification to pass with exact reporting (`0 known secret occurrences in received text`).
- **Per-run evidence isolation**: Every delivery writes into its own `<outputDir>/<runId>/` directory (`received-payload.json`, plus `received-screenshot.png` only when a screenshot was included in that run). Dropping the screenshot on a later run never leaves a stale PNG beside the new JSON, and earlier runs retain their original PNG.
- **Verified baseline**: `6 / 6` automated tests (real loopback HTTP receiver + pixel verification), `tsc --noEmit` typecheck, and `ray build --output ./dist` passing on Node `22.23.4`.

---

## Fresh Checkout Setup

Requires Node.js `22.23.4` (pinned in the root `.nvmrc`).

```bash
cd review-context
npm ci
```

## Verification Commands

```bash
npm test
npm run typecheck
npm run build -- --output ./dist
```

---

## Reproducible Native Demo (macOS)

1. Run `npm run dev` (or launch **Review Context Before Sending** in Raycast) and set **Local Receiver Output Directory** (`⌘⇧,`) to a disposable directory such as `/tmp/review-context-demo`.
2. **Bundled screenshot + logs redaction**:
   - Confirm `Screenshot (debug-screen.png)` and `Pasted Logs (payments-api)` both expose `rk_demo_8f42c9a1e7b305d6f2a8c4e1`.
   - Press **`⌘R`** (or `Enter` on **Synthetic Demo API Key**) to redact once across text and image, then press **`⌘↵`** (**Send Reviewed Payload to Local Receiver**).
   - Confirm toast and proof screen report **Verification Passed** (`verified_masked`, `0` known secrets in received text, surrounding pixels intact) and press **`⌘O`** to inspect `<runId>/received-screenshot.png`.
3. **Drop screenshot after image send (per-run evidence isolation)**:
   - Press `Esc`, press **`⌘⇧D`** (or `Enter` on `Screenshot`) to drop the image, and press **`⌘↵`** again.
   - Confirm **Verification Passed (Text Only — Screenshot Dropped)** with `0 known secret occurrences in received text`, and confirm the new `<runId>/` folder contains only `received-payload.json` while the first run's folder retains its PNG.
4. **Custom screenshot safety check**:
   - Press `Esc`, press **`⌘⇧U`** (**Load Explicit User Screenshot & Text**), supply `review-context/fixtures/debug-screen.png` plus logs containing `rk_demo_8f42c9a1e7b305d6f2a8c4e1`, press **`⌘R`**, and press **`⌘↵`**.
   - Confirm toast and proof screen both report **Verification Failed (`unchecked_image`)** until the custom screenshot is dropped.
