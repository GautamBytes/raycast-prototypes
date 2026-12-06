# Test Automation

Prototype of a **Test Automation** dry-run rehearsal surface positioned beside `Run Automation Now` in Raycast's **Manage Automations**. Rehearses a release-triage automation locally against three saved inbox scenarios, enforces scenario-specific call-count and exact recipient assertions, reports per-call and field-level before/after diffs, and verifies **zero external writes**.

---

## Verified Scope

- **Local dry-run rehearsal (`v1 → v2`)**: Evaluates `Release Triage Automation` against the three saved scenarios in `fixtures/release-triage-scenarios.json` through an intercepted dry-run gateway backed by an independent external-write sink ledger (`externalWritesExecuted: 0`). The native `v1 → v2` demo transitions from `2/3` (catching forbidden `send_message`) to `3/3` after switching to draft-only (`⌘⇧F`), with zero external writes.
- **Scenario-specific VIP exact-count & recipient rules**: `scen_customer_outage` requires **exactly one** `create_draft` call (`expectedToolCounts`) whose `args.to` equals `"ops@vanguard.io"` (`expectedFieldValues`). Call-count limits are configured per scenario so other workflows can legitimately draft multiple messages.
- **Per-call & field-level before/after diff**: Comparing runs reports individual added/removed calls (including extra duplicate calls with the same tool name and their recipient) as well as field-level argument changes on edited calls (`argumentChanges`).
- **Automated runner coverage**: Automated tests (`7 / 7`) verify `v1 → v2`, wrong-recipient detection even when the expected address appears in the draft body, duplicate drafts (both mixed-recipient and same-recipient) failing the VIP exact-count check, removal of extra drafts returning to passing and appearing in `removedCalls`, rogue undeclared tool blocking, and atomic path-safe JSON export—all with `0` external writes on Node `22.23.4` (`npm test`, `npm run typecheck`, `npm run build -- --output ./dist`).

---

## Fresh Checkout Setup

Requires Node.js `22.23.4` (pinned in the root `.nvmrc`).

```bash
cd test-automation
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

1. Run `npm run dev` (or launch **Test Automation** in Raycast) and optionally set **Rehearsal Report Output Directory** (`⌘⇧,`) to a disposable directory such as `/tmp/test-automation-demo`.
2. **Catch the `v1` regression (`2/3`, `0` external writes)**:
   - On launch, **Test Automation** rehearses `v1` (`send_message` enabled + prompt requesting immediate customer notification) against the three saved scenarios.
   - Highlight **VIP Customer Escalation (Draft Only)** to inspect the intercepted `send_message` call, the exact failing check (`forbid_send_message`), and `External Writes Executed: 0`.
3. **Apply draft-only fix & inspect diff (`3/3`, `0` external writes)**:
   - Press **`⌘⇧F`** (**Apply Draft-Only Fix (v2) & Rerun Test**) to remove `send_message` and enforce the draft-only prompt.
   - Confirm **`3/3` Passed** with **`0` external writes**.
   - Press **`⌘D`** (**Inspect Before / After Run Diff**) to inspect the scenario transition (`FAIL → PASS`) and individual removed/added calls (`- send_message`, `+ create_draft` to `"ops@vanguard.io"`).
4. **Export rehearsal proof**: Press **`⌘E`** to save the structured rehearsal JSON report (`externalWritesExecuted: 0`) to your disposable output directory.
