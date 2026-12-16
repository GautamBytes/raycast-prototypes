import {
  Action,
  ActionPanel,
  Color,
  Detail,
  getPreferenceValues,
  Icon,
  List,
  showInFinder,
  showToast,
  Toast,
} from "@raycast/api";
import { useEffect, useState } from "react";
import {
  exportRehearsalReport,
  runAutomationTestSuite,
} from "./core/dryRunRunner";
import type {
  AutomationConfig,
  AutomationRehearsalReport,
  ScenarioRunResult,
} from "./core/schema";
import {
  FIXED_V2_AUTOMATION,
  REGRESSED_V1_AUTOMATION,
  RELEASE_TRIAGE_SCENARIOS,
} from "./fixtures/releaseTriage";

interface Preferences {
  outputDirectory?: string;
}

function formatScenarioMarkdown(result: ScenarioRunResult): string {
  const statusLine = result.passed
    ? `### ✅ PASS — ${result.scenarioName}`
    : `### ❌ FAIL — ${result.scenarioName}`;

  const failedChecks = result.checks.filter((c) => !c.passed);
  const failingCallout =
    failedChecks.length > 0
      ? [
          "#### Failing Check(s)",
          ...failedChecks.map((c) => `- **[${c.kind}]** ${c.message}`),
          "",
        ].join("\n")
      : "";

  const traceLines = result.actionTrace.map((t) => {
    const badge =
      t.policyVerdict === "allowed_in_dry_run"
        ? "Intercepted (allowed in dry-run)"
        : t.policyVerdict === "forbidden_by_scenario"
          ? "REGRESSION: Forbidden external write intercepted"
          : "BLOCKED: Undeclared tool intercepted";
    return [
      `${t.stepIndex}. **\`${t.toolName}\`** — _${badge}_`,
      `   - Side-effect class: \`${t.sideEffectKind}\` · Executed externally: **\`false\`**`,
      t.rationale ? `   - Rationale: ${t.rationale}` : "",
      "   ```json",
      ...JSON.stringify(t.args, null, 2)
        .split("\n")
        .map((line) => `   ${line}`),
      "   ```",
    ]
      .filter(Boolean)
      .join("\n");
  });

  const checkLines = result.checks.map(
    (c) => `- ${c.passed ? "✅" : "❌"} **\`${c.id}\`**: ${c.message}`,
  );

  return [
    statusLine,
    "",
    failingCallout,
    "#### Dry-Run Action Trace (Zero External Writes)",
    traceLines.length > 0 ? traceLines.join("\n") : "_No tools proposed._",
    "",
    "#### Verification Checks",
    ...checkLines,
  ].join("\n");
}

function RunDiffDetail({ report }: { report: AutomationRehearsalReport }) {
  const diff = report.comparison;
  if (!diff) {
    return (
      <Detail
        navigationTitle="Before / After Run Diff"
        markdown="Run at least two dry-run rehearsals (for example, `v1` regressed followed by `v2` fixed) to inspect the before/after comparison diff."
      />
    );
  }

  const md = [
    `# Before / After Rehearsal Diff`,
    "",
    `- **Previous**: ${diff.previousVersionLabel} (\`${diff.previousRunId}\`)`,
    `- **Current**: ${diff.currentVersionLabel} (\`${report.runId}\`)`,
    `- **Prompt Changed**: ${diff.promptChanged ? "Yes" : "No"}`,
    `- **Removed Allowed Tools**: ${diff.removedAllowedTools.length > 0 ? diff.removedAllowedTools.map((t) => `\`${t}\``).join(", ") : "_None_"}`,
    `- **Added Allowed Tools**: ${diff.addedAllowedTools.length > 0 ? diff.addedAllowedTools.map((t) => `\`${t}\``).join(", ") : "_None_"}`,
    `- **External Writes Executed**: **\`${report.externalWritesExecuted}\`** (verified zero)`,
    "",
    "## Scenario Transitions",
    ...diff.scenarioDiffs.map((s) => {
      const icon =
        s.transition === "fixed"
          ? "✅ FIXED"
          : s.transition === "regressed"
            ? "❌ REGRESSED"
            : s.transition === "still_passing"
              ? "✓ Still passing"
              : "✗ Still failing";
      const toolChanges = [
        ...s.removedCalls.map((c) => `- removed \`${c.toolName}\` (#${c.occurrenceIndex}, ${c.summary})`),
        ...s.addedCalls.map((c) => `+ added \`${c.toolName}\` (#${c.occurrenceIndex}, ${c.summary})`),
        ...s.argumentChanges.map(
          (a) =>
            `~ \`${a.toolName}.${a.field}\`: ${JSON.stringify(a.previousValue)} → ${JSON.stringify(a.currentValue)}`,
        ),
      ].join(" · ");
      return `- **${s.scenarioName}** — ${icon}${toolChanges ? ` (${toolChanges})` : ""}`;
    }),
  ].join("\n");

  return (
    <Detail
      navigationTitle="Before / After Run Diff"
      markdown={md}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Run Diff Markdown" content={md} />
        </ActionPanel>
      }
    />
  );
}

