import { z } from "zod";
import {
  formatFieldSegments,
  parseDisplayFieldPath,
  segmentsExistInPayload,
} from "../runtime/exporter";

export const ALLOWED_ACTION_TYPES = [
  "copy_text",
  "export_csv",
  "export_json",
  "toggle_select",
  "inspect_raw",
  "copy_raw",
] as const;

export type AllowedActionType = (typeof ALLOWED_ACTION_TYPES)[number];

export const ALLOWED_BADGE_COLORS = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "magenta",
  "secondary",
] as const;

export type BadgeColor = (typeof ALLOWED_BADGE_COLORS)[number];

export const FieldSegmentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("key"), name: z.string() }),
  z.object({ kind: z.literal("array") }),
]);

export type FieldSegment = z.infer<typeof FieldSegmentSchema>;

export const MetadataEntrySchema = z.object({
  label: z.string().min(1).max(80),
  value: z.string().max(500),
  color: z.enum(ALLOWED_BADGE_COLORS).optional(),
  kind: z.enum(["label", "tag"]).default("label"),
});

export type MetadataEntry = z.infer<typeof MetadataEntrySchema>;

export const AccessorySchema = z.object({
  text: z.string().max(120).optional(),
  tag: z
    .object({
      value: z.string().min(1).max(60),
      color: z.enum(ALLOWED_BADGE_COLORS).optional(),
    })
    .optional(),
  tooltip: z.string().max(200).optional(),
});

export type ViewAccessory = z.infer<typeof AccessorySchema>;

export const FilterOptionSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(80),
  group: z.string().min(1).max(60).optional(),
});

export type FilterOption = z.infer<typeof FilterOptionSchema>;

const SafeFilenameSchema = z
  .string()
  .min(1)
  .max(120)
  .refine(
    (name) => {
      if (name.includes("..") || name.includes("/") || name.includes("\\") || name.includes("\0")) {
        return false;
      }
      if (/^[a-zA-Z]:/.test(name)) {
        return false;
      }
      return /^[a-zA-Z0-9._-]+$/.test(name);
    },
    { message: "Filename must be a single safe filename without path separators or traversal" },
  );

export const CopyTextActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("copy_text"),
  title: z.string().min(1).max(80),
  scope: z.enum(["item", "filtered", "selected"]).default("item"),
  text: z.string().max(20000).optional(),
});

export const ExportCsvActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("export_csv"),
  title: z.string().min(1).max(80),
  scope: z.enum(["filtered", "selected"]).default("filtered"),
  filename: SafeFilenameSchema.default("live-view-export.csv"),
});

export const ExportJsonActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("export_json"),
  title: z.string().min(1).max(80),
  scope: z.enum(["filtered", "selected"]).default("selected"),
  filename: SafeFilenameSchema.default("live-view-export.json"),
});

export const ToggleSelectActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("toggle_select"),
  title: z.string().min(1).max(80).default("Toggle Field Selection"),
});

export const InspectRawActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("inspect_raw"),
  title: z.string().min(1).max(80).default("Inspect Raw Input"),
});

export const CopyRawActionSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("copy_raw"),
  title: z.string().min(1).max(80).default("Copy Raw Input"),
});

export const ValidatedActionSchema = z.discriminatedUnion("type", [
  CopyTextActionSchema,
  ExportCsvActionSchema,
  ExportJsonActionSchema,
  ToggleSelectActionSchema,
  InspectRawActionSchema,
  CopyRawActionSchema,
]);

export type ValidatedAction = z.infer<typeof ValidatedActionSchema>;

export const LiveViewItemSchema = z.object({
  id: z.string().min(1).max(400),
  section: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  subtitle: z.string().max(200).optional(),
  keywords: z.array(z.string().max(120)).default([]),
  filterKeys: z.array(z.string().min(1).max(80)).default([]),
  accessories: z.array(AccessorySchema).max(4).default([]),
  detailMarkdown: z.string().max(40000),
  metadata: z.array(MetadataEntrySchema).max(16).default([]),
  copyText: z.string().max(20000).optional(),
  /** Flat key/value row used when exporting filtered items as CSV/JSON */
  exportRecord: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  /** Canonical display label for a JSON field (disambiguates literal dots via bracket syntax) */
  fieldPath: z.string().max(400).optional(),
  /** Structured exact path segments preserving literal dots and array positions */
  fieldSegments: z.array(FieldSegmentSchema).optional(),
  /** Optional item-level actions (validated against the same capability allow-list) */
  actions: z.array(z.unknown()).optional(),
});

export type LiveViewItem = Omit<z.infer<typeof LiveViewItemSchema>, "actions"> & {
  actions: ValidatedAction[];
};

