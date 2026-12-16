import path from "node:path";
import { FlightRecorderJournal } from "../scoped-flight-recorder/src/core/journal";
import {
  resetDemoSandbox,
  runInProcessDemoThreeFileTurn,
  simulateDemoManualEditOnHandler,
} from "../scoped-flight-recorder/src/demo/sandboxDemo";

export async function run(mode: "before" | "after", dir: string) {
  const root = await resetDemoSandbox(path.join(dir, "checkout"));
  const transaction = await runInProcessDemoThreeFileTurn(root);
  const manual = await simulateDemoManualEditOnHandler(root);
  const journal = new FlightRecorderJournal(root);
  const edited = await journal.readTrackedFile(manual);
  const result = mode === "after" ? await journal.revertTransaction(transaction) : null;
  const turn = (await journal.loadJournal()).transactions.find((t) => t.id === transaction);
  if (!turn) throw new Error("Missing demo transaction.");
  const rows = await Promise.all(
    [...turn.files]
      .sort((a, b) => Number(b.relativePath === manual) - Number(a.relativePath === manual))
      .map(async (file) => {
        const restored = file.revertState === "reverted";
        const conflict = file.relativePath === manual;
        const live = await journal.readTrackedFile(file.relativePath);
        if (
          conflict ? live.hash !== edited.hash : live.hash !== (result ? file.beforeHash : file.afterHash)
        ) {
          throw new Error("Unexpected demo file state for " + file.relativePath);
        }
        return {
          title: file.relativePath,
          status: conflict ? (result ? "Edit preserved" : "Manual edit") : restored ? "Restored" : "Tracked",
          tone: conflict ? ("warn" as const) : restored ? ("ok" as const) : ("muted" as const),
          detail: conflict
            ? "A developer added a note after the agent finished. The current hash differs."
            : restored
              ? "The original file matches the saved pre-edit hash."
              : "The current file still matches the agent’s edit.",
          code: [
            "Original    " + file.beforeHash?.slice(0, 12),
            "Agent edit  " + file.afterHash?.slice(0, 12),
            "On disk     " + live.hash.slice(0, 12),
            "",
            ...live.content
              .trim()
              .split("\n")
              .filter((line) => !conflict || line.startsWith("//")),
          ].join("\n"),
        };
      }),
  );
  const metrics: Array<[string, string]> = [
    ["Files tracked", String(rows.length)],
    ["Restored", String(result?.revertedFiles.length ?? 0)],
    ["Manual edits", String(rows.filter((row) => row.tone === "warn").length)],
  ];
  return {
    title: result ? "Two files restored, one edit kept" : "One turn changed three files",
    summary: result
      ? "The checkout handler kept the developer’s note. Both other files match their originals."
      : "After the agent finished, a developer edited the handler. Undo must protect that edit.",
    rows,
    metrics,
  };
}
