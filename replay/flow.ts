import { readFile } from "node:fs/promises";
import { createDefaultRecordedPipeline, compileRecordedPipeline } from "../flow-compiler/src/core/compiler";
import { executeEmittedScriptCommand } from "../flow-compiler/src/core/scriptRunner";
import {
  FRESH_INPUT_ONE as input,
  RECORDED_BASELINE_SAMPLE as base,
} from "../flow-compiler/src/fixtures/pipelines";

export async function run(mode: "before" | "after", dir: string) {
  const pipeline = createDefaultRecordedPipeline({
    rawJsonInput: base.rawJson,
    filterValue: base.suggestedFilterValue,
    reportTitle: base.suggestedTitle,
    outputFilename: base.suggestedFilename,
  });
  if (mode === "before") {
    const metrics: Array<[string, string]> = [
      ["Steps", String(pipeline.steps.length)],
      ["Inputs", String(pipeline.slots.filter((s) => s.varies).length)],
      ["Source", "Checkout"],
    ];
    return {
      title: "Turn a workflow into a command",
      summary: "Compile the checkout triage steps once, then run them on a new payments release.",
      metrics,
      rows: pipeline.steps.map((step, i) => ({
        title: step.title,
        detail: step.description,
        status: "Recorded",
        tone: "muted" as const,
        code: [
          "items[] → priority = high → Markdown → file",
          "",
          ...pipeline.slots.map(
            (s, j) => (j === i ? "→ " : "  ") + s.label + " · " + (s.varies ? "variable" : "fixed"),
          ),
        ].join("\n"),
      })),
    };
  }
  const compiled = await compileRecordedPipeline(pipeline, dir);
  const { result } = await executeEmittedScriptCommand({
    scriptCommandPath: compiled.scriptCommandPath,
    stdinText: input.rawJson,
    args: [
      "--filter-value=" + input.suggestedFilterValue,
      "--report-title=" + input.suggestedTitle,
      "--output-filename=" + input.suggestedFilename,
    ],
  });
  if (!result.ok || !result.writtenPath) throw new Error(result.errorReason || "Missing output");
  const report = await readFile(result.writtenPath, "utf8");
  const metrics: Array<[string, string]> = [
    ["High priority", result.matchedCount + " of " + result.totalCount],
    ["Steps passed", String(result.steps.filter((s) => s.status === "passed").length)],
    ["Model calls", String(result.modelCalls)],
  ];
  return {
    title: "Payments brief saved",
    summary: "The generated Script Command ran in Node and wrote the high-priority issues to Markdown.",
    metrics,
    rows: result.steps.map((step, i) => ({
      title: step.title,
      detail: i === 3 ? input.suggestedFilename : step.detail,
      status: step.status === "passed" ? "Passed" : "Failed",
      tone: step.status === "passed" ? ("ok" as const) : ("bad" as const),
      code: report
        .trim()
        .replaceAll("**", "")
        .replace("## Matched Items", "Matched issues")
        .replace(/^- (PAY-\d+ \(\w+\)): /gm, "$1\n")
        .split("\n")
        .slice(0, 12)
        .join("\n"),
    })),
  };
}
