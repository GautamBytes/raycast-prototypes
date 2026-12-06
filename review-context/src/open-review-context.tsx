import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Form,
  getPreferenceValues,
  Icon,
  List,
  showInFinder,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useMemo, useState } from "react";
import {
  buildReviewedContextPayload,
  createCustomScreenAwarenessSession,
  detectRedactionTargets,
  type ContextSourceItem,
  type RedactionTarget,
} from "./core/contextReviewer";
import {
  deliverAndVerifyPayload,
  getDefaultReceiverOutputDir,
  type ReceiverAuditVerdict,
} from "./core/localReceiver";
import type { PixelRect } from "./core/pngCodec";
import {
  createDefaultScreenAwarenessSession,
  DEMO_KEY_IMAGE_RECT,
  DEMO_SURROUNDING_CONTEXT_RECT,
  DEMO_SYNTHETIC_API_KEY,
} from "./fixtures/debugSessionFixture";

interface Preferences {
  outputDirectory?: string;
}

function describeScreenshotStatus(verdict: ReceiverAuditVerdict): string {
  switch (verdict.screenshotMaskStatus) {
    case "verified_masked":
      return "✅ **Verified Masked** — 100% opaque mask verified over every selected secret bounding box";
    case "unchecked_image":
      return "❌ **Unchecked Image** — Custom screenshots have no supported region selector in this prototype; drop the screenshot before sending to pass";
    case "failed_masking":
      return "❌ **Failed Masking** — Unmasked secret pixels remain in the received PNG";
    case "dropped":
      return "✅ **Dropped** — 0 image bytes sent";
  }
}

function formatToastForVerdict(verdict: ReceiverAuditVerdict): {
  style: Toast.Style;
  title: string;
  message: string;
} {
  if (verdict.allChecksPassed) {
    if (verdict.screenshotMaskStatus === "verified_masked") {
      return {
        style: Toast.Style.Success,
        title: "Verification passed: 0 known secrets in text & masked PNG",
        message: verdict.evidenceDir ?? verdict.endpointUrl,
      };
    }
    return {
      style: Toast.Style.Success,
      title: "Verification passed: 0 known secret occurrences in received text",
      message: `Screenshot dropped (0 image bytes) · ${verdict.evidenceDir ?? verdict.endpointUrl}`,
    };
  }

  if (verdict.screenshotMaskStatus === "unchecked_image") {
    return {
      style: Toast.Style.Failure,
      title: "Verification failed: custom screenshot is unchecked",
      message: "Drop the screenshot before sending (0 known secret occurrences in received text).",
    };
  }

  if (verdict.screenshotMaskStatus === "failed_masking") {
    return {
      style: Toast.Style.Failure,
      title: "Verification failed: screenshot secret region unmasked",
      message: verdict.failureReasons[0] ?? "Redact or drop the screenshot before sending.",
    };
  }

  return {
    style: Toast.Style.Failure,
    title: `Verification failed: ${verdict.secretOccurrencesInRawBody} known secret occurrence(s) in received text`,
    message: verdict.failureReasons[0] ?? verdict.endpointUrl,
  };
}

