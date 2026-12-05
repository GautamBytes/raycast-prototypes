import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compileRecordedPipeline, createDefaultRecordedPipeline } from "../src/core/compiler";
import { importObservedPipelineFromFile, recordObservedLocalPipeline } from "../src/core/recorder";
import { replayCompiledFlowPreview } from "../src/core/replay";
import { executeEmittedScriptCommand } from "../src/core/scriptRunner";
import {
  FRESH_INPUT_ONE,
  FRESH_INPUT_TWO,
  MALFORMED_SCHEMA_INPUT,
  MALFORMED_SYNTAX_INPUT,
  RECORDED_BASELINE_SAMPLE,
} from "../src/fixtures/pipelines";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "raycast-flow-compiler-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    // Restore write permissions on any read-only dirs created for write-failure tests before cleanup
    await fs.chmod(path.join(dir, "readonly-out"), 0o755).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("Flow Compiler — 1. Real Independent Local Pipeline Recording & Import", () => {
  it("records a fresh local pipeline from disk, imports it back, compiles it, and executes the emitted .mjs", async () => {
    const workDir = await makeTempDir();
    const observedInputFile = path.join(workDir, "observed-support-queue.json");
    const observedJson = JSON.stringify({
      release: "support-2026-12",
      tickets: [
        { id: "SUP-1", title: "SSO login loop on Okta", severity: "sev1", owner: "nina" },
        { id: "SUP-2", title: "Export button tooltip wording", severity: "sev3", owner: "omar" },
      ],
    });
    await fs.writeFile(observedInputFile, observedJson, "utf8");

    // Record observed local pipeline (custom itemsField & filterField, NOT bundled sample!)
    const { recording, recordingPath } = await recordObservedLocalPipeline({
      name: "Support Queue Triage",
      sourceKind: "local_file",
      sourceLabel: observedInputFile,
      rawJsonInput: observedJson,
      itemsField: "tickets",
      filterField: "severity",
      filterValue: "sev1",
      reportTitle: "Support Sev1 Brief",
      outputFilename: "support-sev1.md",
      outputDir: workDir,
    });

    expect(recording.observedSummary).toEqual({ totalItems: 2, matchedItems: 1 });

    // Re-import from saved .observed.json and compile
    const { pipeline } = await importObservedPipelineFromFile(recordingPath, [
      "rawJsonInput",
      "outputFilename",
    ]);
    const compiled = await compileRecordedPipeline(pipeline, workDir);

    // Run emitted executable on a brand-new support batch via positional file-path argument!
    const freshSupportFile = path.join(workDir, "fresh-support.json");
    await fs.writeFile(
      freshSupportFile,
      JSON.stringify({
        release: "support-2026-12-06",
        tickets: [
          { id: "SUP-9", title: "Webhook signing key rotation failure", severity: "sev1", owner: "liam" },
          { id: "SUP-10", title: "Dark mode border contrast", severity: "sev3", owner: "zoe" },
        ],
      }),
      "utf8",
    );

    const { exitCode, result } = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [freshSupportFile, "fresh-support-sev1.md"],
    });

    expect(exitCode).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.modelCalls).toBe(0);
    expect(result.matchedCount).toBe(1);
    expect(result.wroteToDisk).toBe(true);

    const diskContent = await fs.readFile(result.writtenPath!, "utf8");
    expect(diskContent).toContain("# Support Sev1 Brief"); // fixed title preserved!
    expect(diskContent).toContain("SUP-9");
    expect(diskContent).not.toContain("SUP-10");
  });
});

