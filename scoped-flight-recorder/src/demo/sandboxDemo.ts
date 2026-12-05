import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FlightRecorderJournal, SimulatedCrashError } from "../core/journal";
import { FlightRecorderMcpServer } from "../mcp/mcpHandler";

const DEMO_OWNER_SENTINEL = ".flight-recorder-demo-owner.json";
const DEMO_OWNER_MARKER = "raycast-scoped-flight-recorder-demo-v1";

const INITIAL_DEMO_FILES: Record<string, string> = {
  "src/config.ts": `export const API_CONFIG = {
  timeoutMs: 3000,
  retries: 2,
  region: "us-east-1",
};
`,
  "src/rateLimit.ts": `export const RATE_LIMIT = {
  windowSec: 60,
  maxRequests: 100,
  burst: 20,
};
`,
  "src/handler.ts": `import { API_CONFIG } from "./config";

export function handleCheckout(orderId: string): string {
  return \`Processing \${orderId} with timeout \${API_CONFIG.timeoutMs}ms\`;
}
`,
};

/**
 * Isolated scratch directory owned EXCLUSIVELY by the bundled demo.
 * Completely decoupled from any user-configured projectRoot.
 */
export function getIsolatedDemoSandboxRoot(): string {
  return path.join(os.tmpdir(), "raycast-flight-recorder-demo-sandbox");
}

async function isDemoOwnedDirectory(dir: string): Promise<boolean> {
  try {
    const raw = await fs.readFile(path.join(dir, DEMO_OWNER_SENTINEL), "utf8");
    const parsed = JSON.parse(raw) as { marker?: string; demoOwned?: boolean };
    return parsed.demoOwned === true && parsed.marker === DEMO_OWNER_MARKER;
  } catch {
    return false;
  }
}

async function directoryExists(dir: string): Promise<boolean> {
  try {
    await fs.lstat(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates or resets ONLY a scratch directory explicitly created and owned by the demo.
 * Refuses to delete, seed, or modify any existing non-demo-owned directory (even if empty
 * or containing only ignored files like `.git`).
 */
export async function resetDemoSandbox(demoRoot: string = getIsolatedDemoSandboxRoot()): Promise<string> {
  const resolved = path.resolve(demoRoot);
  const exists = await directoryExists(resolved);

  if (exists) {
    const owned = await isDemoOwnedDirectory(resolved);
    if (!owned) {
      throw new Error(
        `Refused to reset "${resolved}": directory is not owned by the Flight Recorder demo (missing ${DEMO_OWNER_SENTINEL}). User-configured projects are never reset or auto-seeded.`,
      );
    }
    await fs.rm(resolved, { recursive: true, force: true });
  }

  await fs.mkdir(resolved, { recursive: true });
  await fs.writeFile(
    path.join(resolved, DEMO_OWNER_SENTINEL),
    JSON.stringify({ demoOwned: true, marker: DEMO_OWNER_MARKER, createdAt: new Date().toISOString() }, null, 2) +
      "\n",
    "utf8",
  );

  for (const [rel, content] of Object.entries(INITIAL_DEMO_FILES)) {
    const abs = path.join(resolved, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, "utf8");
  }

  const journal = new FlightRecorderJournal(resolved);
  await journal.ensureInitialized();
  return resolved;
}

/**
 * Ensures the isolated demo scratch directory exists (never touches a user-selected directory).
 */
export async function ensureIsolatedDemoSandbox(demoRoot: string = getIsolatedDemoSandboxRoot()): Promise<string> {
  const resolved = path.resolve(demoRoot);
  const exists = await directoryExists(resolved);
  if (!exists) {
    return resetDemoSandbox(resolved);
  }
  const owned = await isDemoOwnedDirectory(resolved);
  if (!owned) {
    throw new Error(
      `Refused to initialize demo in "${resolved}": existing directory is not demo-owned.`,
    );
  }
  return resolved;
}

/**
 * Bundled demo helper: invokes FlightRecorderMcpServer.handleRequest IN-PROCESS
 * against the isolated demo scratch directory (see stdioServer.ts & tests for real stdio subprocess transport).
 */
export async function runInProcessDemoThreeFileTurn(
  demoRoot: string = getIsolatedDemoSandboxRoot(),
): Promise<string> {
  const verifiedDemoRoot = await ensureIsolatedDemoSandbox(demoRoot);
  const mcp = new FlightRecorderMcpServer(verifiedDemoRoot);
  const res = await mcp.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "apply_edits",
      arguments: {
        agentName: "demo-agent (in-process MCP handler)",
        summary: "Increase checkout timeout, raise rate limit, and add retry header",
        edits: [
          {
            relativePath: "src/config.ts",
            operation: "patch",
            find: "timeoutMs: 3000,",
            replace: "timeoutMs: 8000,",
          },
          {
            relativePath: "src/rateLimit.ts",
            operation: "patch",
            find: "maxRequests: 100,",
            replace: "maxRequests: 250,",
          },
          {
            relativePath: "src/handler.ts",
            operation: "patch",
            find: "return `Processing ${orderId} with timeout ${API_CONFIG.timeoutMs}ms`;",
            replace:
              "return `[retry-safe] Processing ${orderId} with timeout ${API_CONFIG.timeoutMs}ms`;",
          },
        ],
      },
    },
  });

  if (!res || res.error) {
    throw new Error(res?.error?.message ?? "In-process MCP apply_edits failed");
  }
  const text = (res.result as { content: Array<{ text: string }> }).content[0].text;
  const parsed = JSON.parse(text) as { transactionId: string };
  return parsed.transactionId;
}

/**
 * Simulates an out-of-band manual developer edit inside the isolated demo scratch directory ONLY.
 */
export async function simulateDemoManualEditOnHandler(
  demoRoot: string = getIsolatedDemoSandboxRoot(),
): Promise<string> {
  const verifiedDemoRoot = await ensureIsolatedDemoSandbox(demoRoot);
  const target = path.join(verifiedDemoRoot, "src/handler.ts");
  const current = await fs.readFile(target, "utf8");
  const updated = `${current}\n// Manual developer note: keep custom audit log before shipping\n`;
  await fs.writeFile(target, updated, "utf8");
  return "src/handler.ts";
}

/**
 * Simulates a crash strictly BETWEEN writing the `prepared` WAL journal entry
 * and changing the file on disk — strictly inside the isolated demo scratch directory.
 */
export async function simulateDemoInterruptedJournalWrite(
  demoRoot: string = getIsolatedDemoSandboxRoot(),
): Promise<string> {
  const verifiedDemoRoot = await ensureIsolatedDemoSandbox(demoRoot);
  const journal = new FlightRecorderJournal(verifiedDemoRoot);
  try {
    await journal.executeTrackedEdits({
      agentName: "demo-agent (in-process crash test)",
      summary: "Update region to eu-central-1 (interrupted before file write)",
      toolName: "patch_file",
      edits: [
        {
          relativePath: "src/config.ts",
          operation: "patch",
          find: 'region: "us-east-1",',
          replace: 'region: "eu-central-1",',
        },
      ],
      faultInjection: "crash_after_journal_prepare",
    });
    return "unexpected";
  } catch (err) {
    if (err instanceof SimulatedCrashError) {
      return err.transactionId;
    }
    throw err;
  }
}