function ReceiverProofDetail({ verdict }: { verdict: ReceiverAuditVerdict }) {
  const heading = verdict.allChecksPassed
    ? verdict.screenshotMaskStatus === "dropped"
      ? "# ✅ Verification Passed (Text Only — Screenshot Dropped)"
      : "# ✅ Independent Local Receiver Verification Passed"
    : verdict.screenshotMaskStatus === "unchecked_image"
      ? "# ❌ Verification Failed — Custom Screenshot Unchecked"
      : "# ❌ Verification Failed — Unredacted Secret Detected";

  const md = [
    heading,
    "",
    verdict.failureReasons.length > 0
      ? [
          "## Why This Run Failed",
          ...verdict.failureReasons.map((reason) => `- ${reason}`),
          "",
        ].join("\n")
      : "",
    `- **Run ID**: \`${verdict.runId}\``,
    `- **Loopback Endpoint**: \`${verdict.endpointUrl}\` (HTTP \`${verdict.httpStatus}\`)`,
    `- **Raw Payload Received**: \`${verdict.rawBodyBytes.toLocaleString()} bytes\``,
    `- **Text Check**: **\`${verdict.secretOccurrencesInRawBody}\` known secret occurrence(s) in received text**`,
    `- **Screenshot Received**: ${
      verdict.screenshotIncluded
        ? `Yes (\`${verdict.screenshotBytesReceived.toLocaleString()} bytes\`, SHA-256 \`${verdict.screenshotSha256?.slice(0, 12)}...\`)`
        : "**Dropped (0 image bytes received)**"
    }`,
    `- **Image Mask Status**: ${describeScreenshotStatus(verdict)}`,
    verdict.screenshotIncluded && verdict.screenshotContextPixelsIntact !== null
      ? `- **Surrounding Debug Context Pixels**: ${
          verdict.screenshotContextPixelsIntact
            ? "✅ Verified pixel-identical to original"
            : "❌ Modified"
        }`
      : "",
    "",
    verdict.requiredContextFound.length > 0
      ? [
          "## Surrounding Debugging Context Check",
          ...verdict.requiredContextFound.map(
            (c) => `- ${c.present ? "✅" : "❌"} \`${c.substring}\``,
          ),
          "",
        ].join("\n")
      : "",
    "## Per-Run Evidence Directory",
    verdict.evidenceDir ? `- **Run Folder**: \`${verdict.evidenceDir}\`` : "",
    verdict.savedPayloadPath ? `- **Received Payload JSON**: \`${verdict.savedPayloadPath}\`` : "",
    verdict.savedScreenshotPath
      ? `- **Received Screenshot PNG**: \`${verdict.savedScreenshotPath}\``
      : "- **Received Screenshot PNG**: _None (no screenshot was sent in this run)_",
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <Detail
      navigationTitle={`Receiver Proof — ${verdict.runId}`}
      markdown={md}
      actions={
        <ActionPanel>
          {verdict.savedScreenshotPath && (
            <Action
              title="Reveal This Run's Screenshot in Finder"
              icon={Icon.Image}
              onAction={() => void showInFinder(verdict.savedScreenshotPath!)}
            />
          )}
          {verdict.savedPayloadPath && (
            <Action
              title="Reveal This Run's Payload JSON in Finder"
              icon={Icon.Finder}
              onAction={() => void showInFinder(verdict.savedPayloadPath!)}
            />
          )}
          {verdict.evidenceDir && (
            <Action
              title="Reveal This Run's Evidence Folder in Finder"
              icon={Icon.Folder}
              onAction={() => void showInFinder(verdict.evidenceDir!)}
            />
          )}
          <Action.CopyToClipboard title="Copy Verification Summary" content={md} />
        </ActionPanel>
      }
    />
  );
}

function LoadExplicitContextForm(props: {
  onLoad: (params: {
    screenshotPath: string;
    pastedLogs: string;
    selectedText: string;
    customSecret: string;
  }) => Promise<void>;
}) {
  const { pop } = useNavigation();
  const [screenshotPath, setScreenshotPath] = useState("");
  const [pastedLogs, setPastedLogs] = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [customSecret, setCustomSecret] = useState("");

  async function handleSubmit() {
    try {
      await props.onLoad({ screenshotPath, pastedLogs, selectedText, customSecret });
      pop();
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Failed to load user context",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return (
    <Form
      navigationTitle="Load Explicit Screenshot & Text"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Load Into Context Reviewer" onSubmit={() => void handleSubmit()} />
        </ActionPanel>
      }
    >
      <Form.Description text="Note: Custom PNG screenshots have no interactive region selector in this prototype. If a custom screenshot is attached alongside secrets, you must drop the image before sending for verification to pass." />
      <Form.TextField
        id="screenshotPath"
        title="Screenshot PNG Path (optional)"
        placeholder="/path/to/your-screenshot.png"
        value={screenshotPath}
        onChange={setScreenshotPath}
      />
      <Form.TextArea
        id="pastedLogs"
        title="Pasted Logs / Page Text"
        placeholder="Paste logs or context to review before sending..."
        value={pastedLogs}
        onChange={setPastedLogs}
      />
      <Form.TextField
        id="selectedText"
        title="Selected Text (optional)"
        placeholder="Highlighted text snippet"
        value={selectedText}
        onChange={setSelectedText}
      />
      <Form.TextField
        id="customSecret"
        title="Value to Redact (optional)"
        placeholder="Exact token or key to redact"
        value={customSecret}
        onChange={setCustomSecret}
      />
    </Form>
  );
}

