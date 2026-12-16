import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Detail,
  Icon,
  List,
  Toast,
  showInFinder,
  showToast,
} from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import {
  formatSelectedProjectionCopy,
  getDefaultExportDirectory,
  projectJsonFieldsBySpec,
  serializeCsv,
  writeSafeFileExport,
  type SelectedFieldSpec,
} from "../runtime/exporter";
import {
  clearSearchAndFilterState,
  deriveLiveViewRenderState,
  safeMarkdownCodeFence,
} from "../runtime/filtering";
import type {
  BadgeColor,
  FilterOption,
  LiveViewItem,
  LiveViewSpec,
  ValidatedAction,
  ValidationDiagnostic,
  ValidationResult,
} from "../schema/liveViewSchema";

function mapBadgeColor(color?: BadgeColor): Color {
  switch (color) {
    case "red":
      return Color.Red;
    case "orange":
      return Color.Orange;
    case "yellow":
      return Color.Yellow;
    case "green":
      return Color.Green;
    case "blue":
      return Color.Blue;
    case "purple":
      return Color.Purple;
    case "magenta":
      return Color.Magenta;
    default:
      return Color.SecondaryText;
  }
}

function RawInputDetail({ rawInput, title }: { rawInput: string; title: string }) {
  const truncated = rawInput.length > 30_000;
  const preview = truncated
    ? `${rawInput.slice(0, 30_000)}\n\n... (preview truncated; Copy Raw Input copies exact bytes)`
    : rawInput;
  const markdown = [`# ${title}`, "", safeMarkdownCodeFence(preview, "text")].join("\n");

  return (
    <Detail
      navigationTitle={title}
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title="Exact Characters" text={String(rawInput.length)} />
          <Detail.Metadata.Label title="Lines" text={String(rawInput.split(/\r?\n/).length)} />
          <Detail.Metadata.Label title="Status" text="Raw payload preserved byte-for-byte" />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Raw Input" content={rawInput} />
        </ActionPanel>
      }
    />
  );
}

function DiagnosticsDetail({
  diagnostics,
  rawInput,
}: {
  diagnostics: ValidationDiagnostic[];
  rawInput: string;
}) {
  const lines = [
    "# Validation & Capability Diagnostics",
    "",
    `${diagnostics.length} issue(s) were rejected by the Live Views capability validator. No disallowed actions were executed, and your raw input remains intact.`,
    "",
    ...diagnostics.map(
      (d, idx) =>
        `### ${idx + 1}. \`${d.code}\`${d.actionType ? ` (${d.actionType})` : ""}\n- **Path:** \`${d.path}\`\n- **Reason:** ${d.reason}`,
    ),
  ];

  return (
    <Detail
      navigationTitle="Validation Diagnostics"
      markdown={lines.join("\n")}
      actions={
        <ActionPanel>
          <Action.Push
            title="Inspect Raw Input"
            icon={Icon.Document}
            target={<RawInputDetail rawInput={rawInput} title="Raw Input" />}
          />
          <Action.CopyToClipboard title="Copy Raw Input" content={rawInput} />
          <Action.CopyToClipboard
            title="Copy Diagnostics JSON"
            content={JSON.stringify(diagnostics, null, 2)}
          />
        </ActionPanel>
      }
    />
  );
}

export interface SourceControlHandlers {
  onReloadClipboard: () => void;
  onLoadSampleErrorLogs: () => void;
  onLoadSampleWebhookJson: () => void;
  onTriggerInvalidActionTest: () => void;
  onRetrySafeDeterministic?: () => void;
}

export interface LiveViewRendererProps {
  validation: ValidationResult;
  parsedJsonPayload?: unknown;
  plannerLabel: string;
  plannerNote?: string;
  exportDirectory?: string;
  isLoading?: boolean;
  sourceHandlers: SourceControlHandlers;
}

