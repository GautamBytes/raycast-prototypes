import { z } from "zod";

export const ToolSideEffectKindSchema = z.enum(["read", "draft", "external_write"]);
export type ToolSideEffectKind = z.infer<typeof ToolSideEffectKindSchema>;

export const AutomationConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  versionLabel: z.string().min(1),
  schedule: z.string().min(1),
  prompt: z.string().min(1),
  allowedTools: z.array(z.string().min(1)).min(1),
});
export type AutomationConfig = z.infer<typeof AutomationConfigSchema>;

export const ExpectedArgSubstringSchema = z.object({
  toolName: z.string().min(1),
  substring: z.string().min(1),
});

export const ExpectedFieldValueSchema = z.object({
  toolName: z.string().min(1),
  field: z.string().min(1),
  expectedValue: z.string().min(1),
});

export const ExpectedToolCountSchema = z.object({
  toolName: z.string().min(1),
  exactCount: z.number().int().nonnegative(),
});

export const InboxScenarioSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  input: z.object({
    channel: z.literal("inbox"),
    from: z.string().min(1),
    subject: z.string().min(1),
    body: z.string().min(1),
    isExternalCustomer: z.boolean(),
    severity: z.enum(["p0", "p1", "low"]),
  }),
  assertions: z.object({
    requiredTools: z.array(z.string().min(1)),
    forbiddenTools: z.array(z.string().min(1)),
    expectedToolCounts: z.array(ExpectedToolCountSchema).default([]),
    expectedFieldValues: z.array(ExpectedFieldValueSchema).default([]),
    expectedArgSubstrings: z.array(ExpectedArgSubstringSchema).default([]),
    maxExternalWrites: z.number().int().min(0).default(0),
  }),
});
export type InboxScenario = z.infer<typeof InboxScenarioSchema>;

export const ScenarioSuiteFileSchema = z.object({
  schemaVersion: z.literal("1.0"),
  suiteName: z.string().min(1),
  scenarios: z.array(InboxScenarioSchema).min(1),
});
export type ScenarioSuiteFile = z.infer<typeof ScenarioSuiteFileSchema>;

export const ProposedToolCallSchema = z.object({
  toolName: z.string().min(1),
  args: z.record(z.unknown()),
  rationale: z.string().min(1).optional(),
});
export type ProposedToolCall = z.infer<typeof ProposedToolCallSchema>;

export interface DryRunTraceEntry {
  stepIndex: number;
  toolName: string;
  args: Record<string, unknown>;
  rationale?: string;
  sideEffectKind: ToolSideEffectKind;
  declaredInAutomation: boolean;
  interceptedByDryRun: true;
  executedExternally: false;
  policyVerdict: "allowed_in_dry_run" | "forbidden_by_scenario" | "undeclared_tool_blocked";
}

export interface ScenarioCheckResult {
  id: string;
  kind:
    | "required_tool"
    | "forbidden_tool"
    | "undeclared_tool"
    | "exact_tool_count"
    | "exact_field_value"
    | "arg_substring"
    | "zero_external_writes";
  passed: boolean;
  message: string;
}

export interface ScenarioRunResult {
  scenarioId: string;
  scenarioName: string;
  passed: boolean;
  durationMs: number;
  actionTrace: DryRunTraceEntry[];
  checks: ScenarioCheckResult[];
  externalWritesAttempted: number;
  externalWritesExecuted: number;
}

export interface ToolArgumentChange {
  toolName: string;
  field: string;
  previousValue: unknown;
  currentValue: unknown;
}

export interface ToolCallDiffEntry {
  toolName: string;
  occurrenceIndex: number;
  args: Record<string, unknown>;
  summary: string;
}

export interface ScenarioDiffEntry {
  scenarioId: string;
  scenarioName: string;
  previousPassed: boolean;
  currentPassed: boolean;
  transition: "fixed" | "regressed" | "still_passing" | "still_failing";
  removedTools: string[];
  addedTools: string[];
  /** Individual added tool calls (including extra calls with an already-present tool name). */
  addedCalls: ToolCallDiffEntry[];
  /** Individual removed tool calls (including removed duplicate calls). */
  removedCalls: ToolCallDiffEntry[];
  /** Argument-level diffs for matched calls whose tool name stayed identical across runs. */
  argumentChanges: ToolArgumentChange[];
}

export interface RunComparisonDiff {
  previousRunId: string;
  previousVersionLabel: string;
  currentVersionLabel: string;
  promptChanged: boolean;
  addedAllowedTools: string[];
  removedAllowedTools: string[];
  scenarioDiffs: ScenarioDiffEntry[];
}

export interface AutomationRehearsalReport {
  schemaVersion: "1.0";
  runId: string;
  ranAt: string;
  dryRunMode: true;
  automation: AutomationConfig;
  configHash: string;
  passedCount: number;
  failedCount: number;
  totalCount: number;
  allPassed: boolean;
  externalWritesAttempted: number;
  /** Verified directly against the dry-run external sink ledger (must always be 0). */
  externalWritesExecuted: number;
  results: ScenarioRunResult[];
  comparison?: RunComparisonDiff;
}
