import { spawn } from "node:child_process";
import type { ReplayResult, StepTrace } from "./replay";

/**
 * Executes the REAL emitted Raycast Script Command (.mjs) subprocess directly via Node
 * and parses its structured JSON stdout/stderr result. Used by BOTH the Raycast UI
 * and automated tests so the UI executes the exact emitted artifact.
 */
export async function executeEmittedScriptCommand(params: {
  scriptCommandPath: string;
  args?: string[];
  stdinText?: string;
}): Promise<{ exitCode: number; result: ReplayResult }> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [params.scriptCommandPath, ...(params.args ?? [])], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => stdoutChunks.push(d));
    child.stderr.on("data", (d: Buffer) => stderrChunks.push(d));
    child.on("error", reject);

    if (params.stdinText !== undefined) {
      child.stdin.write(params.stdinText);
    }
    child.stdin.end();

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      const rawText =
        exitCode === 0
          ? Buffer.concat(stdoutChunks).toString("utf8").trim()
          : Buffer.concat(stderrChunks).toString("utf8").trim();

      try {
        const parsed = JSON.parse(rawText) as {
          ok: boolean;
          flowId: string;
          modelCalls: 0;
          durationMs: number;
          steps: StepTrace[];
          failedStepIndex?: number | null;
          failedStepId?: string | null;
          errorCode?: string | null;
          errorReason?: string | null;
          wroteToDisk: boolean;
          writtenPath: string | null;
          incompleteWriteCleanedUp?: boolean | null;
          renderedMarkdown?: string | null;
          matchedCount?: number;
          totalCount?: number;
        };

        resolve({
          exitCode,
          result: {
            ok: parsed.ok,
            executionMode: "emitted_executable",
            flowId: parsed.flowId,
            modelCalls: 0,
            durationMs: parsed.durationMs,
            steps: parsed.steps ?? [],
            failedStepIndex: parsed.failedStepIndex ?? null,
            failedStepId: parsed.failedStepId ?? null,
            errorCode: parsed.errorCode ?? null,
            errorReason: parsed.errorReason ?? null,
            wroteToDisk: parsed.wroteToDisk,
            writtenPath: parsed.writtenPath,
            incompleteWriteCleanedUp: parsed.incompleteWriteCleanedUp ?? null,
            renderedMarkdown: parsed.renderedMarkdown ?? null,
            matchedCount: parsed.matchedCount ?? 0,
            totalCount: parsed.totalCount ?? 0,
          },
        });
      } catch (err) {
        reject(
          new Error(
            `Emitted Script Command returned non-JSON output (exit ${exitCode}): ${rawText || "(empty)"} (${err instanceof Error ? err.message : String(err)})`,
          ),
        );
      }
    });
  });
}