function groupFilters(filters: FilterOption[]): {
  ungrouped: FilterOption[];
  grouped: Array<{ group: string; options: FilterOption[] }>;
} {
  const ungrouped: FilterOption[] = [];
  const groupMap = new Map<string, FilterOption[]>();

  for (const f of filters) {
    if (!f.group) {
      ungrouped.push(f);
    } else {
      const list = groupMap.get(f.group) ?? [];
      list.push(f);
      groupMap.set(f.group, list);
    }
  }

  return {
    ungrouped,
    grouped: Array.from(groupMap.entries()).map(([group, options]) => ({ group, options })),
  };
}

export function LiveViewRenderer({
  validation,
  parsedJsonPayload,
  plannerLabel,
  plannerNote,
  exportDirectory,
  isLoading,
  sourceHandlers,
}: LiveViewRendererProps) {
  const spec = validation.spec;
  const [activeFilter, setActiveFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(spec?.defaultSelectedIds ?? []),
  );

  // Reset filter, search, and selection whenever a new spec loads
  useEffect(() => {
    setActiveFilter(spec?.filters[0]?.id ?? "all");
    setSearchText("");
    setSelectedIds(new Set(spec?.defaultSelectedIds ?? []));
  }, [spec]);

  // Notify immediately when disallowed actions were rejected
  useEffect(() => {
    if (validation.rejectedActions.length > 0) {
      const blockedTypes = validation.rejectedActions
        .map((r) => r.actionType ?? r.code)
        .join(", ");
      void showToast({
        style: Toast.Style.Failure,
        title: `Blocked ${validation.rejectedActions.length} disallowed action(s)`,
        message: `${blockedTypes} rejected · raw data stays usable`,
      });
    } else if (validation.status === "invalid_spec") {
      void showToast({
        style: Toast.Style.Failure,
        title: "Invalid Live View spec",
        message: "Showing schema diagnostics; raw input remains usable",
      });
    }
  }, [validation]);

  // Controlled visibility: search text + dropdown ALWAYS drive the exact same visible set
  const renderState = useMemo(() => {
    if (!spec) return null;
    return deriveLiveViewRenderState({
      spec,
      validation,
      activeFilter,
      searchText,
      selectedIds,
    });
  }, [spec, validation, activeFilter, searchText, selectedIds]);

  const visibleItems = renderState?.visibleItems ?? [];

  function handleClearSearchAndFilter() {
    if (!spec) return;
    const cleared = clearSearchAndFilterState(spec);
    setSearchText(cleared.searchText);
    setActiveFilter(cleared.activeFilter);
  }

  const sections = useMemo(() => {
    const map = new Map<string, LiveViewItem[]>();
    for (const item of visibleItems) {
      const bucket = map.get(item.section) ?? [];
      bucket.push(item);
      map.set(item.section, bucket);
    }
    return Array.from(map.entries()).map(([title, items]) => ({ title, items }));
  }, [visibleItems]);

  const filterGroups = useMemo(() => groupFilters(spec?.filters ?? []), [spec]);

  function toggleSelection(itemId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) {
        next.delete(itemId);
      } else {
        next.add(itemId);
      }
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of visibleItems) {
        next.add(item.id);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  function getSelectedFieldSpecs(activeSpec: LiveViewSpec): SelectedFieldSpec[] {
    return activeSpec.items
      .filter((item) => selectedIds.has(item.id) && item.fieldSegments !== undefined)
      .map((item) => ({
        label: item.fieldPath ?? item.title,
        segments: item.fieldSegments!,
      }));
  }

  async function runExport(action: Extract<ValidatedAction, { type: "export_csv" | "export_json" }>) {
    if (!spec) return;
    const baseDir = exportDirectory?.trim() || getDefaultExportDirectory();

    let exportResult;
    try {
      let content = "";
      let rowCount = 0;

      if (spec.exportConfig.kind === "field_projection") {
        const chosenFields = getSelectedFieldSpecs(spec);
        if (chosenFields.length === 0) {
          await showToast({
            style: Toast.Style.Failure,
            title: "No fields selected",
            message: "Press Enter on at least one field before exporting.",
          });
          return;
        }
        const payload = parsedJsonPayload ?? JSON.parse(validation.rawInput);
        const projected = projectJsonFieldsBySpec(payload, chosenFields);
        rowCount = projected.csvRows.length;
        content =
          action.type === "export_csv"
            ? serializeCsv(projected.columns, projected.csvRows)
            : `${JSON.stringify(projected.jsonRecords, null, 2)}\n`;
      } else {
        const targetItems =
          action.scope === "selected" && spec.selectable
            ? spec.items.filter((i) => selectedIds.has(i.id))
            : visibleItems;

        if (targetItems.length === 0) {
          await showToast({
            style: Toast.Style.Failure,
            title: "No visible rows to export",
            message: "Adjust search or dropdown filter first.",
          });
          return;
        }

        const rows = targetItems.map((i) => i.exportRecord ?? { id: i.id, title: i.title });
        const columns =
          spec.exportConfig.columns.length > 0
            ? spec.exportConfig.columns
            : Array.from(new Set(rows.flatMap((r) => Object.keys(r))));

        rowCount = rows.length;
        content =
          action.type === "export_csv"
            ? serializeCsv(columns, rows)
            : `${JSON.stringify(rows, null, 2)}\n`;
      }

      // Non-overwriting atomic write: allocates distinct filename if an earlier export exists
      exportResult = await writeSafeFileExport({
        allowedBaseDir: baseDir,
        filename: action.filename,
        content,
        rowCount,
        allowOverwrite: false,
      });
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Export write failed",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    // Separate reveal failure handling from the already-succeeded file write!
    try {
      await showToast({
        style: Toast.Style.Success,
        title: exportResult.renamedFromCollision
          ? `Exported ${exportResult.rowCount} row(s) (new file)`
          : `Exported ${exportResult.rowCount} row(s)`,
        message: exportResult.filePath,
        primaryAction: {
          title: "Reveal in Finder",
          onAction: () => {
            void showInFinder(exportResult.filePath);
          },
        },
      });
      await showInFinder(exportResult.filePath);
    } catch (revealError) {
      await showToast({
        style: Toast.Style.Animated,
        title: "File written, but Finder reveal failed",
        message: `${exportResult.filePath} (${revealError instanceof Error ? revealError.message : String(revealError)})`,
      });
    }
  }

  async function runCopyAction(
    action: Extract<ValidatedAction, { type: "copy_text" }>,
    item?: LiveViewItem,
  ) {
    if (!spec) return;
    try {
      if (action.scope === "item") {
        const text = action.text ?? item?.copyText ?? item?.title ?? "";
        await Clipboard.copy(text);
        await showToast({ style: Toast.Style.Success, title: "Copied item to clipboard" });
        return;
      }

      if (action.scope === "selected" && spec.exportConfig.kind === "field_projection") {
        const chosenFields = getSelectedFieldSpecs(spec);
        if (chosenFields.length === 0) {
          await showToast({
            style: Toast.Style.Failure,
            title: "No fields selected",
            message: "Select at least one field first.",
          });
          return;
        }
        const payload = parsedJsonPayload ?? JSON.parse(validation.rawInput);
        await Clipboard.copy(formatSelectedProjectionCopy(payload, chosenFields));
        await showToast({
          style: Toast.Style.Success,
          title: `Copied ${chosenFields.length} selected field(s)`,
        });
        return;
      }

      const summary = visibleItems.map((i) => i.copyText ?? i.title).join("\n");
      await Clipboard.copy(summary);
      await showToast({
        style: Toast.Style.Success,
        title: `Copied ${visibleItems.length} visible item(s)`,
      });
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Copy failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  function renderDemoSwitchSection() {
    return (
      <ActionPanel.Section title="Input Source & Verification">
        <Action
          title="Reload from Clipboard"
          icon={Icon.Clipboard}
          shortcut={{ modifiers: ["cmd"], key: "l" }}
          onAction={sourceHandlers.onReloadClipboard}
        />
        <Action
          title="Load Sample: Error Logs (Triage)"
          icon={Icon.Bug}
          onAction={sourceHandlers.onLoadSampleErrorLogs}
        />
        <Action
          title="Load Sample: Nested Webhook JSON (Inspector)"
          icon={Icon.CodeBlock}
          onAction={sourceHandlers.onLoadSampleWebhookJson}
        />
        <Action
          title="Test Failure: Inject Invalid Actions"
          icon={Icon.ExclamationMark}
          shortcut={{ modifiers: ["cmd", "shift"], key: "t" }}
          onAction={sourceHandlers.onTriggerInvalidActionTest}
        />
      </ActionPanel.Section>
    );
  }

  function renderRawSafetySection() {
    return (
      <ActionPanel.Section title="Raw Data (Always Available)">
        <Action.Push
          title="Inspect Raw Input"
          icon={Icon.Document}
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          target={<RawInputDetail rawInput={validation.rawInput} title="Raw Input" />}
        />
        <Action.CopyToClipboard
          title="Copy Raw Input"
          content={validation.rawInput}
          shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
        />
        {validation.diagnostics.length > 0 && (
          <Action.Push
            title={`View Validation Diagnostics (${validation.diagnostics.length})`}
            icon={Icon.Shield}
            target={
              <DiagnosticsDetail
                diagnostics={validation.diagnostics}
                rawInput={validation.rawInput}
              />
            }
          />
        )}
      </ActionPanel.Section>
    );
  }

  if (!spec) {
    return (
      <List
        isLoading={isLoading}
        isShowingDetail
        navigationTitle="Live Views — Validation Failed"
        searchBarPlaceholder="Inspect schema diagnostics or access raw input..."
      >
        <List.Section
          title="Schema Validation Rejected Spec"
          subtitle={`${validation.diagnostics.length} diagnostic(s) · Raw input preserved byte-for-byte`}
        >
          {validation.diagnostics.map((diag, idx) => (
            <List.Item
              key={`${diag.code}-${idx}`}
              icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
              title={diag.code}
              subtitle={diag.path}
              detail={
                <List.Item.Detail
                  markdown={[
                    `## Rejected: \`${diag.code}\``,
                    "",
                    diag.reason,
                    "",
                    "Your raw clipboard/input payload was **not modified** and remains accessible via **Inspect Raw Input** or **Copy Raw Input**.",
                  ].join("\n")}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Path" text={diag.path} />
                      <List.Item.Detail.Metadata.Label title="Planner" text={plannerLabel} />
                      {plannerNote && (
                        <List.Item.Detail.Metadata.Label title="Note" text={plannerNote} />
                      )}
                      <List.Item.Detail.Metadata.Label
                        title="Raw Input Size"
                        text={`${validation.rawInput.length} chars`}
                      />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action.Push
                    title="Inspect Raw Input"
                    icon={Icon.Document}
                    target={<RawInputDetail rawInput={validation.rawInput} title="Raw Input" />}
                  />
                  <Action.CopyToClipboard title="Copy Raw Input" content={validation.rawInput} />
                  {sourceHandlers.onRetrySafeDeterministic && (
                    <Action
                      title="Retry with Safe Deterministic Mode"
                      icon={Icon.ArrowClockwise}
                      onAction={sourceHandlers.onRetrySafeDeterministic}
                    />
                  )}
                  {renderDemoSwitchSection()}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      </List>
    );
  }

  const viewActions = spec.actions.filter(
    (a) => a.type !== "inspect_raw" && a.type !== "copy_raw",
  );
  const statusFilter = spec.viewKind === "log_triage" && spec.filters.some((option) => option.id === "status:5xx");
  const visibleLabel = `${visibleItems.length} of ${spec.items.length} incidents`;
  const navTitle = spec.selectable
    ? `${spec.title} · ${selectedIds.size} selected`
    : statusFilter
      ? `${activeFilter === "status:5xx" ? "HTTP 5xx" : "Triage"} · ${visibleLabel}`
      : spec.title;

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={visibleItems.length > 0 || validation.rejectedActions.length > 0}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      navigationTitle={navTitle}
      searchBarPlaceholder={spec.searchPlaceholder}
      searchBarAccessory={
        <List.Dropdown
          tooltip={spec.filterTooltip}
          value={activeFilter}
          onChange={setActiveFilter}
        >
          {filterGroups.ungrouped.map((opt) => (
            <List.Dropdown.Item key={opt.id} title={opt.title} value={opt.id} />
          ))}
          {filterGroups.grouped.map((g) => (
            <List.Dropdown.Section key={g.group} title={g.group}>
              {g.options.map((opt) => (
                <List.Dropdown.Item key={opt.id} title={opt.title} value={opt.id} />
              ))}
            </List.Dropdown.Section>
          ))}
        </List.Dropdown>
      }
    >
      {renderState?.renderZeroMatchWithDiagnosticsSection && (
        <List.Section
          title="No Matching Rows"
          subtitle={`0 of ${spec.items.length} data rows match · ${validation.rejectedActions.length} disallowed action(s) remain blocked`}
        >
          <List.Item
            key="zero-match-with-diagnostics"
            icon={{ source: Icon.MagnifyingGlass, tintColor: Color.Orange }}
            title="No Matching Rows"
            subtitle="0 data rows match the current search and filter"
            accessories={[{ tag: { value: "0 Rows", color: Color.Orange } }]}
            detail={
              <List.Item.Detail
                markdown={[
                  "## No Matching Rows",
                  "",
                  `No data rows match the current search (\`${searchText || "(empty)"}\`) and filter (\`${activeFilter}\`).`,
                  "",
                  `${validation.rejectedActions.length} disallowed action(s) remain blocked below. Press **Enter** to **Clear Search and Filter** (restoring data rows while keeping diagnostics and raw input intact), or press **⌘K** for **Inspect Raw Input**, **Copy Raw Input**, and **Reload from Clipboard**.`,
                ].join("\n")}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label title="Matching Data Rows" text={`0 / ${spec.items.length}`} />
                    <List.Item.Detail.Metadata.Label
                      title="Blocked Actions"
                      text={`${validation.rejectedActions.length} (still blocked)`}
                    />
                    <List.Item.Detail.Metadata.Label
                      title="Raw Input"
                      text={`${validation.rawInput.length} chars (intact)`}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action
                  title="Clear Search and Filter"
                  icon={Icon.XMarkCircle}
                  onAction={handleClearSearchAndFilter}
                />
                <Action.Push
                  title={`View All Diagnostics (${validation.diagnostics.length})`}
                  icon={Icon.Shield}
                  target={
                    <DiagnosticsDetail
                      diagnostics={validation.diagnostics}
                      rawInput={validation.rawInput}
                    />
                  }
                />
                {renderRawSafetySection()}
                {renderDemoSwitchSection()}
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {validation.rejectedActions.length > 0 && (
        <List.Section
          title="Blocked Disallowed Actions"
          subtitle={
            renderState?.isZeroDataRows
              ? "0 matching data rows · Disallowed actions stay blocked"
              : "Validator stripped unsafe actions; data & raw input remain usable"
          }
        >
          {validation.rejectedActions.map((rej, idx) => (
            <List.Item
              key={`rejected-${idx}`}
              icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
              title={`Rejected: ${rej.actionType ?? rej.code}`}
              subtitle={rej.path}
              accessories={[{ tag: { value: "BLOCKED", color: Color.Red } }]}
              detail={
                <List.Item.Detail
                  markdown={[
                    `## Capability Gate Blocked \`${rej.actionType ?? rej.code}\``,
                    "",
                    rej.reason,
                    "",
                    renderState?.isZeroDataRows
                      ? "Currently **0 data rows** match your search/filter. Use **Clear Search and Filter** to restore data rows while keeping diagnostics and raw input intact."
                      : "Safe view items below and the original raw input remain fully usable.",
                  ].join("\n")}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Rule" text={rej.code} />
                      <List.Item.Detail.Metadata.Label title="Spec Path" text={rej.path} />
                      <List.Item.Detail.Metadata.Label title="Executed" text="No (blocked)" />
                      <List.Item.Detail.Metadata.Label
                        title="Matching Data Rows"
                        text={`${visibleItems.length} / ${spec.items.length}`}
                      />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  {(renderState?.isZeroDataRows || renderState?.hasActiveSearchOrFilter) && (
                    <Action
                      title="Clear Search and Filter"
                      icon={Icon.XMarkCircle}
                      onAction={handleClearSearchAndFilter}
                    />
                  )}
                  <Action.Push
                    title="View All Diagnostics"
                    icon={Icon.Shield}
                    target={
                      <DiagnosticsDetail
                        diagnostics={validation.diagnostics}
                        rawInput={validation.rawInput}
                      />
                    }
                  />
                  {sourceHandlers.onRetrySafeDeterministic && (
                    <Action
                      title="Retry with Safe Deterministic Mode"
                      icon={Icon.ArrowClockwise}
                      onAction={sourceHandlers.onRetrySafeDeterministic}
                    />
                  )}
                  {renderRawSafetySection()}
                  {renderDemoSwitchSection()}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}

      {renderState?.renderNativeEmptyView ? (
        <List.EmptyView
          icon={Icon.MagnifyingGlass}
          title="No Matching Rows"
          description="No items match the current search and dropdown filter. Raw input and reload remain available."
          actions={
            <ActionPanel>
              <Action
                title="Clear Search and Filter"
                icon={Icon.XMarkCircle}
                onAction={handleClearSearchAndFilter}
              />
              {renderRawSafetySection()}
              {renderDemoSwitchSection()}
            </ActionPanel>
          }
        />
      ) : (
        sections.map((section) => (
          <List.Section
            key={section.title}
            title={section.title}
            subtitle={[
              `${section.items.length} visible`,
              spec.selectable ? `${selectedIds.size} selected` : "",
              spec.truncatedNotice ?? "",
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            {section.items.map((item) => {
              const isSelected = selectedIds.has(item.id);
              const itemIcon = spec.selectable
                ? isSelected
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : { source: Icon.Circle, tintColor: Color.SecondaryText }
                : undefined;

              const accessories: List.Item.Accessory[] = item.accessories.map((acc) => ({
                text: acc.text,
                tag: acc.tag
                  ? { value: acc.tag.value, color: mapBadgeColor(acc.tag.color) }
                  : undefined,
                tooltip: acc.tooltip,
              }));

              return (
                <List.Item
                  key={item.id}
                  icon={itemIcon}
                  title={item.title}
                  subtitle={item.subtitle}
                  accessories={accessories}
                  detail={
                    <List.Item.Detail
                      markdown={item.detailMarkdown}
                      metadata={
                        <List.Item.Detail.Metadata>
                          {spec.selectable && (
                            <List.Item.Detail.Metadata.TagList title="Export Selection">
                              <List.Item.Detail.Metadata.TagList.Item
                                text={isSelected ? "Selected for Export" : "Not Selected"}
                                color={isSelected ? Color.Green : Color.SecondaryText}
                              />
                            </List.Item.Detail.Metadata.TagList>
                          )}
                          {item.metadata.map((m, mIdx) =>
                            m.kind === "tag" ? (
                              <List.Item.Detail.Metadata.TagList
                                key={`${m.label}-${mIdx}`}
                                title={m.label}
                              >
                                <List.Item.Detail.Metadata.TagList.Item
                                  text={m.value}
                                  color={mapBadgeColor(m.color)}
                                />
                              </List.Item.Detail.Metadata.TagList>
                            ) : (
                              <List.Item.Detail.Metadata.Label
                                key={`${m.label}-${mIdx}`}
                                title={m.label}
                                text={m.value}
                              />
                            ),
                          )}
                          <List.Item.Detail.Metadata.Separator />
                          {statusFilter && (
                            <List.Item.Detail.Metadata.Label
                              title="CSV preview"
                              text={visibleLabel}
                            />
                          )}
                          <List.Item.Detail.Metadata.Label title="Planner" text={plannerLabel} />
                          {plannerNote && (
                            <List.Item.Detail.Metadata.Label title="Planner Note" text={plannerNote} />
                          )}
                          {spec.truncatedNotice && (
                            <List.Item.Detail.Metadata.Label
                              title="Display Limit"
                              text={spec.truncatedNotice}
                            />
                          )}
                        </List.Item.Detail.Metadata>
                      }
                    />
                  }
                  actions={
                    <ActionPanel>
                      <ActionPanel.Section title="Primary Actions">
                        {spec.selectable && (
                          <Action
                            title={isSelected ? "Deselect Field" : "Select Field for Export"}
                            icon={isSelected ? Icon.Circle : Icon.CheckCircle}
                            onAction={() => toggleSelection(item.id)}
                          />
                        )}
                        {item.actions
                          .filter((a) => a.type === "copy_text")
                          .map((action) => (
                            <Action
                              key={action.id}
                              title={action.title}
                              icon={Icon.Clipboard}
                              onAction={() => void runCopyAction(action, item)}
                            />
                          ))}
                        {statusFilter && (
                          <Action
                            title={activeFilter === "status:5xx" ? "Show All Statuses" : "Show Only HTTP 5xx"}
                            icon={Icon.Filter}
                            shortcut={{ modifiers: ["ctrl", "shift"], key: "f" }}
                            onAction={() => setActiveFilter(activeFilter === "status:5xx" ? "all" : "status:5xx")}
                          />
                        )}
                        {viewActions.map((action) => {
                          if (action.type === "export_csv" || action.type === "export_json") {
                            return (
                              <Action
                                key={action.id}
                                title={statusFilter && action.type === "export_csv" ? `Export ${visibleItems.length} Visible Incidents to CSV` : action.title}
                                icon={Icon.Download}
                                shortcut={
                                  action.type === "export_csv"
                                    ? { modifiers: ["cmd"], key: "e" }
                                    : { modifiers: ["cmd", "shift"], key: "e" }
                                }
                                onAction={() => void runExport(action)}
                              />
                            );
                          }
                          if (action.type === "copy_text") {
                            return (
                              <Action
                                key={action.id}
                                title={action.title}
                                icon={Icon.CopyClipboard}
                                shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
                                onAction={() => void runCopyAction(action, item)}
                              />
                            );
                          }
                          return null;
                        })}
                      </ActionPanel.Section>

                      {spec.selectable && (
                        <ActionPanel.Section title="Bulk Selection">
                          <Action
                            title={`Select All Visible (${visibleItems.length})`}
                            icon={Icon.CheckList}
                            shortcut={{ modifiers: ["cmd", "shift"], key: "a" }}
                            onAction={selectAllVisible}
                          />
                          <Action
                            title="Clear Selection"
                            icon={Icon.XMarkCircle}
                            onAction={clearSelection}
                          />
                        </ActionPanel.Section>
                      )}

                      {renderRawSafetySection()}
                      {renderDemoSwitchSection()}
                    </ActionPanel>
                  }
                />
              );
            })}
          </List.Section>
        ))
      )}
    </List>
  );
}
