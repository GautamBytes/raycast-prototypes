export interface PipelineSample {
  id: string;
  label: string;
  description: string;
  rawJson: string;
  suggestedFilterValue: string;
  suggestedTitle: string;
  suggestedFilename: string;
}

export const RECORDED_BASELINE_SAMPLE: PipelineSample = {
  id: "recorded-baseline",
  label: "Recorded Baseline: checkout-v4.2",
  description: "Original run used to record the 4-step pipeline before compiling.",
  suggestedFilterValue: "high",
  suggestedTitle: "Checkout v4.2 High-Priority Triage",
  suggestedFilename: "checkout-v4-2-triage.md",
  rawJson: JSON.stringify(
    {
      release: "checkout-v4.2",
      items: [
        { id: "CHK-101", title: "Stripe 502 retry loop drops idempotency header", priority: "high", owner: "maya" },
        { id: "CHK-102", title: "Minor typo in receipt footer", priority: "low", owner: "alex" },
        { id: "CHK-103", title: "Connection pool exhaustion under flash sale load", priority: "high", owner: "devon" },
      ],
    },
    null,
    2,
  ),
};

export const FRESH_INPUT_ONE: PipelineSample = {
  id: "fresh-payments",
  label: "Fresh Input #1: payments-v2.1 Incidents",
  description: "Brand-new JSON batch replayed with zero model calls.",
  suggestedFilterValue: "high",
  suggestedTitle: "Payments v2.1 Incident Brief",
  suggestedFilename: "payments-v2-1-brief.md",
  rawJson: JSON.stringify(
    {
      release: "payments-v2.1",
      items: [
        { id: "PAY-401", title: "SEPA webhook signature mismatch on EU relay", priority: "high", owner: "priya" },
        { id: "PAY-402", title: "Invoice PDF font fallback warning", priority: "low", owner: "sam" },
        { id: "PAY-403", title: "Currency rounding drift on JPY refunds", priority: "high", owner: "kenji" },
        { id: "PAY-404", title: "Dashboard tooltip clipping on narrow screens", priority: "medium", owner: "sara" },
      ],
    },
    null,
    2,
  ),
};

export const FRESH_INPUT_TWO: PipelineSample = {
  id: "fresh-ios",
  label: "Fresh Input #2: ios-v1.6 Release Blockers",
  description: "Second independent fresh input testing parameterized filter & output filename.",
  suggestedFilterValue: "blocker",
  suggestedTitle: "iOS v1.6 Release Blockers",
  suggestedFilename: "ios-v1-6-blockers.md",
  rawJson: JSON.stringify(
    {
      release: "ios-v1.6",
      items: [
        { id: "IOS-88", title: "Keyboard dictation freezes after background resume", priority: "blocker", owner: "lena" },
        { id: "IOS-89", title: "Widget corner radius off by 2pt on iPad", priority: "low", owner: "marco" },
        { id: "IOS-90", title: "Cloud Sync v2 fails to merge archived AI project tags", priority: "blocker", owner: "tomas" },
      ],
    },
    null,
    2,
  ),
};

export const MALFORMED_SYNTAX_INPUT: PipelineSample = {
  id: "malformed-syntax",
  label: "Malformed Input: Truncated JSON Syntax",
  description: "Triggers deterministic failure at Step 1 (parse_json_items) with zero disk writes.",
  suggestedFilterValue: "high",
  suggestedTitle: "Should Not Write",
  suggestedFilename: "should-not-exist-syntax.md",
  rawJson: '{"release": "broken-batch", "items": [{"id": "ERR-1", "priority": "high"',
};

export const MALFORMED_SCHEMA_INPUT: PipelineSample = {
  id: "malformed-schema",
  label: "Malformed Input: Missing items Array",
  description: "Valid JSON, but fails Step 1 contract validation with zero disk writes.",
  suggestedFilterValue: "high",
  suggestedTitle: "Should Not Write",
  suggestedFilename: "should-not-exist-schema.md",
  rawJson: JSON.stringify({ release: "empty-shape", count: 0, records: "not-an-array" }, null, 2),
};
