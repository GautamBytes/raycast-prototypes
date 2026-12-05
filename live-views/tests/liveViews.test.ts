import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SAMPLE_ERROR_LOGS, SAMPLE_WEBHOOK_JSON } from "../src/fixtures/samples";
import { planLiveView } from "../src/planners/planLiveView";
import {
  formatSelectedProjectionCopy,
  neutralizeCsvFormula,
  projectJsonFieldsBySpec,
  resolveSafeExportPath,
  serializeCsv,
  writeSafeFileExport,
} from "../src/runtime/exporter";
import {
  clearSearchAndFilterState,
  computeVisibleItems,
  deriveLiveViewRenderState,
  safeMarkdownCodeFence,
} from "../src/runtime/filtering";
import { LiveViewLoadController } from "../src/runtime/loadController";
import { validateLiveViewSpec } from "../src/schema/liveViewSchema";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "raycast-live-views-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("Live Views — Journey A: Error Logs, Unified Search+Dropdown Filtering & Repeated Non-Overwriting Exports", () => {
  it("drives visible rows from BOTH search text and dropdown, hides search-filtered rows from CSV, and avoids overwriting repeated exports", async () => {
    const result = await planLiveView({
      rawInput: SAMPLE_ERROR_LOGS,
      mode: "deterministic",
    });

    expect(result.validation.status).toBe("valid");
    const spec = result.validation.spec!;
    expect(spec.viewKind).toBe("log_triage");
    expect(spec.items.length).toBe(6);

    // Dropdown = status:5xx (3 rows: 500, 502, 503) + search = "payments" -> ONLY 1 visible row!
    const visible = computeVisibleItems(spec.items, "status:5xx", "payments", new Set());
    expect(visible.length).toBe(1);
    expect(visible[0].subtitle).toBe("payments-api");
    expect(visible[0].exportRecord?.occurrences).toBe(3);

    // No-results search returns 0 rows cleanly
    const noMatch = computeVisibleItems(spec.items, "status:5xx", "nonexistent-service-xyz", new Set());
    expect(noMatch.length).toBe(0);

    // Export visible set twice -> second export allocates a distinct filename instead of overwriting!
    const outDir = await makeTempDir();
    const csv1 = serializeCsv(
      spec.exportConfig.columns,
      visible.map((i) => i.exportRecord!),
    );
    const firstExport = await writeSafeFileExport({
      allowedBaseDir: outDir,
      filename: "incident-triage.csv",
      content: csv1,
      rowCount: visible.length,
    });
    const secondExport = await writeSafeFileExport({
      allowedBaseDir: outDir,
      filename: "incident-triage.csv",
      content: csv1,
      rowCount: visible.length,
    });

    expect(path.basename(firstExport.filePath)).toBe("incident-triage.csv");
    expect(path.basename(secondExport.filePath)).toBe("incident-triage-2.csv");
    expect(secondExport.renamedFromCollision).toBe(true);

    const disk1 = await fs.readFile(firstExport.filePath, "utf8");
    const disk2 = await fs.readFile(secondExport.filePath, "utf8");
    expect(disk1.trim().split("\n").length).toBe(2); // header + 1 visible row (search-hidden rows excluded!)
    expect(disk1).toContain("payments-api");
    expect(disk1).not.toContain("checkout-worker");
    expect(disk1).not.toContain("notifications-svc");
    expect(disk2).toBe(disk1);
  });

  it("handles newest-first timestamps accurately, bounds long messages without breaking schema, and escapes triple-backtick log text", async () => {
    const longMsg = "X".repeat(320) + " ```\n[injected](https://evil.example)\n```";
    const newestFirstLogs = [
      `2026-12-05T15:10:00Z ERROR [api] status=502 req=req_newest ${longMsg}`,
      `2026-12-05T15:01:00Z ERROR [api] status=502 req=req_oldest ${longMsg}`,
    ].join("\n");

    const result = await planLiveView({ rawInput: newestFirstLogs, mode: "deterministic" });
    expect(result.validation.status).toBe("valid");

    const item = result.validation.spec!.items[0];
    expect(item.title.length).toBeLessThanOrEqual(200);
    expect(item.exportRecord?.first_seen).toBe("2026-12-05T15:01:00Z");
    expect(item.exportRecord?.last_seen).toBe("2026-12-05T15:10:00Z");
    expect(item.detailMarkdown).toContain("req_newest");
    // Code fence must be longer than the embedded ``` so Markdown cannot break out
    expect(item.detailMarkdown).toContain("````log");
    expect(safeMarkdownCodeFence("hello ``` world", "text").startsWith("````text\n")).toBe(true);
  });

  it("neutralizes untrusted spreadsheet formulas in CSV while preserving real numbers", () => {
    expect(neutralizeCsvFormula("=HYPERLINK(\"http://evil\",\"click\")")).toBe(
      "'=HYPERLINK(\"http://evil\",\"click\")",
    );
    expect(neutralizeCsvFormula("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvFormula(" -1+1")).toBe("' -1+1");
    expect(neutralizeCsvFormula("@SUM(1+1)")).toBe("'@SUM(1+1)");
    expect(neutralizeCsvFormula(-42)).toBe("-42");
    expect(neutralizeCsvFormula(502)).toBe("502");
  });
});

