# Scoped Flight Recorder

A transactional local MCP `stdio` file-edit server, 2-phase WAL journal, and Raycast UI for SHA-256 conflict-aware Undo scoped strictly to **one approved local project root**.

## Fresh Checkout Setup & Verification

Requires Node.js `22.23.4` (see root `.nvmrc`).

```bash
npm ci
npm test
npm run typecheck
npm run build -- --output ./dist
```

## Explicit Scope & Remaining Limits

- **Tracked & reversible:** Regular UTF-8 text files modified via our MCP tools (`apply_edits`, `write_file`, `patch_file`, `delete_file`) inside the verified `realpath` of the approved project root.
- **Rejected at filesystem access:** Symlinks (target or ancestor), directories/special files, NUL-byte binaries, path traversal, and any `.flight-recorder` internal path.
- **Metadata & concurrency limits:** Snapshots track file content only (POSIX mode bits, xattrs, and timestamps are not snapshotted). A cross-process advisory lock (`.flight-recorder/journal.lock`) serializes edits, Undo, and recovery between our MCP server and the Raycast UI. Simultaneous writes by uncoordinated external editors cannot be atomically prevented by POSIX file operations; pre-write and post-write SHA-256 checks detect conflicts when observed and preserve manual edits rather than overwriting them (there is no `Force Revert` in v1).
- **Demo isolation:** The bundled in-process demo operates exclusively on an isolated scratch directory marked with `.flight-recorder-demo-owner.json`. A user-selected project root is never auto-seeded or reset.

## Launching the MCP `stdio` Server (Protocol-Only `stdout`)

Launch directly without `npm run` banner noise so `stdout` carries only newline-delimited JSON-RPC 2.0 messages:

```bash
./node_modules/.bin/tsx src/mcp/stdioServer.ts /path/to/disposable/project
```

## Shortest Reproducible Native Demo (Verified on macOS)

Verified on macOS against a disposable dirty git project root with a real local MCP `stdio` server and separate MCP client:

1. Create a disposable 3-file project (e.g., `/tmp/flight-recorder-demo-project` containing `src/config.ts`, `src/rateLimit.ts`, `src/handler.ts`, plus pre-existing uncommitted local edits), start `./node_modules/.bin/tsx src/mcp/stdioServer.ts /tmp/flight-recorder-demo-project`, and apply a 3-file `apply_edits` turn from a separate MCP client.
2. Manually edit `src/handler.ts` out-of-band on disk after the MCP turn commits.
3. Start Raycast dev mode:
   ```bash
   npm run dev
   ```
4. In Raycast, search **`Open Flight Recorder`** → **`⌘K`** → **`Configure Extension`** (`⌥⌘,`) → set **Scoped Project Root** = `/tmp/flight-recorder-demo-project`.
5. Open **`Open Flight Recorder`** (`↩`) → inspect the 3-file diff → press **`⌘Z`** (**Revert Tracked Files (Preserve Manual Edits)**).
6. Verify in Raycast and on disk:
   - Status updates to **`Partially reverted`** with `src/handler.ts` flagged as `conflict_preserved` and a conflict diff shown.
   - `src/config.ts` and `src/rateLimit.ts` return byte-for-byte to their pre-transaction state (preserving pre-existing uncommitted edits).
   - `src/handler.ts` retains the manual edit byte-for-byte.