export const ExportConfigSchema = z.object({
  kind: z.enum(["records", "field_projection"]),
  columns: z.array(z.string().min(1).max(120)).default([]),
});

export type ExportConfig = z.infer<typeof ExportConfigSchema>;

const RawLiveViewSpecSchema = z.object({
  schemaVersion: z.literal("1.0"),
  viewKind: z.enum(["log_triage", "json_field_inspector", "generic_list"]),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  truncatedNotice: z.string().max(240).optional(),
  searchPlaceholder: z.string().min(1).max(120),
  selectable: z.boolean().default(false),
  defaultSelectedIds: z.array(z.string()).default([]),
  filterTooltip: z.string().min(1).max(80).default("Filter"),
  filters: z.array(FilterOptionSchema).min(1),
  items: z.array(LiveViewItemSchema).min(1).max(500),
  actions: z.array(z.unknown()).default([]),
  exportConfig: ExportConfigSchema,
});

export interface LiveViewSpec {
  schemaVersion: "1.0";
  viewKind: "log_triage" | "json_field_inspector" | "generic_list";
  title: string;
  subtitle?: string;
  truncatedNotice?: string;
  searchPlaceholder: string;
  selectable: boolean;
  defaultSelectedIds: string[];
  filterTooltip: string;
  filters: FilterOption[];
  items: LiveViewItem[];
  actions: ValidatedAction[];
  exportConfig: ExportConfig;
}

export interface ValidationDiagnostic {
  severity: "error" | "warning";
  code:
    | "DISALLOWED_ACTION"
    | "UNSAFE_EXPORT_PATH"
    | "INVALID_ACTION_SHAPE"
    | "INVALID_SPEC_SCHEMA"
    | "DUPLICATE_ITEM_ID"
    | "DUPLICATE_FILTER_ID"
    | "DANGLING_SELECTION_ID"
    | "DANGLING_FILTER_KEY"
    | "INCOMPATIBLE_VIEW_CONFIG"
    | "INCOMPATIBLE_ACTION_SCOPE"
    | "UNRESOLVED_FIELD_PATH"
    | "AMBIGUOUS_FIELD_PATH"
    | "FIELD_PATH_MISMATCH";
  path: string;
  actionType?: string;
  reason: string;
}

export interface ValidationResult {
  status: "valid" | "valid_with_rejections" | "invalid_spec";
  spec: LiveViewSpec | null;
  diagnostics: ValidationDiagnostic[];
  rejectedActions: ValidationDiagnostic[];
  rawInput: string;
}

function validateSingleAction(
  candidate: unknown,
  path: string,
  selectable: boolean,
): { ok: true; action: ValidatedAction } | { ok: false; diagnostic: ValidationDiagnostic } {
  if (!candidate || typeof candidate !== "object") {
    return {
      ok: false,
      diagnostic: {
        severity: "error",
        code: "INVALID_ACTION_SHAPE",
        path,
        reason: "Action entry must be an object with an allow-listed type.",
      },
    };
  }

  const record = candidate as Record<string, unknown>;
  const rawType = typeof record.type === "string" ? record.type : "<missing>";

  if (!(ALLOWED_ACTION_TYPES as readonly string[]).includes(rawType)) {
    return {
      ok: false,
      diagnostic: {
        severity: "error",
        code: "DISALLOWED_ACTION",
        path,
        actionType: rawType,
        reason: `Action type "${rawType}" is not in the capability allow-list (${ALLOWED_ACTION_TYPES.join(", ")}). Execution blocked.`,
      },
    };
  }

  const parsed = ValidatedActionSchema.safeParse(candidate);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isFilenameIssue = firstIssue?.path.includes("filename");
    return {
      ok: false,
      diagnostic: {
        severity: "error",
        code: isFilenameIssue ? "UNSAFE_EXPORT_PATH" : "INVALID_ACTION_SHAPE",
        path: `${path}${firstIssue?.path.length ? "." + firstIssue.path.join(".") : ""}`,
        actionType: rawType,
        reason: firstIssue?.message ?? "Action failed schema validation.",
      },
    };
  }

  const action = parsed.data;
  if (!selectable) {
    if (action.type === "toggle_select") {
      return {
        ok: false,
        diagnostic: {
          severity: "error",
          code: "INCOMPATIBLE_ACTION_SCOPE",
          path,
          actionType: action.type,
          reason: `Action "toggle_select" is incompatible with a non-selectable view.`,
        },
      };
    }
    if (
      (action.type === "copy_text" || action.type === "export_csv" || action.type === "export_json") &&
      action.scope === "selected"
    ) {
      return {
        ok: false,
        diagnostic: {
          severity: "error",
          code: "INCOMPATIBLE_ACTION_SCOPE",
          path,
          actionType: action.type,
          reason: `Action "${action.type}" with scope "selected" requires selectable=true.`,
        },
      };
    }
  }

  return { ok: true, action };
}

