import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildReviewedContextPayload,
  createCustomScreenAwarenessSession,
  detectRedactionTargets,
} from "../src/core/contextReviewer";
import {
  deliverAndVerifyPayload,
  resolveSafeOutputFile,
  startIndependentLocalReceiver,
} from "../src/core/localReceiver";
import { verifyRectIsOpaqueMask } from "../src/core/pngCodec";
import {
  createDefaultScreenAwarenessSession,
  DEMO_KEY_IMAGE_RECT,
  DEMO_PASTED_LOGS,
  DEMO_SURROUNDING_CONTEXT_RECT,
  DEMO_SYNTHETIC_API_KEY,
} from "../src/fixtures/debugSessionFixture";

describe("Review Context Before Sending — Cross-Source Redaction & Independent Receiver Proof", () => {
  it("proves unredacted baseline fails masking (failed_masking) and leaks secret in text", async () => {
    const session = createDefaultScreenAwarenessSession();
    const targets = detectRedactionTargets({
      sources: session.sources,
      knownImageRegionsByValue: session.knownImageRegionsByValue,
    });
    expect(targets).toHaveLength(1);
    expect(targets[0].value).toBe(DEMO_SYNTHETIC_API_KEY);
    expect(targets[0].foundInTextSourceIds).toContain("src_pasted_logs");
    expect(targets[0].imageRegions).toEqual([DEMO_KEY_IMAGE_RECT]);

    expect(verifyRectIsOpaqueMask(session.screenshotPng, DEMO_KEY_IMAGE_RECT)).toBe(false);
    const unredactedPayload = buildReviewedContextPayload({
      sources: session.sources,
      redactions: targets,
    });
    const verdict = await deliverAndVerifyPayload({
      payload: unredactedPayload,
      expectation: {
        forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
        requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu"],
        maskedImageRects: [DEMO_KEY_IMAGE_RECT],
        originalScreenshotPng: session.screenshotPng,
        intactImageContextRect: DEMO_SURROUNDING_CONTEXT_RECT,
      },
    });
    expect(verdict.allChecksPassed).toBe(false);
    expect(verdict.secretOccurrencesInRawBody).toBe(1);
    expect(verdict.screenshotMaskStatus).toBe("failed_masking");
    expect(verdict.screenshotMaskedVerified).toBe(false);
  });

  it("redacts the synthetic API key ONCE across screenshot and pasted logs, and proves an independent loopback HTTP receiver gets neither copy while surrounding debug context survives", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "review-context-receiver-"));
    const receiver = await startIndependentLocalReceiver();
    try {
      const session = createDefaultScreenAwarenessSession();
      const targets = detectRedactionTargets({
        sources: session.sources,
        knownImageRegionsByValue: session.knownImageRegionsByValue,
      });
      targets[0].enabled = true;

      const reviewedPayload = buildReviewedContextPayload({
        sources: session.sources,
        redactions: targets,
      });

      const verdict = await deliverAndVerifyPayload({
        payload: reviewedPayload,
        receiverHandle: receiver,
        outputDir: tmpDir,
        expectation: {
          forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
          requiredContextSubstrings: [
            "POST /v1/checkout -> 502 Bad Gateway",
            "tr_9941_eu",
            "payments-api",
            "stripe_gateway_timeout_5002ms",
          ],
          maskedImageRects: [DEMO_KEY_IMAGE_RECT],
          originalScreenshotPng: session.screenshotPng,
          intactImageContextRect: DEMO_SURROUNDING_CONTEXT_RECT,
        },
      });

      expect(verdict.httpStatus).toBe(200);
      expect(verdict.allChecksPassed).toBe(true);
      expect(verdict.secretOccurrencesInRawBody).toBe(0);
      expect(verdict.screenshotIncluded).toBe(true);
      expect(verdict.screenshotMaskStatus).toBe("verified_masked");
      expect(verdict.screenshotMaskedVerified).toBe(true);
      expect(verdict.screenshotContextPixelsIntact).toBe(true);
      expect(verdict.requiredContextFound.every((c) => c.present)).toBe(true);

      const received = receiver.getReceivedRequests();
      expect(received).toHaveLength(1);
      expect(received[0].rawBody).not.toContain(DEMO_SYNTHETIC_API_KEY);
      expect(received[0].rawBody).toContain("[REDACTED_SECRET_1]");
      expect(received[0].rawBody).toContain("502 Bad Gateway");
      expect(received[0].decodedPng).not.toBeNull();
      expect(verifyRectIsOpaqueMask(received[0].decodedPng!, DEMO_KEY_IMAGE_RECT)).toBe(true);

      expect(verdict.evidenceDir).not.toBeNull();
      expect(verdict.savedPayloadPath).not.toBeNull();
      expect(verdict.savedScreenshotPath).not.toBeNull();
      const savedJson = await fs.readFile(verdict.savedPayloadPath!, "utf8");
      expect(savedJson).not.toContain(DEMO_SYNTHETIC_API_KEY);
      const savedPng = await fs.readFile(verdict.savedScreenshotPath!);
      expect(verifyRectIsOpaqueMask(savedPng, DEMO_KEY_IMAGE_RECT)).toBe(true);
    } finally {
      await receiver.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("regression #1: custom-input PNG with pasted logs fails as unchecked_image even after text redaction, and passes only once the custom image is dropped", async () => {
    const fixturePngPath = path.resolve(__dirname, "../fixtures/debug-screen.png");
    const customSession = await createCustomScreenAwarenessSession({
      screenshotPath: fixturePngPath,
      pastedLogs: DEMO_PASTED_LOGS,
      selectedText: "POST /v1/checkout -> 502 Bad Gateway",
    });

    // Enable text redaction (mirrors pressing ⌘R in the UI)
    customSession.redactions.forEach((r) => {
      r.enabled = true;
    });

    const payloadWithCustomImage = buildReviewedContextPayload({
      sources: customSession.sources,
      redactions: customSession.redactions,
    });

    // Receiver gets original unmasked PNG byte-for-byte -> MUST NOT pass verification!
    const failedVerdict = await deliverAndVerifyPayload({
      payload: payloadWithCustomImage,
      expectation: {
        forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
        requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu"],
        maskedImageRects: [], // custom images have no selected mask regions
      },
    });

    expect(failedVerdict.secretOccurrencesInRawBody).toBe(0);
    expect(failedVerdict.screenshotIncluded).toBe(true);
    expect(failedVerdict.screenshotMaskStatus).toBe("unchecked_image");
    expect(failedVerdict.screenshotMaskedVerified).toBe(false);
    expect(failedVerdict.allChecksPassed).toBe(false);
    expect(failedVerdict.failureReasons.join(" ")).toContain("Drop the screenshot");

    // Dropping the custom image allows the text-only payload to pass cleanly
    const sourcesWithoutImage = customSession.sources.map((s) =>
      s.kind === "screenshot" ? { ...s, included: false } : s,
    );
    const droppedPayload = buildReviewedContextPayload({
      sources: sourcesWithoutImage,
      redactions: customSession.redactions,
    });
    const passedVerdict = await deliverAndVerifyPayload({
      payload: droppedPayload,
      expectation: {
        forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
        requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu"],
        maskedImageRects: [],
      },
    });

    expect(passedVerdict.allChecksPassed).toBe(true);
    expect(passedVerdict.screenshotIncluded).toBe(false);
    expect(passedVerdict.screenshotMaskStatus).toBe("dropped");
    expect(passedVerdict.secretOccurrencesInRawBody).toBe(0);
  });

  it("regression #2: uses distinct per-run evidence directories so Run 1 retains its PNG while Run 2 (image dropped) contains no stale PNG", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "review-context-runs-"));
    try {
      const session = createDefaultScreenAwarenessSession();
      const targets = detectRedactionTargets({
        sources: session.sources,
        knownImageRegionsByValue: session.knownImageRegionsByValue,
      });
      targets[0].enabled = true;

      // Run 1: send redacted bundled fixture WITH screenshot
      const run1Payload = buildReviewedContextPayload({
        sources: session.sources,
        redactions: targets,
      });
      const run1 = await deliverAndVerifyPayload({
        payload: run1Payload,
        outputDir: tmpDir,
        expectation: {
          forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
          requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu", "payments-api"],
          maskedImageRects: [DEMO_KEY_IMAGE_RECT],
          originalScreenshotPng: session.screenshotPng,
          intactImageContextRect: DEMO_SURROUNDING_CONTEXT_RECT,
        },
      });

      // Run 2: drop screenshot and send again to the SAME base outputDir
      const droppedSources = session.sources.map((s) =>
        s.kind === "screenshot" ? { ...s, included: false } : s,
      );
      const run2Payload = buildReviewedContextPayload({
        sources: droppedSources,
        redactions: targets,
      });
      const run2 = await deliverAndVerifyPayload({
        payload: run2Payload,
        outputDir: tmpDir,
        expectation: {
          forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
          requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu", "payments-api"],
        },
      });

      expect(run1.allChecksPassed).toBe(true);
      expect(run2.allChecksPassed).toBe(true);
      expect(run1.evidenceDir).not.toBeNull();
      expect(run2.evidenceDir).not.toBeNull();
      expect(run1.evidenceDir).not.toBe(run2.evidenceDir);

      // Run 1 retains BOTH JSON and masked PNG
      const run1Files = (await fs.readdir(run1.evidenceDir!)).sort();
      expect(run1Files).toEqual(["received-payload.json", "received-screenshot.png"]);
      const run1Json = JSON.parse(await fs.readFile(run1.savedPayloadPath!, "utf8"));
      expect(run1Json.verification.screenshotMaskStatus).toBe("verified_masked");
      expect(run1Json.payload.screenshot).not.toBeNull();

      // Run 2 contains ONLY JSON (no stale received-screenshot.png!)
      const run2Files = (await fs.readdir(run2.evidenceDir!)).sort();
      expect(run2Files).toEqual(["received-payload.json"]);
      expect(run2.savedScreenshotPath).toBeNull();
      const run2Json = JSON.parse(await fs.readFile(run2.savedPayloadPath!, "utf8"));
      expect(run2Json.verification.screenshotMaskStatus).toBe("dropped");
      expect(run2Json.payload.screenshot).toBeNull();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("drops the screenshot and pasted logs cleanly so the receiver gets 0 image bytes and only Selected Text", async () => {
    const session = createDefaultScreenAwarenessSession();
    const sources = session.sources.map((s) => ({
      ...s,
      included: s.kind === "selected_text",
    }));

    const payload = buildReviewedContextPayload({ sources, redactions: [] });
    const verdict = await deliverAndVerifyPayload({
      payload,
      expectation: {
        forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
        requiredContextSubstrings: ["502 Bad Gateway", "tr_9941_eu", "payments-api"],
      },
    });

    expect(verdict.allChecksPassed).toBe(true);
    expect(verdict.screenshotIncluded).toBe(false);
    expect(verdict.screenshotMaskStatus).toBe("dropped");
    expect(verdict.screenshotBytesReceived).toBe(0);
    expect(verdict.includedSourceIds).toEqual(["src_selected_text"]);
    expect(verdict.droppedSourceIds).toEqual([
      "src_screenshot",
      "src_pasted_logs",
      "src_focused_field",
    ]);
    expect(verdict.secretOccurrencesInRawBody).toBe(0);
  });

  it("rejects path traversal on local receiver output files", () => {
    expect(() => resolveSafeOutputFile("/tmp/safe-dir", "../outside.json")).toThrow(
      /Unsafe output filename/,
    );
  });
});
