import {
  escapeInlineMarkdown,
  safeMarkdownCodeFence,
  truncateDisplay,
} from "../runtime/filtering";
import type { BadgeColor, FilterOption } from "../schema/liveViewSchema";

const MAX_DISPLAY_INCIDENTS = 200;

interface ParsedLogEvent {
  timestamp: string;
  parsedTimeMs: number | null;
  level: "CRITICAL" | "ERROR" | "WARN" | "INFO";
  service: string;
  status: number | null;
  requestId: string;
  latencyMs: number | null;
  message: string;
  stackLines: string[];
  rawLines: string[];
}

interface IncidentGroup {
  key: string;
  level: "CRITICAL" | "ERROR" | "WARN" | "INFO";
  service: string;
  status: number | null;
  message: string;
  count: number;
  firstSeen: string;
  firstSeenMs: number | null;
  lastSeen: string;
  lastSeenMs: number | null;
  latestExcerpt: string;
  requestIds: string[];
  latencies: number[];
  stackLines: string[];
}

const SEVERITY_ORDER: Record<ParsedLogEvent["level"], number> = {
  CRITICAL: 0,
  ERROR: 1,
  WARN: 2,
  INFO: 3,
};

function parseTimestampMs(ts: string): number | null {
  if (!ts || ts === "unknown") return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeLevel(raw: string): ParsedLogEvent["level"] {
  const upper = raw.toUpperCase();
  if (upper === "FATAL" || upper === "CRITICAL" || upper === "CRIT") return "CRITICAL";
  if (upper === "ERROR" || upper === "ERR") return "ERROR";
  if (upper === "WARN" || upper === "WARNING") return "WARN";
  return "INFO";
}

function severityColor(level: ParsedLogEvent["level"]): BadgeColor {
  switch (level) {
    case "CRITICAL":
      return "magenta";
    case "ERROR":
      return "red";
    case "WARN":
      return "orange";
    default:
      return "blue";
  }
}

function statusGroup(status: number | null): string | null {
  if (status === null) return null;
  if (status >= 500) return "status:5xx";
  if (status >= 400) return "status:4xx";
  return null;
}

function tryParseJsonLogLine(line: string): ParsedLogEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return null;
  }
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const msg =
      (typeof obj.message === "string" && obj.message) ||
      (typeof obj.msg === "string" && obj.msg) ||
      (typeof obj.error === "string" && obj.error);
    if (!msg) return null;

    const rawLevel =
      (typeof obj.level === "string" && obj.level) ||
      (typeof obj.severity === "string" && obj.severity) ||
      "ERROR";
    const service =
      (typeof obj.service === "string" && obj.service) ||
      (typeof obj.app === "string" && obj.app) ||
      (typeof obj.component === "string" && obj.component) ||
      "unknown-service";
    const status =
      typeof obj.status === "number"
        ? obj.status
        : typeof obj.statusCode === "number"
          ? obj.statusCode
          : null;
    const timestamp =
      (typeof obj.timestamp === "string" && obj.timestamp) ||
      (typeof obj.time === "string" && obj.time) ||
      (typeof obj.ts === "string" && obj.ts) ||
      "unknown";
    const requestId =
      (typeof obj.request_id === "string" && obj.request_id) ||
      (typeof obj.req === "string" && obj.req) ||
      (typeof obj.trace_id === "string" && obj.trace_id) ||
      "-";
    const latencyMs =
      typeof obj.latency_ms === "number"
        ? obj.latency_ms
        : typeof obj.duration_ms === "number"
          ? obj.duration_ms
          : null;
    const stackLines =
      typeof obj.stack === "string"
        ? obj.stack
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];

    return {
      timestamp,
      parsedTimeMs: parseTimestampMs(timestamp),
      level: normalizeLevel(rawLevel),
      service,
      status,
      requestId,
      latencyMs,
      message: msg,
      stackLines,
      rawLines: [line],
    };
  } catch {
    return null;
  }
}

const STRUCTURED_LOG_RE =
  /^(?<ts>\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(?<level>FATAL|CRITICAL|CRIT|ERROR|ERR|WARN|WARNING|INFO)\s+(?:\[(?<svc>[^\]]+)\]\s+)?(?<rest>.+)$/i;

