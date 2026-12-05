import { z } from "zod";
import { FlightRecorderJournal, type PlannedFileEdit } from "../core/journal";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const EditItemSchema = z.object({
  relativePath: z.string().min(1),
  operation: z.enum(["write", "patch", "delete"]),
  content: z.string().optional(),
  find: z.string().optional(),
  replace: z.string().optional(),
});

const ApplyEditsArgsSchema = z.object({
  agentName: z.string().min(1).default("mcp-agent"),
  summary: z.string().min(1),
  edits: z.array(EditItemSchema).min(1),
});

const ReadFileArgsSchema = z.object({
  relativePath: z.string().min(1),
});

const WriteFileArgsSchema = z.object({
  agentName: z.string().min(1).default("mcp-agent"),
  summary: z.string().min(1).default("Write file"),
  relativePath: z.string().min(1),
  content: z.string(),
});

const PatchFileArgsSchema = z.object({
  agentName: z.string().min(1).default("mcp-agent"),
  summary: z.string().min(1).default("Patch file"),
  relativePath: z.string().min(1),
  find: z.string().min(1),
  replace: z.string(),
});

const DeleteFileArgsSchema = z.object({
  agentName: z.string().min(1).default("mcp-agent"),
  summary: z.string().min(1).default("Delete file"),
  relativePath: z.string().min(1),
});

export const MCP_TOOLS = [
  {
    name: "list_files",
    description: "List regular project files and their current SHA-256 hashes (read-only).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "read_file",
    description: "Read a regular UTF-8 text file inside the approved project root (rejects symlinks and .flight-recorder).",
    inputSchema: {
      type: "object",
      required: ["relativePath"],
      properties: {
        relativePath: { type: "string", description: "Relative path inside project root" },
      },
    },
  },
  {
    name: "apply_edits",
    description:
      "Journal and apply one or more regular UTF-8 file edits (write, patch, delete) inside the approved project root with crash-safe WAL snapshots and post-write hash verification.",
    inputSchema: {
      type: "object",
      required: ["summary", "edits"],
      properties: {
        agentName: { type: "string" },
        summary: { type: "string" },
        edits: {
          type: "array",
          items: {
            type: "object",
            required: ["relativePath", "operation"],
            properties: {
              relativePath: { type: "string" },
              operation: { type: "string", enum: ["write", "patch", "delete"] },
              content: { type: "string" },
              find: { type: "string" },
              replace: { type: "string" },
            },
          },
        },
      },
    },
  },
  {
    name: "write_file",
    description: "Journal and write a single regular UTF-8 text file inside the approved project root.",
    inputSchema: {
      type: "object",
      required: ["relativePath", "content"],
      properties: {
        agentName: { type: "string" },
        summary: { type: "string" },
        relativePath: { type: "string" },
        content: { type: "string" },
      },
    },
  },
  {
    name: "patch_file",
    description: "Journal and apply a targeted string replacement to a regular UTF-8 file inside the approved project root.",
    inputSchema: {
      type: "object",
      required: ["relativePath", "find", "replace"],
      properties: {
        agentName: { type: "string" },
        summary: { type: "string" },
        relativePath: { type: "string" },
        find: { type: "string" },
        replace: { type: "string" },
      },
    },
  },
  {
    name: "delete_file",
    description: "Journal pre-image snapshot and delete a regular UTF-8 file inside the approved project root.",
    inputSchema: {
      type: "object",
      required: ["relativePath"],
      properties: {
        agentName: { type: "string" },
        summary: { type: "string" },
        relativePath: { type: "string" },
      },
    },
  },
] as const;

export class FlightRecorderMcpServer {
  readonly journal: FlightRecorderJournal;

  constructor(projectRoot: string) {
    this.journal = new FlightRecorderJournal(projectRoot);
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    if (req.id === undefined) {
      return null;
    }

    try {
      switch (req.method) {
        case "initialize": {
          await this.journal.ensureInitialized();
          await this.journal.recoverInterruptedTransactions();
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              protocolVersion: "2024-11-05",
              serverInfo: {
                name: "raycast-scoped-flight-recorder",
                version: "1.1.0",
              },
              capabilities: {
                tools: {},
              },
            },
          };
        }

        case "tools/list": {
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              tools: MCP_TOOLS,
            },
          };
        }

        case "tools/call": {
          const toolName = typeof req.params?.name === "string" ? req.params.name : "";
          const rawArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
          const toolResult = await this.dispatchTool(toolName, rawArgs);
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify(toolResult, null, 2) }],
            },
          };
        }

        default:
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: {
              code: -32601,
              message: `Method not found: ${req.method}`,
            },
          };
      }
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  private async dispatchTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "list_files": {
        const files = await this.journal.listProjectFiles();
        return { projectRoot: this.journal.projectRoot, files };
      }

      case "read_file": {
        const parsed = ReadFileArgsSchema.parse(args);
        const { relativePath, content, hash } = await this.journal.readTrackedFile(parsed.relativePath);
        return { relativePath, hash, content };
      }

      case "apply_edits": {
        const parsed = ApplyEditsArgsSchema.parse(args);
        const tx = await this.journal.executeTrackedEdits({
          agentName: parsed.agentName,
          summary: parsed.summary,
          toolName: "apply_edits",
          edits: parsed.edits as PlannedFileEdit[],
        });
        return {
          transactionId: tx.id,
          status: tx.status,
          note: tx.note,
          filesModified: tx.files.map((f) => ({
            relativePath: f.relativePath,
            operation: f.operation,
            beforeHash: f.beforeHash,
            afterHash: f.afterHash,
            revertState: f.revertState,
            conflictDetail: f.conflictDetail,
          })),
        };
      }

      case "write_file": {
        const parsed = WriteFileArgsSchema.parse(args);
        const tx = await this.journal.executeTrackedEdits({
          agentName: parsed.agentName,
          summary: parsed.summary,
          toolName: "write_file",
          edits: [{ relativePath: parsed.relativePath, operation: "write", content: parsed.content }],
        });
        return {
          transactionId: tx.id,
          status: tx.status,
          relativePath: tx.files[0].relativePath,
          conflictDetail: tx.files[0].conflictDetail,
        };
      }

      case "patch_file": {
        const parsed = PatchFileArgsSchema.parse(args);
        const tx = await this.journal.executeTrackedEdits({
          agentName: parsed.agentName,
          summary: parsed.summary,
          toolName: "patch_file",
          edits: [
            {
              relativePath: parsed.relativePath,
              operation: "patch",
              find: parsed.find,
              replace: parsed.replace,
            },
          ],
        });
        return {
          transactionId: tx.id,
          status: tx.status,
          relativePath: tx.files[0].relativePath,
          conflictDetail: tx.files[0].conflictDetail,
        };
      }

      case "delete_file": {
        const parsed = DeleteFileArgsSchema.parse(args);
        const tx = await this.journal.executeTrackedEdits({
          agentName: parsed.agentName,
          summary: parsed.summary,
          toolName: "delete_file",
          edits: [{ relativePath: parsed.relativePath, operation: "delete" }],
        });
        return {
          transactionId: tx.id,
          status: tx.status,
          relativePath: tx.files[0].relativePath,
          conflictDetail: tx.files[0].conflictDetail,
        };
      }

      default:
        throw new Error(`Unknown MCP tool: "${name}"`);
    }
  }
}