export default function OpenReviewContextCommand() {
  const prefs = getPreferenceValues<Preferences>();
  const { push } = useNavigation();

  const initialSession = useMemo(() => createDefaultScreenAwarenessSession(), []);
  const [sources, setSources] = useState<ContextSourceItem[]>(initialSession.sources);
  const [originalScreenshotPng, setOriginalScreenshotPng] = useState<Buffer | undefined>(
    initialSession.screenshotPng,
  );
  const [redactions, setRedactions] = useState<RedactionTarget[]>(() =>
    detectRedactionTargets({
      sources: initialSession.sources,
      knownImageRegionsByValue: initialSession.knownImageRegionsByValue,
    }),
  );
  const [isFixtureMode, setIsFixtureMode] = useState(true);
  const [lastVerdict, setLastVerdict] = useState<ReceiverAuditVerdict | null>(null);
  const [isSending, setIsSending] = useState(false);

  const previewPayload = useMemo(
    () => buildReviewedContextPayload({ sources, redactions }),
    [sources, redactions],
  );

  const hasUncheckedCustomScreenshot = useMemo(
    () => sources.some((s) => s.kind === "screenshot" && s.included && s.isCustomUnmarkedImage),
    [sources],
  );

  const unredactedSecretsCount = useMemo(() => {
    const includedIds = new Set(sources.filter((s) => s.included).map((s) => s.id));
    return redactions.filter((r) => {
      if (r.enabled) return false;
      const inIncludedText = r.foundInTextSourceIds.some((id) => includedIds.has(id));
      const inIncludedImage = includedIds.has("src_screenshot") && r.imageRegions.length > 0;
      return inIncludedText || inIncludedImage;
    }).length;
  }, [sources, redactions]);

  function toggleSourceIncluded(sourceId: string) {
    setSources((prev) =>
      prev.map((s) => (s.id === sourceId ? { ...s, included: !s.included } : s)),
    );
  }

  function toggleRedaction(redactionId: string) {
    setRedactions((prev) =>
      prev.map((r) => (r.id === redactionId ? { ...r, enabled: !r.enabled } : r)),
    );
  }

  function redactAllDetected() {
    setRedactions((prev) => prev.map((r) => ({ ...r, enabled: true })));
    void showToast({
      style: hasUncheckedCustomScreenshot ? Toast.Style.Animated : Toast.Style.Success,
      title: hasUncheckedCustomScreenshot
        ? "Redacted in text only — custom screenshot still unchecked"
        : "Redacted across text and screenshot",
      message: hasUncheckedCustomScreenshot
        ? "Drop the custom screenshot before sending to pass verification."
        : "Surrounding debugging context preserved.",
    });
  }

  function dropScreenshotKeepSelected() {
    setSources((prev) =>
      prev.map((s) => ({
        ...s,
        included: s.kind === "selected_text" || s.kind === "focused_field",
      })),
    );
    void showToast({
      style: Toast.Style.Success,
      title: "Dropped screenshot & logs",
      message: "Only Selected Text and Focused Field remain attached.",
    });
  }

  function resetDemoFixture() {
    const fresh = createDefaultScreenAwarenessSession();
    setSources(fresh.sources);
    setOriginalScreenshotPng(fresh.screenshotPng);
    setRedactions(
      detectRedactionTargets({
        sources: fresh.sources,
        knownImageRegionsByValue: fresh.knownImageRegionsByValue,
      }),
    );
    setIsFixtureMode(true);
    setLastVerdict(null);
  }

  async function loadUserExplicitInputs(params: {
    screenshotPath: string;
    pastedLogs: string;
    selectedText: string;
    customSecret: string;
  }) {
    const loaded = await createCustomScreenAwarenessSession(params);
    setSources(loaded.sources);
    setOriginalScreenshotPng(loaded.screenshotPng);
    setRedactions(loaded.redactions);
    setIsFixtureMode(false);
    setLastVerdict(null);
  }

  async function handleSendToLocalReceiver() {
    setIsSending(true);
    try {
      const outputDir = prefs.outputDirectory?.trim() || getDefaultReceiverOutputDir();
      const forbiddenValues = isFixtureMode
        ? [DEMO_SYNTHETIC_API_KEY]
        : redactions.map((r) => r.value);
      const requiredContextSubstrings = isFixtureMode
        ? sources.some((s) => s.included && (s.kind === "pasted_logs" || s.kind === "selected_text"))
          ? ["502 Bad Gateway", "tr_9941_eu", "payments-api"]
          : []
        : [];
      const maskedImageRects: PixelRect[] = isFixtureMode ? [DEMO_KEY_IMAGE_RECT] : [];

      const verdict = await deliverAndVerifyPayload({
        payload: previewPayload,
        outputDir,
        expectation: {
          forbiddenValues,
          requiredContextSubstrings,
          maskedImageRects,
          originalScreenshotPng,
          intactImageContextRect: isFixtureMode ? DEMO_SURROUNDING_CONTEXT_RECT : undefined,
        },
      });
      setLastVerdict(verdict);
      await showToast(formatToastForVerdict(verdict));
      push(<ReceiverProofDetail verdict={verdict} />);
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Local receiver delivery failed",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setIsSending(false);
    }
  }

  function renderCommonActions(primary?: { title: string; icon: Icon; onAction: () => void }) {
    return (
      <ActionPanel>
        <ActionPanel.Section title="Review & Send">
          {primary && (
            <Action title={primary.title} icon={primary.icon} onAction={primary.onAction} />
          )}
          <Action
            title="Send Reviewed Payload to Local Receiver"
            icon={Icon.ArrowRightCircle}
            shortcut={{ modifiers: ["cmd"], key: "return" }}
            onAction={() => void handleSendToLocalReceiver()}
          />
          <Action
            title="Redact Detected Secret Across Text & Image"
            icon={Icon.Shield}
            shortcut={{ modifiers: ["cmd"], key: "r" }}
            onAction={redactAllDetected}
          />
          <Action
            title="Drop Screenshot & Keep Selected Text"
            icon={Icon.EyeDisabled}
            shortcut={{ modifiers: ["cmd", "shift"], key: "d" }}
            onAction={dropScreenshotKeepSelected}
          />
        </ActionPanel.Section>
        <ActionPanel.Section title="Custom Context & Artifacts">
          <Action.Push
            title="Load Explicit User Screenshot & Text"
            icon={Icon.PlusCircle}
            shortcut={{ modifiers: ["cmd", "shift"], key: "u" }}
            target={<LoadExplicitContextForm onLoad={loadUserExplicitInputs} />}
          />
          <Action
            title="Reset Demo Screen Awareness Fixture"
            icon={Icon.ArrowClockwise}
            onAction={resetDemoFixture}
          />
          {lastVerdict && (
            <Action.Push
              title={`Open Last Proof (${lastVerdict.runId})`}
              icon={lastVerdict.allChecksPassed ? Icon.CheckCircle : Icon.XMarkCircle}
              target={<ReceiverProofDetail verdict={lastVerdict} />}
            />
          )}
          {lastVerdict?.savedScreenshotPath && (
            <Action
              title="Reveal Last Run's Screenshot in Finder"
              icon={Icon.Image}
              shortcut={{ modifiers: ["cmd"], key: "o" }}
              onAction={() => void showInFinder(lastVerdict.savedScreenshotPath!)}
            />
          )}
          {lastVerdict?.savedPayloadPath && (
            <Action
              title="Reveal Last Run's Payload JSON in Finder"
              icon={Icon.Finder}
              onAction={() => void showInFinder(lastVerdict.savedPayloadPath!)}
            />
          )}
        </ActionPanel.Section>
      </ActionPanel>
    );
  }

  return (
    <List
      isLoading={isSending}
      isShowingDetail
      navigationTitle="Screen Awareness — Review Context Before Sending"
      searchBarPlaceholder="Toggle sources, redact secrets across text + image, or press ⌘↵ to send locally..."
    >
      <List.Section
        title="Detected Secrets — Redact Once Across Text & Image"
        subtitle={
          hasUncheckedCustomScreenshot
            ? "Custom screenshot unchecked — drop image to pass verification"
            : unredactedSecretsCount === 0
              ? "Ready to send · 0 unredacted secrets in included sources"
              : `${unredactedSecretsCount} unredacted secret(s) active`
        }
      >
        {redactions.map((target) => {
          const scopeLabel = [
            target.foundInTextSourceIds.length > 0 ? "Text" : "",
            target.imageRegions.length > 0 ? "Screenshot" : "",
          ]
            .filter(Boolean)
            .join(" + ");

          return (
            <List.Item
              key={target.id}
              id={target.id}
              icon={
                target.enabled
                  ? { source: Icon.CheckCircle, tintColor: Color.Green }
                  : { source: Icon.ExclamationMark, tintColor: Color.Red }
              }
              title={target.label}
              subtitle={target.enabled ? target.replacement : `${target.value.slice(0, 12)}...`}
              accessories={[
                {
                  tag: {
                    value: target.enabled ? `Redacted (${scopeLabel})` : `Exposed (${scopeLabel})`,
                    color: target.enabled ? Color.Green : Color.Red,
                  },
                },
              ]}
              detail={
                <List.Item.Detail
                  markdown={[
                    `### ${target.label}`,
                    "",
                    target.enabled
                      ? target.imageRegions.length > 0
                        ? `✅ **Redacted once across ${scopeLabel}.** Replaced with \`${target.replacement}\` in included text and masked with an opaque \`#151515\` / \`#FF6363\` rectangle in \`debug-screen.png\`.`
                        : `✅ **Redacted in text only (\`${target.replacement}\`).**${
                            hasUncheckedCustomScreenshot
                              ? "\n\n⚠️ **Custom screenshot is still attached and unchecked.** This prototype cannot mark regions on custom images—drop the screenshot before sending for verification to pass."
                              : ""
                          }`
                      : `⚠️ **Currently exposed in ${scopeLabel}.** Press **Enter** or **\`⌘R\`** to redact before sending.`,
                    "",
                    "#### Verification Proof",
                    "Press **`⌘↵`** to send the built payload to an independent loopback (`127.0.0.1`) local receiver. Each run writes its own evidence folder.",
                  ].join("\n")}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Scope" text={scopeLabel || "Custom"} />
                      <List.Item.Detail.Metadata.Label
                        title="Text Sources Matched"
                        text={String(target.foundInTextSourceIds.length)}
                      />
                      <List.Item.Detail.Metadata.Label
                        title="Image Bounding Boxes"
                        text={
                          target.imageRegions.length > 0
                            ? String(target.imageRegions.length)
                            : hasUncheckedCustomScreenshot
                              ? "0 (Custom image unchecked)"
                              : "0"
                        }
                      />
                      <List.Item.Detail.Metadata.TagList title="Status">
                        <List.Item.Detail.Metadata.TagList.Item
                          text={target.enabled ? "Redacted" : "Unredacted"}
                          color={target.enabled ? Color.Green : Color.Red}
                        />
                      </List.Item.Detail.Metadata.TagList>
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={renderCommonActions({
                title: target.enabled
                  ? "Disable Redaction (Expose Secret)"
                  : "Redact Across Text & Image",
                icon: target.enabled ? Icon.Eye : Icon.Shield,
                onAction: () => toggleRedaction(target.id),
              })}
            />
          );
        })}
      </List.Section>

      <List.Section
        title="Screen Awareness Attachment Sources"
        subtitle={`${previewPayload.includedSourceIds.length} included · ${previewPayload.droppedSourceIds.length} dropped · Press Enter to toggle`}
      >
        {sources.map((src) => {
          const builtText = previewPayload.textSources.find((t) => t.id === src.id);
          const isUncheckedCustom =
            src.kind === "screenshot" && src.included && Boolean(src.isCustomUnmarkedImage);

          const md =
            src.kind === "screenshot"
              ? [
                  `### ${src.title}`,
                  "",
                  src.description,
                  "",
                  !src.included
                    ? "> **Dropped:** 0 image bytes will be sent to the receiver."
                    : isUncheckedCustom
                      ? "> ⚠️ **Unchecked Custom Screenshot:** This prototype has no region selector for custom images. Leaving it attached will **fail** receiver verification (`unchecked_image`). Press **Enter** to drop it."
                      : previewPayload.screenshot &&
                          previewPayload.screenshot.maskedRegionsCount > 0
                        ? `> **Included & Masked:** \`${previewPayload.screenshot.maskedRegionsCount}\` secret region(s) overwritten with opaque mask pixels; surrounding debugging text pixels remain intact.`
                        : "> **Included (Unmasked):** Press `⌘R` to mask the API key inside the screenshot before sending, or press `Enter` to drop the screenshot entirely.",
                ].join("\n")
              : [
                  `### ${src.title}`,
                  "",
                  src.included
                    ? ["```text", builtText?.content ?? "", "```"].join("\n")
                    : "_Dropped — excluded from outgoing payload._",
                ].join("\n");

          const tagValue = !src.included
            ? "Dropped"
            : isUncheckedCustom
              ? "Unchecked (Drop to Pass)"
              : "Included";
          const tagColor = !src.included
            ? Color.SecondaryText
            : isUncheckedCustom
              ? Color.Orange
              : Color.Green;

          return (
            <List.Item
              key={src.id}
              id={src.id}
              icon={
                !src.included
                  ? { source: Icon.Circle, tintColor: Color.SecondaryText }
                  : isUncheckedCustom
                    ? { source: Icon.ExclamationMark, tintColor: Color.Orange }
                    : { source: Icon.CheckCircle, tintColor: Color.Green }
              }
              title={src.title}
              accessories={[{ tag: { value: tagValue, color: tagColor } }]}
              detail={
                <List.Item.Detail
                  markdown={md}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title="Source Kind" text={src.kind} />
                      <List.Item.Detail.Metadata.Label
                        title="Will Be Sent"
                        text={src.included ? "Yes" : "No (Dropped)"}
                      />
                      {src.kind === "screenshot" && src.included && previewPayload.screenshot && (
                        <List.Item.Detail.Metadata.Label
                          title="Payload PNG Size"
                          text={`${previewPayload.screenshot.byteLength.toLocaleString()} bytes`}
                        />
                      )}
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={renderCommonActions({
                title: src.included ? `Drop ${src.title}` : `Include ${src.title}`,
                icon: src.included ? Icon.XMarkCircle : Icon.CheckCircle,
                onAction: () => toggleSourceIncluded(src.id),
              })}
            />
          );
        })}
      </List.Section>
    </List>
  );
}
