import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export const INPUT_SLOT_KEYS = [
  "rawJsonInput",
  "filterValue",
  "reportTitle",
  "outputFilename",
] as const;

export type InputSlotKey = (typeof INPUT_SLOT_KEYS)[number];

export interface RecordedInputSlot {
  key: InputSlotKey;
  label: string;
  description: string;
  recordedValue: string;
  /** Whether the user marked this input as a runtime variable */
  varies: boolean;
}

export interface RecordedPipeline {
  id: string;
  name: string;
  slug: string;
  description: string;
  itemsField: string;
  filterField: string;
  slots: RecordedInputSlot[];
  steps: Array<{
    index: number;
    id: "parse_json_items" | "filter_by_field" | "render_markdown_brief" | "write_report_file";
    title: string;
    description: string;
  }>;
}

export const CompiledFlowSchema = z.object({
  schemaVersion: z.literal("1.0"),
  id: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  compiledAt: z.string().min(1),
  modelCallsAllowed: z.literal(0),
  /** True ONLY when the user explicitly locked `rawJsonInput` as fixed (never true when it varies). */
  embedsRecordedJson: z.boolean(),
  itemsField: z.string().min(1),
  filterField: z.string().min(1),
  variableSlots: z.array(z.enum(INPUT_SLOT_KEYS)),
  fixedDefaults: z.object({
    rawJsonInput: z.string().optional(),
    filterValue: z.string(),
    reportTitle: z.string(),
    outputFilename: z.string(),
  }),
  steps: z.array(
    z.object({
      index: z.number().int().positive(),
      id: z.enum([
        "parse_json_items",
        "filter_by_field",
        "render_markdown_brief",
        "write_report_file",
      ]),
      title: z.string().min(1),
    }),
  ),
});

export type CompiledFlow = z.infer<typeof CompiledFlowSchema>;

export interface CompileArtifactResult {
  flow: CompiledFlow;
  manifestPath: string;
  scriptCommandPath: string;
  outputsDir: string;
}

export function getDefaultFlowCompilerDir(): string {
  return path.join(os.homedir(), "Downloads", "Raycast-Flow-Compiler");
}

export function resolveSafeOutputFile(baseDir: string, filename: string): string {
  if (
    !filename ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    /^[a-zA-Z]:/.test(filename) ||
    !/^[a-zA-Z0-9._-]+$/.test(filename)
  ) {
    throw new Error(`Unsafe output filename rejected: "${filename}"`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Output path escapes allowed directory: "${filename}"`);
  }
  return resolvedTarget;
}

export function createDefaultRecordedPipeline(params: {
  rawJsonInput: string;
  filterValue: string;
  reportTitle: string;
  outputFilename: string;
  varyingKeys?: InputSlotKey[];
}): RecordedPipeline {
  const varyingSet = new Set<InputSlotKey>(
    params.varyingKeys ?? ["rawJsonInput", "filterValue", "reportTitle", "outputFilename"],
  );

  return {
    id: "flow_release_triage",
    name: "Release Issue Triage Packager",
    slug: "release-issue-triage-packager",
    description:
      "Example bundled 4-step pipeline: parse JSON payload → filter by priority → render Markdown brief → write output file.",
    itemsField: "items",
    filterField: "priority",
    slots: [
      {
        key: "rawJsonInput",
        label: "Input JSON Payload",
        description: "Raw JSON batch containing an `items` array of non-null objects.",
        recordedValue: params.rawJsonInput,
        varies: varyingSet.has("rawJsonInput"),
      },
      {
        key: "filterValue",
        label: "Filter Field Value",
        description: "Matches items where `item[filterField] === filterValue`.",
        recordedValue: params.filterValue,
        varies: varyingSet.has("filterValue"),
      },
      {
        key: "reportTitle",
        label: "Markdown Report Title",
        description: "Top-level `#` heading written to the compiled Markdown brief.",
        recordedValue: params.reportTitle,
        varies: varyingSet.has("reportTitle"),
      },
      {
        key: "outputFilename",
        label: "Output Filename",
        description: "Safe filename written inside the allowed outputs directory (existing files protected).",
        recordedValue: params.outputFilename,
        varies: varyingSet.has("outputFilename"),
      },
    ],
    steps: [
      {
        index: 1,
        id: "parse_json_items",
        title: "Parse & Validate JSON Items",
        description: "Parses JSON and verifies `items` is an array of non-null objects.",
      },
      {
        index: 2,
        id: "filter_by_field",
        title: "Filter Items by Field",
        description: "Keeps only records matching the configured or runtime `filterValue`.",
      },
      {
        index: 3,
        id: "render_markdown_brief",
        title: "Render Markdown Brief",
        description: "Formats matched records into a deterministic Markdown summary.",
      },
      {
        index: 4,
        id: "write_report_file",
        title: "Write Output Markdown File",
        description: "Atomically writes the Markdown brief without overwriting existing reports.",
      },
    ],
  };
}

