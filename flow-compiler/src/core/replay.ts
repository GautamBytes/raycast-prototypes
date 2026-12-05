import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  getDefaultFlowCompilerDir,
  resolveSafeOutputFile,
  type CompiledFlow,
  type InputSlotKey,
} from "./compiler";

export interface StepTrace {
  index: number;
  id: "parse_json_items" | "filter_by_field" | "render_markdown_brief" | "write_report_file";
  title: string;
  status: "passed" | "failed" | "skipped";
  durationMs: number;
  detail: string;
}

export interface ReplayResult {
  ok: boolean;
  executionMode: "emitted_executable" | "in_process_preview";
  flowId: string;
  /** Verified count of LLM / model calls made during replay (always 0). */
  modelCalls: 0;
  /** Real measured replay duration in milliseconds. */
  durationMs: number;
  steps: StepTrace[];
  failedStepIndex: number | null;
  failedStepId: string | null;
  errorCode: string | null;
  errorReason: string | null;
  /** Explicitly reports whether a completed output file was written to disk. */
  wroteToDisk: boolean;
  writtenPath: string | null;
  incompleteWriteCleanedUp: boolean | null;
  renderedMarkdown: string | null;
  matchedCount: number;
  totalCount: number;
}

/**
 * In-process preview replay with exact validation & write-safety parity with the emitted `.mjs` executable:
 * - Never silently falls back to the recorded sample when `rawJsonInput` is marked varying and missing.
 * - Rejects malformed JSON and malformed items (e.g. `null`) at Step 1.
 * - Protects existing reports from unintended replacement (unless `allowOverwrite: true`) and cleans up temp files on Step 4 failure.
 */