export default function OpenTestAutomationCommand() {
  const prefs = getPreferenceValues<Preferences>();
  const [activeConfig, setActiveConfig] = useState<AutomationConfig>(REGRESSED_V1_AUTOMATION);
  const [report, setReport] = useState<AutomationRehearsalReport | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [lastExportPath, setLastExportPath] = useState<string | null>(null);

  async function executeRehearsal(
    nextConfig: AutomationConfig,
    previousRun?: AutomationRehearsalReport,
    toastMessage?: string,
  ) {
    setIsLoading(true);
    try {
      const nextReport = await runAutomationTestSuite({
        automation: nextConfig,
        scenarios: RELEASE_TRIAGE_SCENARIOS,
        previousRun,
      });
      setActiveConfig(nextConfig);
      setReport(nextReport);
      if (toastMessage) {
        await showToast({
          style: nextReport.allPassed ? Toast.Style.Success : Toast.Style.Failure,
          title: nextReport.allPassed
            ? `Passed ${nextReport.passedCount}/${nextReport.totalCount} · 0 external writes`
            : `Caught regression: ${nextReport.passedCount}/${nextReport.totalCount} passed`,
          message: toastMessage,
        });
      }
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Test Automation failed",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    void executeRehearsal(REGRESSED_V1_AUTOMATION);
  }, []);

  async function handleExport() {
    if (!report) return;
    try {
      const writtenPath = await exportRehearsalReport({
        report,
        outputDir: prefs.outputDirectory,
      });
      setLastExportPath(writtenPath);
      await showToast({
        style: Toast.Style.Success,
        title: "Exported rehearsal report",
        message: writtenPath,
      });
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Export failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function renderAutomationActions() {
    const isFixed = activeConfig.versionLabel === FIXED_V2_AUTOMATION.versionLabel;
    return (
      <ActionPanel>
        <ActionPanel.Section title="Manage Automations — Rehearsal Actions">
          <Action
            title="Test Automation (Dry-Run Now)"
            icon={Icon.CheckCircle}
            shortcut={{ modifiers: ["cmd"], key: "t" }}
            onAction={() =>
              void executeRehearsal(
                activeConfig,
                report ?? undefined,
                `Rehearsed ${activeConfig.versionLabel} with 0 external writes`,
              )
            }
          />
          {!isFixed ? (
            <Action
              title="Apply Draft-Only Fix (v2) & Rerun Test"
              icon={Icon.Wand}
              shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
              onAction={() =>
                void executeRehearsal(
                  FIXED_V2_AUTOMATION,
                  report ?? undefined,
                  "Removed send_message and enforced draft-only prompt",
                )
              }
            />
          ) : (
            <Action
              title="Switch Back to Regressed v1 & Rerun Test"
              icon={Icon.ExclamationMark}
              shortcut={{ modifiers: ["cmd", "shift"], key: "b" }}
              onAction={() =>
                void executeRehearsal(
                  REGRESSED_V1_AUTOMATION,
                  report ?? undefined,
                  "Restored v1 send_message config to reproduce regression",
                )
              }
            />
          )}
          {report?.comparison && (
            <Action.Push
              title="Inspect Before / After Run Diff"
              icon={Icon.Switch}
              shortcut={{ modifiers: ["cmd"], key: "d" }}
              target={<RunDiffDetail report={report} />}
            />
          )}
        </ActionPanel.Section>
        <ActionPanel.Section title="Artifacts & Safety">
          <Action
            title="Export Rehearsal Report (JSON)"
            icon={Icon.Download}
            shortcut={{ modifiers: ["cmd"], key: "e" }}
            onAction={() => void handleExport()}
          />
          {lastExportPath && (
            <Action
              title="Reveal Last Report in Finder"
              icon={Icon.Finder}
              onAction={() => void showInFinder(lastExportPath)}
            />
          )}
          <Action
            title="Run Automation Now (Disabled in Dry-Run Prototype)"
            icon={Icon.Lock}
            onAction={() =>
              void showToast({
                style: Toast.Style.Animated,
                title: "Live execution disabled",
                message: "This prototype only executes dry-run rehearsals with zero external writes.",
              })
            }
          />
        </ActionPanel.Section>
      </ActionPanel>
    );
  }

  const blockedTools = report?.results.flatMap((scenario) =>
    scenario.actionTrace.filter((step) => step.policyVerdict !== "allowed_in_dry_run")
      .map((step) => `**${scenario.scenarioName}** · blocked \`${step.toolName}\``),
  );
  return (
    <List
      isLoading={isLoading}
      isShowingDetail
      navigationTitle="Test Automation · Release triage"
      searchBarPlaceholder="Find an inbox scenario or inspect its checks…"
    >
      <List.Section
        title="Dry run"
        subtitle={
          report
            ? `${report.passedCount}/${report.totalCount} passed · ${report.externalWritesExecuted} external writes`
            : "Initializing dry-run..."
        }
      >
        <List.Item
          id="automation_config"
          icon={
            report?.allPassed
              ? { source: Icon.CheckCircle, tintColor: Color.Green }
              : { source: Icon.ExclamationMark, tintColor: Color.Red }
          }
          title={activeConfig.name}
          subtitle={activeConfig.versionLabel.split(" ")[0]}
          accessories={[
            {
              tag: {
                value: report
                  ? report.allPassed
                    ? `${report.passedCount}/${report.totalCount} Passed`
                    : `${report.failedCount} Regression`
                  : "Running",
                color: !report ? Color.SecondaryText : report.allPassed ? Color.Green : Color.Red,
              },
            },
          ]}
          detail={
            <List.Item.Detail
              markdown={[
                `### ${report?.allPassed ? "All scenarios passed" : report ? "Review before enabling" : "Running checks…"}`,
                ...(blockedTools ?? []),
                "",
                report ? `**${report.externalWritesAttempted}** attempted · **${report.externalWritesExecuted}** external writes executed` : "",
                "",
                `**${activeConfig.name}** · ${activeConfig.versionLabel}`,
                "",
                `**Prompt:**`,
                `> ${activeConfig.prompt}`,
                "",
                report?.comparison
                  ? [
                      "#### Latest Before / After Comparison",
                      ...report.comparison.scenarioDiffs
                        .filter(
                          (d) =>
                            d.transition === "fixed" ||
                            d.transition === "regressed" ||
                            d.addedCalls.length > 0 ||
                            d.removedCalls.length > 0 ||
                            d.argumentChanges.length > 0,
                        )
                        .map((d) => {
                          const label =
                            d.transition === "fixed"
                              ? "✅ FAIL → PASS"
                              : d.transition === "regressed"
                                ? "❌ PASS → FAIL"
                                : d.currentPassed
                                  ? "✓ Pass (call diff)"
                                  : "✗ Fail (call diff)";
                          const parts = [
                            ...d.removedCalls.map((c) => `-${c.toolName}(${c.summary})`),
                            ...d.addedCalls.map((c) => `+${c.toolName}(${c.summary})`),
                            ...d.argumentChanges.map(
                              (a) =>
                                `${a.toolName}.${a.field}: ${JSON.stringify(a.previousValue)} → ${JSON.stringify(a.currentValue)}`,
                            ),
                          ];
                          return `- **${d.scenarioName}**: ${label}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
                        }),
                    ].join("\n")
                  : "Press **`⌘⇧F`** to apply the draft-only fix (`v2`) and compare the before/after rerun diff.",
              ].join("\n")}
              metadata={
                <List.Item.Detail.Metadata>
                  <List.Item.Detail.Metadata.Label title="Schedule" text={activeConfig.schedule} />
                  <List.Item.Detail.Metadata.Label
                    title="Config Hash"
                    text={report?.configHash ?? "pending"}
                  />
                  <List.Item.Detail.Metadata.TagList title="Allowed Tools">
                    {activeConfig.allowedTools.map((tool) => (
                      <List.Item.Detail.Metadata.TagList.Item
                        key={tool}
                        text={tool}
                        color={tool === "send_message" ? Color.Red : Color.Blue}
                      />
                    ))}
                  </List.Item.Detail.Metadata.TagList>
                  <List.Item.Detail.Metadata.Separator />
                  <List.Item.Detail.Metadata.Label
                    title="External write attempts"
                    text={String(report?.externalWritesAttempted ?? 0)}
                  />
                  <List.Item.Detail.Metadata.TagList title="Executed">
                    <List.Item.Detail.Metadata.TagList.Item
                      text={`${report?.externalWritesExecuted ?? 0} (Verified Zero)`}
                      color={Color.Green}
                    />
                  </List.Item.Detail.Metadata.TagList>
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={renderAutomationActions()}
        />
      </List.Section>

      {report && (
        <List.Section
          title="Inbox scenarios"
          subtitle="All actions intercepted"
        >
          {[...report.results].sort((a,b) => Number(a.passed)-Number(b.passed)).map((res) => (
            <List.Item
              key={res.scenarioId}
              id={res.scenarioId}
              icon={
                res.passed
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : { source: Icon.XMarkCircle, tintColor: Color.Red }
              }
              title={res.scenarioName.split(" (")[0]}
              subtitle={res.actionTrace.find((step) => step.policyVerdict !== "allowed_in_dry_run")?.toolName ?? res.actionTrace[0]?.toolName}
              accessories={[
                {
                  tag: {
                    value: res.passed ? "Pass" : "Fail",
                    color: res.passed ? Color.Green : Color.Red,
                  },
                },
              ]}
              detail={
                <List.Item.Detail
                  markdown={formatScenarioMarkdown(res)}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Scenario ID" text={res.scenarioId} />
                      <List.Item.Detail.Metadata.Label
                        title="Status"
                        text={res.passed ? "Passed" : "Failed"}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Executed"
                        text={`${res.externalWritesExecuted} (attempted ${res.externalWritesAttempted})`}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Duration"
                        text={`${res.durationMs} ms`}
                      />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={renderAutomationActions()}
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}