/**
 * Emits a standalone executable Raycast Script Command (.mjs) with exact validation parity:
 * - Accepts new JSON via positional argument1 (file path or "clipboard"), `--input-file=<path>`, `--clipboard`, or stdin.
 * - NEVER silently falls back to the recorded baseline when `rawJsonInput` is marked varying and missing.
 * - Strictly rejects malformed JSON and malformed items (such as `null` or non-object array entries) at Step 1.
 * - Protects existing reports from unintended replacement (requires explicit `--overwrite`), cleans up temp files on Step 4 failure,
 *   and returns structured JSON diagnostics with `wroteToDisk`, `incompleteWriteCleanedUp`, and `modelCalls: 0`.
 */
export function emitRaycastScriptCommandSource(flow: CompiledFlow, outputsDir: string): string {
  const argHeaders: string[] = [];
  const rawVaries = flow.variableSlots.includes("rawJsonInput");
  const otherVarKeys = flow.variableSlots.filter((k) => k !== "rawJsonInput");

  // Raycast Script Commands support up to 3 positional arguments (@raycast.argument1..3).
  // When rawJsonInput varies, argument1 is ALWAYS the JSON input source (file path or "clipboard").
  const positionalBindings: string[] = [];
  if (rawVaries) {
    positionalBindings.push("rawJsonSource");
    argHeaders.push(
      '// @raycast.argument1 { "type": "text", "placeholder": "JSON file path or clipboard", "optional": false }',
    );
    otherVarKeys.slice(0, 2).forEach((key, idx) => {
      positionalBindings.push(key);
      argHeaders.push(
        `// @raycast.argument${idx + 2} { "type": "text", "placeholder": "${key}", "optional": true }`,
      );
    });
  } else {
    otherVarKeys.slice(0, 3).forEach((key, idx) => {
      positionalBindings.push(key);
      argHeaders.push(
        `// @raycast.argument${idx + 1} { "type": "text", "placeholder": "${key}", "optional": true }`,
      );
    });
  }

  const embeddedConfig = JSON.stringify(
    {
      flow,
      defaultOutputsDir: outputsDir,
      positionalBindings,
    },
    null,
    2,
  );

  return `#!/usr/bin/env node
// Required parameters:
// @raycast.schemaVersion 1
// @raycast.title ${flow.name}
// @raycast.mode fullOutput
// @raycast.packageName Flow Compiler
// @raycast.description Deterministic zero-model-call Script Command compiled by Flow Compiler.
${argHeaders.join("\n")}

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const CONFIG = ${embeddedConfig};

function emitFailure({
  started,
  steps,
  stepIndex,
  stepId,
  stepTitle,
  stepStart,
  errorCode,
  reason,
  wroteToDisk = false,
  writtenPath = null,
  incompleteWriteCleanedUp = null,
  matchedCount = 0,
  totalCount = 0,
}) {
  steps.push({
    index: stepIndex,
    id: stepId,
    title: stepTitle,
    status: "failed",
    durationMs: Number((performance.now() - stepStart).toFixed(2)),
    detail: reason,
  });
  for (const rem of CONFIG.flow.steps.filter((s) => s.index > stepIndex)) {
    steps.push({
      index: rem.index,
      id: rem.id,
      title: rem.title,
      status: "skipped",
      durationMs: 0,
      detail: "Skipped after failure at Step " + stepIndex + " (" + stepId + ").",
    });
  }
  const payload = {
    ok: false,
    flowId: CONFIG.flow.id,
    modelCalls: 0,
    durationMs: Number((performance.now() - started).toFixed(2)),
    failedStepIndex: stepIndex,
    failedStepId: stepId,
    errorCode,
    errorReason: reason,
    wroteToDisk,
    writtenPath,
    incompleteWriteCleanedUp,
    matchedCount,
    totalCount,
    steps,
  };
  process.stderr.write(JSON.stringify(payload, null, 2) + "\\n");
  process.exit(1);
}

function parseFlags(argv) {
  const flags = {
    inputFile: null,
    useClipboard: false,
    overwrite: false,
    outputDir: null,
    filterValue: null,
    reportTitle: null,
    outputFilename: null,
  };
  const positional = [];
  for (const arg of argv) {
    if (arg.startsWith("--input-file=")) flags.inputFile = arg.slice("--input-file=".length);
    else if (arg === "--clipboard") flags.useClipboard = true;
    else if (arg === "--overwrite") flags.overwrite = true;
    else if (arg.startsWith("--output-dir=")) flags.outputDir = arg.slice("--output-dir=".length);
    else if (arg.startsWith("--filter-value=")) flags.filterValue = arg.slice("--filter-value=".length);
    else if (arg.startsWith("--report-title=")) flags.reportTitle = arg.slice("--report-title=".length);
    else if (arg.startsWith("--output-filename=")) flags.outputFilename = arg.slice("--output-filename=".length);
    else positional.push(arg);
  }
  return { flags, positional };
}

async function readClipboardVerified() {
  if (process.platform === "darwin") {
    const { stdout } = await execFileAsync("pbpaste");
    return stdout;
  }
  throw new Error("Clipboard handoff requires macOS pbpaste; pass a JSON file path or stdin instead.");
}

async function main() {
  const started = performance.now();
  const steps = [];
  const { flags, positional } = parseFlags(process.argv.slice(2));
  const varSet = new Set(CONFIG.flow.variableSlots);

  const inputs = {
    rawJsonInput: varSet.has("rawJsonInput") ? "" : (CONFIG.flow.fixedDefaults.rawJsonInput ?? ""),
    filterValue: CONFIG.flow.fixedDefaults.filterValue,
    reportTitle: CONFIG.flow.fixedDefaults.reportTitle,
    outputFilename: CONFIG.flow.fixedDefaults.outputFilename,
  };
  let runtimeJsonProvided = !varSet.has("rawJsonInput");
  let rawJsonSourceArg = null;

  // Bind positional args according to compiled positionalBindings
  CONFIG.positionalBindings.forEach((binding, idx) => {
    const val = positional[idx];
    if (typeof val !== "string" || val.trim().length === 0) return;
    if (binding === "rawJsonSource") {
      rawJsonSourceArg = val.trim();
    } else if (varSet.has(binding)) {
      inputs[binding] = val.trim();
    }
  });

  // Explicit named flags override positional defaults when slot is varying
  if (flags.filterValue !== null && varSet.has("filterValue")) inputs.filterValue = flags.filterValue;
  if (flags.reportTitle !== null && varSet.has("reportTitle")) inputs.reportTitle = flags.reportTitle;
  if (flags.outputFilename !== null && varSet.has("outputFilename")) inputs.outputFilename = flags.outputFilename;

  // STEP 1: Acquire runtime JSON (when varying) & parse/validate items strictly
  const s1Start = performance.now();
  if (varSet.has("rawJsonInput")) {
    try {
      if (flags.inputFile) {
        inputs.rawJsonInput = await fs.readFile(path.resolve(flags.inputFile), "utf8");
        runtimeJsonProvided = true;
      } else if (flags.useClipboard || rawJsonSourceArg === "clipboard") {
        const clipText = await readClipboardVerified();
        if (!clipText.trim()) {
          emitFailure({
            started,
            steps,
            stepIndex: 1,
            stepId: "parse_json_items",
            stepTitle: "Parse & Validate JSON Items",
            stepStart: s1Start,
            errorCode: "MISSING_RUNTIME_INPUT",
            reason: "Clipboard is empty; cannot run because rawJsonInput is marked as varying. Never silently falls back to the recorded baseline.",
          });
        }
        inputs.rawJsonInput = clipText;
        runtimeJsonProvided = true;
      } else if (rawJsonSourceArg) {
        inputs.rawJsonInput = await fs.readFile(path.resolve(rawJsonSourceArg), "utf8");
        runtimeJsonProvided = true;
      } else if (!process.stdin.isTTY) {
        const chunks = [];
        for await (const chunk of process.stdin) chunks.push(chunk);
        const stdinText = Buffer.concat(chunks).toString("utf8");
        if (stdinText.trim().length > 0) {
          inputs.rawJsonInput = stdinText;
          runtimeJsonProvided = true;
        }
      }
    } catch (err) {
      emitFailure({
        started,
        steps,
        stepIndex: 1,
        stepId: "parse_json_items",
        stepTitle: "Parse & Validate JSON Items",
        stepStart: s1Start,
        errorCode: "INPUT_READ_FAILED",
        reason: "Could not read runtime JSON input: " + (err instanceof Error ? err.message : String(err)),
      });
    }

    if (!runtimeJsonProvided || !inputs.rawJsonInput.trim()) {
      emitFailure({
        started,
        steps,
        stepIndex: 1,
        stepId: "parse_json_items",
        stepTitle: "Parse & Validate JSON Items",
        stepStart: s1Start,
        errorCode: "MISSING_RUNTIME_INPUT",
        reason: 'Missing required runtime JSON input (pass a JSON file path, "clipboard", --input-file=<path>, or pipe stdin). Refused to silently replay the recorded baseline sample.',
      });
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(inputs.rawJsonInput);
  } catch (err) {
    emitFailure({
      started,
      steps,
      stepIndex: 1,
      stepId: "parse_json_items",
      stepTitle: "Parse & Validate JSON Items",
      stepStart: s1Start,
      errorCode: "MALFORMED_JSON",
      reason: "Malformed JSON syntax: " + (err instanceof Error ? err.message : String(err)),
    });
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    emitFailure({
      started,
      steps,
      stepIndex: 1,
      stepId: "parse_json_items",
      stepTitle: "Parse & Validate JSON Items",
      stepStart: s1Start,
      errorCode: "MALFORMED_SCHEMA",
      reason: "Expected a top-level JSON object containing an items array.",
    });
  }

  const rawItems = parsed[CONFIG.flow.itemsField];
  if (!Array.isArray(rawItems)) {
    emitFailure({
      started,
      steps,
      stepIndex: 1,
      stepId: "parse_json_items",
      stepTitle: "Parse & Validate JSON Items",
      stepStart: s1Start,
      errorCode: "MALFORMED_SCHEMA",
      reason: 'Missing required array field "' + CONFIG.flow.itemsField + '" in JSON payload.',
    });
  }

  // Parity check: reject null, primitive, or array elements inside items at Step 1
  for (let i = 0; i < rawItems.length; i++) {
    if (!rawItems[i] || typeof rawItems[i] !== "object" || Array.isArray(rawItems[i])) {
      emitFailure({
        started,
        steps,
        stepIndex: 1,
        stepId: "parse_json_items",
        stepTitle: "Parse & Validate JSON Items",
        stepStart: s1Start,
        errorCode: "MALFORMED_ITEM",
        reason: 'Item at index ' + i + ' in "' + CONFIG.flow.itemsField + '" is malformed (expected non-null JSON object, got ' + (rawItems[i] === null ? "null" : typeof rawItems[i]) + ').',
      });
    }
  }

  const totalCount = rawItems.length;
  steps.push({
    index: 1,
    id: "parse_json_items",
    title: "Parse & Validate JSON Items",
    status: "passed",
    durationMs: Number((performance.now() - s1Start).toFixed(2)),
    detail: 'Parsed ' + totalCount + ' structured item(s) from "' + CONFIG.flow.itemsField + '".',
  });

  // STEP 2: filter_by_field
  const s2Start = performance.now();
  if (!inputs.filterValue || !inputs.filterValue.trim()) {
    emitFailure({
      started,
      steps,
      stepIndex: 2,
      stepId: "filter_by_field",
      stepTitle: "Filter Items by Field",
      stepStart: s2Start,
      errorCode: "INVALID_FILTER",
      reason: "filterValue must be a non-empty string.",
      totalCount,
    });
  }
  const targetVal = inputs.filterValue.trim().toLowerCase();
  const matched = rawItems.filter(
    (item) => String(item[CONFIG.flow.filterField] ?? "").trim().toLowerCase() === targetVal,
  );
  const matchedCount = matched.length;
  steps.push({
    index: 2,
    id: "filter_by_field",
    title: "Filter Items by Field",
    status: "passed",
    durationMs: Number((performance.now() - s2Start).toFixed(2)),
    detail: 'Matched ' + matchedCount + ' of ' + totalCount + ' item(s) where ' + CONFIG.flow.filterField + ' == "' + inputs.filterValue + '".',
  });

  // STEP 3: render_markdown_brief
  const s3Start = performance.now();
  const releaseName = typeof parsed.release === "string" ? parsed.release : "unspecified";
  const lines = [
    "# " + inputs.reportTitle,
    "",
    "- **Release:** " + releaseName,
    "- **Filter:** \`" + CONFIG.flow.filterField + " == " + inputs.filterValue + "\`",
    "- **Matched:** " + matchedCount + " of " + totalCount + " item(s)",
    "- **Model Calls:** 0 (deterministic replay)",
    "",
    "## Matched Items",
    ...(matched.length > 0
      ? matched.map((m) => "- **" + String(m.id ?? "item") + "** (" + String(m.owner ?? "unassigned") + "): " + String(m.title ?? JSON.stringify(m)))
      : ["_No items matched this filter._"]),
    "",
  ];
  const markdown = lines.join("\\n");
  steps.push({
    index: 3,
    id: "render_markdown_brief",
    title: "Render Markdown Brief",
    status: "passed",
    durationMs: Number((performance.now() - s3Start).toFixed(2)),
    detail: "Rendered " + markdown.length + " bytes of Markdown.",
  });

  // STEP 4: write_report_file (protects existing reports, cleans up temp files on failure)
  const s4Start = performance.now();
  const filename = inputs.outputFilename;
  if (
    !filename ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\\\") ||
    filename.includes("\\0") ||
    /^[a-zA-Z]:/.test(filename) ||
    !/^[a-zA-Z0-9._-]+$/.test(filename)
  ) {
    emitFailure({
      started,
      steps,
      stepIndex: 4,
      stepId: "write_report_file",
      stepTitle: "Write Output Markdown File",
      stepStart: s4Start,
      errorCode: "UNSAFE_OUTPUT_PATH",
      reason: 'Unsafe output filename rejected: "' + filename + '"',
      matchedCount,
      totalCount,
    });
  }

  const outDir = path.resolve(flags.outputDir || CONFIG.defaultOutputsDir);
  const outPath = path.resolve(outDir, filename);
  const rel = path.relative(outDir, outPath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    emitFailure({
      started,
      steps,
      stepIndex: 4,
      stepId: "write_report_file",
      stepTitle: "Write Output Markdown File",
      stepStart: s4Start,
      errorCode: "UNSAFE_OUTPUT_PATH",
      reason: 'Output path escapes allowed directory: "' + filename + '"',
      matchedCount,
      totalCount,
    });
  }

  let tmpPath = null;
  let reservedHandle = null;
  let createdReservation = false;

  try {
    await fs.mkdir(outDir, { recursive: true });

    if (!flags.overwrite) {
      // Protect existing reports from unintended replacement using O_CREAT | O_EXCL
      try {
        reservedHandle = await fs.open(outPath, "wx");
        await reservedHandle.close();
        reservedHandle = null;
        createdReservation = true;
      } catch (err) {
        if (err && err.code === "EEXIST") {
          emitFailure({
            started,
            steps,
            stepIndex: 4,
            stepId: "write_report_file",
            stepTitle: "Write Output Markdown File",
            stepStart: s4Start,
            errorCode: "OUTPUT_EXISTS",
            reason: 'Refused to overwrite existing report "' + outPath + '". Pass a distinct outputFilename or --overwrite.',
            wroteToDisk: false,
            writtenPath: null,
            incompleteWriteCleanedUp: true,
            matchedCount,
            totalCount,
          });
        }
        throw err;
      }
    }

    tmpPath = path.join(outDir, "." + filename + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp");
    const handle = await fs.open(tmpPath, "w");
    try {
      await handle.writeFile(markdown, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, outPath);
    tmpPath = null;
    createdReservation = false;
  } catch (err) {
    let cleanedUp = true;
    if (reservedHandle) {
      await reservedHandle.close().catch(() => { cleanedUp = false; });
    }
    if (tmpPath) {
      await fs.unlink(tmpPath).catch(() => { cleanedUp = false; });
    }
    if (createdReservation) {
      await fs.unlink(outPath).catch(() => { cleanedUp = false; });
    }
    emitFailure({
      started,
      steps,
      stepIndex: 4,
      stepId: "write_report_file",
      stepTitle: "Write Output Markdown File",
      stepStart: s4Start,
      errorCode: "OUTPUT_WRITE_FAILED",
      reason: "Output write failed: " + (err instanceof Error ? err.message : String(err)),
      wroteToDisk: false,
      writtenPath: null,
      incompleteWriteCleanedUp: cleanedUp,
      matchedCount,
      totalCount,
    });
  }

  steps.push({
    index: 4,
    id: "write_report_file",
    title: "Write Output Markdown File",
    status: "passed",
    durationMs: Number((performance.now() - s4Start).toFixed(2)),
    detail: "Wrote " + Buffer.byteLength(markdown, "utf8") + " bytes to " + outPath + ".",
  });

  const durationMs = Number((performance.now() - started).toFixed(2));
  process.stdout.write(
    JSON.stringify(
      {
        ok: true,
        flowId: CONFIG.flow.id,
        modelCalls: 0,
        durationMs,
        matchedCount,
        totalCount,
        wroteToDisk: true,
        writtenPath: outPath,
        renderedMarkdown: markdown,
        steps,
      },
      null,
      2,
    ) + "\\n",
  );
}

void main();
`;
}