function parsePlainLogLine(line: string): ParsedLogEvent | null {
  const match = STRUCTURED_LOG_RE.exec(line.trim());
  if (!match || !match.groups) {
    return null;
  }

  let rest = match.groups.rest;
  const statusMatch = /\bstatus=(\d{3})\b/i.exec(rest);
  const status = statusMatch ? Number(statusMatch[1]) : null;
  if (statusMatch) rest = rest.replace(statusMatch[0], "").trim();

  const reqMatch = /\b(?:req|request_id|trace_id)=([^\s]+)\b/i.exec(rest);
  const requestId = reqMatch ? reqMatch[1] : "-";
  if (reqMatch) rest = rest.replace(reqMatch[0], "").trim();

  const latencyMatch = /\b(?:latency_ms|duration_ms)=(\d+(?:\.\d+)?)\b/i.exec(rest);
  const latencyMs = latencyMatch ? Number(latencyMatch[1]) : null;
  if (latencyMatch) rest = rest.replace(latencyMatch[0], "").trim();

  const service =
    match.groups.svc?.trim() ||
    (/\bservice=([^\s]+)\b/i.exec(rest)?.[1] ?? "application");

  const ts = match.groups.ts;
  return {
    timestamp: ts,
    parsedTimeMs: parseTimestampMs(ts),
    level: normalizeLevel(match.groups.level),
    service,
    status,
    requestId,
    latencyMs,
    message: rest.replace(/\s+/g, " ").trim(),
    stackLines: [],
    rawLines: [line],
  };
}

export function looksLikeErrorLogs(rawInput: string): boolean {
  const lines = rawInput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;

  let matched = 0;
  for (const line of lines.slice(0, 20)) {
    if (tryParseJsonLogLine(line) || parsePlainLogLine(line)) {
      matched += 1;
    } else if (/\b(ERROR|FATAL|CRITICAL|WARN|status=[45]\d\d|Exception|Traceback)\b/i.test(line)) {
      matched += 1;
    }
  }
  return matched >= 1;
}

export function parseErrorLogEvents(rawInput: string): ParsedLogEvent[] {
  const lines = rawInput.split(/\r?\n/);
  const events: ParsedLogEvent[] = [];

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;

    if (/^\s+(at\s+|Caused by:|File\s+"|\.\.\.)/.test(rawLine) && events.length > 0) {
      const last = events[events.length - 1];
      last.stackLines.push(rawLine.trim());
      last.rawLines.push(rawLine);
      continue;
    }

    const jsonEvent = tryParseJsonLogLine(rawLine);
    if (jsonEvent) {
      events.push(jsonEvent);
      continue;
    }

    const plainEvent = parsePlainLogLine(rawLine);
    if (plainEvent) {
      events.push(plainEvent);
      continue;
    }

    const levelMatch = /\b(FATAL|CRITICAL|ERROR|WARN|WARNING|INFO)\b/i.exec(rawLine);
    const statusMatch = /\b([45]\d\d)\b/.exec(rawLine);
    events.push({
      timestamp: "unknown",
      parsedTimeMs: null,
      level: levelMatch ? normalizeLevel(levelMatch[1]) : "ERROR",
      service: "unstructured",
      status: statusMatch ? Number(statusMatch[1]) : null,
      requestId: "-",
      latencyMs: null,
      message: rawLine.trim(),
      stackLines: [],
      rawLines: [rawLine],
    });
  }

  return events;
}

