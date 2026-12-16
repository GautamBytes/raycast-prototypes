import { runAutomationTestSuite } from "../test-automation/src/core/dryRunRunner";
import {
  REGRESSED_V1_AUTOMATION,
  FIXED_V2_AUTOMATION,
  RELEASE_TRIAGE_SCENARIOS,
} from "../test-automation/src/fixtures/releaseTriage";

export async function run(mode: "before" | "after", _dir: string) {
  const scenarios = RELEASE_TRIAGE_SCENARIOS;
  const baseline = await runAutomationTestSuite({ automation: REGRESSED_V1_AUTOMATION, scenarios });
  const report =
    mode === "before"
      ? baseline
      : await runAutomationTestSuite({
          automation: FIXED_V2_AUTOMATION,
          scenarios,
          previousRun: baseline,
        });
  const metrics: Array<[string, string]> = [
    ["Scenarios passed", `${report.passedCount} / ${report.totalCount}`],
    ["Send attempts", String(report.externalWritesAttempted)],
    ["External writes", String(report.externalWritesExecuted)],
  ];
  return {
    title: report.allPassed ? "Draft-only rerun passed" : "Caught an unintended send",
    summary: report.allPassed
      ? "The same three inbox scenarios now pass. The customer reply stays a draft."
      : "The VIP scenario requires a draft. The dry run intercepted a proposed message.",
    metrics,
    rows: [...report.results]
      .sort(
        (a, b) =>
          Number(b.scenarioId === "scen_customer_outage") - Number(a.scenarioId === "scen_customer_outage"),
      )
      .map((result) => {
        const diff = report.comparison?.scenarioDiffs.find((s) => s.scenarioId === result.scenarioId);
        const scenario = scenarios.find((s) => s.id === result.scenarioId)!;
        return {
          title: result.scenarioName.split(" (")[0],
          status: !result.passed ? "Blocked" : diff?.transition === "fixed" ? "Fixed" : "Passed",
          tone: result.passed ? ("ok" as const) : ("bad" as const),
          detail: scenario.input.subject,
          code: [
            "Intercepted tools",
            ...result.actionTrace.map((t) => `${t.stepIndex}. ${t.toolName}`),
            "",
            ...(diff?.removedTools.map((name) => `Removed  ${name}`) ?? []),
            ...(diff?.addedTools.map((name) => `Added    ${name}`) ?? []),
            `External writes   ${result.externalWritesExecuted}`,
            `Send attempts     ${result.externalWritesAttempted}`,
          ].join("\n"),
        };
      }),
  };
}
