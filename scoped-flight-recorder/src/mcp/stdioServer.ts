import readline from "node:readline";
import { getDefaultConfiguredRoot } from "../core/journal";
import { FlightRecorderMcpServer, type JsonRpcRequest } from "./mcpHandler";

/**
 * Pure JSON-RPC 2.0 MCP stdio transport.
 * IMPORTANT: stdout carries ONLY newline-delimited JSON-RPC protocol messages.
 * Launch directly (never via noisy `npm run` without `--silent`):
 *   ./node_modules/.bin/tsx src/mcp/stdioServer.ts /path/to/project
 */
const projectRoot =
  process.env.FLIGHT_RECORDER_PROJECT_ROOT || process.argv[2] || getDefaultConfiguredRoot();
const server = new FlightRecorderMcpServer(projectRoot);

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

// Serialize inbound requests in arrival order so stdout responses remain deterministic
let chain: Promise<void> = Promise.resolve();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  chain = chain.then(async () => {
    try {
      const req = JSON.parse(trimmed) as JsonRpcRequest;
      const res = await server.handleRequest(req);
      if (res) {
        process.stdout.write(`${JSON.stringify(res)}\n`);
      }
    } catch (err) {
      const parseErr = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: err instanceof Error ? err.message : "Parse error",
        },
      };
      process.stdout.write(`${JSON.stringify(parseErr)}\n`);
    }
  });
});