export interface ValidateSpecOptions {
  /** When provided for `field_projection` views, every item's field segments are resolved & verified against this JSON payload. */
  parsedJsonPayload?: unknown;
}

/**
 * Validates BOTH structural Zod types AND cross-field semantic invariants:
 * - No duplicate item IDs or filter IDs
 * - No dangling defaultSelectedIds or item.filterKeys
 * - Compatible view/selectable/exportConfig/action scope combinations
 * - Exact fieldSegments resolution & existence verification for field_projection views
 * - Capability allow-list & export filename confinement
 */
export function validateLiveViewSpec(
  candidateSpec: unknown,
  rawInput: string,
  options?: ValidateSpecOptions,
): ValidationResult {
  const structural = RawLiveViewSpecSchema.safeParse(candidateSpec);
  if (!structural.success) {
    const diagnostics: ValidationDiagnostic[] = structural.error.issues.map((issue) => ({
      severity: "error",
      code: "INVALID_SPEC_SCHEMA",
      path: issue.path.length > 0 ? issue.path.join(".") : "root",
      reason: issue.message,
    }));
    return {
      status: "invalid_spec",
      spec: null,
      diagnostics,
      rejectedActions: [],
      rawInput,
    };
  }

  const data = structural.data;
  const semanticErrors: ValidationDiagnostic[] = [];

  // 1. Check duplicate filter IDs
  const filterIdSet = new Set<string>();
  data.filters.forEach((f, idx) => {
    if (filterIdSet.has(f.id)) {
      semanticErrors.push({
        severity: "error",
        code: "DUPLICATE_FILTER_ID",
        path: `filters[${idx}].id`,
        reason: `Duplicate filter ID "${f.id}".`,
      });
    }
    filterIdSet.add(f.id);
  });

  // 2. Check duplicate item IDs and dangling filterKeys
  const itemIdSet = new Set<string>();
  data.items.forEach((item, idx) => {
    if (itemIdSet.has(item.id)) {
      semanticErrors.push({
        severity: "error",
        code: "DUPLICATE_ITEM_ID",
        path: `items[${idx}].id`,
        reason: `Duplicate item ID "${item.id}".`,
      });
    }
    itemIdSet.add(item.id);

    item.filterKeys.forEach((fk, fIdx) => {
      if (fk !== "selected" && !filterIdSet.has(fk)) {
        semanticErrors.push({
          severity: "error",
          code: "DANGLING_FILTER_KEY",
          path: `items[${idx}].filterKeys[${fIdx}]`,
          reason: `Item "${item.id}" references unknown filter key "${fk}".`,
        });
      }
    });
  });

  // 3. Check dangling defaultSelectedIds & incompatible selectable flag
  if (!data.selectable && data.defaultSelectedIds.length > 0) {
    semanticErrors.push({
      severity: "error",
      code: "INCOMPATIBLE_VIEW_CONFIG",
      path: "defaultSelectedIds",
      reason: "defaultSelectedIds cannot be non-empty when selectable is false.",
    });
  }
  data.defaultSelectedIds.forEach((selId, idx) => {
    if (!itemIdSet.has(selId)) {
      semanticErrors.push({
        severity: "error",
        code: "DANGLING_SELECTION_ID",
        path: `defaultSelectedIds[${idx}]`,
        reason: `defaultSelectedIds references nonexistent item ID "${selId}".`,
      });
    }
  });

  // 4. Check viewKind / exportConfig compatibility and enforce authoritative fieldSegments identity
  const resolvedSegmentsByIndex = new Map<number, FieldSegment[]>();
  const resolvedFieldPathByIndex = new Map<number, string>();
  if (data.exportConfig.kind === "field_projection") {
    if (!data.selectable) {
      semanticErrors.push({
        severity: "error",
        code: "INCOMPATIBLE_VIEW_CONFIG",
        path: "exportConfig.kind",
        reason: 'exportConfig.kind "field_projection" requires selectable=true.',
      });
    }

    data.items.forEach((item, idx) => {
      if (item.fieldSegments !== undefined) {
        const canonicalDisplay = formatFieldSegments(item.fieldSegments);
        if (item.fieldPath !== undefined) {
          const trimmedPath = item.fieldPath.trim();
          const agrees =
            canonicalDisplay.length <= 360
              ? trimmedPath === canonicalDisplay
              : trimmedPath === canonicalDisplay ||
                trimmedPath.startsWith(canonicalDisplay.slice(0, 340));

          if (!agrees) {
            semanticErrors.push({
              severity: "error",
              code: "FIELD_PATH_MISMATCH",
              path: `items[${idx}].fieldPath`,
              reason: `Display fieldPath "${item.fieldPath}" disagrees with authoritative fieldSegments (expected "${canonicalDisplay.slice(0, 120)}").`,
            });
            return;
          }
          resolvedFieldPathByIndex.set(idx, item.fieldPath);
        } else {
          resolvedFieldPathByIndex.set(
            idx,
            canonicalDisplay.length <= 360
              ? canonicalDisplay
              : `${canonicalDisplay.slice(0, 340)}...`,
          );
        }
        resolvedSegmentsByIndex.set(idx, item.fieldSegments);
      } else if (item.fieldPath !== undefined) {
        const parsed = parseDisplayFieldPath(item.fieldPath);
        if (!parsed.ok) {
          semanticErrors.push({
            severity: "error",
            code: parsed.code,
            path: `items[${idx}].fieldPath`,
            reason: parsed.reason,
          });
          return;
        }
        resolvedSegmentsByIndex.set(idx, parsed.segments);
        resolvedFieldPathByIndex.set(idx, formatFieldSegments(parsed.segments));
      } else {
        semanticErrors.push({
          severity: "error",
          code: "INCOMPATIBLE_VIEW_CONFIG",
          path: `items[${idx}]`,
          reason: 'Items in a "field_projection" view must declare fieldPath or fieldSegments.',
        });
        return;
      }

      if (options?.parsedJsonPayload !== undefined) {
        const segs = resolvedSegmentsByIndex.get(idx)!;
        if (!segmentsExistInPayload(options.parsedJsonPayload, segs)) {
          semanticErrors.push({
            severity: "error",
            code: "UNRESOLVED_FIELD_PATH",
            path: `items[${idx}].fieldPath`,
            reason: `Field path "${item.fieldPath ?? "(segments)"}" does not resolve to any existing field in the input JSON payload.`,
          });
        }
      }
    });
  }

  if (semanticErrors.length > 0) {
    return {
      status: "invalid_spec",
      spec: null,
      diagnostics: semanticErrors,
      rejectedActions: [],
      rawInput,
    };
  }

  const rejectedActions: ValidationDiagnostic[] = [];
  const validViewActions: ValidatedAction[] = [];

  data.actions.forEach((candidateAction, index) => {
    const result = validateSingleAction(candidateAction, `actions[${index}]`, data.selectable);
    if (result.ok) {
      validViewActions.push(result.action);
    } else {
      rejectedActions.push(result.diagnostic);
    }
  });

  const validatedItems: LiveViewItem[] = data.items.map((rawItem, itemIdx) => {
    const itemValidActions: ValidatedAction[] = [];
    (rawItem.actions ?? []).forEach((candidateAction, actionIdx) => {
      const result = validateSingleAction(
        candidateAction,
        `items[${itemIdx}].actions[${actionIdx}]`,
        data.selectable,
      );
      if (result.ok) {
        itemValidActions.push(result.action);
      } else {
        rejectedActions.push(result.diagnostic);
      }
    });

    return {
      id: rawItem.id,
      section: rawItem.section,
      title: rawItem.title,
      subtitle: rawItem.subtitle,
      keywords: rawItem.keywords,
      filterKeys: rawItem.filterKeys,
      accessories: rawItem.accessories,
      detailMarkdown: rawItem.detailMarkdown,
      metadata: rawItem.metadata,
      copyText: rawItem.copyText,
      exportRecord: rawItem.exportRecord,
      fieldPath: resolvedFieldPathByIndex.get(itemIdx) ?? rawItem.fieldPath,
      fieldSegments: resolvedSegmentsByIndex.get(itemIdx) ?? rawItem.fieldSegments,
      actions: itemValidActions,
    };
  });

  const spec: LiveViewSpec = {
    schemaVersion: data.schemaVersion,
    viewKind: data.viewKind,
    title: data.title,
    subtitle: data.subtitle,
    truncatedNotice: data.truncatedNotice,
    searchPlaceholder: data.searchPlaceholder,
    selectable: data.selectable,
    defaultSelectedIds: data.defaultSelectedIds,
    filterTooltip: data.filterTooltip,
    filters: data.filters,
    items: validatedItems,
    actions: validViewActions,
    exportConfig: data.exportConfig,
  };

  return {
    status: rejectedActions.length > 0 ? "valid_with_rejections" : "valid",
    spec,
    diagnostics: rejectedActions,
    rejectedActions,
    rawInput,
  };
}
