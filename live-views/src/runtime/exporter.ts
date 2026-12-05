import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { FieldSegment } from "../schema/liveViewSchema";

export type PrimitiveCell = string | number | boolean | null | undefined;

export interface SelectedFieldSpec {
  /** Unique column header / JSON output key (disambiguates literal dot keys) */
  label: string;
  segments: FieldSegment[];
}

export function getDefaultExportDirectory(): string {
  return path.join(os.homedir(), "Downloads", "Raycast-Live-Views");
}

const RESERVED_ROOT_TOKENS = new Set(["$", "$root"]);

/**
 * Formats structured JSON segments unambiguously:
 * - Whole-record root (`[]`) uses explicit `"$root"` (requires explicit `fieldSegments: []` at validation)
 * - Reserved literal keys `"$"` and `"$root"` ALWAYS use bracket-quoted notation (`["$"]`, `["$root"]`)
 * - Other simple identifier keys use dot notation (`data.object.customer.email`)
 * - Keys containing dots, brackets, spaces, or quotes use bracket notation (`["a.b"]`, `data["user.name"]`)
 * - Array traversal uses `[]`
 */
export function formatFieldSegments(segments: FieldSegment[]): string {
  if (segments.length === 0) return "$root";
  let out = "";
  for (const seg of segments) {
    if (seg.kind === "array") {
      out += "[]";
    } else if (
      !RESERVED_ROOT_TOKENS.has(seg.name) &&
      /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(seg.name)
    ) {
      out += out.length === 0 ? seg.name : `.${seg.name}`;
    } else {
      out += `[${JSON.stringify(seg.name)}]`;
    }
  }
  return out;
}

/**
 * Canonical collision-free ID for a segment list so `["a.b"]`, `["a","b"]`, `["$"]`, and `$root`
 * can never collide, and arbitrarily long keys stay compact and collision-free.
 */
export function encodeFieldSegmentsId(segments: FieldSegment[]): string {
  if (segments.length === 0) return "field:$root";
  const raw =
    "field:" +
    segments
      .map((s) => (s.kind === "array" ? "a:" : `k:${encodeURIComponent(s.name)}`))
      .join("/");
  if (raw.length <= 120) {
    return raw;
  }
  const digest = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24);
  return `field:h:${digest}`;
}

export type ParsedFieldPathResult =
  | { ok: true; segments: FieldSegment[] }
  | { ok: false; code: "AMBIGUOUS_FIELD_PATH" | "UNRESOLVED_FIELD_PATH"; reason: string };

/**
 * Parses a canonical display field path (e.g., `variants[].name`, `["a.b"]`, `["$"]`, `["$root"]`)
 * into exact structured FieldSegments.
 * Rejects bare `"$"` and bare `"$root"` (without explicit `fieldSegments: []`) as ambiguous between
 * whole-record selection and literal property keys.
 */
