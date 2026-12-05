import {
  encodeFieldSegmentsId,
  extractValueBySegments,
  formatFieldSegments,
} from "../runtime/exporter";
import {
  escapeInlineMarkdown,
  safeMarkdownCodeFence,
  truncateDisplay,
} from "../runtime/filtering";
import type { BadgeColor, FieldSegment, FilterOption } from "../schema/liveViewSchema";

const MAX_DISPLAY_FIELDS = 250;

interface DiscoveredField {
  canonicalId: string;
  displayPath: string;
  segments: FieldSegment[];
  branch: string;
  types: Set<string>;
  samples: string[];
  presentCount: number;
  totalRecords: number;
  depth: number;
}

function inferValueType(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return val.length === 0 ? "array (empty)" : "array";
  if (typeof val === "object") {
    return Object.keys(val as Record<string, unknown>).length === 0 ? "object (empty)" : "object";
  }
  return typeof val;
}

function formatPreviewValue(val: unknown): string {
  if (val === null) return "null";
  if (val === undefined) return "undefined";
  if (typeof val === "string") return truncateDisplay(val, 80);
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return truncateDisplay(JSON.stringify(val), 80);
}

function typeBadgeColor(typeLabel: string): BadgeColor {
  if (typeLabel.includes("string")) return "green";
  if (typeLabel.includes("number")) return "blue";
  if (typeLabel.includes("boolean")) return "purple";
  if (typeLabel.includes("null")) return "secondary";
  return "yellow";
}

function branchLabel(segments: FieldSegment[]): string {
  if (segments.length === 0) return "$root";
  const first = segments[0];
  if (first.kind === "array") return "[]";
  return first.name === "$" || first.name === "$root" ? `[${JSON.stringify(first.name)}]` : first.name;
}

function collectFields(records: unknown[]): DiscoveredField[] {
  const byId = new Map<string, DiscoveredField>();

  function recordField(segments: FieldSegment[], value: unknown, seenInRecord: Set<string>) {
    const canonicalId = encodeFieldSegmentsId(segments);
    const displayPath = formatFieldSegments(segments);
    const branch = branchLabel(segments);
    const depth = segments.length;
    const typeName = inferValueType(value);

    let entry = byId.get(canonicalId);
    if (!entry) {
      entry = {
        canonicalId,
        displayPath,
        segments: segments.map((s) => ({ ...s })),
        branch,
        types: new Set<string>(),
        samples: [],
        presentCount: 0,
        totalRecords: records.length,
        depth,
      };
      byId.set(canonicalId, entry);
    }

    entry.types.add(typeName);
    if (!seenInRecord.has(canonicalId)) {
      seenInRecord.add(canonicalId);
      entry.presentCount += 1;
    }
  }

  function walk(node: unknown, segments: FieldSegment[], seenInRecord: Set<string>) {
    if (node === null || node === undefined || typeof node !== "object") {
      recordField(segments, node, seenInRecord);
      return;
    }

    if (Array.isArray(node)) {
      const arraySegments: FieldSegment[] = [...segments, { kind: "array" }];
      if (node.length === 0) {
        // Preserve empty array field explicitly
        recordField(arraySegments, [], seenInRecord);
        return;
      }
      for (const el of node) {
        if (el !== null && typeof el === "object" && !Array.isArray(el)) {
          const keys = Object.keys(el as Record<string, unknown>);
          if (keys.length === 0) {
            recordField(arraySegments, {}, seenInRecord);
          } else {
            walk(el, arraySegments, seenInRecord);
          }
        } else {
          recordField(arraySegments, el, seenInRecord);
        }
      }
      return;
    }

    const entries = Object.entries(node as Record<string, unknown>);
    if (entries.length === 0) {
      // Preserve empty object field explicitly (including empty root `{}`)
      recordField(segments, {}, seenInRecord);
      return;
    }

    for (const [k, v] of entries) {
      walk(v, [...segments, { kind: "key", name: k }], seenInRecord);
    }
  }

  for (const record of records) {
    const seenInRecord = new Set<string>();
    walk(record, [], seenInRecord);
  }

  // Compute exact preview samples using the EXACT same extractor used at export time
  // so inspector preview and exported values always refer to the identical field & shape.
  const fields = Array.from(byId.values());
  for (const field of fields) {
    for (let i = 0; i < Math.min(records.length, 4); i++) {
      const extracted = extractValueBySegments(records[i], field.segments);
      const formatted = formatPreviewValue(extracted);
      field.samples.push(formatted);
    }
  }

  return fields;
}

