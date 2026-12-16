import { SAMPLE_ERROR_LOGS } from "../live-views/src/fixtures/samples";
import { planLiveView } from "../live-views/src/planners/planLiveView";
import { computeVisibleItems } from "../live-views/src/runtime/filtering";
import { serializeCsv, writeSafeFileExport } from "../live-views/src/runtime/exporter";

export async function run(mode: "before" | "after", dir: string) {
  const { validation } = await planLiveView({ rawInput: SAMPLE_ERROR_LOGS, mode: "deterministic" });
  const spec = validation.spec;
  if (!spec || spec.viewKind !== "log_triage") throw new Error("Could not group the sample logs.");
  const filtered = mode === "after";
  const records = computeVisibleItems(spec.items, filtered ? "status:5xx" : "all", "", new Set());
  const total = spec.items.reduce((sum, item) => sum + Number(item.exportRecord?.occurrences), 0);
  const visible = records.reduce((sum, item) => sum + Number(item.exportRecord?.occurrences), 0);
  if (filtered) {
    await writeSafeFileExport({
      allowedBaseDir: dir,
      filename: "incident-triage.csv",
      content: serializeCsv(
        spec.exportConfig.columns,
        records.map((r) => r.exportRecord!),
      ),
      rowCount: records.length,
    });
  }
  const metrics: Array<[string, string]> = [
    ["Log events", String(total)],
    ["Incidents shown", String(records.length)],
    ["CSV rows", filtered ? String(records.length) : "—"],
  ];
  return {
    title: filtered ? "Server failures only" : "Group repeated log events",
    summary: filtered
      ? `The 5xx filter kept ${visible} events in ${records.length} groups. Only visible rows went to the local CSV.`
      : `${total} events grouped into ${records.length} incidents. The repeated payment timeouts share one row.`,
    rows: [...records]
      .sort((a, b) => Number(b.exportRecord?.occurrences) - Number(a.exportRecord?.occurrences))
      .map((item) => {
        const record = item.exportRecord!;
        const count = Number(record.occurrences);
        return {
          title: String(record.service),
          detail: String(record.message),
          status: `HTTP ${record.status} · ×${count}`,
          tone: Number(record.status) >= 500 ? ("bad" as const) : ("warn" as const),
          code: [
            `Service    ${record.service}`,
            `HTTP       ${record.status}`,
            `Events     ${count}`,
            `Mean       ${record.avg_latency_ms} ms`,
            "",
            "Request IDs",
            ...String(record.request_ids).split(" "),
          ].join("\n"),
        };
      }),
    metrics,
  };
}
