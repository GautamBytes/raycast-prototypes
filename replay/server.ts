import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { run as log } from "./log";
import { run as flight } from "./flight";
import { run as context } from "./context";
import { run as automation } from "./automation";
import { run as flow } from "./flow";

const tasks = { log, flight, context, automation, flow };
const port = Number(process.env.PORT ?? 4567);
const host = "127.0.0.1";
const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
};
let active = false;
createServer(async (req, res) => {
  const uri = req.url || "/";
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
  );
  if (req.headers.host !== host + ":" + port) return res.writeHead(403).end();
  try {
    if (req.method === "GET" && Object.hasOwn(assets, uri)) {
      const [file, mime] = assets[uri as keyof typeof assets];
      res.setHeader("Content-Type", mime);
      return res.end(await readFile(join(__dirname, file)));
    }
    const match = /^\/run\/(log|flight|context|automation|flow)\/(before|after)$/.exec(uri);
    if (!match || req.method !== "POST") return res.writeHead(404).end();
    if (req.headers.origin !== "http://" + req.headers.host || req.headers["x-replay"] !== "fixture") {
      return res.writeHead(403).end();
    }
    if (active) return res.writeHead(409).end();
    const dir = await mkdtemp(join(tmpdir(), "raycast-workflow-"));
    active = true;
    try {
      const result = await tasks[match[1] as keyof typeof tasks](match[2] as "before" | "after", dir);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } finally {
      active = false;
      await rm(dir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500).end("Could not run local sample.");
  }
}).listen(port, host, () => console.log("Raycast walkthrough at http://" + host + ":" + port));
