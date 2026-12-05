import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { FlightRecorderJournal, SimulatedCrashError, sha256 } from "../src/core/journal";
import {
  ensureIsolatedDemoSandbox,
  resetDemoSandbox,
  runInProcessDemoThreeFileTurn,
  simulateDemoInterruptedJournalWrite,
  simulateDemoManualEditOnHandler,
} from "../src/demo/sandboxDemo";
import { FlightRecorderMcpServer } from "../src/mcp/mcpHandler";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function makeIsolatedDemoDir(): Promise<string> {
  const parent = await makeTempDir("raycast-fr-demo-parent-");
  const demoRoot = path.join(parent, "demo-scratch");
  await resetDemoSandbox(demoRoot);
  return demoRoot;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("Scoped Flight Recorder — 1. Demo Isolation (Project-Deletion Blocker)", () => {
  it("refuses to reset or seed an existing user project (even if empty or containing only ignored files)", async () => {
    // Disposable user project with real user files
    const userProject = await makeTempDir("raycast-fr-user-project-");
    const keepFile = path.join(userProject, "important.txt");
    await fs.writeFile(keepFile, "precious user work\n", "utf8");

    // Another disposable project that appears empty to listProjectFiles (only .git inside)
    const ignoredOnlyProject = await makeTempDir("raycast-fr-ignored-only-");
    await fs.mkdir(path.join(ignoredOnlyProject, ".git"), { recursive: true });
    await fs.writeFile(path.join(ignoredOnlyProject, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");

    // Attempting to reset or initialize demo on either user directory must throw and leave files untouched
    await expect(resetDemoSandbox(userProject)).rejects.toThrow(/not owned by the Flight Recorder demo/i);
    await expect(ensureIsolatedDemoSandbox(userProject)).rejects.toThrow(/not demo-owned/i);
    await expect(resetDemoSandbox(ignoredOnlyProject)).rejects.toThrow(/not owned by the Flight Recorder demo/i);

    // Running demo startup and reset in its own isolated scratch leaves user projects untouched
    const demoRoot = await makeIsolatedDemoDir();
    await runInProcessDemoThreeFileTurn(demoRoot);
    await resetDemoSandbox(demoRoot);

    expect(await fs.readFile(keepFile, "utf8")).toBe("precious user work\n");
    expect(await fs.readFile(path.join(ignoredOnlyProject, ".git", "HEAD"), "utf8")).toBe(
      "ref: refs/heads/main\n",
    );
  });
});

describe("Scoped Flight Recorder — 2. Filesystem Boundary, Symlinks, Binary & Journal Protection", () => {
  it("rejects symlinks pointing outside root, ancestor symlinks, binary files, and journal paths", async () => {
    const projectRoot = await makeTempDir("raycast-fr-boundary-");
    const outsideDir = await makeTempDir("raycast-fr-outside-");
    const outsideSecret = path.join(outsideDir, "secret.txt");
    await fs.writeFile(outsideSecret, "outside-secret\n", "utf8");

    // Create a direct symlink and an ancestor directory symlink inside projectRoot
    await fs.symlink(outsideSecret, path.join(projectRoot, "escape-link.txt"));
    await fs.symlink(outsideDir, path.join(projectRoot, "linked-dir"));
    await fs.writeFile(path.join(projectRoot, "image.bin"), Buffer.from([0x89, 0x50, 0x00, 0x4e]));

    const mcp = new FlightRecorderMcpServer(projectRoot);
    await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });

    // Direct symlink read & write blocked
    const readSym = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "read_file", arguments: { relativePath: "escape-link.txt" } },
    });
    expect(readSym?.error?.message).toMatch(/Symlink segment rejected/i);

    const writeSym = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "write_file", arguments: { relativePath: "escape-link.txt", content: "hacked" } },
    });
    expect(writeSym?.error?.message).toMatch(/Symlink segment rejected/i);

    // Ancestor directory symlink blocked
    const writeViaDirSym = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "write_file", arguments: { relativePath: "linked-dir/secret.txt", content: "hacked" } },
    });
    expect(writeViaDirSym?.error?.message).toMatch(/Symlink segment rejected/i);

    // Outside secret file remains 100% untouched
    expect(await fs.readFile(outsideSecret, "utf8")).toBe("outside-secret\n");

    // Binary file rejected
    const readBin = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "read_file", arguments: { relativePath: "image.bin" } },
    });
    expect(readBin?.error?.message).toMatch(/Binary file is unsupported/i);

    // Protected journal paths (including mixed-case on macOS) rejected
    const readJournal = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "read_file", arguments: { relativePath: ".Flight-Recorder/journal.json" } },
    });
    expect(readJournal?.error?.message).toMatch(/protected internal journal/i);
  });
});