export function tryParseNestedJson(rawInput: string): { ok: true; data: unknown } | { ok: false } {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { ok: false };
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object") {
      return { ok: true, data: parsed };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

export function compileWebhookJsonSpec(rawInput: string, goal?: string): Record<string, unknown> {
  const parsed = JSON.parse(rawInput.trim());
  const records: unknown[] = Array.isArray(parsed)
    ? parsed.length > 0
      ? parsed
      : [[]]
    : [parsed];

  const allFields = collectFields(records);
  const fields = allFields.slice(0, MAX_DISPLAY_FIELDS);
  const truncatedNotice =
    allFields.length > MAX_DISPLAY_FIELDS
      ? `Showing first ${MAX_DISPLAY_FIELDS} of ${allFields.length} discovered JSON fields; full raw payload preserved.`
      : undefined;

  const branchIdMap = new Map<string, string>();
  const branches = Array.from(new Set(fields.map((f) => f.branch)));
  branches.forEach((b, idx) => {
    branchIdMap.set(b, `branch:${idx + 1}`);
  });

  const filters: FilterOption[] = [
    { id: "all", title: truncateDisplay(`All Fields (${fields.length})`, 78) },
    { id: "selected", title: "Selected Fields Only", group: "Selection" },
    ...branches.map((b) => ({
      id: branchIdMap.get(b)!,
      title: truncateDisplay(b === "$root" ? "$root (whole record)" : `${b}.*`, 78),
      group: "Branch",
    })),
  ];

  const items = fields.map((field) => {
    const typeList = Array.from(field.types);
    const typeLabel = truncateDisplay(typeList.join(" | "), 58);

    const sampleBlock = field.samples
      .map((s, idx) => `Record ${idx + 1}: ${s}`)
      .join("\n");

    const detailMarkdown = truncateDisplay(
      [
        `## ${escapeInlineMarkdown(truncateDisplay(field.displayPath, 240))}`,
        "",
        "### Extracted Values (Same Extractor as Export)",
        safeMarkdownCodeFence(sampleBlock || "(no sample values)", "text"),
      ].join("\n"),
      35_000,
    );

    const sampleLine = truncateDisplay(`${field.displayPath}: ${field.samples[0] ?? "null"}`, 18_000);
    const isTopLevel = field.segments.length <= 1;
    // Bound display fieldPath cleanly (adding short unique suffix only if truncated) while keeping
    // the exact untruncated key in `fieldSegments` so long JSON keys never break schema validation.
    const boundedFieldPath =
      field.displayPath.length <= 360
        ? field.displayPath
        : `${field.displayPath.slice(0, 340)}...[${field.canonicalId.slice(-8)}]`;

    return {
      id: field.canonicalId,
      section: isTopLevel
        ? "Top-Level Fields"
        : truncateDisplay(`Branch: ${field.branch}`, 110),
      title: truncateDisplay(field.displayPath, 180),
      subtitle: truncateDisplay(field.samples[0] ?? "null", 180),
      keywords: [
        truncateDisplay(field.branch, 100),
        ...field.segments
          .filter((s): s is { kind: "key"; name: string } => s.kind === "key")
          .map((s) => truncateDisplay(s.name, 100)),
        ...field.samples.slice(0, 3).map((s) => truncateDisplay(s, 100)),
      ].filter(Boolean),
      filterKeys: ["all", branchIdMap.get(field.branch)!],
      accessories: [
        {
          tag: {
            value: typeLabel,
            color: typeBadgeColor(typeLabel),
          },
        },
      ],
      detailMarkdown,
      metadata: [
        { label: "Field Path", value: truncateDisplay(field.displayPath, 480), kind: "label" as const },
        { label: "Branch", value: truncateDisplay(field.branch, 480), kind: "label" as const },
        { label: "Inferred Type", value: typeLabel, color: typeBadgeColor(typeLabel), kind: "tag" as const },
        { label: "Presence", value: `${field.presentCount} / ${field.totalRecords} record(s)`, kind: "label" as const },
        { label: "Nesting Depth", value: String(field.depth), kind: "label" as const },
      ],
      copyText: sampleLine,
      fieldPath: boundedFieldPath,
      fieldSegments: field.segments,
      actions: [
        {
          id: "toggle-select",
          type: "toggle_select",
          title: "Toggle Field Selection",
        },
        {
          id: "copy-field",
          type: "copy_text",
          title: "Copy Path & Sample Value",
          scope: "item",
          text: sampleLine,
        },
      ],
    };
  });

  return {
    schemaVersion: "1.0",
    viewKind: "json_field_inspector",
    title: "Webhook JSON Field Inspector",
    subtitle: truncateDisplay(
      goal?.trim() || `${records.length} record(s) · ${allFields.length} nested paths discovered`,
      190,
    ),
    truncatedNotice,
    searchPlaceholder: "Search nested paths, keys, or sample values...",
    selectable: true,
    // Start unselected so choosing N fields in the inspector exports literally those exact N fields
    defaultSelectedIds: [],
    filterTooltip: "Filter JSON Paths",
    filters,
    items,
    actions: [
      {
        id: "export-selected-csv",
        type: "export_csv",
        title: "Export Selected Fields (CSV)",
        scope: "selected",
        filename: "webhook-selected-fields.csv",
      },
      {
        id: "export-selected-json",
        type: "export_json",
        title: "Export Selected Fields (JSON)",
        scope: "selected",
        filename: "webhook-selected-fields.json",
      },
      {
        id: "copy-selected-json",
        type: "copy_text",
        title: "Copy Selected Projection (JSON)",
        scope: "selected",
      },
      {
        id: "inspect-raw",
        type: "inspect_raw",
        title: "Inspect Raw JSON Payload",
      },
      {
        id: "copy-raw",
        type: "copy_raw",
        title: "Copy Raw JSON Payload",
      },
    ],
    exportConfig: {
      kind: "field_projection",
      columns: [],
    },
  };
}