export function parseDisplayFieldPath(fieldPath: string): ParsedFieldPathResult {
  const input = fieldPath.trim();
  if (!input) {
    return { ok: false, code: "UNRESOLVED_FIELD_PATH", reason: "fieldPath must not be empty." };
  }
  if (input === "$" || input === "$root") {
    return {
      ok: false,
      code: "AMBIGUOUS_FIELD_PATH",
      reason: `Ambiguous bare fieldPath "${input}": use [${JSON.stringify(input)}] (or fieldSegments: [{ kind: "key", name: ${JSON.stringify(input)} }]) for a literal "${input}" property, or pass explicit fieldSegments: [] with fieldPath "$root" for whole-record selection.`,
    };
  }

  const segments: FieldSegment[] = [];
  let i = 0;

  while (i < input.length) {
    if (input[i] === ".") {
      if (segments.length === 0 || i === input.length - 1) {
        return {
          ok: false,
          code: "UNRESOLVED_FIELD_PATH",
          reason: `Malformed dot syntax in fieldPath "${fieldPath}".`,
        };
      }
      i += 1;
      const start = i;
      while (i < input.length && input[i] !== "." && input[i] !== "[") {
        i += 1;
      }
      const key = input.slice(start, i);
      if (!key) {
        return {
          ok: false,
          code: "UNRESOLVED_FIELD_PATH",
          reason: `Empty key segment in fieldPath "${fieldPath}".`,
        };
      }
      segments.push({ kind: "key", name: key });
      continue;
    }

    if (input[i] === "[") {
      if (input[i + 1] === "]") {
        segments.push({ kind: "array" });
        i += 2;
        continue;
      }
      if (input[i + 1] === '"') {
        let j = i + 2;
        let escaped = false;
        while (j < input.length) {
          const ch = input[j];
          if (escaped) {
            escaped = false;
          } else if (ch === "\\") {
            escaped = true;
          } else if (ch === '"') {
            break;
          }
          j += 1;
        }
        if (j >= input.length || input[j] !== '"' || input[j + 1] !== "]") {
          return {
            ok: false,
            code: "UNRESOLVED_FIELD_PATH",
            reason: `Unclosed bracket key in fieldPath "${fieldPath}".`,
          };
        }
        try {
          const decoded = JSON.parse(input.slice(i + 1, j + 1)) as string;
          segments.push({ kind: "key", name: decoded });
        } catch {
          return {
            ok: false,
            code: "UNRESOLVED_FIELD_PATH",
            reason: `Invalid JSON-quoted key in fieldPath "${fieldPath}".`,
          };
        }
        i = j + 2;
        continue;
      }
      return {
        ok: false,
        code: "UNRESOLVED_FIELD_PATH",
        reason: `Unsupported bracket expression in fieldPath "${fieldPath}".`,
      };
    }

    if (segments.length === 0) {
      const start = i;
      while (i < input.length && input[i] !== "." && input[i] !== "[") {
        i += 1;
      }
      const key = input.slice(start, i);
      if (!key) {
        return {
          ok: false,
          code: "UNRESOLVED_FIELD_PATH",
          reason: `Empty leading segment in fieldPath "${fieldPath}".`,
        };
      }
      if (RESERVED_ROOT_TOKENS.has(key)) {
        return {
          ok: false,
          code: "AMBIGUOUS_FIELD_PATH",
          reason: `Ambiguous leading "${key}" in fieldPath "${fieldPath}": use [${JSON.stringify(key)}] for a literal "${key}" property or omit the root prefix for nested fields.`,
        };
      }
      segments.push({ kind: "key", name: key });
      continue;
    }

    return {
      ok: false,
      code: "UNRESOLVED_FIELD_PATH",
      reason: `Unexpected syntax in fieldPath "${fieldPath}".`,
    };
  }

  return segments.length > 0
    ? { ok: true, segments }
    : { ok: false, code: "UNRESOLVED_FIELD_PATH", reason: `Could not parse fieldPath "${fieldPath}".` };
}

/**
 * Verifies that `segments` actually resolve to an existing field in at least one record of `parsedPayload`
 * (including explicit `null`, empty `[]`, and empty `{}`).
 */
export function segmentsExistInPayload(parsedPayload: unknown, segments: FieldSegment[]): boolean {
  const records = Array.isArray(parsedPayload)
    ? parsedPayload.length > 0
      ? parsedPayload
      : [[]]
    : [parsedPayload];

  function existsInRecord(node: unknown, idx: number): boolean {
    if (idx >= segments.length) {
      return true;
    }
    if (node === null || node === undefined) {
      return false;
    }
    const seg = segments[idx];
    if (seg.kind === "key") {
      if (typeof node !== "object" || Array.isArray(node)) return false;
      const obj = node as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(obj, seg.name)) return false;
      return existsInRecord(obj[seg.name], idx + 1);
    }
    // seg.kind === "array"
    if (!Array.isArray(node)) return false;
    if (node.length === 0) {
      // Empty array resolves when `[]` is the terminal segment
      return idx === segments.length - 1;
    }
    return node.some((el) => existsInRecord(el, idx + 1));
  }

  return records.some((rec) => existsInRecord(rec, 0));
}

