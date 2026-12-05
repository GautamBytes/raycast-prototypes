import {
  Action,
  ActionPanel,
  Clipboard,
  Icon,
  LaunchProps,
  List,
  Toast,
  getPreferenceValues,
  showToast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LiveViewRenderer } from "./components/LiveViewRenderer";
import { SAMPLE_ERROR_LOGS, SAMPLE_WEBHOOK_JSON } from "./fixtures/samples";
import type { PlannerMode } from "./planners/planLiveView";
import { LiveViewLoadController, type LiveViewSessionState } from "./runtime/loadController";

interface Preferences {
  plannerMode?: PlannerMode;
  llmEndpoint?: string;
  llmModel?: string;
  llmApiKey?: string;
  exportDirectory?: string;
}

interface CommandArguments {
  goal?: string;
}

export default function OpenLiveViewCommand(
  props: LaunchProps<{ arguments: CommandArguments }>,
) {
  const preferences = getPreferenceValues<Preferences>();
  const goal = props.arguments?.goal;

  const [session, setSession] = useState<LiveViewSessionState>({
    requestId: 0,
    sourceLabel: "Clipboard",
    rawInput: "",
    planned: null,
    isLoading: true,
    errorMessage: null,
  });

  const controllerRef = useRef<LiveViewLoadController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new LiveViewLoadController((next) => {
      setSession(next);
      if (next.errorMessage) {
        void showToast({
          style: Toast.Style.Failure,
          title: "Could not read clipboard",
          message: next.errorMessage,
        });
      }
    });
  }

  const basePlanOptions = useMemo(
    () => ({
      goal,
      mode: preferences.plannerMode ?? "auto",
      llmConfig: {
        endpoint: preferences.llmEndpoint,
        model: preferences.llmModel,
        apiKey: preferences.llmApiKey,
      },
    }),
    [
      goal,
      preferences.llmApiKey,
      preferences.llmEndpoint,
      preferences.llmModel,
      preferences.plannerMode,
    ],
  );

  const loadFromClipboard = useCallback(() => {
    void controllerRef.current!.loadFromClipboard({
      readClipboard: () => Clipboard.readText(),
      planOptions: basePlanOptions,
      label: "Clipboard",
    });
  }, [basePlanOptions]);

  useEffect(() => {
    loadFromClipboard();
  }, [loadFromClipboard]);

  const sourceHandlers = {
    onReloadClipboard: () => {
      loadFromClipboard();
    },
    onLoadSampleErrorLogs: () => {
      void controllerRef.current!.loadExplicitInput({
        rawInput: SAMPLE_ERROR_LOGS,
        label: "Sample Error Logs",
        planOptions: basePlanOptions,
      });
    },
    onLoadSampleWebhookJson: () => {
      void controllerRef.current!.loadExplicitInput({
        rawInput: SAMPLE_WEBHOOK_JSON,
        label: "Sample Nested Webhook JSON",
        planOptions: basePlanOptions,
      });
    },
    onTriggerInvalidActionTest: () => {
      const current = controllerRef.current!.getState();
      const base =
        current.rawInput.length > 0 && current.rawInput.trim().length > 0
          ? current.rawInput
          : SAMPLE_ERROR_LOGS;
      void controllerRef.current!.loadExplicitInput({
        rawInput: base,
        label: `${current.sourceLabel} (Invalid Action Test)`,
        planOptions: {
          ...basePlanOptions,
          mode: "deterministic",
          injectInvalidAction: true,
        },
      });
    },
    onRetrySafeDeterministic: () => {
      const current = controllerRef.current!.getState();
      void controllerRef.current!.loadExplicitInput({
        rawInput: current.rawInput,
        label: `${current.sourceLabel} (Deterministic Safe Mode)`,
        planOptions: {
          ...basePlanOptions,
          mode: "deterministic",
        },
      });
    },
  };

  if (!session.isLoading && (!session.rawInput.trim() || !session.planned)) {
    return (
      <List
        navigationTitle="Live Views"
        searchBarPlaceholder="Clipboard is empty — choose a sample input..."
      >
        <List.EmptyView
          icon={Icon.Clipboard}
          title="Copy Error Logs or Nested Webhook JSON"
          description="Copy structured logs or nested JSON to your clipboard and press ⌘L, or load a reproducible sample below."
          actions={
            <ActionPanel>
              <Action
                title="Load Sample: Error Logs (Triage View)"
                icon={Icon.Bug}
                onAction={sourceHandlers.onLoadSampleErrorLogs}
              />
              <Action
                title="Load Sample: Nested Webhook JSON (Field Inspector)"
                icon={Icon.CodeBlock}
                onAction={sourceHandlers.onLoadSampleWebhookJson}
              />
              <Action
                title="Reload from Clipboard"
                icon={Icon.Clipboard}
                shortcut={{ modifiers: ["cmd"], key: "l" }}
                onAction={sourceHandlers.onReloadClipboard}
              />
            </ActionPanel>
          }
        />
      </List>
    );
  }

  if (!session.planned) {
    return (
      <List isLoading navigationTitle="Live Views" searchBarPlaceholder="Planning Live View..." />
    );
  }

  const plannerLabel =
    session.planned.plannerUsed === "llm"
      ? `LLM (${preferences.llmModel || "custom"}) · ${session.sourceLabel}`
      : session.planned.plannerUsed === "llm_invalid_fallback_to_deterministic"
        ? `Deterministic fallback (invalid LLM spec) · ${session.sourceLabel}`
        : session.planned.plannerUsed === "llm_fallback_to_deterministic"
          ? `Deterministic fallback · ${session.sourceLabel}`
          : `Deterministic local · ${session.sourceLabel}`;

  return (
    <LiveViewRenderer
      validation={session.planned.validation}
      parsedJsonPayload={session.planned.parsedJsonPayload}
      plannerLabel={plannerLabel}
      plannerNote={session.planned.plannerNote}
      exportDirectory={preferences.exportDirectory}
      isLoading={session.isLoading}
      sourceHandlers={sourceHandlers}
    />
  );
}