describe("Scoped Flight Recorder — 3. Real MCP stdio Subprocess Transport & Dirty Project Rollback", () => {
  it("runs a real stdio subprocess with protocol-only stdout, applies 3 edits to a dirty project, preserves manual edit on undo", async () => {
    // Create a dirty scratch project with pre-existing uncommitted files and untracked files
    const dirtyProject = await makeTempDir("raycast-fr-stdio-dirty-");
    await fs.mkdir(path.join(dirtyProject, "src"), { recursive: true });
    const origA = "export const A = 1;\n// uncommitted local draft\n";
    const origB = "export const B = 2;\n";
    const origC = "export const C = 3;\n";
    const untrackedNote = "untracked scratch note\n";

    await fs.writeFile(path.join(dirtyProject, "src/a.ts"), origA, "utf8");
    await fs.writeFile(path.join(dirtyProject, "src/b.ts"), origB, "utf8");
    await fs.writeFile(path.join(dirtyProject, "src/c.ts"), origC, "utf8");
    await fs.writeFile(path.join(dirtyProject, "UNTRACKED.md"), untrackedNote, "utf8");

    const pkgRoot = path.resolve(__dirname, "..");
    const tsxBin = path.join(pkgRoot, "node_modules", ".bin", "tsx");
    const serverEntry = path.join(pkgRoot, "src", "mcp", "stdioServer.ts");

    const child = spawn(tsxBin, [serverEntry, dirtyProject], {
      cwd: pkgRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutLines: string[] = [];
    const stderrChunks: string[] = [];
    child.stderr.on("data", (d) => stderrChunks.push(String(d)));

    const rl = readline.createInterface({ input: child.stdout });
    const pendingResolvers: Array<(line: string) => void> = [];
    rl.on("line", (line) => {
      stdoutLines.push(line);
      const next = pendingResolvers.shift();
      if (next) next(line);
    });

    const nextLine = () =>
      new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for MCP stdio response")), 8000);
        pendingResolvers.push((line) => {
          clearTimeout(timer);
          resolve(line);
        });
      });

    const sendRpc = async (msg: Record<string, unknown>) => {
      const wait = msg.id !== undefined ? nextLine() : null;
      child.stdin.write(`${JSON.stringify(msg)}\n`);
      if (!wait) return null;
      const raw = await wait;
      // Verify stdout line is strictly valid JSON-RPC 2.0
      const parsed = JSON.parse(raw) as { jsonrpc: string; id: number; result?: unknown; error?: unknown };
      expect(parsed.jsonrpc).toBe("2.0");
      return parsed;
    };

    try {
      const init = await sendRpc({ jsonrpc: "2.0", id: 1, method: "initialize" });
      expect(init?.error).toBeUndefined();

      await sendRpc({ jsonrpc: "2.0", method: "notifications/initialized" });

      const toolsRes = await sendRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const toolNames = (toolsRes?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      expect(toolNames).toEqual(expect.arrayContaining(["read_file", "apply_edits", "patch_file", "delete_file"]));

      const applyRes = await sendRpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "apply_edits",
          arguments: {
            agentName: "stdio-mcp-agent",
            summary: "Update A, B, and C across dirty project",
            edits: [
              { relativePath: "src/a.ts", operation: "patch", find: "A = 1;", replace: "A = 10;" },
              { relativePath: "src/b.ts", operation: "patch", find: "B = 2;", replace: "B = 20;" },
              { relativePath: "src/c.ts", operation: "patch", find: "C = 3;", replace: "C = 30;" },
            ],
          },
        },
      });
      expect(applyRes?.error).toBeUndefined();
      const applyPayload = JSON.parse(
        (applyRes?.result as { content: Array<{ text: string }> }).content[0].text,
      ) as { transactionId: string; status: string };
      expect(applyPayload.status).toBe("committed");

      // Every single stdout line emitted must be a clean JSON-RPC message
      expect(stdoutLines.length).toBe(3);
      for (const line of stdoutLines) {
        expect(() => JSON.parse(line)).not.toThrow();
      }
      expect(stderrChunks.join("")).toBe("");

      // Manual out-of-band edit to src/c.ts
      const manualC = `${await fs.readFile(path.join(dirtyProject, "src/c.ts"), "utf8")}// manual edit preserved\n`;
      await fs.writeFile(path.join(dirtyProject, "src/c.ts"), manualC, "utf8");

      // Undo through the EXACT same journal entry point the Raycast UI calls
      const uiJournal = new FlightRecorderJournal(dirtyProject);
      const revertReport = await uiJournal.revertTransaction(applyPayload.transactionId);

      expect(revertReport.status).toBe("partially_reverted");
      expect(revertReport.revertedFiles.sort()).toEqual(["src/a.ts", "src/b.ts"]);
      expect(revertReport.preservedConflictFiles.map((c) => c.relativePath)).toEqual(["src/c.ts"]);

      // Verify exact disk bytes: A & B restored, C manual edit preserved, UNTRACKED untouched
      expect(await fs.readFile(path.join(dirtyProject, "src/a.ts"), "utf8")).toBe(origA);
      expect(await fs.readFile(path.join(dirtyProject, "src/b.ts"), "utf8")).toBe(origB);
      expect(await fs.readFile(path.join(dirtyProject, "src/c.ts"), "utf8")).toBe(manualC);
      expect(await fs.readFile(path.join(dirtyProject, "UNTRACKED.md"), "utf8")).toBe(untrackedNote);
    } finally {
      rl.close();
      child.stdin.end();
      child.kill();
    }
  });
});