describe("Flow Compiler — 2. Emitted Executable on Two Fresh Inputs & Zero Model Calls", () => {
  it("runs the emitted .mjs executable itself on TWO fresh inputs, verifies disk outputs, zero model calls, and measured latency", async () => {
    const workDir = await makeTempDir();
    const pipeline = createDefaultRecordedPipeline({
      rawJsonInput: RECORDED_BASELINE_SAMPLE.rawJson,
      filterValue: "high",
      reportTitle: "Baseline",
      outputFilename: "baseline.md",
      varyingKeys: ["rawJsonInput", "filterValue", "reportTitle", "outputFilename"],
    });
    const compiled = await compileRecordedPipeline(pipeline, workDir);

    // Verify the emitted executable contains zero fetch/http/LLM client references
    const emittedSource = await fs.readFile(compiled.scriptCommandPath, "utf8");
    expect(emittedSource).not.toMatch(/\bfetch\s*\(|openai|anthropic|api\.raycast/i);
    expect(emittedSource).toContain("@raycast.argument1");

    const input1Path = path.join(workDir, "fresh-1.json");
    const input2Path = path.join(workDir, "fresh-2.json");
    await fs.writeFile(input1Path, FRESH_INPUT_ONE.rawJson, "utf8");
    await fs.writeFile(input2Path, FRESH_INPUT_TWO.rawJson, "utf8");

    // Fresh Input #1 passed via positional file-path argument1
    const exec1 = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [
        input1Path,
        FRESH_INPUT_ONE.suggestedFilterValue,
        FRESH_INPUT_ONE.suggestedTitle,
        `--output-filename=${FRESH_INPUT_ONE.suggestedFilename}`,
      ],
    });
    expect(exec1.exitCode).toBe(0);
    expect(exec1.result.ok).toBe(true);
    expect(exec1.result.modelCalls).toBe(0);
    expect(exec1.result.matchedCount).toBe(2);
    expect(exec1.result.wroteToDisk).toBe(true);

    const file1 = await fs.readFile(exec1.result.writtenPath!, "utf8");
    expect(file1).toContain("# Payments v2.1 Incident Brief");
    expect(file1).toContain("PAY-401");
    expect(file1).toContain("PAY-403");
    expect(file1).not.toContain("PAY-402");

    // Fresh Input #2 with different priority filter ("blocker") & distinct filename
    const exec2 = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [
        input2Path,
        FRESH_INPUT_TWO.suggestedFilterValue,
        FRESH_INPUT_TWO.suggestedTitle,
        `--output-filename=${FRESH_INPUT_TWO.suggestedFilename}`,
      ],
    });
    expect(exec2.exitCode).toBe(0);
    expect(exec2.result.ok).toBe(true);
    expect(exec2.result.modelCalls).toBe(0);
    expect(exec2.result.matchedCount).toBe(2);
    expect(exec2.result.wroteToDisk).toBe(true);
    expect(exec2.result.writtenPath).not.toBe(exec1.result.writtenPath);

    const file2 = await fs.readFile(exec2.result.writtenPath!, "utf8");
    expect(file2).toContain("# iOS v1.6 Release Blockers");
    expect(file2).toContain("IOS-88");
    expect(file2).toContain("IOS-90");
    expect(file2).not.toContain("IOS-89");

    // Re-running with an existing report filename MUST refuse unintended overwrite & preserve original bytes!
    const collisionRun = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [
        input2Path,
        "low",
        "Accidental Overwrite",
        `--output-filename=${FRESH_INPUT_TWO.suggestedFilename}`,
      ],
    });
    expect(collisionRun.exitCode).toBe(1);
    expect(collisionRun.result.ok).toBe(false);
    expect(collisionRun.result.failedStepIndex).toBe(4);
    expect(collisionRun.result.errorCode).toBe("OUTPUT_EXISTS");
    expect(collisionRun.result.wroteToDisk).toBe(false);
    expect(await fs.readFile(exec2.result.writtenPath!, "utf8")).toBe(file2);

    console.log(
      `[Emitted Script Command Measured Latency] fresh1=${exec1.result.durationMs}ms, fresh2=${exec2.result.durationMs}ms, modelCalls=0`,
    );
  });
});