describe("Live Views — Journey B: Nested Webhook JSON Field Identity, Type Preservation & Exact 3-Field Export", () => {
  it("starts with 0 selected fields so choosing 3 fields exports literally those exact 3 fields", async () => {
    const result = await planLiveView({
      rawInput: SAMPLE_WEBHOOK_JSON,
      mode: "deterministic",
    });

    expect(result.validation.status).toBe("valid");
    const spec = result.validation.spec!;
    expect(spec.viewKind).toBe("json_field_inspector");
    expect(spec.selectable).toBe(true);
    expect(spec.defaultSelectedIds).toEqual([]);

    const chosenLabels = ["id", "data.object.customer.email", "data.object.lines[].price_id"];
    const chosenItems = chosenLabels.map((lbl) => spec.items.find((i) => i.fieldPath === lbl)!);
    expect(chosenItems.every(Boolean)).toBe(true);

    const selectedSet = new Set(chosenItems.map((i) => i.id));
    const selectedOnlyVisible = computeVisibleItems(spec.items, "selected", "", selectedSet);
    expect(selectedOnlyVisible.length).toBe(3);

    const projected = projectJsonFieldsBySpec(
      result.parsedJsonPayload,
      chosenItems.map((i) => ({ label: i.fieldPath!, segments: i.fieldSegments! })),
    );

    const outDir = await makeTempDir();
    const csvFile = await writeSafeFileExport({
      allowedBaseDir: outDir,
      filename: "webhook-3-fields.csv",
      content: serializeCsv(projected.columns, projected.csvRows),
      rowCount: projected.csvRows.length,
    });
    const jsonFile = await writeSafeFileExport({
      allowedBaseDir: outDir,
      filename: "webhook-3-fields.json",
      content: JSON.stringify(projected.jsonRecords, null, 2),
      rowCount: projected.jsonRecords.length,
    });

    const csvText = await fs.readFile(csvFile.filePath, "utf8");
    expect(csvText.split("\n")[0]).toBe("id,data.object.customer.email,data.object.lines[].price_id");
    expect(csvText).not.toContain("stripe-webhook-relay");

    const jsonDisk = JSON.parse(await fs.readFile(jsonFile.filePath, "utf8")) as Array<Record<string, unknown>>;
    expect(Object.keys(jsonDisk[0])).toEqual(chosenLabels);
    // Single-element array in event #1 MUST remain an array ["price_pro_monthly"], NOT collapsed to a string!
    expect(jsonDisk[0]["data.object.lines[].price_id"]).toEqual(["price_pro_monthly"]);
    expect(jsonDisk[1]["data.object.lines[].price_id"]).toEqual([
      "price_enterprise_seat",
      "price_ai_pack",
    ]);
  });

  it("keeps literal dot keys distinct from nested keys, and preserves nulls, empty arrays/objects, and empty root JSON", async () => {
    const trickyJson = JSON.stringify({
      "a.b": "literal-dot-value",
      a: { b: "nested-object-value" },
      emptyArr: [],
      singleArr: ["only-one"],
      emptyObj: {},
      explicitNull: null,
    });

    const plan = await planLiveView({ rawInput: trickyJson, mode: "deterministic" });
    expect(plan.validation.status).toBe("valid");
    const spec = plan.validation.spec!;

    const dotItem = spec.items.find((i) => i.fieldPath === '["a.b"]');
    const nestedItem = spec.items.find((i) => i.fieldPath === "a.b");
    expect(dotItem).toBeDefined();
    expect(nestedItem).toBeDefined();
    expect(dotItem!.id).not.toBe(nestedItem!.id);
    // Preview value matches exact distinct field
    expect(dotItem!.subtitle).toBe("literal-dot-value");
    expect(nestedItem!.subtitle).toBe("nested-object-value");

    const allSpecs = spec.items.map((i) => ({ label: i.fieldPath!, segments: i.fieldSegments! }));
    const projected = projectJsonFieldsBySpec(plan.parsedJsonPayload, allSpecs);
    const row = projected.jsonRecords[0];

    expect(row['["a.b"]']).toBe("literal-dot-value");
    expect(row["a.b"]).toBe("nested-object-value");
    expect(row["emptyArr[]"]).toEqual([]);
    expect(row["singleArr[]"]).toEqual(["only-one"]);
    expect(row["emptyObj"]).toEqual({});
    expect(row["explicitNull"]).toBeNull();

    // Empty root object & empty root array must render cleanly without breaking schema validation
    const emptyObjPlan = await planLiveView({ rawInput: "{}", mode: "deterministic" });
    expect(emptyObjPlan.validation.status).toBe("valid");
    expect(emptyObjPlan.validation.spec!.items.length).toBe(1);

    const emptyArrPlan = await planLiveView({ rawInput: "[]", mode: "deterministic" });
    expect(emptyArrPlan.validation.status).toBe("valid");
    expect(emptyArrPlan.validation.spec!.items.length).toBe(1);
  });
});