describe("Scoped Flight Recorder — 4. Coordination, Post-Write Conflict & Interruption Recovery", () => {
  it("coordinates overlapping edits without losing journal entries", async () => {
    const demoRoot = await makeIsolatedDemoDir();
    const journalA = new FlightRecorderJournal(demoRoot);
    const journalB = new FlightRecorderJournal(demoRoot);

    await Promise.all([
      journalA.executeTrackedEdits({
        agentName: "mcp-server",
        summary: "Edit config concurrently",
        toolName: "patch_file",
        edits: [
          { relativePath: "src/config.ts", operation: "patch", find: "timeoutMs: 3000,", replace: "timeoutMs: 4500," },
        ],
      }),
      journalB.executeTrackedEdits({
        agentName: "ui-or-agent-2",
        summary: "Edit rateLimit concurrently",
        toolName: "patch_file",
        edits: [
          { relativePath: "src/rateLimit.ts", operation: "patch", find: "burst: 20,", replace: "burst: 40," },
        ],
      }),
    ]);

    const loaded = await journalA.loadJournal();
    expect(loaded.transactions.length).toBe(2);
    expect(loaded.transactions.every((t) => t.status === "committed")).toBe(true);
  });

  it("detects a concurrent external change during apply, preserves it, and reports apply_conflict", async () => {
    const demoRoot = await makeIsolatedDemoDir();
    const journal = new FlightRecorderJournal(demoRoot);

    const tx = await journal.executeTrackedEdits({
      agentName: "mcp-agent",
      summary: "Edit config while external editor concurrently mutates it",
      toolName: "patch_file",
      edits: [
        { relativePath: "src/config.ts", operation: "patch", find: "timeoutMs: 3000,", replace: "timeoutMs: 7000," },
      ],
      onAfterFileWriteHook: async (_rel, absPath) => {
        // External editor overwrites right after our write before commit verification
        await fs.writeFile(absPath, "export const API_CONFIG = { timeoutMs: 9999 }; // external edit\n", "utf8");
      },
    });

    expect(tx.status).toBe("apply_conflict");
    expect(tx.files[0].revertState).toBe("conflict_preserved");
    expect(tx.files[0].conflictDetail).toMatch(/Concurrent external edit detected/i);
    // Live external edit is preserved on disk
    expect(await fs.readFile(path.join(demoRoot, "src/config.ts"), "utf8")).toContain("external edit");
  });

  it("recovers cleanly from interruption before first write AND partway through a multi-file batch", async () => {
    // 1) Crash after journal prepare, before first file write
    const demoRoot1 = await makeIsolatedDemoDir();
    const origConfig1 = await fs.readFile(path.join(demoRoot1, "src/config.ts"), "utf8");
    const crashedTxId = await simulateDemoInterruptedJournalWrite(demoRoot1);
    const j1 = new FlightRecorderJournal(demoRoot1);
    expect((await j1.loadJournal()).transactions[0].status).toBe("prepared");
    expect(sha256(await fs.readFile(path.join(demoRoot1, "src/config.ts"), "utf8"))).toBe(sha256(origConfig1));

    const r1 = await j1.recoverInterruptedTransactions();
    expect(r1[0].transactionId).toBe(crashedTxId);
    expect(r1[0].newStatus).toBe("recovered_no_disk_change");
    expect(await fs.readFile(path.join(demoRoot1, "src/config.ts"), "utf8")).toBe(origConfig1);

    // 2) Crash partway through multi-file batch (after file 1 written, before file 2 written)
    const demoRoot2 = await makeIsolatedDemoDir();
    const origConfig2 = await fs.readFile(path.join(demoRoot2, "src/config.ts"), "utf8");
    const origRate2 = await fs.readFile(path.join(demoRoot2, "src/rateLimit.ts"), "utf8");
    const j2 = new FlightRecorderJournal(demoRoot2);

    await expect(
      j2.executeTrackedEdits({
        agentName: "test-agent",
        summary: "Mid-batch crash",
        toolName: "apply_edits",
        edits: [
          { relativePath: "src/config.ts", operation: "patch", find: "timeoutMs: 3000,", replace: "timeoutMs: 8888," },
          { relativePath: "src/rateLimit.ts", operation: "patch", find: "burst: 20,", replace: "burst: 99," },
        ],
        faultInjection: "crash_after_first_file_write",
      }),
    ).rejects.toThrow(SimulatedCrashError);

    const r2 = await j2.recoverInterruptedTransactions();
    expect(r2[0].newStatus).toBe("recovered_reverted");
    expect(r2[0].filesReverted).toEqual(["src/config.ts"]);
    expect(r2[0].filesUntouched).toEqual(["src/rateLimit.ts"]);
    expect(await fs.readFile(path.join(demoRoot2, "src/config.ts"), "utf8")).toBe(origConfig2);
    expect(await fs.readFile(path.join(demoRoot2, "src/rateLimit.ts"), "utf8")).toBe(origRate2);
  });

  it("recovers cleanly from an interrupted undo without falsely flagging already-restored files, preserving 3rd-file manual edit", async () => {
    const demoRoot = await makeIsolatedDemoDir();
    const origConfig = await fs.readFile(path.join(demoRoot, "src/config.ts"), "utf8");
    const origRate = await fs.readFile(path.join(demoRoot, "src/rateLimit.ts"), "utf8");

    const txId = await runInProcessDemoThreeFileTurn(demoRoot);
    await simulateDemoManualEditOnHandler(demoRoot);
    const manualHandler = await fs.readFile(path.join(demoRoot, "src/handler.ts"), "utf8");

    const journal = new FlightRecorderJournal(demoRoot);

    // Interrupt undo AFTER restoring file #1 on disk and BEFORE flushing journal!
    await expect(
      journal.revertTransaction(txId, {
        faultInjection: "crash_after_first_revert_before_journal_flush",
      }),
    ).rejects.toThrow(SimulatedCrashError);

    // Disk now has src/config.ts ALREADY restored, src/rateLimit.ts still edited, src/handler.ts manually edited,
    // while journal status is `reverting` with file #1 still marked `pending`.
    expect(await fs.readFile(path.join(demoRoot, "src/config.ts"), "utf8")).toBe(origConfig);
    expect((await journal.loadJournal()).transactions[0].status).toBe("reverting");

    // Retrying undo recognizes src/config.ts was already restored, reverts src/rateLimit.ts,
    // preserves manual edit on src/handler.ts, and finishes with `partially_reverted`.
    const retryReport = await journal.revertTransaction(txId);
    expect(retryReport.status).toBe("partially_reverted");
    expect(retryReport.revertedFiles.sort()).toEqual(["src/config.ts", "src/rateLimit.ts"]);
    expect(retryReport.preservedConflictFiles.map((c) => c.relativePath)).toEqual(["src/handler.ts"]);

    expect(await fs.readFile(path.join(demoRoot, "src/config.ts"), "utf8")).toBe(origConfig);
    expect(await fs.readFile(path.join(demoRoot, "src/rateLimit.ts"), "utf8")).toBe(origRate);
    expect(await fs.readFile(path.join(demoRoot, "src/handler.ts"), "utf8")).toBe(manualHandler);
  });
});

