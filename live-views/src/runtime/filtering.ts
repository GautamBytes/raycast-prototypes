import type { LiveViewItem, LiveViewSpec, ValidationResult } from "../schema/liveViewSchema";

/**
 * Shared deterministic visibility filter driving BOTH the rendered Raycast <List>
 * and Export Filtered / Copy Filtered / Select All Visible actions so exported data
 * always matches exactly what the user sees.
 */
export function computeVisibleItems(
  items: LiveViewItem[],
  activeFilter: string,
  searchText: string,
  selectedIds: Set<string>,
): LiveViewItem[] {
  const afterDropdown = items.filter((item) => {
    if (activeFilter === "all") return true;
    if (activeFilter === "selected") return selectedIds.has(item.id);
    return item.filterKeys.includes(activeFilter);
  });

  const query = searchText.trim().toLowerCase();
  if (!query) {
    return afterDropdown;
  }

  const tokens = query.split(/\s+/).filter(Boolean);
  return afterDropdown.filter((item) => {
    const haystack = [
      item.title,
      item.subtitle ?? "",
      item.section,
      item.fieldPath ?? "",
      ...item.keywords,
      ...item.metadata.map((m) => `${m.label} ${m.value}`),
    ]
      .join(" ")
      .toLowerCase();

    return tokens.every((tok) => haystack.includes(tok));
  });
}

export interface LiveViewEmptyAndRecoveryState {
  visibleItems: LiveViewItem[];
  defaultFilterId: string;
  hasActiveSearchOrFilter: boolean;
  isZeroDataRows: boolean;
  /**
   * Raycast's <List.EmptyView> only renders when <List> has zero <List.Item> children.
   * When blocked-action diagnostics are shown alongside 0 matching data rows, we must render
   * an explicit "No Matching Rows" section/item AND keep Clear Search and Filter + Raw + Reload
   * available on every focused item.
   */
  renderNativeEmptyView: boolean;
  renderZeroMatchWithDiagnosticsSection: boolean;
  availableRecoveryActions: Array<
    "Clear Search and Filter" | "Inspect Raw Input" | "Copy Raw Input" | "Reload from Clipboard"
  >;
}

export function deriveLiveViewRenderState(params: {
  spec: LiveViewSpec;
  validation: ValidationResult;
  activeFilter: string;
  searchText: string;
  selectedIds: Set<string>;
}): LiveViewEmptyAndRecoveryState {
  const { spec, validation, activeFilter, searchText, selectedIds } = params;
  const defaultFilterId = spec.filters[0]?.id ?? "all";
  const visibleItems = computeVisibleItems(spec.items, activeFilter, searchText, selectedIds);
  const hasActiveSearchOrFilter =
    searchText.trim().length > 0 || activeFilter !== defaultFilterId;
  const isZeroDataRows = visibleItems.length === 0;
  const hasRejectedActions = validation.rejectedActions.length > 0;

  return {
    visibleItems,
    defaultFilterId,
    hasActiveSearchOrFilter,
    isZeroDataRows,
    renderNativeEmptyView: isZeroDataRows && !hasRejectedActions,
    renderZeroMatchWithDiagnosticsSection: isZeroDataRows && hasRejectedActions,
    availableRecoveryActions:
      isZeroDataRows || hasActiveSearchOrFilter
        ? [
            "Clear Search and Filter",
            "Inspect Raw Input",
            "Copy Raw Input",
            "Reload from Clipboard",
          ]
        : ["Inspect Raw Input", "Copy Raw Input", "Reload from Clipboard"],
  };
}

export function clearSearchAndFilterState(spec: LiveViewSpec): {
  searchText: string;
  activeFilter: string;
} {
  return {
    searchText: "",
    activeFilter: spec.filters[0]?.id ?? "all",
  };
}

/**
 * Wraps untrusted text in a CommonMark code fence strictly longer than any backtick run
 * contained inside `text`, so untrusted input can never break out into active Markdown.
 */
export function safeMarkdownCodeFence(text: string, lang = "text"): string {
  const matches = text.match(/`+/g);
  const longest = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

export function truncateDisplay(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 3) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 3)}...`;
}

export function escapeInlineMarkdown(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-.!|>])/g, "\\$1");
}
