import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  List,
  Toast,
  getPreferenceValues,
  showInFinder,
  showToast,
} from "@raycast/api";
import path from "node:path";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BOUNDARY_NOTICE,
  FlightRecorderJournal,
  SUPPORTED_FILES_NOTICE,
  getDefaultConfiguredRoot,
  type TransactionRecord,
  type TransactionStatus,
} from "./core/journal";
import {
  getIsolatedDemoSandboxRoot,
  resetDemoSandbox,
  runInProcessDemoThreeFileTurn,
  simulateDemoInterruptedJournalWrite,
  simulateDemoManualEditOnHandler,
} from "./demo/sandboxDemo";

interface Preferences {
  projectRoot?: string;
}

type ActiveTargetMode = "configured_project" | "isolated_demo_sandbox";

function statusDisplay(status: TransactionStatus): { label: string; color: Color; icon: Icon } {
  switch (status) {
    case "committed":
      return { label: "Committed", color: Color.Blue, icon: Icon.CheckCircle };
    case "reverting":
      return { label: "Interrupted Undo (Reverting)", color: Color.Red, icon: Icon.Warning };
    case "partially_reverted":
      return { label: "Partially reverted", color: Color.Orange, icon: Icon.ExclamationMark };
    case "reverted":
      return { label: "Reverted", color: Color.Green, icon: Icon.ArrowCounterClockwise };
    case "conflict_blocked":
      return { label: "Conflict preserved", color: Color.Yellow, icon: Icon.Shield };
    case "apply_conflict":
      return { label: "Apply conflict preserved", color: Color.Orange, icon: Icon.ExclamationMark };
    case "prepared":
      return { label: "Interrupted Apply (Prepared)", color: Color.Red, icon: Icon.Warning };
    case "recovered_no_disk_change":
      return { label: "Recovered (No disk change)", color: Color.Green, icon: Icon.Check };
    case "recovered_reverted":
      return { label: "Recovered (Rolled back)", color: Color.Green, icon: Icon.ArrowCounterClockwise };
  }
}

function outcome(tx: TransactionRecord): string {
  const kept = tx.files.filter(file => file.revertState === "conflict_preserved").length;
  const restored = tx.files.filter(file => ["reverted", "recovered_reverted"].includes(file.revertState)).length;
  if (kept || restored) return `${restored} restored · ${kept} preserved`;
  return `${tx.files.length} tracked file${tx.files.length === 1 ? "" : "s"}`;
}

function renderTransactionMarkdown(tx: TransactionRecord): string {
  const parts: string[] = [
    `## ${tx.summary}`,
    "",
    `> **${outcome(tx)}** · ${statusDisplay(tx.status).label}`,
    tx.note ?? "",
    "### Tracked File Diffs",
  ];

  const files = [...tx.files].sort((a, b) =>
    Number(b.revertState === "conflict_preserved") - Number(a.revertState === "conflict_preserved"),
  );
  for (const f of files) {
    if (f.conflictDetail && f.conflictDiff) {
      parts.push(
        `### Preserved · \`${f.relativePath}\``,
        "A later edit changed this file. Undo left it untouched.",
        "```diff",
        f.conflictDiff,
        "```",
      );
    }
    parts.push(
      `#### \`${f.relativePath}\` · ${f.operation} · ${f.revertState.replaceAll("_", " ")}`,
      "```diff",
      f.diff,
      "```",
    );
    if (f.conflictDetail && !f.conflictDiff) parts.push(f.conflictDetail);
  }

  parts.push(
    "",
    "---",
    `**Scope & Boundary:** ${BOUNDARY_NOTICE}`,
    "",
    `**Supported Files:** ${SUPPORTED_FILES_NOTICE}`,
  );
  return parts.filter(Boolean).join("\n");
}

function TransactionDiffDetail({ tx, projectRoot }: { tx: TransactionRecord; projectRoot: string }) {
  return (
    <Detail
      navigationTitle={`${tx.id} — ${statusDisplay(tx.status).label}`}
      markdown={renderTransactionMarkdown(tx)}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard
            title="Copy Full Diff Markdown"
            content={renderTransactionMarkdown(tx)}
          />
          <Action
            title="Reveal Active Directory in Finder"
            icon={Icon.Finder}
            onAction={() => void showInFinder(projectRoot)}
          />
        </ActionPanel>
      }
    />
  );
}