export function compileErrorLogSpec(rawInput: string, goal?: string): Record<string, unknown> {
  const events = parseErrorLogEvents(rawInput);
  const grouped = new Map<string, IncidentGroup>();

  for (const ev of events) {
    const key = `${ev.level}|${ev.service}|${ev.status ?? "none"}|${ev.message}`;
    const excerpt = ev.rawLines.join("\n");
    const existing = grouped.get(key);

    if (existing) {
      existing.count += 1;

      // Chronologically compare timestamps so newest-first logs keep accurate firstSeen / lastSeen / latestExcerpt
      if (ev.parsedTimeMs !== null) {
        if (existing.firstSeenMs === null || ev.parsedTimeMs < existing.firstSeenMs) {
          existing.firstSeenMs = ev.parsedTimeMs;
          existing.firstSeen = ev.timestamp;
        }
        if (existing.lastSeenMs === null || ev.parsedTimeMs >= existing.lastSeenMs) {
          existing.lastSeenMs = ev.parsedTimeMs;
          existing.lastSeen = ev.timestamp;
          existing.latestExcerpt = excerpt;
        }
      } else if (existing.lastSeenMs === null) {
        existing.lastSeen = ev.timestamp;
        existing.latestExcerpt = excerpt;
      }

      if (ev.requestId !== "-" && !existing.requestIds.includes(ev.requestId)) {
        existing.requestIds.push(ev.requestId);
      }
      if (ev.latencyMs !== null) {
        existing.latencies.push(ev.latencyMs);
      }
      if (existing.stackLines.length === 0 && ev.stackLines.length > 0) {
        existing.stackLines = [...ev.stackLines];
      }
    } else {
      grouped.set(key, {
        key,
        level: ev.level,
        service: ev.service,
        status: ev.status,
        message: ev.message,
        count: 1,
        firstSeen: ev.timestamp,
        firstSeenMs: ev.parsedTimeMs,
        lastSeen: ev.timestamp,
        lastSeenMs: ev.parsedTimeMs,
        latestExcerpt: excerpt,
        requestIds: ev.requestId !== "-" ? [ev.requestId] : [],
        latencies: ev.latencyMs !== null ? [ev.latencyMs] : [],
        stackLines: [...ev.stackLines],
      });
    }
  }

  const allIncidents = Array.from(grouped.values()).sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.level] - SEVERITY_ORDER[b.level];
    if (sevDiff !== 0) return sevDiff;
    return b.count - a.count;
  });

  const incidents = allIncidents.slice(0, MAX_DISPLAY_INCIDENTS);
  const truncatedNotice =
    allIncidents.length > MAX_DISPLAY_INCIDENTS
      ? `Showing first ${MAX_DISPLAY_INCIDENTS} of ${allIncidents.length} grouped incidents; full raw input preserved.`
      : undefined;

  const serviceIdMap = new Map<string, string>();
  const services = Array.from(new Set(incidents.map((inc) => inc.service))).sort();
  services.forEach((svc, idx) => {
    serviceIdMap.set(svc, `svc:${idx + 1}`);
  });

  const filters: FilterOption[] = [
    { id: "all", title: truncateDisplay(`All Incidents (${incidents.length})`, 78) },
    { id: "sev:critical_error", title: "Critical & Error Only", group: "Severity" },
    { id: "sev:warn", title: "Warnings Only", group: "Severity" },
    { id: "status:5xx", title: "HTTP 5xx Failures", group: "HTTP Status" },
    { id: "status:4xx", title: "HTTP 4xx Client/Auth", group: "HTTP Status" },
    ...services.map((svc) => ({
      id: serviceIdMap.get(svc)!,
      title: truncateDisplay(svc, 78),
      group: "Service",
    })),
  ];

  const items = incidents.map((inc, idx) => {
    const avgLatency =
      inc.latencies.length > 0
        ? Math.round(inc.latencies.reduce((acc, v) => acc + v, 0) / inc.latencies.length)
        : null;

    const filterKeys = ["all", serviceIdMap.get(inc.service)!];
    if (inc.level === "CRITICAL" || inc.level === "ERROR") {
      filterKeys.push("sev:critical_error");
    } else if (inc.level === "WARN") {
      filterKeys.push("sev:warn");
    }
    const sg = statusGroup(inc.status);
    if (sg) filterKeys.push(sg);

    const safeHeading = escapeInlineMarkdown(truncateDisplay(inc.message, 240));
    const stackBlock =
      inc.stackLines.length > 0
        ? `\n### Stack Trace\n${safeMarkdownCodeFence(truncateDisplay(inc.stackLines.join("\n"), 4000), "text")}\n`
        : "";

    const detailMarkdown = truncateDisplay(
      [
        `## ${safeHeading}`,
        stackBlock,
        `### Raw Log Excerpt${inc.count > 1 ? ` (chronologically latest of ${inc.count})` : ""}`,
        safeMarkdownCodeFence(truncateDisplay(inc.latestExcerpt, 8000), "log"),
      ].join("\n"),
      35_000,
    );

    const summaryText = truncateDisplay(
      `[${inc.level}] ${inc.service}${inc.status ? ` (${inc.status})` : ""} x${inc.count}: ${inc.message}${inc.requestIds.length ? ` | req=${inc.requestIds.join(",")}` : ""}`,
      18_000,
    );

    return {
      id: `inc_${idx + 1}`,
      section: inc.level === "CRITICAL" || inc.level === "ERROR" ? "Critical & Errors" : "Warnings & Info",
      title: truncateDisplay(inc.message, 180),
      subtitle: truncateDisplay(inc.service, 180),
      keywords: [
        truncateDisplay(inc.service, 100),
        inc.level,
        inc.status ? String(inc.status) : "",
        ...inc.requestIds.slice(0, 10).map((r) => truncateDisplay(r, 100)),
      ].filter(Boolean),
      filterKeys,
      accessories: [
        ...(inc.count > 1 ? [{ text: `×${inc.count}`, tooltip: "Occurrences" }] : []),
        {
          tag: {
            value: truncateDisplay(inc.status ? `${inc.level} ${inc.status}` : inc.level, 58),
            color: severityColor(inc.level),
          },
        },
      ],
      detailMarkdown,
      metadata: [
        { label: "Severity", value: inc.level, color: severityColor(inc.level), kind: "tag" as const },
        { label: "Service", value: truncateDisplay(inc.service, 480), kind: "label" as const },
        ...(inc.status ? [{ label: "HTTP Status", value: String(inc.status), kind: "label" as const }] : []),
        { label: "Occurrences", value: String(inc.count), kind: "label" as const },
        ...(avgLatency !== null ? [{ label: "Avg Latency", value: `${avgLatency} ms`, kind: "label" as const }] : []),
        { label: "First Seen", value: truncateDisplay(inc.firstSeen, 480), kind: "label" as const },
        { label: "Last Seen", value: truncateDisplay(inc.lastSeen, 480), kind: "label" as const },
        ...(inc.requestIds.length > 0
          ? [{ label: "Request IDs", value: truncateDisplay(inc.requestIds.join(", "), 480), kind: "label" as const }]
          : []),
      ],
      copyText: summaryText,
      exportRecord: {
        severity: inc.level,
        status: inc.status,
        service: inc.service,
        occurrences: inc.count,
        avg_latency_ms: avgLatency,
        first_seen: inc.firstSeen,
        last_seen: inc.lastSeen,
        request_ids: inc.requestIds.join(" "),
        message: inc.message,
      },
      actions: [
        {
          id: "copy-incident",
          type: "copy_text",
          title: "Copy Incident Summary",
          scope: "item",
          text: summaryText,
        },
      ],
    };
  });

  return {
    schemaVersion: "1.0",
    viewKind: "log_triage",
    title: "Incident Triage View",
    subtitle: truncateDisplay(
      goal?.trim() || `${events.length} log events grouped into ${allIncidents.length} incidents`,
      190,
    ),
    truncatedNotice,
    searchPlaceholder: "Filter incidents by message, service, status, or request ID...",
    selectable: false,
    defaultSelectedIds: [],
    filterTooltip: "Filter Incidents",
    filters,
    items,
    actions: [
      {
        id: "export-filtered-csv",
        type: "export_csv",
        title: "Export Filtered Incidents (CSV)",
        scope: "filtered",
        filename: "incident-triage.csv",
      },
      {
        id: "copy-filtered-summary",
        type: "copy_text",
        title: "Copy Filtered Incidents Summary",
        scope: "filtered",
      },
      {
        id: "inspect-raw",
        type: "inspect_raw",
        title: "Inspect Raw Log Input",
      },
      {
        id: "copy-raw",
        type: "copy_raw",
        title: "Copy Raw Log Input",
      },
    ],
    exportConfig: {
      kind: "records",
      columns: [
        "severity",
        "status",
        "service",
        "occurrences",
        "avg_latency_ms",
        "first_seen",
        "last_seen",
        "request_ids",
        "message",
      ],
    },
  };
}
