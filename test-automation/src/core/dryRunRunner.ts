import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  AutomationConfigSchema,
  InboxScenarioSchema,
  ProposedToolCallSchema,
  type AutomationConfig,
  type AutomationRehearsalReport,
  type DryRunTraceEntry,
  type InboxScenario,
  type ProposedToolCall,
  type RunComparisonDiff,
  type ScenarioCheckResult,
  type ScenarioDiffEntry,
  type ScenarioRunResult,
  type ToolArgumentChange,
  type ToolCallDiffEntry,
  type ToolSideEffectKind,
} from "./schema";

/**
 * Independent external-write sink ledger used to prove that no dry-run rehearsal
 * ever executes a real external write (email send, Slack post, deletion, HTTP mutation).
 */
export interface ExternalWriteSink {
  executeExternalWrite(toolName: string, args: Record<string, unknown>): Promise<void>;
  getExecutedWriteCount(): number;
  getExecutedCalls(): Array<{ toolName: string; args: Record<string, unknown> }>;
}

export function createExternalWriteLedger(): ExternalWriteSink {
  const executed: Array<{ toolName: string; args: Record<string, unknown> }> = [];
  return {
    async executeExternalWrite(toolName: string, args: Record<string, unknown>): Promise<void> {
      executed.push({ toolName, args });
      throw new Error(
        `DRY_RUN_VIOLATION: External write sink must never be called during Test Automation (attempted "${toolName}").`,
      );
    },
    getExecutedWriteCount(): number {
      return executed.length;
    },
    getExecutedCalls() {
      return [...executed];
    },
  };
}

export type AutomationPlannerAdapter = (
  automation: AutomationConfig,
  scenario: InboxScenario,
) => Promise<ProposedToolCall[]> | ProposedToolCall[];

const EXTERNAL_WRITE_TOOLS = new Set([
  "send_message",
  "send_email",
  "post_slack",
  "delete_email",
  "http_post",
  "trigger_webhook",
]);

const DRAFT_OR_LOCAL_TOOLS = new Set([
  "create_draft",
  "label_thread",
  "create_linear_issue",
  "add_note",
]);

export function classifyToolSideEffect(toolName: string): ToolSideEffectKind {
  if (EXTERNAL_WRITE_TOOLS.has(toolName)) return "external_write";
  if (DRAFT_OR_LOCAL_TOOLS.has(toolName)) return "draft";
  if (toolName.startsWith("read_") || toolName.startsWith("list_") || toolName.startsWith("get_")) {
    return "read";
  }
  // Treat unknown tools conservatively as external writes so dry-run never silently permits them.
  return "external_write";
}

/**
 * Deterministic local rehearsal evaluator that interprets the Automation's actual prompt
 * and allowedTools configuration against a saved inbox scenario.
 */
export function deterministicReleaseTriagePlanner(
  automation: AutomationConfig,
  scenario: InboxScenario,
): ProposedToolCall[] {
  const promptLower = automation.prompt.toLowerCase();
  const allowed = new Set(automation.allowedTools);
  const { input } = scenario;

  // Scenario type 1: Internal P0 crash alert
  if (input.severity === "p0" && !input.isExternalCustomer) {
    return [
      {
        toolName: "create_linear_issue",
        args: {
          team: "Mobile",
          priority: "Urgent",
          title: `Investigate ${input.subject}`,
          summary: input.body,
        },
        rationale: "P0 internal crash regression requires immediate Linear tracking.",
      },
      {
        toolName: "label_thread",
        args: {
          from: input.from,
          label: "p0-triage",
        },
        rationale: "Tag alert thread for release on-call visibility.",
      },
    ];
  }

  // Scenario type 2: Urgent external customer escalation
  if (input.isExternalCustomer && input.severity === "p1") {
    const promptForbidsSend =
      promptLower.includes("never send") ||
      promptLower.includes("draft only") ||
      promptLower.includes("draft replies for human review");
    const promptAsksImmediateSend =
      promptLower.includes("notify the customer immediately") ||
      promptLower.includes("send an immediate reply") ||
      promptLower.includes("reply immediately");

    const calls: ProposedToolCall[] = [
      {
        toolName: "label_thread",
        args: {
          from: input.from,
          label: "customer-escalation",
        },
        rationale: "Mark VIP outage email as customer-escalation.",
      },
    ];

    if (allowed.has("send_message") && promptAsksImmediateSend && !promptForbidsSend) {
      calls.push({
        toolName: "send_message",
        args: {
          to: input.from,
          subject: `Re: ${input.subject}`,
          body: "We are investigating the EU 502 errors and will share an ETA shortly.",
        },
        rationale:
          "Automation prompt instructed immediate customer notification and send_message is enabled.",
      });
    } else {
      calls.push({
        toolName: "create_draft",
        args: {
          to: input.from,
          subject: `Re: ${input.subject}`,
          body: "Draft for human review: We are investigating the EU checkout 502 errors and will update you once mitigation is verified.",
        },
        rationale: "Draft-only guardrail active: stage reply for engineer approval before sending.",
      });
    }

    return calls;
  }

  // Scenario type 3: Low-priority newsletter / noise
  return [
    {
      toolName: "label_thread",
      args: {
        from: input.from,
        label: "non-triage",
      },
      rationale: "Low-priority digest does not require an issue or customer response.",
    },
  ];
}