describe("Live Views — Semantic Validation, Byte-for-Byte Raw Preservation & Auto Invalid-LLM Fallback", () => {
  it("preserves raw clipboard bytes (trailing spaces & CRLF) through the deterministic invalid-action demo", async () => {
    const rawWithWhitespace = "2026-12-05T14:21:03Z ERROR [svc] status=500 Boom\r\n   \r\n";
    const result = await planLiveView({
      rawInput: rawWithWhitespace,
      mode: "deterministic",
      injectInvalidAction: true,
    });

    expect(result.validation.status).toBe("valid_with_rejections");
    expect(result.validation.rejectedActions.map((r) => r.code)).toEqual([
      "DISALLOWED_ACTION",
      "UNSAFE_EXPORT_PATH",
    ]);
    // Exact byte-for-byte preservation!
    expect(result.validation.rawInput).toBe(rawWithWhitespace);
  });

  it("rejects duplicate IDs, dangling selections, dangling filterKeys, and incompatible view/action scopes", () => {
    const baseValid = {
      schemaVersion: "1.0",
      viewKind: "log_triage",
      title: "Test",
      searchPlaceholder: "Search",
      selectable: false,
      defaultSelectedIds: [],
      filterTooltip: "Filter",
      filters: [{ id: "all", title: "All" }],
      items: [
        {
          id: "dup",
          section: "S",
          title: "One",
          keywords: [],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "One",
          metadata: [],
        },
        {
          id: "dup",
          section: "S",
          title: "Two",
          keywords: [],
          filterKeys: ["missing_filter"],
          accessories: [],
          detailMarkdown: "Two",
          metadata: [],
        },
      ],
      actions: [],
      exportConfig: { kind: "records", columns: ["title"] },
    };

    const semRes = validateLiveViewSpec(baseValid, "raw");
    expect(semRes.status).toBe("invalid_spec");
    expect(semRes.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(["DUPLICATE_ITEM_ID", "DANGLING_FILTER_KEY"]),
    );

    // Dangling defaultSelectedIds
    const danglingSel = validateLiveViewSpec(
      {
        ...baseValid,
        selectable: true,
        defaultSelectedIds: ["does_not_exist"],
        items: [{ ...baseValid.items[0], id: "i1" }],
      },
      "raw",
    );
    expect(danglingSel.status).toBe("invalid_spec");
    expect(danglingSel.diagnostics[0].code).toBe("DANGLING_SELECTION_ID");

    // Incompatible action scope (`scope: "selected"` on non-selectable view) rejected cleanly
    const badScope = validateLiveViewSpec(
      {
        ...baseValid,
        selectable: false,
        items: [{ ...baseValid.items[0], id: "i1" }],
        actions: [{ id: "bad-exp", type: "export_csv", title: "Export Selected", scope: "selected" }],
      },
      "raw",
    );
    expect(badScope.status).toBe("valid_with_rejections");
    expect(badScope.rejectedActions[0].code).toBe("INCOMPATIBLE_ACTION_SCOPE");
  });

  it("predictably falls back to deterministic local compiler in Auto mode when stubbed LLM returns parseable-but-invalid spec", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ hello: "not-a-valid-live-view-spec" }) } }],
        }),
      }) as Response) as typeof fetch;

    try {
      const autoPlan = await planLiveView({
        rawInput: SAMPLE_ERROR_LOGS,
        mode: "auto",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(autoPlan.plannerUsed).toBe("llm_invalid_fallback_to_deterministic");
      expect(autoPlan.validation.status).toBe("valid");
      expect(autoPlan.validation.spec!.viewKind).toBe("log_triage");
      expect(autoPlan.plannerNote).toMatch(/fell back to deterministic/i);

      // In explicit LLM mode, surface invalid_spec + diagnostics + raw input verbatim
      const strictLlmPlan = await planLiveView({
        rawInput: SAMPLE_ERROR_LOGS,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(strictLlmPlan.validation.status).toBe("invalid_spec");
      expect(strictLlmPlan.validation.rawInput).toBe(SAMPLE_ERROR_LOGS);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("blocks path traversal at the exporter layer and cleans up temporary files on write failure", async () => {
    expect(() => resolveSafeExportPath("/tmp/safe", "../../.ssh/id_rsa")).toThrow(
      /Unsafe export filename rejected/,
    );

    const outDir = await makeTempDir();
    const readonlyDir = path.join(outDir, "readonly");
    await fs.mkdir(readonlyDir, { recursive: true });
    await fs.chmod(readonlyDir, 0o555);
    try {
      await expect(
        writeSafeFileExport({
          allowedBaseDir: readonlyDir,
          filename: "blocked.csv",
          content: "a,b\n1,2\n",
          rowCount: 1,
        }),
      ).rejects.toThrow();
      expect(await fs.readdir(readonlyDir)).toEqual([]);
    } finally {
      await fs.chmod(readonlyDir, 0o755).catch(() => undefined);
    }
  });
});

describe("Live Views — LLM Array/Dot Field Resolution, Stale Clipboard Guard & Long JSON Keys", () => {
  it("resolves LLM-generated array paths (variants[].name) and literal dotted keys ([\"a.b\"]) without fieldSegments and rejects unresolved paths", async () => {
    const productJson = JSON.stringify({
      "a.b": "literal-dot-val",
      a: { b: "nested-val" },
      variants: [
        { name: "Small", sku: "SKU-S" },
        { name: "Medium", sku: "SKU-M" },
      ],
    });

    const originalFetch = globalThis.fetch;

    // 1) Stubbed LLM returns display fieldPaths ONLY (no fieldSegments!) for array path & literal dotted key
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        statusText: "OK",
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  schemaVersion: "1.0",
                  viewKind: "json_field_inspector",
                  title: "LLM Product Inspector",
                  searchPlaceholder: "Search...",
                  selectable: true,
                  defaultSelectedIds: [],
                  filterTooltip: "Filter",
                  filters: [{ id: "all", title: "All" }],
                  items: [
                    {
                      id: "f_variants",
                      section: "Fields",
                      title: "variants[].name",
                      keywords: ["variants", "name"],
                      filterKeys: ["all"],
                      accessories: [],
                      detailMarkdown: "Variant names",
                      metadata: [],
                      fieldPath: "variants[].name",
                    },
                    {
                      id: "f_dot",
                      section: "Fields",
                      title: '["a.b"]',
                      keywords: ["a.b"],
                      filterKeys: ["all"],
                      accessories: [],
                      detailMarkdown: "Literal dot key",
                      metadata: [],
                      fieldPath: '["a.b"]',
                    },
                  ],
                  actions: [
                    {
                      id: "exp-json",
                      type: "export_json",
                      title: "Export Selected (JSON)",
                      scope: "selected",
                      filename: "llm-projected.json",
                    },
                  ],
                  exportConfig: { kind: "field_projection", columns: [] },
                }),
              },
            },
          ],
        }),
      }) as Response) as typeof fetch;

    try {
      const llmPlan = await planLiveView({
        rawInput: productJson,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });

      expect(llmPlan.validation.status).toBe("valid");
      const spec = llmPlan.validation.spec!;
      // Validator must hydrate exact structured fieldSegments
      expect(spec.items[0].fieldSegments).toEqual([
        { kind: "key", name: "variants" },
        { kind: "array" },
        { kind: "key", name: "name" },
      ]);
      expect(spec.items[1].fieldSegments).toEqual([{ kind: "key", name: "a.b" }]);

      // Verify actual exported JSON & CSV contain the real values (NOT null!)
      const projected = projectJsonFieldsBySpec(
        llmPlan.parsedJsonPayload,
        spec.items.map((i) => ({ label: i.fieldPath!, segments: i.fieldSegments! })),
      );
      expect(projected.jsonRecords).toEqual([
        {
          "variants[].name": ["Small", "Medium"],
          '["a.b"]': "literal-dot-val",
        },
      ]);
      const csv = serializeCsv(projected.columns, projected.csvRows);
      expect(csv).toContain("Small | Medium");
      expect(csv).toContain("literal-dot-val");

      // 2) Stubbed LLM returns an UNRESOLVED / hallucinated field path -> rejected with UNRESOLVED_FIELD_PATH
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    schemaVersion: "1.0",
                    viewKind: "json_field_inspector",
                    title: "Bad Path Inspector",
                    searchPlaceholder: "Search...",
                    selectable: true,
                    defaultSelectedIds: [],
                    filterTooltip: "Filter",
                    filters: [{ id: "all", title: "All" }],
                    items: [
                      {
                        id: "f_ghost",
                        section: "Fields",
                        title: "variants[].ghost",
                        keywords: [],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Ghost",
                        metadata: [],
                        fieldPath: "variants[].ghost",
                      },
                    ],
                    actions: [],
                    exportConfig: { kind: "field_projection", columns: [] },
                  }),
                },
              },
            ],
          }),
        }) as Response) as typeof fetch;

      const badPathPlan = await planLiveView({
        rawInput: productJson,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(badPathPlan.validation.status).toBe("invalid_spec");
      expect(badPathPlan.validation.diagnostics[0].code).toBe("UNRESOLVED_FIELD_PATH");
      expect(badPathPlan.validation.diagnostics[0].reason).toContain("variants[].ghost");
      expect(badPathPlan.validation.rawInput).toBe(productJson);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("ignores delayed stale clipboard reads and stale clipboard errors when a newer sample load wins", async () => {
    const controller = new LiveViewLoadController();

    // Start a delayed clipboard read (assigning requestId BEFORE awaiting Clipboard.readText())
    let resolveDelayedClip!: (val: string) => void;
    const delayedClipPromise = new Promise<string>((resolve) => {
      resolveDelayedClip = resolve;
    });

    const staleClipboardLoad = controller.loadFromClipboard({
      readClipboard: () => delayedClipPromise,
      planOptions: { mode: "deterministic" },
      label: "Clipboard",
    });

    // While clipboard read is still pending, user loads Sample Nested Webhook JSON
    const sampleAccepted = await controller.loadExplicitInput({
      rawInput: SAMPLE_WEBHOOK_JSON,
      label: "Sample Nested Webhook JSON",
      planOptions: { mode: "deterministic" },
    });
    expect(sampleAccepted).toBe(true);
    expect(controller.getState().sourceLabel).toBe("Sample Nested Webhook JSON");
    expect(controller.getState().planned?.validation.spec?.viewKind).toBe("json_field_inspector");

    // Now the older clipboard read finally resolves with Error Logs -> MUST be completely ignored!
    resolveDelayedClip(SAMPLE_ERROR_LOGS);
    const staleAccepted = await staleClipboardLoad;
    expect(staleAccepted).toBe(false);

    // Sample stays active: sourceLabel, rawInput, rows, and export payload all stay tied to the sample!
    const stateAfterResolve = controller.getState();
    expect(stateAfterResolve.sourceLabel).toBe("Sample Nested Webhook JSON");
    expect(stateAfterResolve.rawInput).toBe(SAMPLE_WEBHOOK_JSON);
    expect(stateAfterResolve.planned?.validation.spec?.viewKind).toBe("json_field_inspector");
    expect(stateAfterResolve.planned?.parsedJsonPayload).toBeDefined();
    expect(stateAfterResolve.errorMessage).toBeNull();

    // Also verify a delayed stale clipboard REJECTION is silently ignored
    let rejectDelayedClip!: (err: Error) => void;
    const rejectingClipPromise = new Promise<string>((_res, rej) => {
      rejectDelayedClip = rej;
    });
    const staleErrLoad = controller.loadFromClipboard({
      readClipboard: () => rejectingClipPromise,
      planOptions: { mode: "deterministic" },
      label: "Clipboard",
    });
    await controller.loadExplicitInput({
      rawInput: SAMPLE_ERROR_LOGS,
      label: "Sample Error Logs",
      planOptions: { mode: "deterministic" },
    });
    rejectDelayedClip(new Error("Clipboard permission transient error"));
    expect(await staleErrLoad).toBe(false);
    expect(controller.getState().sourceLabel).toBe("Sample Error Logs");
    expect(controller.getState().errorMessage).toBeNull();
  });

  it("handles a 500-char valid JSON key alongside an ordinary sibling without throwing the view into diagnostics", async () => {
    const longKey = `very_long_webhook_key_${"k".repeat(480)}`;
    const payload = JSON.stringify({
      [longKey]: "long-key-value",
      normalKey: "ordinary-value",
    });

    const plan = await planLiveView({ rawInput: payload, mode: "deterministic" });
    expect(plan.validation.status).toBe("valid");
    const spec = plan.validation.spec!;
    expect(spec.items.length).toBe(2);

    const projected = projectJsonFieldsBySpec(
      plan.parsedJsonPayload,
      spec.items.map((i) => ({ label: i.fieldPath!, segments: i.fieldSegments! })),
    );
    const values = Object.values(projected.jsonRecords[0]);
    expect(values).toContain("long-key-value");
    expect(values).toContain("ordinary-value");
  });

  it("distinguishes a literal '$' property from whole-record root via stubbed LLM, rejects ambiguous bare '$', and exports ONLY the chosen '$' field in copy, CSV, and JSON", async () => {
    const payload = JSON.stringify({
      $: "dollar-only-value",
      sibling: "unselected-sibling-secret",
      "a.b": "quoted-dot-value",
      variants: [{ name: "Pro" }, { name: "Max" }],
    });

    const originalFetch = globalThis.fetch;

    try {
      // 1) Stubbed LLM returns ambiguous bare "$" without fieldSegments -> MUST be rejected with AMBIGUOUS_FIELD_PATH
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    schemaVersion: "1.0",
                    viewKind: "json_field_inspector",
                    title: "Ambiguous Dollar View",
                    searchPlaceholder: "Search...",
                    selectable: true,
                    defaultSelectedIds: [],
                    filterTooltip: "Filter",
                    filters: [{ id: "all", title: "All" }],
                    items: [
                      {
                        id: "f_dollar_ambig",
                        section: "Fields",
                        title: "$",
                        keywords: ["$"],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Ambiguous dollar",
                        metadata: [],
                        fieldPath: "$",
                      },
                    ],
                    actions: [],
                    exportConfig: { kind: "field_projection", columns: [] },
                  }),
                },
              },
            ],
          }),
        }) as Response) as typeof fetch;

      const ambigPlan = await planLiveView({
        rawInput: payload,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(ambigPlan.validation.status).toBe("invalid_spec");
      expect(ambigPlan.validation.diagnostics[0].code).toBe("AMBIGUOUS_FIELD_PATH");
      expect(ambigPlan.validation.diagnostics[0].reason).toContain('["$"]');
      expect(ambigPlan.validation.diagnostics[0].reason).toContain("$root");

      // 2) Stubbed LLM returns canonical '["$"]' alongside ordinary sibling, dotted key, and array path
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    schemaVersion: "1.0",
                    viewKind: "json_field_inspector",
                    title: "Canonical Dollar View",
                    searchPlaceholder: "Search...",
                    selectable: true,
                    defaultSelectedIds: [],
                    filterTooltip: "Filter",
                    filters: [{ id: "all", title: "All" }],
                    items: [
                      {
                        id: "f_dollar",
                        section: "Fields",
                        title: '["$"]',
                        keywords: ["$"],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Literal dollar property",
                        metadata: [],
                        fieldPath: '["$"]',
                      },
                      {
                        id: "f_sibling",
                        section: "Fields",
                        title: "sibling",
                        keywords: ["sibling"],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Sibling",
                        metadata: [],
                        fieldPath: "sibling",
                      },
                      {
                        id: "f_dot",
                        section: "Fields",
                        title: '["a.b"]',
                        keywords: ["a.b"],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Dotted key",
                        metadata: [],
                        fieldPath: '["a.b"]',
                      },
                      {
                        id: "f_var",
                        section: "Fields",
                        title: "variants[].name",
                        keywords: ["variants"],
                        filterKeys: ["all"],
                        accessories: [],
                        detailMarkdown: "Variants",
                        metadata: [],
                        fieldPath: "variants[].name",
                      },
                    ],
                    actions: [],
                    exportConfig: { kind: "field_projection", columns: [] },
                  }),
                },
              },
            ],
          }),
        }) as Response) as typeof fetch;

      const canonicalPlan = await planLiveView({
        rawInput: payload,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(canonicalPlan.validation.status).toBe("valid");
      const spec = canonicalPlan.validation.spec!;

      // Select ONLY the literal '$' property (sibling remains unselected!)
      const dollarItem = spec.items.find((i) => i.id === "f_dollar")!;
      expect(dollarItem.fieldSegments).toEqual([{ kind: "key", name: "$" }]);

      const chosenOnlyDollar = [{ label: dollarItem.fieldPath!, segments: dollarItem.fieldSegments! }];

      // Verify selected-field copy result contains ONLY the literal '$' field (no sibling!)
      const copiedJson = formatSelectedProjectionCopy(canonicalPlan.parsedJsonPayload, chosenOnlyDollar);
      expect(JSON.parse(copiedJson)).toEqual([{ '["$"]': "dollar-only-value" }]);
      expect(copiedJson).not.toContain("sibling");
      expect(copiedJson).not.toContain("unselected-sibling-secret");

      // Verify actual CSV and JSON files written to disk contain ONLY the chosen '$' field
      const outDir = await makeTempDir();
      const projected = projectJsonFieldsBySpec(canonicalPlan.parsedJsonPayload, chosenOnlyDollar);
      const csvFile = await writeSafeFileExport({
        allowedBaseDir: outDir,
        filename: "dollar-only.csv",
        content: serializeCsv(projected.columns, projected.csvRows),
        rowCount: projected.csvRows.length,
      });
      const jsonFile = await writeSafeFileExport({
        allowedBaseDir: outDir,
        filename: "dollar-only.json",
        content: JSON.stringify(projected.jsonRecords, null, 2),
        rowCount: projected.jsonRecords.length,
      });

      const csvDisk = await fs.readFile(csvFile.filePath, "utf8");
      expect(csvDisk).toBe('"[""$""]"\ndollar-only-value\n');
      expect(csvDisk).not.toContain("unselected-sibling-secret");

      const jsonDisk = JSON.parse(await fs.readFile(jsonFile.filePath, "utf8")) as Array<Record<string, unknown>>;
      expect(jsonDisk).toEqual([{ '["$"]': "dollar-only-value" }]);

      // Confirm quoted dotted key & array path still project cleanly alongside
      const dotItem = spec.items.find((i) => i.id === "f_dot")!;
      const varItem = spec.items.find((i) => i.id === "f_var")!;
      const otherProj = projectJsonFieldsBySpec(canonicalPlan.parsedJsonPayload, [
        { label: dotItem.fieldPath!, segments: dotItem.fieldSegments! },
        { label: varItem.fieldPath!, segments: varItem.fieldSegments! },
      ]);
      expect(otherProj.jsonRecords).toEqual([
        { '["a.b"]': "quoted-dot-value", "variants[].name": ["Pro", "Max"] },
      ]);

      // Confirm deterministic compiler also formats literal "$" cleanly as '["$"]' (distinct from "$root")
      const detPlan = await planLiveView({ rawInput: payload, mode: "deterministic" });
      const detDollar = detPlan.validation.spec!.items.find((i) => i.fieldPath === '["$"]');
      expect(detDollar).toBeDefined();
      expect(detDollar!.fieldSegments).toEqual([{ kind: "key", name: "$" }]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("distinguishes a literal '$root' property from explicit whole-record selection via stubbed LLM, rejects bare '$root' & mismatches, and keeps sibling out of literal export", async () => {
    const payload = JSON.stringify({
      $root: "literal-root-key-value",
      sibling: "unselected-sibling-must-not-leak",
    });

    const originalFetch = globalThis.fetch;

    const stubLlmItems = (items: unknown[]) => {
      globalThis.fetch = (async () =>
        ({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    schemaVersion: "1.0",
                    viewKind: "json_field_inspector",
                    title: "$root Disambiguation View",
                    searchPlaceholder: "Search...",
                    selectable: true,
                    defaultSelectedIds: [],
                    filterTooltip: "Filter",
                    filters: [{ id: "all", title: "All" }],
                    items,
                    actions: [],
                    exportConfig: { kind: "field_projection", columns: [] },
                  }),
                },
              },
            ],
          }),
        }) as Response) as typeof fetch;
    };

    try {
      // 1) Ambiguous bare "$root" as path text without fieldSegments -> MUST be rejected with AMBIGUOUS_FIELD_PATH
      stubLlmItems([
        {
          id: "f_ambig_root",
          section: "Fields",
          title: "$root",
          keywords: ["$root"],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "Ambiguous $root",
          metadata: [],
          fieldPath: "$root",
        },
      ]);
      const ambigPlan = await planLiveView({
        rawInput: payload,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(ambigPlan.validation.status).toBe("invalid_spec");
      expect(ambigPlan.validation.diagnostics[0].code).toBe("AMBIGUOUS_FIELD_PATH");
      expect(ambigPlan.validation.diagnostics[0].reason).toContain('["$root"]');

      // 2) Mismatch between display fieldPath and structured fieldSegments -> MUST be rejected with FIELD_PATH_MISMATCH
      stubLlmItems([
        {
          id: "f_mismatch",
          section: "Fields",
          title: "$root",
          keywords: [],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "Mismatch",
          metadata: [],
          fieldPath: "$root",
          fieldSegments: [{ kind: "key", name: "$root" }],
        },
      ]);
      const mismatchPlan = await planLiveView({
        rawInput: payload,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(mismatchPlan.validation.status).toBe("invalid_spec");
      expect(mismatchPlan.validation.diagnostics[0].code).toBe("FIELD_PATH_MISMATCH");

      // 3) Unambiguous literal '["$root"]' + ordinary unselected sibling + explicit whole-record selection (`fieldSegments: []`, `fieldPath: "$root"`)
      stubLlmItems([
        {
          id: "f_literal_root",
          section: "Fields",
          title: '["$root"]',
          keywords: ["$root"],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "Literal $root key",
          metadata: [],
          fieldPath: '["$root"]',
        },
        {
          id: "f_sibling",
          section: "Fields",
          title: "sibling",
          keywords: ["sibling"],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "Sibling",
          metadata: [],
          fieldPath: "sibling",
        },
        {
          id: "f_whole_record",
          section: "Whole Record",
          title: "$root",
          keywords: ["root"],
          filterKeys: ["all"],
          accessories: [],
          detailMarkdown: "Explicit whole record",
          metadata: [],
          fieldPath: "$root",
          fieldSegments: [],
        },
      ]);

      const validPlan = await planLiveView({
        rawInput: payload,
        mode: "llm",
        llmConfig: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", model: "stub" },
      });
      expect(validPlan.validation.status).toBe("valid");
      const spec = validPlan.validation.spec!;

      // Select ONLY the literal '["$root"]' field -> unselected sibling MUST stay out of copy, CSV, and JSON!
      const literalItem = spec.items.find((i) => i.id === "f_literal_root")!;
      expect(literalItem.fieldSegments).toEqual([{ kind: "key", name: "$root" }]);
      const onlyLiteralSpec = [{ label: literalItem.fieldPath!, segments: literalItem.fieldSegments! }];

      const copied = formatSelectedProjectionCopy(validPlan.parsedJsonPayload, onlyLiteralSpec);
      expect(JSON.parse(copied)).toEqual([{ '["$root"]': "literal-root-key-value" }]);
      expect(copied).not.toContain("sibling");
      expect(copied).not.toContain("unselected-sibling-must-not-leak");

      const outDir = await makeTempDir();
      const proj = projectJsonFieldsBySpec(validPlan.parsedJsonPayload, onlyLiteralSpec);
      const csvFile = await writeSafeFileExport({
        allowedBaseDir: outDir,
        filename: "literal-root-only.csv",
        content: serializeCsv(proj.columns, proj.csvRows),
        rowCount: proj.csvRows.length,
      });
      const jsonFile = await writeSafeFileExport({
        allowedBaseDir: outDir,
        filename: "literal-root-only.json",
        content: JSON.stringify(proj.jsonRecords, null, 2),
        rowCount: proj.jsonRecords.length,
      });

      const csvDisk = await fs.readFile(csvFile.filePath, "utf8");
      expect(csvDisk).toBe('"[""$root""]"\nliteral-root-key-value\n');
      expect(csvDisk).not.toContain("unselected-sibling-must-not-leak");

      const jsonDisk = JSON.parse(await fs.readFile(jsonFile.filePath, "utf8")) as Array<Record<string, unknown>>;
      expect(jsonDisk).toEqual([{ '["$root"]': "literal-root-key-value" }]);

      // Explicit whole-record selection (`fieldSegments: []`, `fieldPath: "$root"`) still works intentionally
      const wholeItem = spec.items.find((i) => i.id === "f_whole_record")!;
      expect(wholeItem.fieldSegments).toEqual([]);
      const wholeProj = projectJsonFieldsBySpec(validPlan.parsedJsonPayload, [
        { label: wholeItem.fieldPath!, segments: wholeItem.fieldSegments! },
      ]);
      expect(wholeProj.jsonRecords).toEqual([
        {
          $root: {
            $root: "literal-root-key-value",
            sibling: "unselected-sibling-must-not-leak",
          },
        },
      ]);

      // Deterministic compiler also formats literal "$root" cleanly as '["$root"]'
      const detPlan = await planLiveView({ rawInput: payload, mode: "deterministic" });
      const detRootKey = detPlan.validation.spec!.items.find((i) => i.fieldPath === '["$root"]');
      expect(detRootKey).toBeDefined();
      expect(detRootKey!.fieldSegments).toEqual([{ kind: "key", name: "$root" }]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("shows explicit No Matching Rows + all 4 recovery actions during blocked-action zero-match search, and Clear restores rows while keeping diagnostics & blocked actions intact", async () => {
    const plan = await planLiveView({
      rawInput: SAMPLE_WEBHOOK_JSON,
      mode: "deterministic",
      injectInvalidAction: true,
    });

    expect(plan.validation.status).toBe("valid_with_rejections");
    expect(plan.validation.rejectedActions.map((r) => r.code)).toEqual([
      "DISALLOWED_ACTION",
      "UNSAFE_EXPORT_PATH",
    ]);
    const spec = plan.validation.spec!;
    expect(spec.items.length).toBeGreaterThan(0);

    // Search `zzzz-no-match` while on a non-default branch filter (e.g. `branch:1`) with blocked actions present
    const nonDefaultFilter = spec.filters.find((f) => f.id.startsWith("branch:"))?.id ?? "selected";
    const zeroMatchState = deriveLiveViewRenderState({
      spec,
      validation: plan.validation,
      activeFilter: nonDefaultFilter,
      searchText: "zzzz-no-match",
      selectedIds: new Set(),
    });

    expect(zeroMatchState.isZeroDataRows).toBe(true);
    expect(zeroMatchState.visibleItems.length).toBe(0);
    // Because blocked-action items occupy the List, native EmptyView would be hidden by Raycast;
    // we render the explicit No Matching Rows section alongside diagnostics instead.
    expect(zeroMatchState.renderNativeEmptyView).toBe(false);
    expect(zeroMatchState.renderZeroMatchWithDiagnosticsSection).toBe(true);
    expect(zeroMatchState.availableRecoveryActions).toEqual([
      "Clear Search and Filter",
      "Inspect Raw Input",
      "Copy Raw Input",
      "Reload from Clipboard",
    ]);

    // Invoke Clear Search and Filter -> resets both search & filter, restores all data rows,
    // and preserves rawInput & blocked-action diagnostics without unblocking rejected actions.
    const cleared = clearSearchAndFilterState(spec);
    expect(cleared).toEqual({ searchText: "", activeFilter: "all" });

    const restoredState = deriveLiveViewRenderState({
      spec,
      validation: plan.validation,
      activeFilter: cleared.activeFilter,
      searchText: cleared.searchText,
      selectedIds: new Set(),
    });
    expect(restoredState.isZeroDataRows).toBe(false);
    expect(restoredState.visibleItems.length).toBe(spec.items.length);
    expect(plan.validation.rawInput).toBe(SAMPLE_WEBHOOK_JSON);
    expect(plan.validation.rejectedActions.length).toBe(2);
    expect(spec.actions.some((a) => (a as { type: string }).type === "run_shell")).toBe(false);
  });
});