describe("Flow Compiler — 3. Emitted Executable Failure Parity: Malformed JSON, Null Item, Missing Input & Step 4 Write Failure", () => {
  it("rejects malformed JSON, malformed null items (parity with preview), missing runtime input, and Step 4 write failure cleanly", async () => {
    const workDir = await makeTempDir();
    const pipeline = createDefaultRecordedPipeline({
      rawJsonInput: RECORDED_BASELINE_SAMPLE.rawJson,
      filterValue: "high",
      reportTitle: "Triage",
      outputFilename: "triage.md",
      varyingKeys: ["rawJsonInput", "filterValue", "reportTitle", "outputFilename"],
    });
    const compiled = await compileRecordedPipeline(pipeline, workDir);

    // 1) Missing runtime JSON when rawJsonInput varies -> MUST fail, NEVER silently process recorded baseline!
    const missingExec = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [],
      stdinText: "",
    });
    expect(missingExec.exitCode).toBe(1);
    expect(missingExec.result.ok).toBe(false);
    expect(missingExec.result.failedStepIndex).toBe(1);
    expect(missingExec.result.errorCode).toBe("MISSING_RUNTIME_INPUT");
    expect(missingExec.result.wroteToDisk).toBe(false);
    expect(missingExec.result.writtenPath).toBeNull();

    // Parity check in preview
    const missingPreview = await replayCompiledFlowPreview({
      flow: compiled.flow,
      outputDir: workDir,
      runtimeOverrides: {},
    });
    expect(missingPreview.ok).toBe(false);
    expect(missingPreview.errorCode).toBe("MISSING_RUNTIME_INPUT");
    expect(missingPreview.wroteToDisk).toBe(false);

    // 2) Malformed JSON syntax in emitted executable
    const badSyntaxExec = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      stdinText: MALFORMED_SYNTAX_INPUT.rawJson,
    });
    expect(badSyntaxExec.exitCode).toBe(1);
    expect(badSyntaxExec.result.failedStepIndex).toBe(1);
    expect(badSyntaxExec.result.errorCode).toBe("MALFORMED_JSON");
    expect(badSyntaxExec.result.wroteToDisk).toBe(false);

    // 3) Malformed schema (missing items array)
    const badSchemaExec = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      stdinText: MALFORMED_SCHEMA_INPUT.rawJson,
    });
    expect(badSchemaExec.exitCode).toBe(1);
    expect(badSchemaExec.result.failedStepIndex).toBe(1);
    expect(badSchemaExec.result.errorCode).toBe("MALFORMED_SCHEMA");
    expect(badSchemaExec.result.wroteToDisk).toBe(false);

    // 4) Malformed item (`null` inside items array) -> EXACT parity between emitted .mjs and preview!
    const nullItemJson = JSON.stringify({
      release: "null-item-test",
      items: [{ id: "OK-1", priority: "high", title: "Valid" }, null],
    });
    const nullItemExec = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      stdinText: nullItemJson,
    });
    const nullItemPreview = await replayCompiledFlowPreview({
      flow: compiled.flow,
      outputDir: workDir,
      runtimeOverrides: { rawJsonInput: nullItemJson },
    });

    expect(nullItemExec.exitCode).toBe(1);
    expect(nullItemExec.result.failedStepIndex).toBe(1);
    expect(nullItemExec.result.failedStepId).toBe("parse_json_items");
    expect(nullItemExec.result.errorCode).toBe("MALFORMED_ITEM");
    expect(nullItemExec.result.wroteToDisk).toBe(false);

    expect(nullItemPreview.ok).toBe(false);
    expect(nullItemPreview.failedStepIndex).toBe(1);
    expect(nullItemPreview.failedStepId).toBe("parse_json_items");
    expect(nullItemPreview.errorCode).toBe("MALFORMED_ITEM");
    expect(nullItemPreview.wroteToDisk).toBe(false);

    // Verify ZERO files created in outputs/ after all Step 1 failures
    await expect(fs.access(compiled.outputsDir)).rejects.toThrow();

    // 5) Normal Step 4 output-write failure (read-only output directory) -> structured diagnostic & zero leftover .tmp files!
    const readonlyOut = path.join(workDir, "readonly-out");
    await fs.mkdir(readonlyOut, { recursive: true });
    await fs.chmod(readonlyOut, 0o555);

    const writeFailExec = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [`--output-dir=${readonlyOut}`, "--output-filename=cannot-write.md"],
      stdinText: FRESH_INPUT_ONE.rawJson,
    });

    expect(writeFailExec.exitCode).toBe(1);
    expect(writeFailExec.result.ok).toBe(false);
    expect(writeFailExec.result.failedStepIndex).toBe(4);
    expect(writeFailExec.result.failedStepId).toBe("write_report_file");
    expect(writeFailExec.result.errorCode).toBe("OUTPUT_WRITE_FAILED");
    expect(writeFailExec.result.modelCalls).toBe(0);
    expect(writeFailExec.result.wroteToDisk).toBe(false);
    expect(writeFailExec.result.writtenPath).toBeNull();
    expect(writeFailExec.result.incompleteWriteCleanedUp).toBe(true);

    // Confirm zero output or leftover temp files exist in readonlyOut
    expect(await fs.readdir(readonlyOut)).toEqual([]);
  });

  it("enforces fixed (non-varying) parameters on the emitted executable and blocks network calls in preview", async () => {
    const workDir = await makeTempDir();
    const pipeline = createDefaultRecordedPipeline({
      rawJsonInput: RECORDED_BASELINE_SAMPLE.rawJson,
      filterValue: "high",
      reportTitle: "Locked Fixed Heading",
      outputFilename: "locked.md",
      varyingKeys: ["rawJsonInput", "outputFilename"],
    });
    const compiled = await compileRecordedPipeline(pipeline, workDir);

    const execRes = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [
        "--filter-value=low", // ignored because filterValue is fixed
        "--report-title=Ignored Title", // ignored because reportTitle is fixed
        "--output-filename=locked-emitted.md",
      ],
      stdinText: FRESH_INPUT_ONE.rawJson,
    });
    expect(execRes.exitCode).toBe(0);
    expect(execRes.result.matchedCount).toBe(2); // matched "high", not "low"
    const content = await fs.readFile(execRes.result.writtenPath!, "utf8");
    expect(content).toContain("# Locked Fixed Heading");

    // Hard-block globalThis.fetch in in-process preview to prove 0 network/model calls
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("Network call forbidden");
    }) as typeof fetch;
    try {
      const prev = await replayCompiledFlowPreview({
        flow: compiled.flow,
        outputDir: workDir,
        runtimeOverrides: {
          rawJsonInput: FRESH_INPUT_ONE.rawJson,
          outputFilename: "locked-preview.md",
        },
      });
      expect(prev.ok).toBe(true);
      expect(prev.modelCalls).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Flow Compiler — 4. Variable Recording Payload Omission Sentinel", () => {
  it("omits the recorded JSON payload from BOTH compiled manifest and emitted .mjs when rawJsonInput varies, while keeping it in the local recording", async () => {
    const workDir = await makeTempDir();
    const sentinel = "SENTINEL_RECORDING_SECRET_48291A";
    const recordedJsonWithSentinel = JSON.stringify({
      release: "private-recording-run",
      items: [
        { id: "SEC-1", title: `Internal note ${sentinel}`, priority: "high", owner: "alice" },
      ],
    });

    const { recordingPath, pipeline } = await recordObservedLocalPipeline({
      name: "Sentinel Privacy Check",
      sourceKind: "local_file",
      sourceLabel: "local-recording.json",
      rawJsonInput: recordedJsonWithSentinel,
      filterValue: "high",
      reportTitle: "Sentinel Brief",
      outputFilename: "sentinel-out.md",
      outputDir: workDir,
      varyingKeys: ["rawJsonInput", "filterValue", "reportTitle", "outputFilename"],
    });

    // Local recording keeps the source payload as expected
    expect(await fs.readFile(recordingPath, "utf8")).toContain(sentinel);

    // Compile with rawJsonInput varying -> BOTH compiled artifacts MUST omit the sentinel payload!
    const compiled = await compileRecordedPipeline(pipeline, workDir);
    expect(compiled.flow.embedsRecordedJson).toBe(false);
    expect("rawJsonInput" in compiled.flow.fixedDefaults).toBe(false);

    const manifestDisk = await fs.readFile(compiled.manifestPath, "utf8");
    const scriptDisk = await fs.readFile(compiled.scriptCommandPath, "utf8");
    expect(manifestDisk).not.toContain(sentinel);
    expect(scriptDisk).not.toContain(sentinel);
    expect(manifestDisk).not.toContain("private-recording-run");
    expect(scriptDisk).not.toContain("private-recording-run");

    // Run emitted executable on TWO fresh inputs & verify exact report contents + collision protection
    const f1 = path.join(workDir, "fresh-a.json");
    const f2 = path.join(workDir, "fresh-b.json");
    await fs.writeFile(f1, FRESH_INPUT_ONE.rawJson, "utf8");
    await fs.writeFile(f2, FRESH_INPUT_TWO.rawJson, "utf8");

    const runA = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [f1, "high", "Fresh Report A", "--output-filename=fresh-a.md"],
    });
    expect(runA.exitCode).toBe(0);
    expect(runA.result.modelCalls).toBe(0);
    const reportA = await fs.readFile(runA.result.writtenPath!, "utf8");
    expect(reportA).toContain("# Fresh Report A");
    expect(reportA).toContain("PAY-401");
    expect(reportA).not.toContain(sentinel);

    const runB = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [f2, "blocker", "Fresh Report B", "--output-filename=fresh-b.md"],
    });
    expect(runB.exitCode).toBe(0);
    expect(runB.result.modelCalls).toBe(0);
    const reportB = await fs.readFile(runB.result.writtenPath!, "utf8");
    expect(reportB).toContain("# Fresh Report B");
    expect(reportB).toContain("IOS-88");

    // Missing input fails at Step 1 without writing a report
    const missing = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: ["--output-filename=must-not-write.md"],
      stdinText: "",
    });
    expect(missing.exitCode).toBe(1);
    expect(missing.result.failedStepIndex).toBe(1);
    expect(missing.result.errorCode).toBe("MISSING_RUNTIME_INPUT");
    expect(missing.result.wroteToDisk).toBe(false);
    await expect(fs.access(path.join(compiled.outputsDir, "must-not-write.md"))).rejects.toThrow();

    // Existing report collision still protected
    const collision = await executeEmittedScriptCommand({
      scriptCommandPath: compiled.scriptCommandPath,
      args: [f2, "blocker", "Overwrite Attempt", "--output-filename=fresh-b.md"],
    });
    expect(collision.exitCode).toBe(1);
    expect(collision.result.errorCode).toBe("OUTPUT_EXISTS");
    expect(await fs.readFile(runB.result.writtenPath!, "utf8")).toBe(reportB);

    // Explicitly fixing rawJsonInput sets embedsRecordedJson = true and embeds the payload clearly
    const fixedPipeline = {
      ...pipeline,
      slots: pipeline.slots.map((s) => (s.key === "rawJsonInput" ? { ...s, varies: false } : s)),
    };
    const fixedDir = await makeTempDir();
    const fixedCompiled = await compileRecordedPipeline(fixedPipeline, fixedDir);
    expect(fixedCompiled.flow.embedsRecordedJson).toBe(true);
    expect(fixedCompiled.flow.fixedDefaults.rawJsonInput).toContain(sentinel);

    const fixedRun = await executeEmittedScriptCommand({
      scriptCommandPath: fixedCompiled.scriptCommandPath,
      args: ["--output-filename=fixed-embedded.md"],
      stdinText: "",
    });
    expect(fixedRun.exitCode).toBe(0);
    expect(await fs.readFile(fixedRun.result.writtenPath!, "utf8")).toContain(sentinel);
  });
});
