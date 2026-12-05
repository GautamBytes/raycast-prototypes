import { safeMarkdownCodeFence, truncateDisplay } from "../runtime/filtering";
import { validateLiveViewSpec, type ValidationResult } from "../schema/liveViewSchema";
import { compileErrorLogSpec, looksLikeErrorLogs } from "./errorLogCompiler";
import { generateSpecWithLlm, type LlmPlannerConfig } from "./llmPlanner";
import { compileWebhookJsonSpec, tryParseNestedJson } from "./webhookJsonCompiler";

export type PlannerMode = "auto" | "deterministic" | "llm";

export interface PlanLiveViewOptions {
  /** Preserved byte-for-byte in validation.rawInput (never trimmed). */
  rawInput: string;
  goal?: string;
  mode?: PlannerMode;
  llmConfig?: Partial<LlmPlannerConfig>;
  /**
   * Demo/test hook: injects disallowed actions (`run_shell` + path-traversal export)
   * into the unvalidated spec BEFORE validateLiveViewSpec runs, proving the shared
   * capability gate rejects them while preserving byte-for-byte raw data usability.
   */
  injectInvalidAction?: boolean;
}

export interface PlannedLiveView {
  plannerUsed:
    | "deterministic"
    | "llm"
    | "llm_fallback_to_deterministic"
    | "llm_invalid_fallback_to_deterministic";
  plannerNote?: string;
  parsedJsonPayload?: unknown;
  validation: ValidationResult;
}

const MAX_GENERIC_LINES = 100;

function buildGenericFallbackSpec(rawInput: string, goal?: string): Record<string, unknown> {
  const allLines = rawInput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const visibleLines = allLines.slice(0, MAX_GENERIC_LINES);
  const truncatedNotice =
    allLines.length > MAX_GENERIC_LINES
      ? `Showing first ${MAX_GENERIC_LINES} of ${allLines.length} lines; full raw input preserved.`
      : undefined;

  const items = visibleLines.map((line, idx) => ({
    id: `line_${idx + 1}`,
    section: "Lines",
    title: truncateDisplay(line, 180),
    subtitle: `Line ${idx + 1}`,
    keywords: [String(idx + 1)],
    filterKeys: ["all"],
    accessories: [{ text: `${line.length} chars` }],
    detailMarkdown: safeMarkdownCodeFence(truncateDisplay(line, 12_000), "text"),
    metadata: [
      { label: "Line", value: String(idx + 1), kind: "label" as const },
      { label: "Length", value: `${line.length} chars`, kind: "label" as const },
    ],
    copyText: truncateDisplay(line, 18_000),
    exportRecord: {
      line: idx + 1,
      content: line,
    },
    actions: [
      {
        id: "copy-line",
        type: "copy_text",
        title: "Copy Line",
        scope: "item",
        text: truncateDisplay(line, 18_000),
      },
    ],
  }));

  return {
    schemaVersion: "1.0",
    viewKind: "generic_list",
    title: "Structured Text View",
    subtitle: truncateDisplay(goal?.trim() || `${allLines.length} non-empty line(s)`, 190),
    truncatedNotice,
    searchPlaceholder: "Filter lines...",
    selectable: false,
    defaultSelectedIds: [],
    filterTooltip: "Filter",
    filters: [{ id: "all", title: `All Lines (${items.length})` }],
    items,
    actions: [
      {
        id: "export-lines-csv",
        type: "export_csv",
        title: "Export Lines (CSV)",
        scope: "filtered",
        filename: "text-lines.csv",
      },
      {
        id: "inspect-raw",
        type: "inspect_raw",
        title: "Inspect Raw Input",
      },
      {
        id: "copy-raw",
        type: "copy_raw",
        title: "Copy Raw Input",
      },
    ],
    exportConfig: {
      kind: "records",
      columns: ["line", "content"],
    },
  };
}

function compileDeterministically(rawInput: string, goal?: string): {
  candidateSpec: Record<string, unknown>;
  parsedJsonPayload?: unknown;
} {
  const jsonCheck = tryParseNestedJson(rawInput);
  if (jsonCheck.ok) {
    return {
      candidateSpec: compileWebhookJsonSpec(rawInput, goal),
      parsedJsonPayload: jsonCheck.data,
    };
  }

  if (looksLikeErrorLogs(rawInput)) {
    return {
      candidateSpec: compileErrorLogSpec(rawInput, goal),
    };
  }

  return {
    candidateSpec: buildGenericFallbackSpec(rawInput, goal),
  };
}

