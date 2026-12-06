import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { BuiltContextPayload } from "./contextReviewer";
import {
  verifyRectIsOpaqueMask,
  verifyRegionPixelsIdentical,
  type PixelRect,
} from "./pngCodec";

export type ScreenshotMaskStatus =
  | "verified_masked"
  | "unchecked_image"
  | "failed_masking"
  | "dropped";

export interface ReceiverVerificationExpectation {
  forbiddenValues: string[];
  requiredContextSubstrings: string[];
  /** Explicitly selected/known secret bounding boxes to verify in the received PNG. */
  maskedImageRects?: PixelRect[];
  originalScreenshotPng?: Buffer;
  intactImageContextRect?: PixelRect;
}

export interface ReceiverAuditVerdict {
  runId: string;
  receivedAt: string;
  endpointUrl: string;
  httpStatus: number;
  rawBodyBytes: number;
  includedSourceIds: string[];
  droppedSourceIds: string[];
  /** Exact count of forbidden secret occurrences found in the received text JSON body. */
  secretOccurrencesInRawBody: number;
  screenshotIncluded: boolean;
  screenshotBytesReceived: number;
  screenshotSha256: string | null;
  /** Explicitly distinguishes verified masking, unchecked custom images, failed masking, and dropped images. */
  screenshotMaskStatus: ScreenshotMaskStatus;
  /** True only when `screenshotMaskStatus === "verified_masked"`, false on failed/unchecked, null when dropped. */
  screenshotMaskedVerified: boolean | null;
  screenshotContextPixelsIntact: boolean | null;
  requiredContextFound: Array<{ substring: string; present: boolean }>;
  failureReasons: string[];
  allChecksPassed: boolean;
  /** Distinct per-run directory holding only this run's saved receiver artifacts. */
  evidenceDir: string | null;
  savedPayloadPath: string | null;
  savedScreenshotPath: string | null;
}

export interface IndependentLocalReceiverHandle {
  url: string;
  getReceivedRequests: () => Array<{
    rawBody: string;
    payload: BuiltContextPayload;
    decodedPng: Buffer | null;
  }>;
  close: () => Promise<void>;
}

export function getDefaultReceiverOutputDir(): string {
  return path.join(os.homedir(), "Downloads", "Raycast-Review-Context");
}

export function resolveSafeOutputFile(baseDir: string, filename: string): string {
  if (
    !filename ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("\0") ||
    /^[a-zA-Z]:/.test(filename) ||
    !/^[a-zA-Z0-9._-]+$/.test(filename)
  ) {
    throw new Error(`Unsafe output filename rejected: "${filename}"`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, filename);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Output path escapes allowed directory: "${filename}"`);
  }
  return resolvedTarget;
}

async function atomicWrite(targetPath: string, data: Buffer | string): Promise<void> {
  const tempPath = `${targetPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tempPath, data);
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Starts a genuine independent loopback-only (`127.0.0.1`) HTTP receiver that accepts
 * the final built context payload, records the exact bytes received over HTTP, and
 * never transmits anything off-machine.
 */
export async function startIndependentLocalReceiver(): Promise<IndependentLocalReceiverHandle> {
  const received: Array<{
    rawBody: string;
    payload: BuiltContextPayload;
    decodedPng: Buffer | null;
  }> = [];

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/receive-context") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Not found" }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const payload = JSON.parse(rawBody) as BuiltContextPayload;
        const decodedPng = payload.screenshot?.base64Png
          ? Buffer.from(payload.screenshot.base64Png, "base64")
          : null;
        received.push({ rawBody, payload, decodedPng });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            receivedBytes: Buffer.byteLength(rawBody, "utf8"),
            screenshotBytes: decodedPng?.length ?? 0,
            textSourceCount: payload.textSources.length,
          }),
        );
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind local receiver on 127.0.0.1");
  }
  const url = `http://127.0.0.1:${addr.port}/receive-context`;

  return {
    url,
    getReceivedRequests: () => [...received],
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function postJsonLocal(url: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
      reject(new Error(`Refused non-loopback receiver host "${parsed.hostname}"`));
      return;
    }
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: parsed.pathname,
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body, "utf8"),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

/**
 * Sends the built payload over loopback HTTP to an independent local receiver, audits the
 * EXACT bytes received (both text body and decoded PNG pixels), and persists this run's
 * artifacts inside a distinct per-run directory (`<outputDir>/<runId>/`).
 */
