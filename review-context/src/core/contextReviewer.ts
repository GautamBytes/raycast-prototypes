import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { applyOpaqueMasksToPng, type PixelRect } from "./pngCodec";

export const ContextSourceKindSchema = z.enum([
  "screenshot",
  "pasted_logs",
  "selected_text",
  "focused_field",
]);
export type ContextSourceKind = z.infer<typeof ContextSourceKindSchema>;

export const PixelRectSchema = z.object({
  x: z.number().int().nonnegative(),
  y: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export interface ContextSourceItem {
  id: string;
  kind: ContextSourceKind;
  title: string;
  description: string;
  included: boolean;
  /** Present for text sources (pasted_logs, selected_text, focused_field). */
  text?: string;
  /** Present for screenshot source (PNG bytes + filename). */
  imagePng?: Buffer;
  imageFilename?: string;
  /** True when the screenshot comes from explicit custom input without selectable image regions. */
  isCustomUnmarkedImage?: boolean;
}

export interface RedactionTarget {
  id: string;
  label: string;
  value: string;
  replacement: string;
  enabled: boolean;
  /** Text source IDs where `value` currently appears. */
  foundInTextSourceIds: string[];
  /** Bounding boxes in the screenshot PNG where `value` appears. */
  imageRegions: PixelRect[];
}

export interface BuiltContextPayload {
  schemaVersion: "1.0";
  builtAt: string;
  includedSourceIds: string[];
  droppedSourceIds: string[];
  redactionsApplied: Array<{
    id: string;
    label: string;
    replacement: string;
    textReplacementsCount: number;
    imageRegionsMasked: number;
  }>;
  textSources: Array<{
    id: string;
    kind: Exclude<ContextSourceKind, "screenshot">;
    title: string;
    content: string;
  }>;
  screenshot: {
    filename: string;
    mimeType: "image/png";
    sha256: string;
    byteLength: number;
    maskedRegionsCount: number;
    base64Png: string;
  } | null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const AUTO_SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "Synthetic Demo API Key", regex: /\brk_demo_[A-Za-z0-9]{16,}\b/g },
  { label: "Bearer Token", regex: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}\b/g },
  { label: "Prefixed API Key", regex: /\b(?:sk_live|sk_test|ghp)_[A-Za-z0-9]{16,}\b/g },
];

/**
 * Detects sensitive strings across explicitly supplied text sources and merges any
 * known screenshot regions for matching values so one toggle redacts both text and image.
 */
export function detectRedactionTargets(params: {
  sources: ContextSourceItem[];
  knownImageRegionsByValue?: Record<string, PixelRect[]>;
  customValues?: string[];
}): RedactionTarget[] {
  const byValue = new Map<
    string,
    { label: string; foundInTextSourceIds: Set<string>; imageRegions: PixelRect[] }
  >();

  const register = (value: string, label: string, sourceId?: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    let entry = byValue.get(trimmed);
    if (!entry) {
      entry = {
        label,
        foundInTextSourceIds: new Set<string>(),
        imageRegions: [...(params.knownImageRegionsByValue?.[trimmed] ?? [])],
      };
      byValue.set(trimmed, entry);
    }
    if (sourceId) entry.foundInTextSourceIds.add(sourceId);
  };

  for (const src of params.sources) {
    if (src.kind === "screenshot" || !src.text) continue;
    for (const pat of AUTO_SECRET_PATTERNS) {
      const matches = src.text.match(pat.regex) ?? [];
      for (const m of matches) {
        register(m, pat.label, src.id);
      }
    }
  }

  for (const custom of params.customValues ?? []) {
    const trimmed = custom.trim();
    if (!trimmed) continue;
    for (const src of params.sources) {
      if (src.kind !== "screenshot" && src.text?.includes(trimmed)) {
        register(trimmed, "Custom Redaction Value", src.id);
      }
    }
    if (!byValue.has(trimmed)) {
      register(trimmed, "Custom Redaction Value");
    }
  }

  // Also register any value that appears in image regions even if not found in text yet.
  for (const [val, rects] of Object.entries(params.knownImageRegionsByValue ?? {})) {
    if (rects.length > 0 && !byValue.has(val)) {
      register(val, "Screenshot Secret");
    }
  }

  const targets: RedactionTarget[] = [];
  let idx = 1;
  for (const [value, info] of byValue.entries()) {
    targets.push({
      id: `redact_${idx}`,
      label: info.label,
      value,
      replacement: `[REDACTED_SECRET_${idx}]`,
      enabled: false,
      foundInTextSourceIds: [...info.foundInTextSourceIds],
      imageRegions: info.imageRegions,
    });
    idx += 1;
  }
  return targets;
}

/**
 * Applies all enabled redactions once across every included text source AND the included
 * screenshot PNG, returning the exact local payload that will be delivered to a receiver.
 */
