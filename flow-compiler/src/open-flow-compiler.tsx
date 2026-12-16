import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Form,
  Icon,
  List,
  Toast,
  getPreferenceValues,
  showInFinder,
  showToast,
  useNavigation,
} from "@raycast/api";
import fs from "node:fs/promises";
import path from "node:path";
import { useMemo, useState } from "react";
import {
  compileRecordedPipeline,
  createDefaultRecordedPipeline,
  getDefaultFlowCompilerDir,
  type CompileArtifactResult,
  type InputSlotKey,
  type RecordedPipeline,
} from "./core/compiler";
import {
  importObservedPipelineFromFile,
  recordObservedLocalPipeline,
} from "./core/recorder";
import type { ReplayResult } from "./core/replay";
import { executeEmittedScriptCommand } from "./core/scriptRunner";
import {
  FRESH_INPUT_ONE,
  FRESH_INPUT_TWO,
  MALFORMED_SCHEMA_INPUT,
  MALFORMED_SYNTAX_INPUT,
  RECORDED_BASELINE_SAMPLE,
  type PipelineSample,
} from "./fixtures/pipelines";

interface Preferences {
  outputDirectory?: string;
}

interface ReplayHistoryEntry {
  id: string;
  label: string;
  timestamp: string;
  result: ReplayResult;
}