export async function deliverAndVerifyPayload(params: {
  payload: BuiltContextPayload;
  expectation: ReceiverVerificationExpectation;
  outputDir?: string;
  receiverHandle?: IndependentLocalReceiverHandle;
}): Promise<ReceiverAuditVerdict> {
  const ownsReceiver = !params.receiverHandle;
  const receiver = params.receiverHandle ?? (await startIndependentLocalReceiver());
  const runId = `run_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  try {
    const bodyText = JSON.stringify(params.payload);
    const httpRes = await postJsonLocal(receiver.url, bodyText);
    const allReceived = receiver.getReceivedRequests();
    const last = allReceived[allReceived.length - 1];
    if (!last) {
      throw new Error("Independent local receiver did not record the submitted payload.");
    }

    let secretOccurrencesInRawBody = 0;
    for (const secret of params.expectation.forbiddenValues) {
      if (!secret) continue;
      let idx = 0;
      while ((idx = last.rawBody.indexOf(secret, idx)) !== -1) {
        secretOccurrencesInRawBody += 1;
        idx += secret.length;
      }
    }

    const joinedText = last.payload.textSources.map((s) => s.content).join("\n");
    const requiredContextFound = params.expectation.requiredContextSubstrings.map((substring) => ({
      substring,
      present: joinedText.includes(substring),
    }));

    const screenshotIncluded = Boolean(last.decodedPng);
    let screenshotMaskStatus: ScreenshotMaskStatus = "dropped";
    let screenshotMaskedVerified: boolean | null = null;
    let screenshotContextPixelsIntact: boolean | null = null;
    const failureReasons: string[] = [];

    if (httpRes.status !== 200) {
      failureReasons.push(`Receiver returned unexpected HTTP status ${httpRes.status}.`);
    }
    if (secretOccurrencesInRawBody > 0) {
      failureReasons.push(
        `Received text payload still contains ${secretOccurrencesInRawBody} known secret occurrence(s).`,
      );
    }

    for (const reqCtx of requiredContextFound) {
      if (!reqCtx.present) {
        failureReasons.push(`Expected debugging context missing from received text: "${reqCtx.substring}".`);
      }
    }

    if (last.decodedPng) {
      const rects = params.expectation.maskedImageRects ?? [];
      if (rects.length === 0) {
        // Custom/unmarked screenshot: this prototype has no supported way to mark regions on
        // arbitrary custom images, so an included custom screenshot CANNOT pass verification.
        screenshotMaskStatus = "unchecked_image";
        screenshotMaskedVerified = false;
        failureReasons.push(
          "Screenshot is unchecked: custom images have no selected mask regions in this prototype. Drop the screenshot before sending to pass verification.",
        );
      } else {
        const allRectsMasked = rects.every((rect) =>
          verifyRectIsOpaqueMask(last.decodedPng!, rect),
        );
        if (allRectsMasked) {
          screenshotMaskStatus = "verified_masked";
          screenshotMaskedVerified = true;
        } else {
          screenshotMaskStatus = "failed_masking";
          screenshotMaskedVerified = false;
          failureReasons.push(
            "Screenshot masking failed: unmasked pixels remain inside the secret bounding box.",
          );
        }
      }

      if (params.expectation.originalScreenshotPng && params.expectation.intactImageContextRect) {
        screenshotContextPixelsIntact = verifyRegionPixelsIdentical(
          params.expectation.originalScreenshotPng,
          last.decodedPng,
          params.expectation.intactImageContextRect,
        );
        if (!screenshotContextPixelsIntact) {
          failureReasons.push("Surrounding debugging context pixels in the screenshot were modified.");
        }
      }
    } else {
      screenshotMaskStatus = "dropped";
      screenshotMaskedVerified = null;
    }

    const allChecksPassed = failureReasons.length === 0;

    let evidenceDir: string | null = null;
    let savedPayloadPath: string | null = null;
    let savedScreenshotPath: string | null = null;

    if (params.outputDir) {
      const baseDir = path.resolve(params.outputDir);
      const runDir = resolveSafeOutputFile(baseDir, runId);
      await fs.mkdir(runDir, { recursive: true });
      evidenceDir = runDir;

      const payloadFile = resolveSafeOutputFile(runDir, "received-payload.json");
      const summaryCopy = {
        runId,
        verification: {
          allChecksPassed,
          secretOccurrencesInReceivedText: secretOccurrencesInRawBody,
          screenshotMaskStatus,
          screenshotContextPixelsIntact,
          failureReasons,
        },
        payload: {
          ...last.payload,
          screenshot: last.payload.screenshot
            ? {
                ...last.payload.screenshot,
                base64Png: `<omitted ${last.payload.screenshot.byteLength} PNG bytes; saved separately as received-screenshot.png>`,
              }
            : null,
        },
      };
      await atomicWrite(payloadFile, JSON.stringify(summaryCopy, null, 2) + "\n");
      savedPayloadPath = payloadFile;

      if (last.decodedPng) {
        const pngFile = resolveSafeOutputFile(runDir, "received-screenshot.png");
        await atomicWrite(pngFile, last.decodedPng);
        savedScreenshotPath = pngFile;
      }
    }

    return {
      runId,
      receivedAt: new Date().toISOString(),
      endpointUrl: receiver.url,
      httpStatus: httpRes.status,
      rawBodyBytes: Buffer.byteLength(last.rawBody, "utf8"),
      includedSourceIds: last.payload.includedSourceIds,
      droppedSourceIds: last.payload.droppedSourceIds,
      secretOccurrencesInRawBody,
      screenshotIncluded,
      screenshotBytesReceived: last.decodedPng?.length ?? 0,
      screenshotSha256: last.payload.screenshot?.sha256 ?? null,
      screenshotMaskStatus,
      screenshotMaskedVerified,
      screenshotContextPixelsIntact,
      requiredContextFound,
      failureReasons,
      allChecksPassed,
      evidenceDir,
      savedPayloadPath,
      savedScreenshotPath,
    };
  } finally {
    if (ownsReceiver) {
      await receiver.close();
    }
  }
}
