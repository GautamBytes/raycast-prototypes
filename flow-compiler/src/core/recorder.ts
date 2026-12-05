import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  createDefaultRecordedPipeline,
  getDefaultFlowCompilerDir,
  type InputSlotKey,
  type RecordedPipeline,
} from "./compiler";

export const ObservedRecordingSchema = z.object({
  schemaVersion: z.literal("1.0"),
  recordingId: z.string().min(1),
  recordedAt: z.string().min(1),
  sourceKind: z.enum(["local_file", "clipboard", "imported_recording", "example_sample"]),
  sourceLabel: z.string().min(1),
  name: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  itemsField: z.string().min(1).default("items"),
  filterField: z.string().min(1).default("priority"),
  observedInputs: z.object({
    rawJsonInput: z.string().min(1),
    filterValue: z.string().min(1),
    reportTitle: z.string().min(1),
    outputFilename: z.string().min(1),
  }),
  observedSummary: z.object({
    totalItems: z.number().int().nonnegative(),
    matchedItems: z.number().int().nonnegative(),
  }),
});

export type ObservedRecording = z.infer<typeof ObservedRecordingSchema>;

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "recorded-flow";
}

/**
 * Records a real observed local 4-step pipeline run independently of Flight Recorder,
 * validates the observed JSON input structure, persists the recording artifact on disk,
 * and returns a parameterizable RecordedPipeline.
 */
export async function recordObservedLocalPipeline(params: {
  name: string;
  sourceKind: "local_file" | "clipboard";
  sourceLabel: string;
  rawJsonInput: string;
  itemsField?: string;
  filterField?: string;
  filterValue: string;
  reportTitle: string;
  outputFilename: string;
  outputDir?: string;
  varyingKeys?: InputSlotKey[];
}): Promise<{
  recording: ObservedRecording;
  recordingPath: string;
  pipeline: RecordedPipeline;
}> {
  const itemsField = params.itemsField?.trim() || "items";
  const filterField = params.filterField?.trim() || "priority";

  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawJsonInput);
  } catch (err) {
    throw new Error(
      `Cannot record pipeline: input JSON is invalid (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Cannot record pipeline: expected a top-level JSON object.");
  }
  const items = (parsed as Record<string, unknown>)[itemsField];
  if (!Array.isArray(items)) {
    throw new Error(`Cannot record pipeline: missing array field "${itemsField}".`);
  }
  for (let i = 0; i < items.length; i++) {
    if (!items[i] || typeof items[i] !== "object" || Array.isArray(items[i])) {
      throw new Error(`Cannot record pipeline: "${itemsField}[${i}]" must be a non-null object.`);
    }
  }

  const matched = (items as Array<Record<string, unknown>>).filter(
    (it) => String(it[filterField] ?? "").trim().toLowerCase() === params.filterValue.trim().toLowerCase(),
  );

  const slug = slugify(params.name);
  const recording: ObservedRecording = ObservedRecordingSchema.parse({
    schemaVersion: "1.0",
    recordingId: `rec_${Date.now()}`,
    recordedAt: new Date().toISOString(),
    sourceKind: params.sourceKind,
    sourceLabel: params.sourceLabel,
    name: params.name.trim(),
    slug,
    itemsField,
    filterField,
    observedInputs: {
      rawJsonInput: params.rawJsonInput,
      filterValue: params.filterValue.trim(),
      reportTitle: params.reportTitle.trim(),
      outputFilename: params.outputFilename.trim(),
    },
    observedSummary: {
      totalItems: items.length,
      matchedItems: matched.length,
    },
  });

  const baseDir = path.resolve(params.outputDir?.trim() || getDefaultFlowCompilerDir());
  const recordingsDir = path.join(baseDir, "recordings");
  await fs.mkdir(recordingsDir, { recursive: true });
  const recordingPath = path.join(recordingsDir, `${slug}.observed.json`);
  await fs.writeFile(recordingPath, JSON.stringify(recording, null, 2) + "\n", "utf8");

  const pipeline = recordedPipelineFromObserved(recording, params.varyingKeys);
  return { recording, recordingPath, pipeline };
}

/**
 * Imports a previously recorded observed pipeline JSON file from disk.
 */
export async function importObservedPipelineFromFile(
  recordingFilePath: string,
  varyingKeys?: InputSlotKey[],
): Promise<{ recording: ObservedRecording; pipeline: RecordedPipeline }> {
  const raw = await fs.readFile(path.resolve(recordingFilePath), "utf8");
  const parsed = JSON.parse(raw);
  const recording = ObservedRecordingSchema.parse({
    ...parsed,
    sourceKind: "imported_recording",
  });
  return {
    recording,
    pipeline: recordedPipelineFromObserved(recording, varyingKeys),
  };
}

export function recordedPipelineFromObserved(
  recording: ObservedRecording,
  varyingKeys?: InputSlotKey[],
): RecordedPipeline {
  const base = createDefaultRecordedPipeline({
    rawJsonInput: recording.observedInputs.rawJsonInput,
    filterValue: recording.observedInputs.filterValue,
    reportTitle: recording.observedInputs.reportTitle,
    outputFilename: recording.observedInputs.outputFilename,
    varyingKeys,
  });

  return {
    ...base,
    id: recording.recordingId,
    name: recording.name,
    slug: recording.slug,
    itemsField: recording.itemsField,
    filterField: recording.filterField,
    description: `Recorded from ${recording.sourceLabel} (${recording.observedSummary.matchedItems}/${recording.observedSummary.totalItems} matched in observed run).`,
  };
}
