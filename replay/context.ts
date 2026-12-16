import { readFile } from "node:fs/promises";
import {
  buildReviewedContextPayload,
  detectRedactionTargets,
} from "../review-context/src/core/contextReviewer";
import { deliverAndVerifyPayload } from "../review-context/src/core/localReceiver";
import {
  createDefaultScreenAwarenessSession,
  DEMO_KEY_IMAGE_RECT,
  DEMO_SURROUNDING_CONTEXT_RECT,
  DEMO_SYNTHETIC_API_KEY,
} from "../review-context/src/fixtures/debugSessionFixture";

export async function run(mode: "before" | "after", dir: string) {
  const session = createDefaultScreenAwarenessSession();
  const redact = mode === "after";
  const redactions = detectRedactionTargets(session).map((target) => ({
    ...target,
    enabled: redact,
  }));
  const payload = buildReviewedContextPayload({ sources: session.sources, redactions });
  const logs = payload.textSources.find((item) => item.kind === "pasted_logs");
  if (!logs || !payload.screenshot) throw new Error("The demo needs both the log and screenshot.");

  const required = ["502 Bad Gateway", "tr_9941_eu", "payments-api"];
  const verdict = redact
    ? await deliverAndVerifyPayload({
        payload,
        outputDir: dir,
        expectation: {
          forbiddenValues: [DEMO_SYNTHETIC_API_KEY],
          requiredContextSubstrings: required,
          maskedImageRects: [DEMO_KEY_IMAGE_RECT],
          originalScreenshotPng: session.screenshotPng,
          intactImageContextRect: DEMO_SURROUNDING_CONTEXT_RECT,
        },
      })
    : null;
  if (
    redact &&
    (!verdict?.allChecksPassed ||
      !verdict.screenshotMaskedVerified ||
      !verdict.screenshotContextPixelsIntact ||
      !verdict.savedScreenshotPath)
  ) {
    throw new Error("The receiver could not verify the redacted screenshot and logs.");
  }

  const screenshot = verdict?.savedScreenshotPath
    ? await readFile(verdict.savedScreenshotPath)
    : session.screenshotPng;
  const keyCount =
    verdict?.secretOccurrencesInRawBody ?? logs.content.split(DEMO_SYNTHETIC_API_KEY).length - 1;
  const { width, height } = DEMO_KEY_IMAGE_RECT;
  const intact =
    verdict?.requiredContextFound.filter((item) => item.present).length ??
    required.filter((term) => logs.content.includes(term)).length;
  const metrics: [string, string][] = [
    ["Key in text", String(keyCount)],
    ["Mask", verdict ? "Verified" : "Missing"],
    ["Debug clues", intact + "/" + required.length],
  ];
  return {
    title: verdict ? "Context verified locally" : "One key in two places",
    summary: verdict
      ? "The receiver found no copy of the demo key and verified the screenshot mask."
      : "The same synthetic key appears in the pasted logs and the attached terminal image.",
    metrics,
    rows: [
      {
        title: "Terminal screenshot",
        detail: verdict
          ? "The receiver checked every pixel in the marked region and compared the error lines."
          : "The yellow API key is visible below the error and trace ID.",
        status: verdict ? "Masked" : "Exposed",
        tone: verdict ? ("ok" as const) : ("bad" as const),
        image: "data:image/png;base64," + screenshot.toString("base64"),
        code: verdict
          ? width + " × " + height + " pixels masked · Error lines unchanged"
          : "Synthetic screenshot · Known key region",
      },
      {
        title: "Pasted logs",
        detail: "The log contains the same request header as the screenshot.",
        status: verdict ? "Redacted" : "Exposed",
        tone: verdict ? ("ok" as const) : ("bad" as const),
        code: logs.content,
      },
      {
        title: "Debugging context",
        detail: "The error, trace ID and service are still available for diagnosis.",
        status: verdict ? "Verified" : "Selected",
        tone: verdict ? ("ok" as const) : ("muted" as const),
        code: required.join("\n"),
      },
      {
        title: "Local receiver",
        detail: verdict
          ? "Verified the actual text and PNG received over loopback."
          : "No attachments have been sent.",
        status: verdict ? "Passed" : "Ready",
        tone: verdict ? ("ok" as const) : ("muted" as const),
        code: verdict
          ? [
              "HTTP " + verdict.httpStatus,
              "Known key matches   " + verdict.secretOccurrencesInRawBody,
              "Mask verified      " + verdict.screenshotMaskedVerified,
              "Context unchanged  " + verdict.screenshotContextPixelsIntact,
              "PNG bytes          " + verdict.screenshotBytesReceived,
            ].join("\n")
          : "Check the reviewed payload on this Mac.",
      },
    ],
  };
}
