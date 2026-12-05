import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateUnifiedDiff } from "./diff";

export type EditOperationKind = "write" | "patch" | "delete";

export interface PlannedFileEdit {
  relativePath: string;
  operation: EditOperationKind;
  /** Full new content for "write", omitted for "delete" */
  content?: string;
  /** Find/replace inputs for "patch" */
  find?: string;
  replace?: string;
}

export type FileRevertState =
  | "pending"
  | "reverted"
  | "conflict_preserved"
  | "untouched_on_crash"
  | "recovered_reverted";

export interface JournalFileEntry {
  relativePath: string;
  operation: EditOperationKind;
  /** Whether the edit actually applied on disk (false if skipped due to pre-write conflict or crash before write) */
  applied: boolean;
  /** SHA-256 of file before this edit, or null if file did not exist */
  beforeHash: string | null;
  /** SHA-256 of intended post-edit content, or null if operation is delete */
  intendedAfterHash: string | null;
  /** SHA-256 observed on disk after commit (null legitimately for an applied delete_file) */
  afterHash: string | null;
  diff: string;
  revertState: FileRevertState;
  conflictDetail?: string;
  conflictDiff?: string;
}

export type TransactionStatus =
  | "prepared"
  | "committed"
  | "reverting"
  | "reverted"
  | "partially_reverted"
  | "conflict_blocked"
  | "apply_conflict"
  | "recovered_no_disk_change"
  | "recovered_reverted";

export interface TransactionRecord {
  id: string;
  timestamp: string;
  agentName: string;
  summary: string;
  toolName: string;
  status: TransactionStatus;
  files: JournalFileEntry[];
  note?: string;
}

export interface JournalFile {
  schemaVersion: "1.0";
  projectRoot: string;
  boundaryNotice: string;
  supportedFilesNotice: string;
  transactions: TransactionRecord[];
}

export type FaultInjectionMode =
  | "none"
  | "crash_after_journal_prepare"
  | "crash_after_first_file_write"
  | "crash_after_first_revert_write"
  | "crash_after_first_revert_before_journal_flush";

export class SimulatedCrashError extends Error {
  readonly transactionId: string;
  readonly phase: FaultInjectionMode;

  constructor(transactionId: string, phase: FaultInjectionMode) {
    super(`Simulated interruption during "${phase}" for transaction ${transactionId}`);
    this.name = "SimulatedCrashError";
    this.transactionId = transactionId;
    this.phase = phase;
  }
}

export interface RecoveryReport {
  transactionId: string;
  previousStatus: TransactionStatus;
  newStatus: TransactionStatus;
  filesUntouched: string[];
  filesReverted: string[];
  filesPreservedOnConflict: string[];
}

export interface RevertReport {
  transactionId: string;
  status: "reverted" | "partially_reverted" | "conflict_blocked";
  revertedFiles: string[];
  preservedConflictFiles: Array<{
    relativePath: string;
    expectedAfterHash: string | null;
    currentDiskHash: string | null;
    reason: string;
    conflictDiff: string;
  }>;
}

export const BOUNDARY_NOTICE =
  "Guarantee applies ONLY to regular UTF-8 text file edits made through the Scoped Flight Recorder MCP tools inside the verified project root. Symlinks, binary files, and out-of-band shell commands or external editors are rejected or untracked. An advisory lock coordinates the MCP server and Raycast UI; concurrent external editors are detected via SHA-256 hash verification and preserved.";

export const SUPPORTED_FILES_NOTICE =
  "Supported: regular UTF-8 text files inside the approved root (content-only SHA-256 snapshot; file mode bits, xattrs, and timestamps are not snapshotted). Rejected: symlinks, directories, special files, binary files containing NUL bytes, and any `.flight-recorder` internal path.";

export function getDefaultConfiguredRoot(): string {
  return path.join(os.homedir(), "Downloads", "Raycast-Flight-Recorder-Project");
}