describe("Scoped Flight Recorder — 5. Tracked delete_file Undo & Recreated-File Conflict", () => {
  it("restores exact snapshot bytes when undoing an applied tracked delete_file", async () => {
    const projectRoot = await makeTempDir("raycast-fr-delete-undo-");
    const targetPath = path.join(projectRoot, "notes.txt");
    const originalBytes = "line 1\r\nexact snapshot bytes with trailing spaces   \n";
    await fs.writeFile(targetPath, originalBytes, "utf8");

    const mcp = new FlightRecorderMcpServer(projectRoot);
    await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });

    const delRes = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "delete_file",
        arguments: {
          agentName: "mcp-agent",
          summary: "Delete obsolete notes.txt",
          relativePath: "notes.txt",
        },
      },
    });
    expect(delRes?.error).toBeUndefined();
    const { transactionId, status } = JSON.parse(
      (delRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { transactionId: string; status: string };
    expect(status).toBe("committed");

    // File is legitimately absent on disk
    await expect(fs.access(targetPath)).rejects.toThrow();

    // Undo restores exact pre-delete snapshot bytes
    const journal = new FlightRecorderJournal(projectRoot);
    const revertReport = await journal.revertTransaction(transactionId);
    expect(revertReport.status).toBe("reverted");
    expect(revertReport.revertedFiles).toEqual(["notes.txt"]);
    expect(revertReport.preservedConflictFiles).toEqual([]);
    expect(await fs.readFile(targetPath, "utf8")).toBe(originalBytes);
  });

  it("preserves a manually recreated file after tracked delete_file and reports conflict", async () => {
    const projectRoot = await makeTempDir("raycast-fr-delete-recreate-");
    const targetPath = path.join(projectRoot, "notes.txt");
    await fs.writeFile(targetPath, "old notes content\n", "utf8");

    const mcp = new FlightRecorderMcpServer(projectRoot);
    await mcp.handleRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });

    const delRes = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "delete_file",
        arguments: {
          agentName: "mcp-agent",
          summary: "Delete notes.txt",
          relativePath: "notes.txt",
        },
      },
    });
    const { transactionId } = JSON.parse(
      (delRes?.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { transactionId: string };

    // Someone manually recreates notes.txt after the agent deleted it
    const recreatedBytes = "brand-new manually recreated notes\n";
    await fs.writeFile(targetPath, recreatedBytes, "utf8");

    const journal = new FlightRecorderJournal(projectRoot);
    const revertReport = await journal.revertTransaction(transactionId);

    expect(revertReport.status).toBe("conflict_blocked");
    expect(revertReport.revertedFiles).toEqual([]);
    expect(revertReport.preservedConflictFiles.length).toBe(1);
    expect(revertReport.preservedConflictFiles[0].relativePath).toBe("notes.txt");
    expect(revertReport.preservedConflictFiles[0].reason).toMatch(/recreated after tracked delete/i);
    expect(revertReport.preservedConflictFiles[0].conflictDiff).toContain("brand-new manually recreated notes");

    // Recreated file must remain completely intact on disk
    expect(await fs.readFile(targetPath, "utf8")).toBe(recreatedBytes);
  });

  it("legacy format #1: recovers an old-format delete whose earlier Undo failed under the old implementation and restores exact bytes", async () => {
    const projectRoot = await makeTempDir("raycast-fr-legacy-delete-failed-");
    const journal = new FlightRecorderJournal(projectRoot);
    await journal.ensureInitialized();

    const originalBytes = "legacy snapshot line 1\r\nexact legacy bytes  \n";
    const beforeHash = sha256(originalBytes);
    await fs.writeFile(path.join(journal.blobsDir, beforeHash), originalBytes, "utf8");

    // Seed an exact old-format journal (NO `applied` property) after the old buggy Undo marked it conflict_blocked
    const legacyTxId = "tx_legacy_failed_delete_1";
    const legacyJournal = {
      schemaVersion: "1.0",
      projectRoot: await fs.realpath(projectRoot),
      boundaryNotice: "legacy",
      transactions: [
        {
          id: legacyTxId,
          timestamp: "2026-12-05T20:00:00.000Z",
          agentName: "mcp-agent",
          summary: "Delete legacy.txt",
          toolName: "delete_file",
          status: "conflict_blocked",
          note: "Rollback halted: manual edits detected in all 1 file(s); all manual edits preserved.",
          files: [
            {
              relativePath: "legacy.txt",
              operation: "delete",
              beforeHash,
              intendedAfterHash: null,
              afterHash: null,
              diff: "--- a/legacy.txt\n+++ /dev/null\n-legacy snapshot line 1",
              revertState: "conflict_preserved",
              conflictDetail:
                "Manual edit detected (expected hash none, found deleted). Preserved your manual edit untouched.",
            },
          ],
        },
      ],
    };
    await fs.writeFile(journal.journalPath, JSON.stringify(legacyJournal, null, 2), "utf8");

    // Target is still absent on disk
    const targetPath = path.join(projectRoot, "legacy.txt");
    await expect(fs.access(targetPath)).rejects.toThrow();

    // Retry under the fix verifies legacy applied evidence and restores exact bytes
    const retryReport = await journal.revertTransaction(legacyTxId);
    expect(retryReport.status).toBe("reverted");
    expect(retryReport.revertedFiles).toEqual(["legacy.txt"]);
    expect(retryReport.preservedConflictFiles).toEqual([]);
    expect(await fs.readFile(targetPath, "utf8")).toBe(originalBytes);
  });

  it("legacy format #2: preserves recreated replacement on first undo, persists applied evidence, then restores original after replacement is moved aside", async () => {
    const projectRoot = await makeTempDir("raycast-fr-legacy-delete-retry-");
    const journal = new FlightRecorderJournal(projectRoot);
    await journal.ensureInitialized();

    const originalBytes = "original legacy deleted file\n";
    const beforeHash = sha256(originalBytes);
    await fs.writeFile(path.join(journal.blobsDir, beforeHash), originalBytes, "utf8");

    // Seed an old-format committed delete (NO `applied` property)
    const legacyTxId = "tx_legacy_recreated_delete_2";
    const legacyJournal = {
      schemaVersion: "1.0",
      projectRoot: await fs.realpath(projectRoot),
      boundaryNotice: "legacy",
      transactions: [
        {
          id: legacyTxId,
          timestamp: "2026-12-05T20:05:00.000Z",
          agentName: "mcp-agent",
          summary: "Delete notes.txt",
          toolName: "delete_file",
          status: "committed",
          files: [
            {
              relativePath: "notes.txt",
              operation: "delete",
              beforeHash,
              intendedAfterHash: null,
              afterHash: null,
              diff: "--- a/notes.txt\n+++ /dev/null\n-original legacy deleted file",
              revertState: "pending",
            },
          ],
        },
      ],
    };
    await fs.writeFile(journal.journalPath, JSON.stringify(legacyJournal, null, 2), "utf8");

    // Recreate notes.txt with a disposable replacement
    const targetPath = path.join(projectRoot, "notes.txt");
    const movedAsidePath = path.join(projectRoot, "notes.replacement.bak");
    const replacementBytes = "user recreated replacement content\n";
    await fs.writeFile(targetPath, replacementBytes, "utf8");

    // 1st Undo: preserves replacement file AND records applied=true evidence in the journal
    const firstUndo = await journal.revertTransaction(legacyTxId);
    expect(firstUndo.status).toBe("conflict_blocked");
    expect(firstUndo.preservedConflictFiles.length).toBe(1);
    expect(await fs.readFile(targetPath, "utf8")).toBe(replacementBytes);
    expect((await journal.loadJournal()).transactions[0].files[0].applied).toBe(true);

    // Move disposable replacement aside, then retry Undo -> restores original snapshot bytes!
    await fs.rename(targetPath, movedAsidePath);
    const secondUndo = await journal.revertTransaction(legacyTxId);
    expect(secondUndo.status).toBe("reverted");
    expect(secondUndo.revertedFiles).toEqual(["notes.txt"]);
    expect(await fs.readFile(targetPath, "utf8")).toBe(originalBytes);
    expect(await fs.readFile(movedAsidePath, "utf8")).toBe(replacementBytes);
  });

  it("legacy format #3: surfaces uncertainty and leaves disk untouched when an old journal lacks sufficient evidence that delete applied", async () => {
    const projectRoot = await makeTempDir("raycast-fr-legacy-delete-uncertain-");
    const journal = new FlightRecorderJournal(projectRoot);
    await journal.ensureInitialized();

    const originalBytes = "maybe never deleted\n";
    const beforeHash = sha256(originalBytes);
    await fs.writeFile(path.join(journal.blobsDir, beforeHash), originalBytes, "utf8");

    // Ambiguous old journal: NO `applied`, conflict_preserved with NO undo-conflict evidence
    const ambiguousTxId = "tx_legacy_uncertain_3";
    const legacyJournal = {
      schemaVersion: "1.0",
      projectRoot: await fs.realpath(projectRoot),
      boundaryNotice: "legacy",
      transactions: [
        {
          id: ambiguousTxId,
          timestamp: "2026-12-05T20:10:00.000Z",
          agentName: "mcp-agent",
          summary: "Ambiguous delete",
          toolName: "delete_file",
          status: "conflict_blocked",
          files: [
            {
              relativePath: "uncertain.txt",
              operation: "delete",
              beforeHash,
              intendedAfterHash: null,
              afterHash: null,
              diff: "--- a/uncertain.txt\n+++ /dev/null",
              revertState: "conflict_preserved",
            },
          ],
        },
      ],
    };
    await fs.writeFile(journal.journalPath, JSON.stringify(legacyJournal, null, 2), "utf8");

    const report = await journal.revertTransaction(ambiguousTxId);
    expect(report.status).toBe("conflict_blocked");
    expect(report.revertedFiles).toEqual([]);
    expect(report.preservedConflictFiles[0].reason).toMatch(/lacks sufficient evidence/i);
    // File was NOT created on disk
    await expect(fs.access(path.join(projectRoot, "uncertain.txt"))).rejects.toThrow();
  });
});