/**
 * Strictly confines an export filename inside `allowedBaseDir`.
 */
export function resolveSafeExportPath(allowedBaseDir: string, filename: string): string {
  if (!filename || typeof filename !== "string") {
    throw new Error("Export filename must be a non-empty string.");
  }
  if (
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    /^[a-zA-Z]:/.test(filename) ||
    !/^[a-zA-Z0-9._-]+$/.test(filename)
  ) {
    throw new Error(`Unsafe export filename rejected: "${filename}"`);
  }

  const resolvedBase = path.resolve(allowedBaseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  const relative = path.relative(resolvedBase, resolvedTarget);

  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Resolved export path escapes allowed directory: "${filename}"`);
  }

  return resolvedTarget;
}

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV injection) for untrusted string values
 * starting with `=`, `+`, `-`, `@`, tab, or CR, while preserving real finite JS numbers.
 */
export function neutralizeCsvFormula(value: PrimitiveCell): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  const str = String(value);
  if (/^[\t\r ]*[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function escapeCsvCell(value: PrimitiveCell): string {
  const safe = neutralizeCsvFormula(value);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function serializeCsv(columns: string[], rows: Array<Record<string, PrimitiveCell>>): string {
  const header = columns.map((col) => escapeCsvCell(col)).join(",");
  const body = rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(","));
  return [header, ...body].join("\n") + "\n";
}

/**
 * Evaluates structured FieldSegments against a single JSON record while preserving:
 * - Literal dot keys distinct from nested keys
 * - Explicit `null` values
 * - Empty arrays `[]` and single-element arrays `[x]` (whenever an array segment is traversed)
 * - Empty objects `{}`
 */
export function extractValueBySegments(source: unknown, segments: FieldSegment[]): unknown {
  if (segments.length === 0) {
    return source;
  }

  const hasArraySegment = segments.some((s) => s.kind === "array");

  function walk(node: unknown, idx: number): { found: boolean; values: unknown[] } {
    if (idx >= segments.length) {
      return { found: true, values: [node] };
    }
    if (node === null || node === undefined) {
      return { found: false, values: [] };
    }

    const seg = segments[idx];
    if (seg.kind === "key") {
      if (typeof node !== "object" || Array.isArray(node)) {
        return { found: false, values: [] };
      }
      const obj = node as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(obj, seg.name)) {
        return { found: false, values: [] };
      }
      return walk(obj[seg.name], idx + 1);
    }

    // seg.kind === "array"
    if (!Array.isArray(node)) {
      return { found: false, values: [] };
    }
    if (node.length === 0) {
      return { found: true, values: [] };
    }
    const collected: unknown[] = [];
    for (const el of node) {
      const sub = walk(el, idx + 1);
      if (sub.found) {
        collected.push(...sub.values);
      }
    }
    return { found: true, values: collected };
  }

  const res = walk(source, 0);
  if (hasArraySegment) {
    // Always preserve array shape (including [] and single-element [x])
    return res.found ? res.values : null;
  }
  if (!res.found || res.values.length === 0) {
    return null;
  }
  return res.values[0];
}

function toCsvCell(val: unknown): PrimitiveCell {
  if (val === null || val === undefined) {
    return "";
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return "[]";
    return val
      .map((v) => {
        if (v === null) return "null";
        if (v === undefined) return "";
        if (typeof v === "object") return JSON.stringify(v);
        return String(v);
      })
      .join(" | ");
  }
  if (typeof val === "object") {
    return JSON.stringify(val);
  }
  return val as PrimitiveCell;
}

/**
 * Projects selected fields out of a JSON payload (single object or array of objects)
 * using exact structured segments so literal dot keys, nulls, empty/single-element arrays,
 * and empty objects are preserved accurately in JSON export and safely formatted in CSV.
 */
export function projectJsonFieldsBySpec(
  parsedPayload: unknown,
  selectedFields: SelectedFieldSpec[],
): {
  columns: string[];
  csvRows: Array<Record<string, PrimitiveCell>>;
  jsonRecords: Array<Record<string, unknown>>;
} {
  const records = Array.isArray(parsedPayload)
    ? parsedPayload.length > 0
      ? parsedPayload
      : [[]]
    : [parsedPayload];

  const columns = selectedFields.map((f) => f.label);
  const jsonRecords: Array<Record<string, unknown>> = [];
  const csvRows: Array<Record<string, PrimitiveCell>> = [];

  for (const record of records) {
    const projectedJson: Record<string, unknown> = {};
    const projectedCsv: Record<string, PrimitiveCell> = {};

    for (const field of selectedFields) {
      const val = extractValueBySegments(record, field.segments);
      projectedJson[field.label] = val;
      projectedCsv[field.label] = toCsvCell(val);
    }

    jsonRecords.push(projectedJson);
    csvRows.push(projectedCsv);
  }

  return { columns, csvRows, jsonRecords };
}

/**
 * Formats the selected-field projection string used by Copy Selected Projection (JSON)
 * so copy and export always run through the identical segment-based projector.
 */
export function formatSelectedProjectionCopy(
  parsedPayload: unknown,
  selectedFields: SelectedFieldSpec[],
): string {
  const projected = projectJsonFieldsBySpec(parsedPayload, selectedFields);
  return JSON.stringify(projected.jsonRecords, null, 2);
}

export interface SafeExportResult {
  filePath: string;
  bytes: number;
  rowCount: number;
  renamedFromCollision: boolean;
}

function numberedVariant(filename: string, counter: number): string {
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  return `${stem}-${counter}${ext}`;
}

/**
 * Atomically writes an export inside `allowedBaseDir`.
 * - By default (`allowOverwrite: false`), never silently overwrites an existing file;
 *   allocates a distinct numbered filename (`file-2.csv`, `file-3.csv`, ...).
 * - Uses cryptographically unique temporary files and cleans them up on any error.
 */
export async function writeSafeFileExport(params: {
  allowedBaseDir?: string;
  filename: string;
  content: string;
  rowCount: number;
  allowOverwrite?: boolean;
}): Promise<SafeExportResult> {
  const baseDir = path.resolve(params.allowedBaseDir?.trim() || getDefaultExportDirectory());
  await fs.mkdir(baseDir, { recursive: true });

  const allowOverwrite = params.allowOverwrite === true;
  let candidateName = params.filename;
  let targetPath = resolveSafeExportPath(baseDir, candidateName);
  let renamedFromCollision = false;

  if (!allowOverwrite) {
    // Atomically reserve a distinct target filename using O_CREAT | O_EXCL (`wx`)
    let reserved = false;
    for (let attempt = 1; attempt <= 500; attempt++) {
      candidateName = attempt === 1 ? params.filename : numberedVariant(params.filename, attempt);
      targetPath = resolveSafeExportPath(baseDir, candidateName);
      try {
        const reserveHandle = await fs.open(targetPath, "wx");
        await reserveHandle.close();
        reserved = true;
        renamedFromCollision = attempt > 1;
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          continue;
        }
        throw err;
      }
    }
    if (!reserved) {
      throw new Error(`Could not allocate a unique export filename for "${params.filename}".`);
    }
  }

  const tmpPath = path.join(
    baseDir,
    `.${candidateName}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    const handle = await fs.open(tmpPath, "w");
    try {
      await handle.writeFile(params.content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    if (!allowOverwrite) {
      // Remove the empty reservation placeholder if write failed
      await fs.unlink(targetPath).catch(() => undefined);
    }
    throw err;
  }

  const bytes = Buffer.byteLength(params.content, "utf8");
  return {
    filePath: targetPath,
    bytes,
    rowCount: params.rowCount,
    renamedFromCollision,
  };
}