export async function compileRecordedPipeline(
  pipeline: RecordedPipeline,
  outputDir?: string,
): Promise<CompileArtifactResult> {
  const baseDir = path.resolve(outputDir?.trim() || getDefaultFlowCompilerDir());
  const scriptsDir = path.join(baseDir, "scripts");
  const outputsDir = path.join(baseDir, "outputs");
  await fs.mkdir(scriptsDir, { recursive: true });

  const slotMap = new Map(pipeline.slots.map((s) => [s.key, s]));
  const variableSlots = pipeline.slots.filter((s) => s.varies).map((s) => s.key);
  const rawVaries = variableSlots.includes("rawJsonInput");

  // Omit the recorded JSON payload from compiled artifacts whenever `rawJsonInput` varies at runtime.
  // Embed it ONLY when the user explicitly locks `rawJsonInput` as a fixed constant.
  const fixedDefaults: {
    rawJsonInput?: string;
    filterValue: string;
    reportTitle: string;
    outputFilename: string;
  } = {
    filterValue: slotMap.get("filterValue")?.recordedValue ?? "",
    reportTitle: slotMap.get("reportTitle")?.recordedValue ?? "",
    outputFilename: slotMap.get("outputFilename")?.recordedValue ?? "flow-output.md",
  };
  if (!rawVaries) {
    fixedDefaults.rawJsonInput = slotMap.get("rawJsonInput")?.recordedValue ?? "";
  }

  const flow = CompiledFlowSchema.parse({
    schemaVersion: "1.0",
    id: pipeline.id,
    name: pipeline.name,
    slug: pipeline.slug,
    compiledAt: new Date().toISOString(),
    modelCallsAllowed: 0,
    embedsRecordedJson: !rawVaries,
    itemsField: pipeline.itemsField,
    filterField: pipeline.filterField,
    variableSlots,
    fixedDefaults,
    steps: pipeline.steps.map((s) => ({ index: s.index, id: s.id, title: s.title })),
  });

  const manifestPath = path.join(baseDir, `${flow.slug}.compiled.json`);
  const scriptCommandPath = path.join(scriptsDir, `${flow.slug}.mjs`);

  await fs.writeFile(manifestPath, JSON.stringify(flow, null, 2) + "\n", "utf8");
  await fs.writeFile(scriptCommandPath, emitRaycastScriptCommandSource(flow, outputsDir), {
    encoding: "utf8",
    mode: 0o755,
  });

  return {
    flow,
    manifestPath,
    scriptCommandPath,
    outputsDir,
  };
}