export function buildReviewedContextPayload(params: {
  sources: ContextSourceItem[];
  redactions: RedactionTarget[];
}): BuiltContextPayload {
  const activeRedactions = params.redactions.filter((r) => r.enabled && r.value.length > 0);
  const includedSourceIds: string[] = [];
  const droppedSourceIds: string[] = [];
  const textSources: BuiltContextPayload["textSources"] = [];

  const textReplacementCounts = new Map<string, number>();
  const imageRegionCounts = new Map<string, number>();

  for (const r of activeRedactions) {
    textReplacementCounts.set(r.id, 0);
    imageRegionCounts.set(r.id, 0);
  }

  let screenshotPayload: BuiltContextPayload["screenshot"] = null;

  for (const src of params.sources) {
    if (!src.included) {
      droppedSourceIds.push(src.id);
      continue;
    }
    includedSourceIds.push(src.id);

    if (src.kind === "screenshot") {
      if (!src.imagePng) continue;
      const rectsToMask: PixelRect[] = [];
      for (const r of activeRedactions) {
        if (r.imageRegions.length > 0) {
          rectsToMask.push(...r.imageRegions);
          imageRegionCounts.set(r.id, (imageRegionCounts.get(r.id) ?? 0) + r.imageRegions.length);
        }
      }
      const finalPng =
        rectsToMask.length > 0 ? applyOpaqueMasksToPng(src.imagePng, rectsToMask) : src.imagePng;
      const sha256 = crypto.createHash("sha256").update(finalPng).digest("hex");
      screenshotPayload = {
        filename: src.imageFilename ?? "screenshot.png",
        mimeType: "image/png",
        sha256,
        byteLength: finalPng.length,
        maskedRegionsCount: rectsToMask.length,
        base64Png: finalPng.toString("base64"),
      };
    } else {
      let content = src.text ?? "";
      for (const r of activeRedactions) {
        const re = new RegExp(escapeRegExp(r.value), "g");
        const matches = content.match(re);
        if (matches && matches.length > 0) {
          textReplacementCounts.set(r.id, (textReplacementCounts.get(r.id) ?? 0) + matches.length);
          content = content.replace(re, r.replacement);
        }
      }
      textSources.push({
        id: src.id,
        kind: src.kind,
        title: src.title,
        content,
      });
    }
  }

  return {
    schemaVersion: "1.0",
    builtAt: new Date().toISOString(),
    includedSourceIds,
    droppedSourceIds,
    redactionsApplied: activeRedactions.map((r) => ({
      id: r.id,
      label: r.label,
      replacement: r.replacement,
      textReplacementsCount: textReplacementCounts.get(r.id) ?? 0,
      imageRegionsMasked: imageRegionCounts.get(r.id) ?? 0,
    })),
    textSources,
    screenshot: screenshotPayload,
  };
}

/**
 * Loads explicitly supplied custom user inputs (PNG path + pasted logs + selected text +
 * optional custom secret value). Custom images in this prototype do not support automatic
 * region marking, so `isCustomUnmarkedImage` is set to true and verification requires
 * dropping the screenshot before sending.
 */
export async function createCustomScreenAwarenessSession(params: {
  screenshotPath?: string;
  pastedLogs?: string;
  selectedText?: string;
  customSecret?: string;
}): Promise<{
  sources: ContextSourceItem[];
  screenshotPng: Buffer | undefined;
  redactions: RedactionTarget[];
}> {
  const sources: ContextSourceItem[] = [];
  let screenshotPng: Buffer | undefined;

  if (params.screenshotPath?.trim()) {
    const resolved = path.resolve(params.screenshotPath.trim());
    screenshotPng = await fs.readFile(resolved);
    sources.push({
      id: "src_screenshot",
      kind: "screenshot",
      title: `Screenshot (${path.basename(resolved)})`,
      description: `Custom user-supplied PNG (${resolved}). No selectable mask regions in this prototype — drop this image before sending to pass verification.`,
      included: true,
      imagePng: screenshotPng,
      imageFilename: path.basename(resolved),
      isCustomUnmarkedImage: true,
    });
  }
  if (params.pastedLogs?.trim()) {
    sources.push({
      id: "src_pasted_logs",
      kind: "pasted_logs",
      title: "Pasted Logs / Page Text",
      description: "User-supplied text context",
      included: true,
      text: params.pastedLogs,
    });
  }
  if (params.selectedText?.trim()) {
    sources.push({
      id: "src_selected_text",
      kind: "selected_text",
      title: "Selected Text",
      description: "User-supplied selected text",
      included: true,
      text: params.selectedText,
    });
  }
  if (sources.length === 0) {
    throw new Error("Provide at least one screenshot PNG path or text source.");
  }

  const redactions = detectRedactionTargets({
    sources,
    customValues: params.customSecret?.trim() ? [params.customSecret.trim()] : [],
  });

  return { sources, screenshotPng, redactions };
}