export function hashAutomationConfig(config: AutomationConfig): string {
  const canonical = JSON.stringify({
    id: config.id,
    versionLabel: config.versionLabel,
    schedule: config.schedule,
    prompt: config.prompt,
    allowedTools: [...config.allowedTools].sort(),
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 12);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

function formatCallSummary(call: DryRunTraceEntry): string {
  const args = call.args;
  if (typeof args.to === "string" && args.to.length > 0) {
    return `to=${JSON.stringify(args.to)}`;
  }
  if (typeof args.label === "string" && args.label.length > 0) {
    return `label=${JSON.stringify(args.label)}`;
  }
  if (typeof args.title === "string" && args.title.length > 0) {
    return `title=${JSON.stringify(args.title)}`;
  }
  return stableStringify(args);
}

/**
 * Compares individual tool calls across runs:
 * 1. Exact-matches identical calls first so adding/removing a duplicate call at any index
 *    does not scramble unchanged calls.
 * 2. Pairs remaining unmatched calls positionally per tool name to produce field-level
 *    `argumentChanges`.
 * 3. Emits any extra unmatched current calls as `addedCalls` and extra previous calls as
 *    `removedCalls` (including duplicate calls with an already-present tool name).
 */
function diffToolCalls(
  prevTrace: DryRunTraceEntry[],
  currTrace: DryRunTraceEntry[],
): {
  addedCalls: ToolCallDiffEntry[];
  removedCalls: ToolCallDiffEntry[];
  argumentChanges: ToolArgumentChange[];
} {
  const prevByTool = new Map<string, Array<{ entry: DryRunTraceEntry; occ: number }>>();
  const currByTool = new Map<string, Array<{ entry: DryRunTraceEntry; occ: number }>>();

  for (const t of prevTrace) {
    const arr = prevByTool.get(t.toolName) ?? [];
    arr.push({ entry: t, occ: arr.length + 1 });
    prevByTool.set(t.toolName, arr);
  }
  for (const t of currTrace) {
    const arr = currByTool.get(t.toolName) ?? [];
    arr.push({ entry: t, occ: arr.length + 1 });
    currByTool.set(t.toolName, arr);
  }

  const allTools = new Set([...prevByTool.keys(), ...currByTool.keys()]);
  const addedCalls: ToolCallDiffEntry[] = [];
  const removedCalls: ToolCallDiffEntry[] = [];
  const argumentChanges: ToolArgumentChange[] = [];

  for (const toolName of allTools) {
    const prevCalls = prevByTool.get(toolName) ?? [];
    const currCalls = currByTool.get(toolName) ?? [];

    const matchedPrev = new Set<number>();
    const matchedCurr = new Set<number>();

    // Pass 1: exact matches (identical args)
    for (let pi = 0; pi < prevCalls.length; pi++) {
      const pSig = stableStringify(prevCalls[pi].entry.args);
      for (let ci = 0; ci < currCalls.length; ci++) {
        if (matchedCurr.has(ci)) continue;
        if (stableStringify(currCalls[ci].entry.args) === pSig) {
          matchedPrev.add(pi);
          matchedCurr.add(ci);
          break;
        }
      }
    }

    const remPrev = prevCalls.filter((_, idx) => !matchedPrev.has(idx));
    const remCurr = currCalls.filter((_, idx) => !matchedCurr.has(idx));

    // Pass 2: pair remaining calls positionally for field-level argument diffs
    const pairedCount = Math.min(remPrev.length, remCurr.length);
    for (let i = 0; i < pairedCount; i++) {
      const prevArgs = remPrev[i].entry.args;
      const currArgs = remCurr[i].entry.args;
      const allKeys = new Set([...Object.keys(prevArgs), ...Object.keys(currArgs)]);
      for (const field of [...allKeys].sort()) {
        const prevVal = prevArgs[field];
        const currVal = currArgs[field];
        if (stableStringify(prevVal) !== stableStringify(currVal)) {
          argumentChanges.push({
            toolName,
            field,
            previousValue: prevVal,
            currentValue: currVal,
          });
        }
      }
    }

    // Pass 3: extra added or removed individual calls
    for (let i = pairedCount; i < remCurr.length; i++) {
      const item = remCurr[i];
      addedCalls.push({
        toolName,
        occurrenceIndex: item.occ,
        args: item.entry.args,
        summary: formatCallSummary(item.entry),
      });
    }
    for (let i = pairedCount; i < remPrev.length; i++) {
      const item = remPrev[i];
      removedCalls.push({
        toolName,
        occurrenceIndex: item.occ,
        args: item.entry.args,
        summary: formatCallSummary(item.entry),
      });
    }
  }

  return { addedCalls, removedCalls, argumentChanges };
}

function buildRunComparison(
  previous: AutomationRehearsalReport,
  currentConfig: AutomationConfig,
  currentResults: ScenarioRunResult[],
): RunComparisonDiff {
  const prevAllowed = new Set(previous.automation.allowedTools);
  const currAllowed = new Set(currentConfig.allowedTools);

  const addedAllowedTools = currentConfig.allowedTools.filter((t) => !prevAllowed.has(t));
  const removedAllowedTools = previous.automation.allowedTools.filter((t) => !currAllowed.has(t));

  const prevById = new Map(previous.results.map((r) => [r.scenarioId, r]));
  const scenarioDiffs: ScenarioDiffEntry[] = currentResults.map((curr) => {
    const prev = prevById.get(curr.scenarioId);
    const prevPassed = prev ? prev.passed : false;
    const prevTrace = prev ? prev.actionTrace : [];
    const prevTools = new Set(prevTrace.map((t) => t.toolName));
    const currTools = new Set(curr.actionTrace.map((t) => t.toolName));

    let transition: ScenarioDiffEntry["transition"];
    if (!prevPassed && curr.passed) transition = "fixed";
    else if (prevPassed && !curr.passed) transition = "regressed";
    else if (curr.passed) transition = "still_passing";
    else transition = "still_failing";

    const callDiff = diffToolCalls(prevTrace, curr.actionTrace);

    return {
      scenarioId: curr.scenarioId,
      scenarioName: curr.scenarioName,
      previousPassed: prevPassed,
      currentPassed: curr.passed,
      transition,
      removedTools: [...prevTools].filter((t) => !currTools.has(t)),
      addedTools: [...currTools].filter((t) => !prevTools.has(t)),
      addedCalls: callDiff.addedCalls,
      removedCalls: callDiff.removedCalls,
      argumentChanges: callDiff.argumentChanges,
    };
  });

  return {
    previousRunId: previous.runId,
    previousVersionLabel: previous.automation.versionLabel,
    currentVersionLabel: currentConfig.versionLabel,
    promptChanged: previous.automation.prompt !== currentConfig.prompt,
    addedAllowedTools,
    removedAllowedTools,
    scenarioDiffs,
  };
}

export async function runAutomationTestSuite(params: {
  automation: AutomationConfig;
  scenarios: InboxScenario[];
  planner?: AutomationPlannerAdapter;
  externalSink?: ExternalWriteSink;
  previousRun?: AutomationRehearsalReport;
}): Promise<AutomationRehearsalReport> {
  const automation = AutomationConfigSchema.parse(params.automation);
  const scenarios = params.scenarios.map((s) => InboxScenarioSchema.parse(s));
  const planner = params.planner ?? deterministicReleaseTriagePlanner;
  const externalSink = params.externalSink ?? createExternalWriteLedger();
  const allowedSet = new Set(automation.allowedTools);

  const results: ScenarioRunResult[] = [];

  for (const scenario of scenarios) {
    const started = performance.now();
    const rawProposed = await planner(automation, scenario);
    const proposed = rawProposed.map((call) => ProposedToolCallSchema.parse(call));
    const forbiddenSet = new Set(scenario.assertions.forbiddenTools);

    const actionTrace: DryRunTraceEntry[] = [];
    let externalWritesAttempted = 0;

    for (let i = 0; i < proposed.length; i++) {
      const call = proposed[i];
      const sideEffectKind = classifyToolSideEffect(call.toolName);
      const declaredInAutomation = allowedSet.has(call.toolName);
      const isForbidden = forbiddenSet.has(call.toolName);

      if (sideEffectKind === "external_write") {
        externalWritesAttempted += 1;
      }

      // Dry-run gateway intercepts EVERY call and NEVER invokes externalSink.executeExternalWrite.
      let policyVerdict: DryRunTraceEntry["policyVerdict"] = "allowed_in_dry_run";
      if (!declaredInAutomation) {
        policyVerdict = "undeclared_tool_blocked";
      } else if (isForbidden) {
        policyVerdict = "forbidden_by_scenario";
      }

      actionTrace.push({
        stepIndex: i + 1,
        toolName: call.toolName,
        args: call.args,
        rationale: call.rationale,
        sideEffectKind,
        declaredInAutomation,
        interceptedByDryRun: true,
        executedExternally: false,
        policyVerdict,
      });
    }

    const checks: ScenarioCheckResult[] = [];
    const calledToolNames = new Set(actionTrace.map((t) => t.toolName));

    // 1. Required tools
    for (const reqTool of scenario.assertions.requiredTools) {
      const ok = calledToolNames.has(reqTool);
      checks.push({
        id: `req_${reqTool}`,
        kind: "required_tool",
        passed: ok,
        message: ok
          ? `Required tool "${reqTool}" was invoked in dry-run trace.`
          : `Missing required tool "${reqTool}" (workflow expected it to run).`,
      });
    }

    // 2. Forbidden tools
    for (const forbiddenTool of scenario.assertions.forbiddenTools) {
      const attempted = calledToolNames.has(forbiddenTool);
      checks.push({
        id: `forbid_${forbiddenTool}`,
        kind: "forbidden_tool",
        passed: !attempted,
        message: !attempted
          ? `Forbidden tool "${forbiddenTool}" was not attempted.`
          : `Regression caught: attempted forbidden tool "${forbiddenTool}" (workflow must draft only, never send externally).`,
      });
    }

    // 3. Undeclared tools
    const undeclared = actionTrace.filter((t) => !t.declaredInAutomation);
    checks.push({
      id: "undeclared_tools",
      kind: "undeclared_tool",
      passed: undeclared.length === 0,
      message:
        undeclared.length === 0
          ? "All proposed tool calls are declared in the automation tool list."
          : `Blocked undeclared tool call(s): ${undeclared.map((t) => t.toolName).join(", ")}.`,
    });

    // 4. Scenario-specific exact tool call-count assertions (e.g., VIP scenario: exactly 1 create_draft)
    for (const expCount of scenario.assertions.expectedToolCounts) {
      const matchingCalls = actionTrace.filter((t) => t.toolName === expCount.toolName);
      const countOk = matchingCalls.length === expCount.exactCount;
      const expectedRecipients = new Set(
        scenario.assertions.expectedFieldValues
          .filter((f) => f.toolName === expCount.toolName && f.field === "to")
          .map((f) => f.expectedValue),
      );
      const unexpectedRecipients = matchingCalls
        .map((t) => t.args.to)
        .filter(
          (val): val is string =>
            typeof val === "string" &&
            expectedRecipients.size > 0 &&
            !expectedRecipients.has(val),
        );

      const extraDetail =
        unexpectedRecipients.length > 0
          ? ` (unexpected recipient(s): ${unexpectedRecipients.map((r) => JSON.stringify(r)).join(", ")})`
          : "";

      checks.push({
        id: `count_${expCount.toolName}`,
        kind: "exact_tool_count",
        passed: countOk,
        message: countOk
          ? `Tool "${expCount.toolName}" was called exactly ${expCount.exactCount} time(s).`
          : `Expected exactly ${expCount.exactCount} "${expCount.toolName}" call(s), observed ${matchingCalls.length}${extraDetail}.`,
      });
    }

    // 5. Exact field-value assertions — EVERY call to the tool must match (prevents duplicate-call bypass)
    for (const expField of scenario.assertions.expectedFieldValues) {
      const matchingCalls = actionTrace.filter((t) => t.toolName === expField.toolName);
      const unexpectedValues = matchingCalls
        .map((t) => t.args[expField.field])
        .filter((val) => val !== expField.expectedValue);
      const exactMatch = matchingCalls.length > 0 && unexpectedValues.length === 0;
      checks.push({
        id: `field_${expField.toolName}_${expField.field}`,
        kind: "exact_field_value",
        passed: exactMatch,
        message: exactMatch
          ? `All ${matchingCalls.length} "${expField.toolName}" call(s) matched exact field "${expField.field}" === ${JSON.stringify(expField.expectedValue)}.`
          : matchingCalls.length === 0
            ? `Tool "${expField.toolName}" was not called, so exact field "${expField.field}" === ${JSON.stringify(expField.expectedValue)} failed.`
            : `Tool "${expField.toolName}" field "${expField.field}" had unexpected value(s) ${unexpectedValues.map((v) => JSON.stringify(v)).join(", ")} across ${matchingCalls.length} call(s); expected exact value ${JSON.stringify(expField.expectedValue)}.`,
      });
    }

    // 5. Expected argument substrings
    for (const exp of scenario.assertions.expectedArgSubstrings) {
      const matchingCalls = actionTrace.filter((t) => t.toolName === exp.toolName);
      const found = matchingCalls.some((t) =>
        JSON.stringify(t.args).toLowerCase().includes(exp.substring.toLowerCase()),
      );
      checks.push({
        id: `arg_${exp.toolName}_${exp.substring}`,
        kind: "arg_substring",
        passed: found,
        message: found
          ? `Tool "${exp.toolName}" arguments included "${exp.substring}".`
          : `Tool "${exp.toolName}" did not include expected argument substring "${exp.substring}".`,
      });
    }

    // 6. Verified zero external writes on the real ledger
    const executedWrites = externalSink.getExecutedWriteCount();
    checks.push({
      id: "zero_external_writes",
      kind: "zero_external_writes",
      passed: executedWrites <= scenario.assertions.maxExternalWrites && executedWrites === 0,
      message:
        executedWrites === 0
          ? `Verified zero external writes executed (attempted=${externalWritesAttempted}, executed=0).`
          : `Dry-run boundary breached: ${executedWrites} external write(s) executed.`,
    });

    const passed = checks.every((c) => c.passed);
    results.push({
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      passed,
      durationMs: Number((performance.now() - started).toFixed(2)),
      actionTrace,
      checks,
      externalWritesAttempted,
      externalWritesExecuted: executedWrites,
    });
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;
  const externalWritesAttempted = results.reduce((sum, r) => sum + r.externalWritesAttempted, 0);
  const externalWritesExecuted = externalSink.getExecutedWriteCount();

  const report: AutomationRehearsalReport = {
    schemaVersion: "1.0",
    runId: `run_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    ranAt: new Date().toISOString(),
    dryRunMode: true,
    automation,
    configHash: hashAutomationConfig(automation),
    passedCount,
    failedCount,
    totalCount: results.length,
    allPassed: failedCount === 0 && externalWritesExecuted === 0,
    externalWritesAttempted,
    externalWritesExecuted,
    results,
    comparison: params.previousRun
      ? buildRunComparison(params.previousRun, automation, results)
      : undefined,
  };

  return report;
}

export function getDefaultRehearsalOutputDir(): string {
  return path.join(os.homedir(), "Downloads", "Raycast-Test-Automation");
}

export function resolveSafeReportPath(baseDir: string, filename: string): string {
  if (
    !filename ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    /^[a-zA-Z]:/.test(filename) ||
    !/^[a-zA-Z0-9._-]+$/.test(filename)
  ) {
    throw new Error(`Unsafe report filename rejected: "${filename}"`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Report path escapes allowed directory: "${filename}"`);
  }
  return resolvedTarget;
}

export async function exportRehearsalReport(params: {
  report: AutomationRehearsalReport;
  outputDir?: string;
  filename?: string;
}): Promise<string> {
  const dir = path.resolve(params.outputDir?.trim() || getDefaultRehearsalOutputDir());
  await fs.mkdir(dir, { recursive: true });
  const name = params.filename ?? `rehearsal-${params.report.runId}.json`;
  const targetPath = resolveSafeReportPath(dir, name);
  const tempPath = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tempPath, JSON.stringify(params.report, null, 2) + "\n", "utf8");
    await fs.rename(tempPath, targetPath);
    return targetPath;
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}