export default function OpenFlightRecorderCommand() {
  const prefs = getPreferenceValues<Preferences>();
  const configuredProjectRoot = prefs.projectRoot?.trim() || getDefaultConfiguredRoot();
  const isolatedDemoRoot = useMemo(() => getIsolatedDemoSandboxRoot(), []);

  // User's configured project is NEVER seeded or deleted by demo helpers.
  // Demo actions explicitly switch to and operate ONLY on `isolatedDemoRoot`.
  const [targetMode, setTargetMode] = useState<ActiveTargetMode>("configured_project");
  const activeRoot =
    targetMode === "isolated_demo_sandbox" ? isolatedDemoRoot : configuredProjectRoot;
  const journal = useMemo(() => new FlightRecorderJournal(activeRoot), [activeRoot]);

  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [filter, setFilter] = useState<string>("all");
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await journal.loadJournal();
      setTransactions(data.transactions);
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Failed to load Flight Recorder journal",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsLoading(false);
    }
  }, [journal]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    if (filter === "all") return transactions;
    if (filter === "interrupted") {
      return transactions.filter((t) => t.status === "prepared" || t.status === "reverting");
    }
    return transactions.filter((t) => t.status === filter);
  }, [transactions, filter]);

  async function handleRevert(tx: TransactionRecord) {
    try {
      const report = await journal.revertTransaction(tx.id);
      if (report.status === "partially_reverted") {
        await showToast({
          style: Toast.Style.Failure,
          title: "Partial undo · later edits protected",
          message: `Reverted ${report.revertedFiles.length} file(s); preserved manual edits in ${report.preservedConflictFiles.map((c) => c.relativePath).join(", ")}`,
        });
      } else if (report.status === "conflict_blocked") {
        await showToast({
          style: Toast.Style.Failure,
          title: "Manual edits preserved",
          message: `Conflict detected in ${report.preservedConflictFiles.length} file(s); nothing overwritten.`,
        });
      } else {
        await showToast({
          style: Toast.Style.Success,
          title: "Reverted cleanly",
          message: `Restored ${report.revertedFiles.length} file(s) to pre-edit snapshots.`,
        });
      }
      await refresh();
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Revert failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleRecoverInterrupted() {
    try {
      const reports = await journal.recoverInterruptedTransactions();
      if (reports.length === 0) {
        await showToast({
          style: Toast.Style.Success,
          title: "No interrupted transactions",
          message: "Journal is clean.",
        });
      } else {
        const first = reports[0];
        await showToast({
          style: Toast.Style.Success,
          title: `Recovered ${reports.length} interrupted transaction(s)`,
          message: `${first.transactionId}: ${first.newStatus}`,
        });
      }
      await refresh();
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Recovery failed",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function runIsolatedDemoAction(label: string, fn: () => Promise<string | void>) {
    try {
      const detail = await fn();
      setTargetMode("isolated_demo_sandbox");
      setFilter("all");
      await showToast({
        style: Toast.Style.Success,
        title: label,
        message: `${detail || isolatedDemoRoot} (isolated demo scratch only)`,
      });
      const demoJournal = new FlightRecorderJournal(isolatedDemoRoot);
      const data = await demoJournal.loadJournal();
      setTransactions(data.transactions);
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: `${label} failed`,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function renderWorkspaceSwitchSection() {
    return (
      <ActionPanel.Section title="Workspace Target">
        <Action
          title="Refresh Journal"
          icon={Icon.ArrowClockwise}
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={() => void refresh()}
        />
        <Action
          title={
            targetMode === "configured_project"
              ? "Switch to Isolated Demo Sandbox (In-Process Handler)"
              : "Switch to Configured Project Root"
          }
          icon={Icon.Switch}
          onAction={() =>
            setTargetMode((prev) =>
              prev === "configured_project" ? "isolated_demo_sandbox" : "configured_project",
            )
          }
        />
        <Action
          title="Recover Interrupted Writes / Undos"
          icon={Icon.Shield}
          shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
          onAction={() => void handleRecoverInterrupted()}
        />
        <Action
          title="Reveal Active Directory in Finder"
          icon={Icon.Finder}
          onAction={() => void showInFinder(activeRoot)}
        />
      </ActionPanel.Section>
    );
  }

  function renderIsolatedDemoActions() {
    return (
      <ActionPanel.Section title="Bundled Demo (Isolated Scratch · In-Process MCP Handler)">
        <Action
          title="Demo: Run 3-File Edit Turn (In-Process Handler)"
          icon={Icon.Terminal}
          shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
          onAction={() =>
            void runIsolatedDemoAction("Recorded 3-file demo turn (in-process)", () =>
              runInProcessDemoThreeFileTurn(isolatedDemoRoot),
            )
          }
        />
        <Action
          title="Demo: Manual Edit on src/handler.ts (Out-of-Band)"
          icon={Icon.Pencil}
          shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
          onAction={() =>
            void runIsolatedDemoAction("Applied manual edit in isolated demo", () =>
              simulateDemoManualEditOnHandler(isolatedDemoRoot),
            )
          }
        />
        <Action
          title="Demo: Simulate Interruption After Journal Prepare"
          icon={Icon.Warning}
          shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
          onAction={() =>
            void runIsolatedDemoAction("Simulated crash before file write", () =>
              simulateDemoInterruptedJournalWrite(isolatedDemoRoot),
            )
          }
        />
        <Action
          title="Demo: Reset Isolated Demo Scratch Only"
          icon={Icon.Trash}
          onAction={() =>
            void runIsolatedDemoAction("Reset demo-owned scratch directory", () =>
              resetDemoSandbox(isolatedDemoRoot),
            )
          }
        />
      </ActionPanel.Section>
    );
  }

  const interruptedCount = transactions.filter(
    (t) => t.status === "prepared" || t.status === "reverting",
  ).length;
  const targetBadge =
    targetMode === "isolated_demo_sandbox" ? "Isolated Demo (In-Process)" : path.basename(activeRoot);

  return (
    <List
      isLoading={isLoading}
      isShowingDetail
      navigationTitle={`Flight Recorder · ${targetBadge}`}
      searchBarPlaceholder="Filter tracked MCP turns, files, or agents..."
      searchBarAccessory={
        <List.Dropdown tooltip="Filter Transaction Status" value={filter} onChange={setFilter}>
          <List.Dropdown.Item title={`All Turns (${transactions.length})`} value="all" />
          <List.Dropdown.Item title="Committed" value="committed" />
          <List.Dropdown.Item title="Partially reverted" value="partially_reverted" />
          <List.Dropdown.Item title="Reverted" value="reverted" />
          <List.Dropdown.Item
            title={`Interrupted / Needs Recovery (${interruptedCount})`}
            value="interrupted"
          />
        </List.Dropdown>
      }
    >
      {filtered.length === 0 ? (
        <List.EmptyView
          icon={Icon.Clock}
          title={filter === "all" ? "No tracked edits yet" : "No turns match this filter"}
          description="Press ⌘⇧A to edit three demo files in a separate sandbox, or ⌘R to reload the journal."
          actions={
            <ActionPanel>
              {renderWorkspaceSwitchSection()}
              {renderIsolatedDemoActions()}
            </ActionPanel>
          }
        />
      ) : (
        <List.Section
          title={
            targetMode === "isolated_demo_sandbox"
              ? "Isolated Demo Scratch Transactions (In-Process MCP Handler)"
              : "Configured Project MCP Transactions"
          }
          subtitle="⌘Z undo · ⌘⇧M simulate a manual edit"
        >
          {filtered.map((tx) => {
            const st = statusDisplay(tx.status);
            const canRevert =
              tx.status === "committed" ||
              tx.status === "reverting" ||
              tx.status === "apply_conflict" ||
              tx.status === "partially_reverted" ||
              tx.status === "conflict_blocked";

            return (
              <List.Item
                key={tx.id}
                icon={{ source: st.icon, tintColor: st.color }}
                title={tx.summary}
                subtitle={outcome(tx)}
                keywords={[tx.id, tx.agentName, tx.status, ...tx.files.map((f) => f.relativePath)]}
                accessories={[{ tag: { value: st.label, color: st.color } }]}
                detail={
                  <List.Item.Detail
                    markdown={renderTransactionMarkdown(tx)}
                    metadata={
                      <List.Item.Detail.Metadata>
                        <List.Item.Detail.Metadata.TagList title="Status">
                          <List.Item.Detail.Metadata.TagList.Item text={st.label} color={st.color} />
                        </List.Item.Detail.Metadata.TagList>
                        <List.Item.Detail.Metadata.Label title="Transaction" text={tx.id} />
                        <List.Item.Detail.Metadata.Label
                          title="Agent / Tool"
                          text={`${tx.agentName} (${tx.toolName})`}
                        />
                        <List.Item.Detail.Metadata.Label title="Timestamp" text={tx.timestamp} />
                        <List.Item.Detail.Metadata.Separator />
                        {tx.files.map((f) => (
                          <List.Item.Detail.Metadata.Label
                            key={f.relativePath}
                            title={f.relativePath}
                            text={`${f.revertState} · ${
                              f.afterHash
                                ? f.afterHash.slice(0, 8)
                                : f.applied && f.operation === "delete"
                                  ? "deleted"
                                  : "unapplied"
                            }`}
                          />
                        ))}
                        <List.Item.Detail.Metadata.Separator />
                        <List.Item.Detail.Metadata.Label
                          title="Guarantee Scope"
                          text="Regular UTF-8 files via MCP only"
                        />
                        <List.Item.Detail.Metadata.Label title="Active Root" text={activeRoot} />
                      </List.Item.Detail.Metadata>
                    }
                  />
                }
                actions={
                  <ActionPanel>
                    <ActionPanel.Section title="Recovery Actions (No Force Revert in v1)">
                      {(tx.status === "prepared" || tx.status === "reverting") && (
                        <Action
                          title="Recover Interrupted Transaction"
                          icon={Icon.Shield}
                          onAction={() => void handleRecoverInterrupted()}
                        />
                      )}
                      {canRevert && (
                        <Action
                          title={
                            tx.status === "reverting"
                              ? "Resume Interrupted Undo (Preserve Manual Edits)"
                              : "Revert Tracked Files (Preserve Manual Edits)"
                          }
                          icon={Icon.ArrowCounterClockwise}
                          shortcut={{ modifiers: ["cmd"], key: "z" }}
                          onAction={() => void handleRevert(tx)}
                        />
                      )}
                      <Action.Push
                        title="Open Full Multi-File Diff"
                        icon={Icon.Document}
                        target={<TransactionDiffDetail tx={tx} projectRoot={activeRoot} />}
                      />
                    </ActionPanel.Section>
                    {renderWorkspaceSwitchSection()}
                    {renderIsolatedDemoActions()}
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      )}
    </List>
  );
}