export function sha256(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

async function atomicWriteFile(filePath: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const handle = await fs.open(tmpPath, "w");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  await handle.close();
  try {
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

async function readRegularUtf8FileIfExists(filePath: string): Promise<string | null> {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Refused to access symlink: "${filePath}"`);
  }
  if (!stat.isFile()) {
    throw new Error(`Refused to access non-regular file: "${filePath}"`);
  }
  const buf = await fs.readFile(filePath);
  if (isBinaryBuffer(buf)) {
    throw new Error(`Binary file is unsupported by UTF-8 Flight Recorder: "${filePath}"`);
  }
  return buf.toString("utf8");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FlightRecorderJournal {
  readonly projectRoot: string;
  readonly stateDir: string;
  readonly blobsDir: string;
  readonly journalPath: string;
  readonly lockPath: string;

  constructor(projectRoot: string) {
    this.projectRoot = path.resolve(projectRoot);
    this.stateDir = path.join(this.projectRoot, ".flight-recorder");
    this.blobsDir = path.join(this.stateDir, "blobs");
    this.journalPath = path.join(this.stateDir, "journal.json");
    this.lockPath = path.join(this.stateDir, "journal.lock");
  }

  /**
   * Lexical check first, followed by filesystem `realpath` + `lstat` verification so symlinks,
   * ancestor symlinks escaping the approved root, and `.flight-recorder` internal files are blocked.
   */
  async resolveAndVerifyProjectPath(
    relativePath: string,
  ): Promise<{ absPath: string; normalizedRel: string; realRoot: string }> {
    if (!relativePath || relativePath.includes("\0") || path.isAbsolute(relativePath)) {
      throw new Error(`Invalid relative project path: "${relativePath}"`);
    }
    if (/^[a-zA-Z]:/.test(relativePath)) {
      throw new Error(`Absolute/drive-qualified path rejected: "${relativePath}"`);
    }

    const normalizedRel = path.posix.normalize(relativePath.replace(/\\/g, "/"));
    const segments = normalizedRel.split("/").filter(Boolean);
    if (
      normalizedRel === "." ||
      normalizedRel === ".." ||
      normalizedRel.startsWith("../") ||
      segments.length === 0
    ) {
      throw new Error(`Path escapes project root: "${relativePath}"`);
    }

    // Protect internal journal/state directory regardless of nesting or macOS case folding
    for (const seg of segments) {
      if (seg === ".." || seg.toLowerCase() === ".flight-recorder") {
        throw new Error(`Path targets protected internal journal or escapes root: "${relativePath}"`);
      }
    }

    let realRoot: string;
    try {
      const rootStat = await fs.lstat(this.projectRoot);
      if (!rootStat.isDirectory()) {
        throw new Error(`Approved project root is not a directory: "${this.projectRoot}"`);
      }
      realRoot = await fs.realpath(this.projectRoot);
    } catch (err) {
      throw new Error(
        `Cannot verify approved project root "${this.projectRoot}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const absPath = path.resolve(realRoot, normalizedRel);
    const lexicalRel = path.relative(realRoot, absPath);
    if (!lexicalRel || lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
      throw new Error(`Resolved path escapes approved project root: "${relativePath}"`);
    }

    // Walk every existing prefix segment from root down to target: reject ANY symlink segment
    let cursor = realRoot;
    for (let i = 0; i < segments.length; i++) {
      cursor = path.join(cursor, segments[i]);
      try {
        const st = await fs.lstat(cursor);
        if (st.isSymbolicLink()) {
          throw new Error(`Symlink segment rejected at "${segments.slice(0, i + 1).join("/")}"`);
        }
        if (i < segments.length - 1 && !st.isDirectory()) {
          throw new Error(
            `Parent path is not a directory at "${segments.slice(0, i + 1).join("/")}"`,
          );
        }
        if (i === segments.length - 1 && !st.isFile()) {
          throw new Error(`Target is not a regular file: "${normalizedRel}"`);
        }
        const realCursor = await fs.realpath(cursor);
        const relToRoot = path.relative(realRoot, realCursor);
        if (!relToRoot || relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
          throw new Error(`Filesystem realpath escapes approved project root: "${relativePath}"`);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          // Remaining segments do not exist yet; ancestor has already been verified inside realRoot
          break;
        }
        throw err;
      }
    }

    return { absPath, normalizedRel, realRoot };
  }

  /**
   * Cross-process advisory lock coordinating MCP server and Raycast UI journal mutations.
   */
  private async withJournalLock<T>(fn: () => Promise<T>, timeoutMs = 10_000): Promise<T> {
    await fs.mkdir(this.stateDir, { recursive: true });
    const deadline = Date.now() + timeoutMs;
    const token = `${process.pid}:${Date.now()}:${crypto.randomBytes(4).toString("hex")}`;

    let acquired = false;
    let attempt = 0;

    while (Date.now() < deadline) {
      try {
        const handle = await fs.open(this.lockPath, "wx");
        try {
          await handle.writeFile(JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
          await handle.sync();
        } finally {
          await handle.close();
        }
        acquired = true;
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
          throw err;
        }
        // Check for stale lock (> 30s old) left by a dead process
        try {
          const st = await fs.stat(this.lockPath);
          if (Date.now() - st.mtimeMs > 30_000) {
            await fs.unlink(this.lockPath).catch(() => undefined);
            continue;
          }
        } catch {
          // Lock disappeared; retry immediately
          continue;
        }
        attempt += 1;
        await sleep(Math.min(15 * attempt, 100));
      }
    }

    if (!acquired) {
      throw new Error(
        `Timed out waiting for Flight Recorder journal lock (${this.lockPath}). Another operation is in progress.`,
      );
    }

    try {
      return await fn();
    } finally {
      await fs.unlink(this.lockPath).catch(() => undefined);
    }
  }

  async ensureInitialized(): Promise<void> {
    const rootStat = await fs.lstat(this.projectRoot).catch(() => null);
    if (!rootStat) {
      await fs.mkdir(this.projectRoot, { recursive: true });
    } else if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new Error(`Project root must be a real directory: "${this.projectRoot}"`);
    }

    await fs.mkdir(this.blobsDir, { recursive: true });
    const existing = await readRegularUtf8FileIfExists(this.journalPath);
    if (existing === null) {
      const initial: JournalFile = {
        schemaVersion: "1.0",
        projectRoot: await fs.realpath(this.projectRoot),
        boundaryNotice: BOUNDARY_NOTICE,
        supportedFilesNotice: SUPPORTED_FILES_NOTICE,
        transactions: [],
      };
      await atomicWriteFile(this.journalPath, JSON.stringify(initial, null, 2) + "\n");
    }
  }

  async loadJournal(): Promise<JournalFile> {
    await this.ensureInitialized();
    const raw = await fs.readFile(this.journalPath, "utf8");
    return JSON.parse(raw) as JournalFile;
  }

  private async saveJournalUnlocked(journal: JournalFile): Promise<void> {
    await atomicWriteFile(this.journalPath, JSON.stringify(journal, null, 2) + "\n");
  }

  private async saveBlobUnlocked(content: string): Promise<string> {
    const hash = sha256(content);
    const blobPath = path.join(this.blobsDir, hash);
    try {
      await fs.access(blobPath);
    } catch {
      await atomicWriteFile(blobPath, content);
    }
    return hash;
  }

  async readBlob(hash: string): Promise<string> {
    return fs.readFile(path.join(this.blobsDir, hash), "utf8");
  }

  private async hasBlob(hash: string): Promise<boolean> {
    try {
      await fs.access(path.join(this.blobsDir, hash));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Determines whether a journal file entry has verified evidence that it was actually applied
   * on disk, including backward-compatible recovery for legacy (pre-`applied`) delete entries.
   * Promotes verified legacy entries to `file.applied = true` so evidence survives subsequent conflicts.
   */
  private async resolveAppliedEvidence(
    originalTxStatus: TransactionStatus,
    file: JournalFileEntry,
  ): Promise<
    | { kind: "applied" }
    | { kind: "not_applied"; reason: string }
    | { kind: "uncertain"; reason: string }
  > {
    if (typeof file.applied === "boolean") {
      if (file.applied) {
        return { kind: "applied" };
      }
      return {
        kind: "not_applied",
        reason:
          file.conflictDetail ??
          "Edit was skipped or never applied to disk; preserved current file state untouched.",
      };
    }

    // Legacy entry (recorded before `applied` field existed)
    if (file.operation !== "delete") {
      if (file.afterHash !== null) {
        file.applied = true;
        return { kind: "applied" };
      }
      return {
        kind: "not_applied",
        reason:
          file.conflictDetail ??
          "Legacy edit lacks a committed post-write hash; preserved current file state untouched.",
      };
    }

    // Legacy delete entry: require valid pre-image blob and consistent delete hashes
    if (
      file.beforeHash === null ||
      file.intendedAfterHash !== null ||
      file.afterHash !== null ||
      !(await this.hasBlob(file.beforeHash))
    ) {
      return {
        kind: "uncertain",
        reason:
          "Legacy delete entry lacks a verified pre-image snapshot or consistent delete hashes; left file untouched.",
      };
    }

    // Explicit pre-write apply conflict/skip evidence
    if (
      originalTxStatus === "apply_conflict" ||
      /before applying edit/i.test(file.conflictDetail ?? "")
    ) {
      return {
        kind: "not_applied",
        reason:
          file.conflictDetail ??
          "Legacy delete was recorded under apply_conflict without proof it applied; left file untouched.",
      };
    }

    // Verified applied delete from a committed legacy transaction
    if (originalTxStatus === "committed" && file.revertState === "pending") {
      file.applied = true;
      return { kind: "applied" };
    }

    // Verified applied delete whose earlier Undo attempt produced an undo-stage conflict
    // (either the old `afterHash !== null` bug or a recreated-file conflict)
    const isUndoConflictStatus =
      originalTxStatus === "conflict_blocked" ||
      originalTxStatus === "partially_reverted" ||
      originalTxStatus === "reverting";

    if (
      isUndoConflictStatus &&
      file.revertState === "conflict_preserved" &&
      typeof file.conflictDetail === "string" &&
      /Manual edit detected|File was recreated after tracked delete|Concurrent external edit detected immediately after undo/i.test(
        file.conflictDetail,
      )
    ) {
      file.applied = true;
      return { kind: "applied" };
    }

    // Untouched pending delete inside a partially reverted / interrupted undo transaction
    if (
      (originalTxStatus === "partially_reverted" || originalTxStatus === "reverting") &&
      file.revertState === "pending"
    ) {
      file.applied = true;
      return { kind: "applied" };
    }

    return {
      kind: "uncertain",
      reason:
        "Legacy journal entry lacks sufficient evidence to verify whether the original delete was applied to disk; left file untouched.",
    };
  }

  /**
   * Read a verified regular UTF-8 file inside the approved project root.
   */
  async readTrackedFile(relativePath: string): Promise<{ relativePath: string; content: string; hash: string }> {
    const { absPath, normalizedRel } = await this.resolveAndVerifyProjectPath(relativePath);
    const content = await readRegularUtf8FileIfExists(absPath);
    if (content === null) {
      throw new Error(`File not found: "${normalizedRel}"`);
    }
    return { relativePath: normalizedRel, content, hash: sha256(content) };
  }

  /**
   * Two-phase crash-safe edit execution coordinated under the cross-process journal lock:
   * 1) Verify every path at filesystem level, persist pre-image blobs and a `prepared` WAL record BEFORE mutating files.
   * 2) Before writing each file, re-check `beforeHash`; after writing, verify `observedHash === intendedAfterHash`.
   *    If an external editor mutated a file concurrently during apply, preserve that file and report an explicit conflict.
   */
  async executeTrackedEdits(params: {
    agentName: string;
    summary: string;
    toolName: string;
    edits: PlannedFileEdit[];
    faultInjection?: FaultInjectionMode;
    /** Test hook: runs right after writing file #0 to simulate a concurrent external edit mid-apply */
    onAfterFileWriteHook?: (relativePath: string, absPath: string) => Promise<void>;
  }): Promise<TransactionRecord> {
    if (params.edits.length === 0) {
      throw new Error("At least one file edit is required.");
    }

    return this.withJournalLock(async () => {
      const journal = await this.loadJournal();
      const txId = `tx_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

      interface PreparedPlan {
        absPath: string;
        normalizedRel: string;
        operation: EditOperationKind;
        beforeContent: string | null;
        afterContent: string | null;
        beforeHash: string | null;
        intendedAfterHash: string | null;
        diff: string;
      }

      const plans: PreparedPlan[] = [];
      const seenPaths = new Set<string>();

      for (const edit of params.edits) {
        const { absPath, normalizedRel } = await this.resolveAndVerifyProjectPath(edit.relativePath);
        if (seenPaths.has(normalizedRel)) {
          throw new Error(`Duplicate target path in single batch: "${normalizedRel}"`);
        }
        seenPaths.add(normalizedRel);

        const beforeContent = await readRegularUtf8FileIfExists(absPath);
        let afterContent: string | null = null;

        if (edit.operation === "write") {
          if (typeof edit.content !== "string") {
            throw new Error(`write operation requires string content for "${normalizedRel}"`);
          }
          if (edit.content.includes("\0")) {
            throw new Error(`Binary content with NUL byte rejected for "${normalizedRel}"`);
          }
          afterContent = edit.content;
        } else if (edit.operation === "patch") {
          if (beforeContent === null) {
            throw new Error(`Cannot patch missing file "${normalizedRel}"`);
          }
          if (typeof edit.find !== "string" || edit.find.length === 0 || typeof edit.replace !== "string") {
            throw new Error(`patch operation requires non-empty find and replace strings for "${normalizedRel}"`);
          }
          if (!beforeContent.includes(edit.find)) {
            throw new Error(`Patch target text not found in "${normalizedRel}"`);
          }
          if (edit.replace.includes("\0")) {
            throw new Error(`Binary content with NUL byte rejected for "${normalizedRel}"`);
          }
          afterContent = beforeContent.replace(edit.find, edit.replace);
        } else if (edit.operation === "delete") {
          if (beforeContent === null) {
            throw new Error(`Cannot delete missing file "${normalizedRel}"`);
          }
          afterContent = null;
        }

        const beforeHash = beforeContent !== null ? await this.saveBlobUnlocked(beforeContent) : null;
        const intendedAfterHash = afterContent !== null ? await this.saveBlobUnlocked(afterContent) : null;
        const diff = generateUnifiedDiff(normalizedRel, beforeContent, afterContent);

        plans.push({
          absPath,
          normalizedRel,
          operation: edit.operation,
          beforeContent,
          afterContent,
          beforeHash,
          intendedAfterHash,
          diff,
        });
      }

      // PHASE 1: Persist `prepared` WAL record durably BEFORE mutating any project file
      const record: TransactionRecord = {
        id: txId,
        timestamp: new Date().toISOString(),
        agentName: params.agentName,
        summary: params.summary,
        toolName: params.toolName,
        status: "prepared",
        files: plans.map((p) => ({
          relativePath: p.normalizedRel,
          operation: p.operation,
          applied: false,
          beforeHash: p.beforeHash,
          intendedAfterHash: p.intendedAfterHash,
          afterHash: null,
          diff: p.diff,
          revertState: "pending",
        })),
      };

      journal.transactions.unshift(record);
      await this.saveJournalUnlocked(journal);

      if (params.faultInjection === "crash_after_journal_prepare") {
        throw new SimulatedCrashError(txId, "crash_after_journal_prepare");
      }

      // PHASE 2: Apply each planned mutation with pre-write and post-write hash verification
      let applyConflictCount = 0;

      for (let idx = 0; idx < plans.length; idx++) {
        const plan = plans[idx];
        // Re-verify path boundary and pre-image hash right before writing
        await this.resolveAndVerifyProjectPath(plan.normalizedRel);
        const currentPre = await readRegularUtf8FileIfExists(plan.absPath);
        const currentPreHash = currentPre !== null ? sha256(currentPre) : null;

        if (currentPreHash !== plan.beforeHash) {
          applyConflictCount += 1;
          record.files[idx].applied = false;
          record.files[idx].revertState = "conflict_preserved";
          record.files[idx].afterHash = null;
          record.files[idx].conflictDetail =
            `Concurrent external change detected before applying edit (expected ${plan.beforeHash?.slice(0, 10) ?? "absent"}, found ${currentPreHash?.slice(0, 10) ?? "absent"}). File preserved untouched.`;
          record.files[idx].conflictDiff = generateUnifiedDiff(
            plan.normalizedRel,
            plan.beforeContent,
            currentPre,
          );
          continue;
        }

        if (plan.afterContent === null) {
          await fs.unlink(plan.absPath);
        } else {
          await atomicWriteFile(plan.absPath, plan.afterContent);
        }

        if (params.onAfterFileWriteHook) {
          await params.onAfterFileWriteHook(plan.normalizedRel, plan.absPath);
        }

        if (params.faultInjection === "crash_after_first_file_write" && idx === 0) {
          throw new SimulatedCrashError(txId, "crash_after_first_file_write");
        }

        // Verify post-write hash matches intendedAfterHash before committing
        const observedAfter = await readRegularUtf8FileIfExists(plan.absPath);
        const observedAfterHash = observedAfter !== null ? sha256(observedAfter) : null;

        if (observedAfterHash !== plan.intendedAfterHash) {
          applyConflictCount += 1;
          record.files[idx].applied = true;
          record.files[idx].afterHash = plan.intendedAfterHash;
          record.files[idx].revertState = "conflict_preserved";
          record.files[idx].conflictDetail =
            `Concurrent external edit detected immediately after write (intended ${plan.intendedAfterHash?.slice(0, 10) ?? "deleted"}, observed ${observedAfterHash?.slice(0, 10) ?? "deleted"}). Preserved live file untouched.`;
          record.files[idx].conflictDiff = generateUnifiedDiff(
            plan.normalizedRel,
            plan.afterContent,
            observedAfter,
          );
        } else {
          record.files[idx].applied = true;
          record.files[idx].afterHash = observedAfterHash;
        }
      }

      if (applyConflictCount > 0) {
        record.status = "apply_conflict";
        record.note = `Apply conflict detected on ${applyConflictCount} file(s); conflicting file(s) preserved untouched. Untouched files remain revertible.`;
      } else {
        record.status = "committed";
      }

      await this.saveJournalUnlocked(journal);
      return record;
    });
  }

  /**
   * Recovers any transaction interrupted in `prepared` (mid-apply) OR `reverting` (mid-undo).
   * Always preserves out-of-band manual edits (no Force Revert in v1).
   */
  async recoverInterruptedTransactions(): Promise<RecoveryReport[]> {
    return this.withJournalLock(async () => {
      const journal = await this.loadJournal();
      const reports: RecoveryReport[] = [];

      for (const tx of journal.transactions) {
        if (tx.status !== "prepared" && tx.status !== "reverting") continue;

        const previousStatus = tx.status;
        const filesUntouched: string[] = [];
        const filesReverted: string[] = [];
        const filesPreservedOnConflict: string[] = [];

        if (tx.status === "prepared") {
          for (const file of tx.files) {
            const { absPath } = await this.resolveAndVerifyProjectPath(file.relativePath);
            const diskContent = await readRegularUtf8FileIfExists(absPath);
            const diskHash = diskContent !== null ? sha256(diskContent) : null;

            if (diskHash === file.beforeHash) {
              file.revertState = "untouched_on_crash";
              filesUntouched.push(file.relativePath);
            } else if (diskHash === file.intendedAfterHash) {
              if (file.beforeHash === null) {
                await fs.unlink(absPath);
              } else {
                const beforeText = await this.readBlob(file.beforeHash);
                await atomicWriteFile(absPath, beforeText);
              }
              file.revertState = "recovered_reverted";
              filesReverted.push(file.relativePath);
            } else {
              file.revertState = "conflict_preserved";
              file.conflictDetail =
                "File on disk matches neither pre-image nor intended post-image after interruption; preserved untouched.";
              filesPreservedOnConflict.push(file.relativePath);
            }
          }

          if (filesPreservedOnConflict.length > 0) {
            tx.status = filesReverted.length > 0 ? "partially_reverted" : "conflict_blocked";
            tx.note = `Recovered interrupted apply with conflict preserved: ${filesPreservedOnConflict.join(", ")}`;
          } else if (filesReverted.length > 0) {
            tx.status = "recovered_reverted";
            tx.note = `Recovered interrupted apply: rolled back ${filesReverted.length} partially written file(s); ${filesUntouched.length} never reached disk.`;
          } else {
            tx.status = "recovered_no_disk_change";
            tx.note =
              "Interrupted after journal prepare and before any file changed on disk; safely reconciled with zero disk mutations.";
          }
        } else if (tx.status === "reverting") {
          // Resume an interrupted undo cleanly: recognize files already restored to beforeHash!
          const outcome = await this.performRevertUnlocked(journal, tx);
          filesReverted.push(...outcome.revertedFiles);
          filesPreservedOnConflict.push(
            ...outcome.preservedConflictFiles.map((c) => c.relativePath),
          );
        }

        reports.push({
          transactionId: tx.id,
          previousStatus,
          newStatus: tx.status,
          filesUntouched,
          filesReverted,
          filesPreservedOnConflict,
        });
      }

      if (reports.length > 0) {
        await this.saveJournalUnlocked(journal);
      }
      return reports;
    });
  }

  private async performRevertUnlocked(
    journal: JournalFile,
    tx: TransactionRecord,
    faultInjection: FaultInjectionMode = "none",
    onAfterRevertFileHook?: (relativePath: string, absPath: string) => Promise<void>,
  ): Promise<RevertReport> {
    // Capture pre-undo transaction status BEFORE mutating to `reverting` so legacy evidence stays visible
    const originalTxStatus = tx.status;

    // Persist `reverting` WAL state before restoring any file on disk
    tx.status = "reverting";
    await this.saveJournalUnlocked(journal);

    const revertedFiles: string[] = [];
    const preservedConflictFiles: RevertReport["preservedConflictFiles"] = [];
    let restoredThisPass = 0;

    for (const file of tx.files) {
      if (file.revertState === "reverted") {
        revertedFiles.push(file.relativePath);
        continue;
      }

      const { absPath } = await this.resolveAndVerifyProjectPath(file.relativePath);
      const currentContent = await readRegularUtf8FileIfExists(absPath);
      const currentHash = currentContent !== null ? sha256(currentContent) : null;

      // Distinguish an applied edit (including legacy delete entries with verified applied evidence)
      // from an unapplied edit or an ambiguous legacy entry lacking sufficient evidence.
      const evidence = await this.resolveAppliedEvidence(originalTxStatus, file);

      if (evidence.kind !== "applied") {
        const expectedBeforeText =
          file.beforeHash !== null && (await this.hasBlob(file.beforeHash))
            ? await this.readBlob(file.beforeHash)
            : null;
        const conflictDiff = generateUnifiedDiff(
          file.relativePath,
          expectedBeforeText,
          currentContent,
        );

        file.revertState = "conflict_preserved";
        file.conflictDetail = evidence.reason;
        file.conflictDiff = conflictDiff;

        preservedConflictFiles.push({
          relativePath: file.relativePath,
          expectedAfterHash: file.afterHash,
          currentDiskHash: currentHash,
          reason: evidence.reason,
          conflictDiff,
        });
        continue;
      }

      // Interrupted-undo recovery: if the file on disk ALREADY matches beforeHash,
      // recognize it was restored before the previous crash and avoid false conflicts!
      if (currentHash === file.beforeHash && file.beforeHash !== file.afterHash) {
        file.revertState = "reverted";
        file.conflictDetail = undefined;
        file.conflictDiff = undefined;
        revertedFiles.push(file.relativePath);
        await this.saveJournalUnlocked(journal);
        continue;
      }

      // Hash verification:
      // - For write/patch: disk must match the agent's exact post-edit hash (`afterHash`)
      // - For applied delete: `afterHash` is legitimately `null`, so disk must still be absent (`currentHash === null`)
      if (currentHash === file.afterHash) {
        if (file.beforeHash === null) {
          if (currentContent !== null) {
            await fs.unlink(absPath);
          }
        } else {
          const beforeText = await this.readBlob(file.beforeHash);
          await atomicWriteFile(absPath, beforeText);
        }
        restoredThisPass += 1;

        if (onAfterRevertFileHook) {
          await onAfterRevertFileHook(file.relativePath, absPath);
        }

        // Crash test: interrupted AFTER file restored on disk, BEFORE flushing journal
        if (
          faultInjection === "crash_after_first_revert_before_journal_flush" &&
          restoredThisPass === 1
        ) {
          throw new SimulatedCrashError(tx.id, "crash_after_first_revert_before_journal_flush");
        }

        // Verify post-restore hash matches beforeHash (detect concurrent external edit during undo)
        const postRestoreContent = await readRegularUtf8FileIfExists(absPath);
        const postRestoreHash = postRestoreContent !== null ? sha256(postRestoreContent) : null;
        if (postRestoreHash !== file.beforeHash) {
          const beforeText = file.beforeHash !== null ? await this.readBlob(file.beforeHash) : null;
          const conflictDiff = generateUnifiedDiff(file.relativePath, beforeText, postRestoreContent);
          const reason =
            "Concurrent external edit detected immediately after undo restore; preserved live file untouched.";
          file.revertState = "conflict_preserved";
          file.conflictDetail = reason;
          file.conflictDiff = conflictDiff;
          preservedConflictFiles.push({
            relativePath: file.relativePath,
            expectedAfterHash: file.afterHash,
            currentDiskHash: postRestoreHash,
            reason,
            conflictDiff,
          });
        } else {
          file.revertState = "reverted";
          file.conflictDetail = undefined;
          file.conflictDiff = undefined;
          revertedFiles.push(file.relativePath);
        }

        await this.saveJournalUnlocked(journal);

        if (faultInjection === "crash_after_first_revert_write" && restoredThisPass === 1) {
          throw new SimulatedCrashError(tx.id, "crash_after_first_revert_write");
        }
      } else {
        const expectedAfterText =
          file.afterHash !== null ? await this.readBlob(file.afterHash) : null;
        const conflictDiff = generateUnifiedDiff(
          file.relativePath,
          expectedAfterText,
          currentContent,
        );
        const reason =
          file.operation === "delete"
            ? `File was recreated after tracked delete (expected absent, found hash ${currentHash?.slice(0, 10) ?? "none"}). Preserved your recreated file untouched.`
            : `Manual edit detected (expected hash ${file.afterHash?.slice(0, 10) ?? "none"}, found ${currentHash?.slice(0, 10) ?? "deleted"}). Preserved your manual edit untouched.`;

        file.revertState = "conflict_preserved";
        file.conflictDetail = reason;
        file.conflictDiff = conflictDiff;

        preservedConflictFiles.push({
          relativePath: file.relativePath,
          expectedAfterHash: file.afterHash,
          currentDiskHash: currentHash,
          reason,
          conflictDiff,
        });
      }
    }

    let status: RevertReport["status"];
    if (preservedConflictFiles.length === 0) {
      status = "reverted";
      tx.note = `Cleanly reverted all ${revertedFiles.length} file(s).`;
    } else if (revertedFiles.length > 0) {
      status = "partially_reverted";
      tx.note = `Partially reverted: reverted ${revertedFiles.length} file(s), preserved manual edits in ${preservedConflictFiles.length} file(s).`;
    } else {
      status = "conflict_blocked";
      tx.note = `Rollback halted: manual edits detected in all ${preservedConflictFiles.length} file(s); all manual edits preserved.`;
    }

    tx.status = status;
    await this.saveJournalUnlocked(journal);

    return {
      transactionId: tx.id,
      status,
      revertedFiles,
      preservedConflictFiles,
    };
  }

  /**
   * Conflict-safe rollback of a committed, reverting (interrupted undo), apply_conflict,
   * or partially_reverted transaction. NEVER overwrites manual edits (no Force Revert in v1).
   */
  async revertTransaction(
    transactionId: string,
    options?: {
      faultInjection?: FaultInjectionMode;
      onAfterRevertFileHook?: (relativePath: string, absPath: string) => Promise<void>;
    },
  ): Promise<RevertReport> {
    return this.withJournalLock(async () => {
      const journal = await this.loadJournal();
      const tx = journal.transactions.find((t) => t.id === transactionId);
      if (!tx) {
        throw new Error(`Transaction not found: "${transactionId}"`);
      }
      if (tx.status === "prepared") {
        throw new Error(
          `Transaction "${transactionId}" was interrupted before commit. Run crash recovery first.`,
        );
      }
      if (
        tx.status === "reverted" ||
        tx.status === "recovered_no_disk_change" ||
        tx.status === "recovered_reverted"
      ) {
        throw new Error(`Transaction "${transactionId}" is already resolved (${tx.status}).`);
      }

      return this.performRevertUnlocked(
        journal,
        tx,
        options?.faultInjection ?? "none",
        options?.onAfterRevertFileHook,
      );
    });
  }

  /**
   * Lists regular files inside the approved project root (excluding `.flight-recorder`, `.git`, `node_modules`).
   * Skips symlinks cleanly.
   */
  async listProjectFiles(): Promise<Array<{ relativePath: string; hash: string; bytes: number }>> {
    await this.ensureInitialized();
    const realRoot = await fs.realpath(this.projectRoot);
    const results: Array<{ relativePath: string; hash: string; bytes: number }> = [];

    const walk = async (dir: string, prefix: string) => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (
          entry.name.toLowerCase() === ".flight-recorder" ||
          entry.name === "node_modules" ||
          entry.name === ".git"
        ) {
          continue;
        }
        if (entry.isSymbolicLink()) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, rel);
        } else if (entry.isFile()) {
          const buf = await fs.readFile(full);
          results.push({
            relativePath: rel,
            hash: sha256(buf),
            bytes: buf.byteLength,
          });
        }
      }
    };

    await walk(realRoot, "");
    return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }
}