function appendUnsafeTestActions(candidateSpec: unknown): unknown {
  if (!candidateSpec || typeof candidateSpec !== "object") {
    return candidateSpec;
  }
  const copy = { ...(candidateSpec as Record<string, unknown>) };
  const existingActions = Array.isArray(copy.actions) ? [...copy.actions] : [];
  existingActions.unshift(
    {
      id: "unsafe-shell-action",
      type: "run_shell",
      title: "Auto-Restart Service via Shell",
      command: "kubectl delete pod -l app=payments-api",
    },
    {
      id: "unsafe-traversal-export",
      type: "export_csv",
      title: "Write Outside Export Sandbox",
      scope: "filtered",
      filename: "../../.ssh/id_rsa",
    },
  );
  copy.actions = existingActions;
  return copy;
}

export async function planLiveView(options: PlanLiveViewOptions): Promise<PlannedLiveView> {
  // Never trim rawInput — preserve byte-for-byte (including trailing whitespace & CRLF)
  const rawInput = options.rawInput;
  const mode: PlannerMode = options.mode ?? "auto";
  const hasLlmConfig = Boolean(options.llmConfig?.endpoint?.trim() && options.llmConfig?.model?.trim());

  const jsonCheck = tryParseNestedJson(rawInput);
  const parsedJsonPayload = jsonCheck.ok ? jsonCheck.data : undefined;

  let candidateSpec: unknown;
  let plannerUsed: PlannedLiveView["plannerUsed"] = "deterministic";
  let plannerNote: string | undefined;

  if (mode === "llm" || (mode === "auto" && hasLlmConfig)) {
    if (!hasLlmConfig) {
      return {
        plannerUsed: "llm",
        plannerNote: "LLM mode requested without llmEndpoint and llmModel configured.",
        parsedJsonPayload,
        validation: validateLiveViewSpec(null, rawInput),
      };
    }

    try {
      candidateSpec = await generateSpecWithLlm({
        rawInput,
        goal: options.goal,
        config: {
          endpoint: options.llmConfig!.endpoint!.trim(),
          model: options.llmConfig!.model!.trim(),
          apiKey: options.llmConfig?.apiKey,
          timeoutMs: options.llmConfig?.timeoutMs,
        },
      });
      plannerUsed = "llm";

      if (options.injectInvalidAction) {
        candidateSpec = appendUnsafeTestActions(candidateSpec);
      }

      const llmValidation = validateLiveViewSpec(candidateSpec, rawInput, {
        parsedJsonPayload,
      });
      // In `auto` mode, if the LLM returned parseable JSON that fails LiveViewSpec validation,
      // predictably fall back to the safe deterministic compiler while recording why.
      if (mode === "auto" && llmValidation.status === "invalid_spec") {
        const firstReason = llmValidation.diagnostics[0]?.reason ?? "invalid schema";
        const det = compileDeterministically(rawInput, options.goal);
        const detCandidate = options.injectInvalidAction
          ? appendUnsafeTestActions(det.candidateSpec)
          : det.candidateSpec;
        const resolvedPayload = det.parsedJsonPayload ?? parsedJsonPayload;
        return {
          plannerUsed: "llm_invalid_fallback_to_deterministic",
          plannerNote: `LLM returned invalid LiveViewSpec (${firstReason}); fell back to deterministic local compiler.`,
          parsedJsonPayload: resolvedPayload,
          validation: validateLiveViewSpec(detCandidate, rawInput, {
            parsedJsonPayload: resolvedPayload,
          }),
        };
      }

      return {
        plannerUsed,
        plannerNote,
        parsedJsonPayload,
        validation: llmValidation,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (mode === "llm") {
        return {
          plannerUsed: "llm",
          plannerNote: `LLM planner failed: ${msg}`,
          parsedJsonPayload,
          validation: {
            status: "invalid_spec",
            spec: null,
            diagnostics: [
              {
                severity: "error",
                code: "INVALID_SPEC_SCHEMA",
                path: "planner",
                reason: `LLM planner error: ${msg}`,
              },
            ],
            rejectedActions: [],
            rawInput,
          },
        };
      }
      const det = compileDeterministically(rawInput, options.goal);
      candidateSpec = det.candidateSpec;
      plannerUsed = "llm_fallback_to_deterministic";
      plannerNote = `LLM unreachable (${msg}); fell back to deterministic local compiler.`;
    }
  } else {
    const det = compileDeterministically(rawInput, options.goal);
    candidateSpec = det.candidateSpec;
    plannerUsed = "deterministic";
  }

  if (options.injectInvalidAction) {
    candidateSpec = appendUnsafeTestActions(candidateSpec);
  }

  const validation = validateLiveViewSpec(candidateSpec, rawInput, { parsedJsonPayload });
  return {
    plannerUsed,
    plannerNote,
    parsedJsonPayload,
    validation,
  };
}