export async function replayCompiledFlowPreview(params: {
  flow: CompiledFlow;
  runtimeOverrides?: Partial<Record<InputSlotKey, string>>;
  outputDir?: string;
  allowOverwrite?: boolean;
}): Promise<ReplayResult> {
  const { flow } = params;
  const runStart = performance.now();
  const baseOutputDir = path.join(
    path.resolve(params.outputDir?.trim() || getDefaultFlowCompilerDir()),
    "outputs",
  );

  const variableSet = new Set<InputSlotKey>(flow.variableSlots);
  const rawVaries = variableSet.has("rawJsonInput");
  const suppliedRaw = params.runtimeOverrides?.rawJsonInput;

  const resolvedInputs: Record<InputSlotKey, string> = {
    rawJsonInput: rawVaries ? (suppliedRaw ?? "") : (flow.fixedDefaults.rawJsonInput ?? ""),
    filterValue:
      variableSet.has("filterValue") && params.runtimeOverrides?.filterValue !== undefined
        ? params.runtimeOverrides.filterValue
        : flow.fixedDefaults.filterValue,
    reportTitle:
      variableSet.has("reportTitle") && params.runtimeOverrides?.reportTitle !== undefined
        ? params.runtimeOverrides.reportTitle
        : flow.fixedDefaults.reportTitle,
    outputFilename:
      variableSet.has("outputFilename") && params.runtimeOverrides?.outputFilename !== undefined
        ? params.runtimeOverrides.outputFilename
        : flow.fixedDefaults.outputFilename,
  };

  const steps: StepTrace[] = [];
  let wroteToDisk = false;
  let writtenPath: string | null = null;
  let renderedMarkdown: string | null = null;
  let matchedCount = 0;
  let totalCount = 0;

  const failAt = (
    stepIndex: number,
    stepId: StepTrace["id"],
    title: string,
    stepStart: number,
    errorCode: string,
    reason: string,
    incompleteWriteCleanedUp: boolean | null = null,
  ): ReplayResult => {
    steps.push({
      index: stepIndex,
      id: stepId,
      title,
      status: "failed",
      durationMs: Number((performance.now() - stepStart).toFixed(2)),
      detail: reason,
    });
    for (const remaining of flow.steps.filter((s) => s.index > stepIndex)) {
      steps.push({
        index: remaining.index,
        id: remaining.id,
        title: remaining.title,
        status: "skipped",
        durationMs: 0,
        detail: `Skipped after failure at Step ${stepIndex} (${stepId}).`,
      });
    }
    return {
      ok: false,
      executionMode: "in_process_preview",
      flowId: flow.id,
      modelCalls: 0,
      durationMs: Number((performance.now() - runStart).toFixed(2)),
      steps,
      failedStepIndex: stepIndex,
      failedStepId: stepId,
      errorCode,
      errorReason: reason,
      wroteToDisk,
      writtenPath,
      incompleteWriteCleanedUp,
      renderedMarkdown,
      matchedCount,
      totalCount,
    };
  };

  // STEP 1: parse_json_items
  const s1Start = performance.now();
  if (rawVaries && (!suppliedRaw || !suppliedRaw.trim())) {
    return failAt(
      1,
      "parse_json_items",
      "Parse & Validate JSON Items",
      s1Start,
      "MISSING_RUNTIME_INPUT",
      "Missing required runtime JSON input (rawJsonInput is marked varying). Refused to silently replay the recorded baseline sample.",
    );
  }

  let parsedRoot: Record<string, unknown>;
  try {
    const raw = JSON.parse(resolvedInputs.rawJsonInput);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return failAt(
        1,
        "parse_json_items",
        "Parse & Validate JSON Items",
        s1Start,
        "MALFORMED_SCHEMA",
        "Expected a top-level JSON object containing an items array.",
      );
    }
    parsedRoot = raw as Record<string, unknown>;
  } catch (err) {
    return failAt(
      1,
      "parse_json_items",
      "Parse & Validate JSON Items",
      s1Start,
      "MALFORMED_JSON",
      `Malformed JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const rawItems = parsedRoot[flow.itemsField];
  if (!Array.isArray(rawItems)) {
    return failAt(
      1,
      "parse_json_items",
      "Parse & Validate JSON Items",
      s1Start,
      "MALFORMED_SCHEMA",
      `Missing required array field "${flow.itemsField}" in JSON payload.`,
    );
  }

  for (let i = 0; i < rawItems.length; i++) {
    if (!rawItems[i] || typeof rawItems[i] !== "object" || Array.isArray(rawItems[i])) {
      return failAt(
        1,
        "parse_json_items",
        "Parse & Validate JSON Items",
        s1Start,
        "MALFORMED_ITEM",
        `Item at index ${i} in "${flow.itemsField}" is malformed (expected non-null JSON object, got ${rawItems[i] === null ? "null" : typeof rawItems[i]}).`,
      );
    }
  }

  const items = rawItems as Array<Record<string, unknown>>;
  totalCount = items.length;
  steps.push({
    index: 1,
    id: "parse_json_items",
    title: "Parse & Validate JSON Items",
    status: "passed",
    durationMs: Number((performance.now() - s1Start).toFixed(2)),
    detail: `Parsed ${totalCount} structured item(s) from "${flow.itemsField}".`,
  });

  // STEP 2: filter_by_field
  const s2Start = performance.now();
  if (!resolvedInputs.filterValue.trim()) {
    return failAt(
      2,
      "filter_by_field",
      "Filter Items by Field",
      s2Start,
      "INVALID_FILTER",
      "filterValue must be a non-empty string.",
    );
  }
  const targetVal = resolvedInputs.filterValue.trim().toLowerCase();
  const matched = items.filter(
    (item) => String(item[flow.filterField] ?? "").trim().toLowerCase() === targetVal,
  );
  matchedCount = matched.length;
  steps.push({
    index: 2,
    id: "filter_by_field",
    title: "Filter Items by Field",
    status: "passed",
    durationMs: Number((performance.now() - s2Start).toFixed(2)),
    detail: `Matched ${matchedCount} of ${totalCount} item(s) where ${flow.filterField} == "${resolvedInputs.filterValue}".`,
  });

  // STEP 3: render_markdown_brief
  const s3Start = performance.now();
  const releaseName = typeof parsedRoot.release === "string" ? parsedRoot.release : "unspecified";
  const mdLines = [
    `# ${resolvedInputs.reportTitle}`,
    "",
    `- **Release:** ${releaseName}`,
    `- **Filter:** \`${flow.filterField} == ${resolvedInputs.filterValue}\``,
    `- **Matched:** ${matchedCount} of ${totalCount} item(s)`,
    `- **Model Calls:** 0 (deterministic replay)`,
    "",
    "## Matched Items",
    ...(matched.length > 0
      ? matched.map(
          (item) =>
            `- **${String(item.id ?? "item")}** (${String(item.owner ?? "unassigned")}): ${String(item.title ?? JSON.stringify(item))}`,
        )
      : ["_No items matched this filter._"]),
    "",
  ];
  renderedMarkdown = mdLines.join("\n");
  steps.push({
    index: 3,
    id: "render_markdown_brief",
    title: "Render Markdown Brief",
    status: "passed",
    durationMs: Number((performance.now() - s3Start).toFixed(2)),
    detail: `Rendered ${renderedMarkdown.length} bytes of Markdown.`,
  });

  // STEP 4: write_report_file
  const s4Start = performance.now();
  let safeTarget: string;
  try {
    safeTarget = resolveSafeOutputFile(baseOutputDir, resolvedInputs.outputFilename);
  } catch (err) {
    return failAt(
      4,
      "write_report_file",
      "Write Output Markdown File",
      s4Start,
      "UNSAFE_OUTPUT_PATH",
      err instanceof Error ? err.message : String(err),
      true,
    );
  }

  let tmpPath: string | null = null;
  let createdReservation = false;

  try {
    await fs.mkdir(baseOutputDir, { recursive: true });
    if (!params.allowOverwrite) {
      try {
        const h = await fs.open(safeTarget, "wx");
        await h.close();
        createdReservation = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          return failAt(
            4,
            "write_report_file",
            "Write Output Markdown File",
            s4Start,
            "OUTPUT_EXISTS",
            `Refused to overwrite existing report "${safeTarget}". Choose a distinct filename or pass allowOverwrite.`,
            true,
          );
        }
        throw err;
      }
    }

    tmpPath = path.join(
      baseOutputDir,
      `.${resolvedInputs.outputFilename}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    const handle = await fs.open(tmpPath, "w");
    try {
      await handle.writeFile(renderedMarkdown, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, safeTarget);
    tmpPath = null;
    createdReservation = false;

    wroteToDisk = true;
    writtenPath = safeTarget;
    steps.push({
      index: 4,
      id: "write_report_file",
      title: "Write Output Markdown File",
      status: "passed",
      durationMs: Number((performance.now() - s4Start).toFixed(2)),
      detail: `Wrote ${Buffer.byteLength(renderedMarkdown, "utf8")} bytes to ${safeTarget}.`,
    });
  } catch (err) {
    let cleanedUp = true;
    if (tmpPath) {
      await fs.unlink(tmpPath).catch(() => {
        cleanedUp = false;
      });
    }
    if (createdReservation) {
      await fs.unlink(safeTarget).catch(() => {
        cleanedUp = false;
      });
    }
    return failAt(
      4,
      "write_report_file",
      "Write Output Markdown File",
      s4Start,
      "OUTPUT_WRITE_FAILED",
      `Output write failed: ${err instanceof Error ? err.message : String(err)}`,
      cleanedUp,
    );
  }

  return {
    ok: true,
    executionMode: "in_process_preview",
    flowId: flow.id,
    modelCalls: 0,
    durationMs: Number((performance.now() - runStart).toFixed(2)),
    steps,
    failedStepIndex: null,
    failedStepId: null,
    errorCode: null,
    errorReason: null,
    wroteToDisk,
    writtenPath,
    incompleteWriteCleanedUp: null,
    renderedMarkdown,
    matchedCount,
    totalCount,
  };
}