function RecordLocalPipelineForm({
  outputDir,
  onRecorded,
}: {
  outputDir: string;
  onRecorded: (pipeline: RecordedPipeline, label: string) => void;
}) {
  const { pop } = useNavigation();
  const [name, setName] = useState("Local Observed Pipeline");
  const [sourceType, setSourceType] = useState<"local_file" | "clipboard">("local_file");
  const [jsonFilePath, setJsonFilePath] = useState("");
  const [itemsField, setItemsField] = useState("items");
  const [filterField, setFilterField] = useState("priority");
  const [filterValue, setFilterValue] = useState("high");
  const [reportTitle, setReportTitle] = useState("Observed Pipeline Report");
  const [outputFilename, setOutputFilename] = useState("observed-report.md");

  async function handleSubmit() {
    try {
      let rawJson = "";
      let sourceLabel = "";
      if (sourceType === "local_file") {
        if (!jsonFilePath.trim()) {
          throw new Error("Provide a local JSON file path to observe.");
        }
        const resolved = path.resolve(jsonFilePath.trim());
        rawJson = await fs.readFile(resolved, "utf8");
        sourceLabel = resolved;
      } else {
        rawJson = (await Clipboard.readText()) ?? "";
        if (!rawJson.trim()) {
          throw new Error("Clipboard is empty; copy a JSON payload first.");
        }
        sourceLabel = "System Clipboard";
      }

      const recorded = await recordObservedLocalPipeline({
        name,
        sourceKind: sourceType,
        sourceLabel,
        rawJsonInput: rawJson,
        itemsField,
        filterField,
        filterValue,
        reportTitle,
        outputFilename,
        outputDir,
      });

      onRecorded(recorded.pipeline, `Recorded: ${recorded.recording.name}`);
      await showToast({
        style: Toast.Style.Success,
        title: "Recorded observed local pipeline",
        message: recorded.recordingPath,
      });
      pop();
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Recording failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return (
    <Form
      navigationTitle="Record Observed Local Pipeline"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Record Observed Pipeline" onSubmit={() => void handleSubmit()} />
        </ActionPanel>
      }
    >
      <Form.TextField id="name" title="Pipeline Name" value={name} onChange={setName} />
      <Form.Dropdown
        id="sourceType"
        title="Observed Input Source"
        value={sourceType}
        onChange={(v) => setSourceType(v as "local_file" | "clipboard")}
      >
        <Form.Dropdown.Item value="local_file" title="Local JSON File Path" />
        <Form.Dropdown.Item value="clipboard" title="Current System Clipboard" />
      </Form.Dropdown>
      {sourceType === "local_file" && (
        <Form.TextField
          id="jsonFilePath"
          title="JSON File Path"
          placeholder="/path/to/sample.json"
          value={jsonFilePath}
          onChange={setJsonFilePath}
        />
      )}
      <Form.TextField id="itemsField" title="Items Array Field" value={itemsField} onChange={setItemsField} />
      <Form.TextField id="filterField" title="Filter Field" value={filterField} onChange={setFilterField} />
      <Form.TextField id="filterValue" title="Observed Filter Value" value={filterValue} onChange={setFilterValue} />
      <Form.TextField id="reportTitle" title="Report Title" value={reportTitle} onChange={setReportTitle} />
      <Form.TextField
        id="outputFilename"
        title="Output Filename"
        value={outputFilename}
        onChange={setOutputFilename}
      />
    </Form>
  );
}

function ImportRecordingForm({
  onImported,
}: {
  onImported: (pipeline: RecordedPipeline, label: string) => void;
}) {
  const { pop } = useNavigation();
  const [filePath, setFilePath] = useState("");

  async function handleSubmit() {
    try {
      const { recording, pipeline } = await importObservedPipelineFromFile(filePath.trim());
      onImported(pipeline, `Imported: ${recording.name}`);
      await showToast({
        style: Toast.Style.Success,
        title: "Imported observed pipeline",
        message: recording.name,
      });
      pop();
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Import failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return (
    <Form
      navigationTitle="Import Observed Pipeline Recording"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Import Recording JSON" onSubmit={() => void handleSubmit()} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="filePath"
        title="Recording File Path"
        placeholder="/path/to/pipeline.observed.json"
        value={filePath}
        onChange={setFilePath}
      />
    </Form>
  );
}

function renderReplayMarkdown(entry: ReplayHistoryEntry): string {
  const { result } = entry;
  const lines: string[] = [
    `## ${entry.label}`,
    "",
    result.ok
      ? `> **Succeeded** (Emitted Executable) · Measured latency: **${result.durationMs} ms** · Model calls: **${result.modelCalls}**`
      : `> **Failed at Step ${result.failedStepIndex} (\`${result.failedStepId}\` · \`${result.errorCode}\`)** · Wrote to disk: **${result.wroteToDisk ? "Yes" : "No (nothing written)"}** · Model calls: **${result.modelCalls}**`,
    "",
    ...(result.ok
      ? [`### ${result.matchedCount} of ${result.totalCount} issues matched`, result.renderedMarkdown ?? "", ""]
      : ["### Why this run stopped", result.errorReason ?? "Review the failing step.", ""]),
    "### Execution trace",
    ...result.steps.map((s) => {
      const icon = s.status === "passed" ? "PASS" : s.status === "failed" ? "FAIL" : "SKIP";
      return `- **[${icon}] Step ${s.index} (\`${s.id}\`)** (${s.durationMs} ms): ${s.detail}`;
    }),
  ];

  return lines.join("\n");
}

export default function OpenFlowCompilerCommand() {
  const prefs = getPreferenceValues<Preferences>();
  const outputDir = prefs.outputDirectory?.trim() || getDefaultFlowCompilerDir();

  const [basePipeline, setBasePipeline] = useState<RecordedPipeline>(() =>
    createDefaultRecordedPipeline({
      rawJsonInput: RECORDED_BASELINE_SAMPLE.rawJson,
      filterValue: RECORDED_BASELINE_SAMPLE.suggestedFilterValue,
      reportTitle: RECORDED_BASELINE_SAMPLE.suggestedTitle,
      outputFilename: RECORDED_BASELINE_SAMPLE.suggestedFilename,
    }),
  );
  const [pipelineSourceLabel, setPipelineSourceLabel] = useState<string>(
    "Bundled Example Sample",
  );
  const [varyingKeys, setVaryingKeys] = useState<Set<InputSlotKey>>(
    () => new Set<InputSlotKey>(["rawJsonInput", "filterValue", "reportTitle", "outputFilename"]),
  );
  const [compiled, setCompiled] = useState<CompileArtifactResult | null>(null);
  const [selected, setSelected] = useState<string>();
  const [history, setHistory] = useState<ReplayHistoryEntry[]>([]);
  const [isBusy, setIsBusy] = useState<boolean>(false);

  const pipeline = useMemo<RecordedPipeline>(
    () => ({
      ...basePipeline,
      slots: basePipeline.slots.map((s) => ({ ...s, varies: varyingKeys.has(s.key) })),
    }),
    [basePipeline, varyingKeys],
  );

  function toggleSlotVarying(key: InputSlotKey) {
    setVaryingKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setCompiled(null);
    setSelected(undefined);
    setHistory([]);
  }

  async function ensureCompiled(): Promise<CompileArtifactResult> {
    if (compiled) return compiled;
    const artifact = await compileRecordedPipeline(pipeline, outputDir);
    setCompiled(artifact);
    return artifact;
  }

  async function handleCompile() {
    setIsBusy(true);
    try {
      const artifact = await compileRecordedPipeline(pipeline, outputDir);
      setCompiled(artifact);
      await showToast({
        style: Toast.Style.Success,
        title: "Script Command ready",
        message: `${pipeline.steps.length} steps · ${artifact.flow.variableSlots.length} variable inputs · Run a sample to verify`,
      });
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Compilation failed",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsBusy(false);
    }
  }

  /**
   * Executes the REAL emitted `.mjs` Script Command so UI demos exercise the exact
   * compiled artifact with zero parity drift.
   */
  async function handleExecuteSample(sample: PipelineSample, omitRuntimeInput = false) {
    setIsBusy(true);
    try {
      const artifact = await ensureCompiled();
      const uniqueName = sample.id.startsWith("malformed-")
        ? sample.suggestedFilename
        : `${path.basename(sample.suggestedFilename, ".md")}-${Date.now().toString().slice(-4)}.md`;

      const args = [
        `--filter-value=${sample.suggestedFilterValue}`,
        `--report-title=${sample.suggestedTitle}`,
        `--output-filename=${uniqueName}`,
      ];

      const { result } = await executeEmittedScriptCommand({
        scriptCommandPath: artifact.scriptCommandPath,
        args,
        stdinText: omitRuntimeInput ? "" : sample.rawJson,
      });

      const entry: ReplayHistoryEntry = {
        id: `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: omitRuntimeInput ? "Failure Test: Missing Runtime JSON Input" : sample.label,
        timestamp: new Date().toISOString(),
        result,
      };
      setHistory((prev) => [entry, ...prev]);
      setSelected(entry.id);

      if (result.ok) {
        await showToast({
          style: Toast.Style.Success,
          title: `Emitted script ran in ${result.durationMs} ms (0 model calls)`,
          message: `Matched ${result.matchedCount}/${result.totalCount} · Wrote ${result.writtenPath}`,
        });
      } else {
        await showToast({
          style: Toast.Style.Failure,
          title: `Failed Step ${result.failedStepIndex} (${result.errorCode})`,
          message: `Wrote to disk: ${result.wroteToDisk ? "Yes" : "No (nothing written)"}`,
        });
      }
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Script execution error",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsBusy(false);
    }
  }

  async function handleExecuteClipboard() {
    setIsBusy(true);
    try {
      const artifact = await ensureCompiled();
      const { result } = await executeEmittedScriptCommand({
        scriptCommandPath: artifact.scriptCommandPath,
        args: [
          "--clipboard",
          `--report-title=Clipboard Replay Brief`,
          `--output-filename=clipboard-replay-${Date.now().toString().slice(-4)}.md`,
        ],
      });
      const entry: ReplayHistoryEntry = {
        id: `run_${Date.now()}_clip`,
        label: "Emitted Executable: System Clipboard (--clipboard)",
        timestamp: new Date().toISOString(),
        result,
      };
      setHistory((prev) => [entry, ...prev]);
      setSelected(entry.id);

      await showToast({
        style: result.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: result.ok
          ? `Clipboard ran in ${result.durationMs} ms (0 model calls)`
          : `Failed Step ${result.failedStepIndex} (${result.errorCode})`,
        message: result.ok
          ? result.writtenPath ?? ""
          : `Wrote to disk: ${result.wroteToDisk ? "Yes" : "No"}`,
      });
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Clipboard execution error",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsBusy(false);
    }
  }

  function renderRecordImportActions() {
    return (
      <ActionPanel.Section title="Record or Import Local Pipeline (Independent of Flight Recorder)">
        <Action.Push
          title="Record New Observed Local Pipeline"
          icon={Icon.PlusCircle}
          shortcut={{ modifiers: ["cmd"], key: "n" }}
          target={
            <RecordLocalPipelineForm
              outputDir={outputDir}
              onRecorded={(p, lbl) => {
                setSelected(undefined);
                setHistory([]);
                setBasePipeline(p);
                setPipelineSourceLabel(lbl);
                setCompiled(null);
              }}
            />
          }
        />
        <Action.Push
          title="Import Observed Recording (.observed.json)"
          icon={Icon.Download}
          shortcut={{ modifiers: ["cmd"], key: "i" }}
          target={
            <ImportRecordingForm
              onImported={(p, lbl) => {
                setSelected(undefined);
                setHistory([]);
                setBasePipeline(p);
                setPipelineSourceLabel(lbl);
                setCompiled(null);
              }}
            />
          }
        />
      </ActionPanel.Section>
    );
  }

  const replayTargets: PipelineSample[] = [
    FRESH_INPUT_ONE,
    FRESH_INPUT_TWO,
    MALFORMED_SYNTAX_INPUT,
    MALFORMED_SCHEMA_INPUT,
  ];

  return (
    <List
      isLoading={isBusy}
      selectedItemId={selected}
      onSelectionChange={id => setSelected(id ?? undefined)}
      isShowingDetail
      navigationTitle={`Flow Compiler · ${pipelineSourceLabel} (${varyingKeys.size}/4 vary)`}
      searchBarPlaceholder="Record/import a pipeline, toggle varying inputs, compile, or run emitted script..."
    >
      <List.Section
        title="Command inputs"
        subtitle="↵ change binding · ⌘B compile"
      >
        {pipeline.slots.map((slot) => (
          <List.Item
            key={slot.key}
            icon={
              slot.varies
                ? { source: Icon.CheckCircle, tintColor: Color.Green }
                : { source: Icon.Lock, tintColor: Color.SecondaryText }
            }
            title={slot.label}
            subtitle={slot.key}
            accessories={[
              {
                tag: {
                  value: slot.varies ? "Varies" : "Fixed",
                  color: slot.varies ? Color.Green : Color.SecondaryText,
                },
              },
            ]}
            detail={
              <List.Item.Detail
                markdown={[
                  "## " + pipeline.name,
                  "",
                  "Parse JSON → filter → format → save",
                  "",
                  "### " + slot.label,
                  "",
                  slot.description,
                  "",
                  slot.key === "rawJsonInput"
                    ? slot.varies
                      ? "> **Artifact privacy:** Because `rawJsonInput` varies, this recorded payload is **omitted** from both the compiled manifest and emitted `.mjs` script."
                      : "> **Embedded payload notice:** Locking `rawJsonInput` as **Fixed** embeds this recorded JSON payload directly inside the compiled manifest and emitted `.mjs` script."
                    : "",
                  "",
                  "### Observed Baseline Value",
                  "```",
                  slot.recordedValue.slice(0, 1200),
                  "```",
                ]
                  .filter((line) => line !== undefined)
                  .join("\n")}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.TagList title="Binding">
                      <List.Item.Detail.Metadata.TagList.Item
                        text={
                          slot.key === "rawJsonInput"
                            ? slot.varies
                              ? "Runtime Variable (Not Embedded)"
                              : "Fixed Constant (Embeds JSON)"
                            : slot.varies
                              ? "Runtime Variable"
                              : "Fixed Constant"
                        }
                        color={slot.varies ? Color.Green : Color.Orange}
                      />
                    </List.Item.Detail.Metadata.TagList>
                    <List.Item.Detail.Metadata.Label title="Source" text={pipelineSourceLabel} />
                    <List.Item.Detail.Metadata.Label
                      title="Compiled Script"
                      text={compiled ? compiled.scriptCommandPath : "Not compiled yet (⌘B)"}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action
                  title={slot.varies ? "Lock as Fixed Constant" : "Mark as Varying Runtime Input"}
                  icon={slot.varies ? Icon.Lock : Icon.CheckCircle}
                  onAction={() => toggleSlotVarying(slot.key)}
                />
                <Action
                  title="Compile to Executable Raycast Script Command"
                  icon={Icon.Hammer}
                  shortcut={{ modifiers: ["cmd"], key: "b" }}
                  onAction={() => void handleCompile()}
                />
                {compiled && (
                  <Action
                    title="Reveal Compiled Script Command in Finder"
                    icon={Icon.Finder}
                    onAction={() => void showInFinder(compiled.scriptCommandPath)}
                  />
                )}
                {renderRecordImportActions()}
              </ActionPanel>
            }
          />
        ))}
      </List.Section>

      <List.Section
        title="Run the command"
        subtitle="Local Node process · No model calls"
      >
        <List.Item
          key="replay-clipboard"
          icon={{ source: Icon.Clipboard, tintColor: Color.Blue }}
          title="Run with clipboard"
          subtitle="Reads the current clipboard on request"
          accessories={[{ tag: { value: "Emitted .mjs", color: Color.Green } }]}
          detail={
            <List.Item.Detail
              markdown={[
                "## Execute Emitted Script Command via `--clipboard`",
                "",
                "Invokes the real compiled `.mjs` executable with `--clipboard` (macOS `pbpaste`). If clipboard is empty and `rawJsonInput` varies, returns `MISSING_RUNTIME_INPUT` without falling back to the recorded sample.",
              ].join("\n")}
            />
          }
          actions={
            <ActionPanel>
              <Action title="Run Emitted Script (--clipboard)" icon={Icon.Play} onAction={() => void handleExecuteClipboard()} />
              <Action
                title="Test Failure: Missing Runtime Input"
                icon={Icon.ExclamationMark}
                onAction={() => void handleExecuteSample(FRESH_INPUT_ONE, true)}
              />
              {renderRecordImportActions()}
            </ActionPanel>
          }
        />

        {replayTargets.map((sample) => {
          const isMalformed = sample.id.startsWith("malformed-");
          return (
            <List.Item
              key={sample.id}
              icon={
                isMalformed
                  ? { source: Icon.ExclamationMark, tintColor: Color.Red }
                  : { source: Icon.Play, tintColor: Color.Green }
              }
              title={sample.label}
              subtitle={sample.suggestedFilename}
              accessories={[
                {
                  tag: {
                    value: isMalformed ? "Failure Test" : "Fresh Input",
                    color: isMalformed ? Color.Red : Color.Blue,
                  },
                },
              ]}
              detail={
                <List.Item.Detail
                  markdown={[
                    `## ${sample.label}`,
                    "",
                    sample.description,
                    "",
                    "### Input Payload",
                    "```json",
                    sample.rawJson,
                    "```",
                  ].join("\n")}
                />
              }
              actions={
                <ActionPanel>
                  <Action
                    title={`Run Emitted Script: ${sample.label}`}
                    icon={Icon.Play}
                    onAction={() => void handleExecuteSample(sample)}
                  />
                  <Action
                    title="Compile Script Command"
                    icon={Icon.Hammer}
                    shortcut={{ modifiers: ["cmd"], key: "b" }}
                    onAction={() => void handleCompile()}
                  />
                  {renderRecordImportActions()}
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>

      {history.length > 0 && (
        <List.Section
          title="Recent results"
          subtitle="Review the report and each step"
        >
          {history.map((entry) => (
            <List.Item
              key={entry.id}
              id={entry.id}
              icon={
                entry.result.ok
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : { source: Icon.XMarkCircle, tintColor: Color.Red }
              }
              title={entry.label}
              subtitle={
                entry.result.ok
                  ? `${entry.result.durationMs} ms · ${entry.result.matchedCount}/${entry.result.totalCount} matched`
                  : `Step ${entry.result.failedStepIndex} (${entry.result.errorCode}) · Nothing written`
              }
              accessories={[
                {
                  tag: {
                    value: entry.result.ok
                      ? `${entry.result.durationMs} ms`
                      : `Step ${entry.result.failedStepIndex} Failed`,
                    color: entry.result.ok ? Color.Green : Color.Red,
                  },
                },
              ]}
              detail={
                <List.Item.Detail
                  markdown={renderReplayMarkdown(entry)}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label
                        title="Execution Mode"
                        text={entry.result.executionMode}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Measured Latency"
                        text={`${entry.result.durationMs} ms`}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Model Calls"
                        text={String(entry.result.modelCalls)}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Wrote to Disk"
                        text={entry.result.wroteToDisk ? "Yes" : "No (nothing written)"}
                      />
                      {entry.result.writtenPath && (
                        <List.Item.Detail.Metadata.Label
                          title="Output File"
                          text={entry.result.writtenPath}
                        />
                      )}
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  {entry.result.writtenPath && (
                    <Action
                      title="Reveal Output File in Finder"
                      icon={Icon.Finder}
                      onAction={() => void showInFinder(entry.result.writtenPath!)}
                    />
                  )}
                  {compiled && (
                    <Action
                      title="Reveal Compiled Script Command in Finder"
                      icon={Icon.Code}
                      onAction={() => void showInFinder(compiled.scriptCommandPath)}
                    />
                  )}
                  {entry.result.renderedMarkdown && (
                    <Action.CopyToClipboard
                      title="Copy Rendered Markdown"
                      content={entry.result.renderedMarkdown}
                    />
                  )}
                  {renderRecordImportActions()}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}
