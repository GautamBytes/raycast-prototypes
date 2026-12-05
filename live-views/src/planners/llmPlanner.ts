import { ALLOWED_ACTION_TYPES } from "../schema/liveViewSchema";

export interface LlmPlannerConfig {
  endpoint: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
}

const SYSTEM_PROMPT = `You compile pasted developer text (error logs or nested webhook JSON) into a strict JSON object matching LiveViewSpec v1.0.
Return ONLY raw JSON (no markdown fences, no commentary).

Allowed action types ONLY: ${ALLOWED_ACTION_TYPES.join(", ")}.
Never emit shell commands, network requests, or filenames containing "/" or "..".

Required top-level fields:
- schemaVersion: "1.0"
- viewKind: "log_triage" | "json_field_inspector" | "generic_list"
- title: string
- subtitle: string
- searchPlaceholder: string
- selectable: boolean (true for JSON field inspector, false for log triage)
- defaultSelectedIds: string[]
- filterTooltip: string
- filters: [{ id, title, group? }] (must include id "all")
- items: [{ id, section, title, subtitle?, keywords, filterKeys, accessories, detailMarkdown, metadata, copyText?, exportRecord?, fieldPath?, actions? }]
- actions: allowed action objects
- exportConfig: { kind: "records" | "field_projection", columns: string[] }`;

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonStr = fenced ? fenced[1] : trimmed;
  return JSON.parse(jsonStr);
}

export async function generateSpecWithLlm(params: {
  rawInput: string;
  goal?: string;
  config: LlmPlannerConfig;
}): Promise<unknown> {
  const { rawInput, goal, config } = params;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 20_000);

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (config.apiKey?.trim()) {
      headers.Authorization = `Bearer ${config.apiKey.trim()}`;
    }

    const userContent = [
      goal?.trim() ? `User goal: ${goal.trim()}` : "User goal: Choose the best structured Raycast interaction for this data.",
      "",
      "Input payload (truncated to 12,000 chars if longer):",
      rawInput.slice(0, 12_000),
    ].join("\n");

    const response = await fetch(config.endpoint, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userContent },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`LLM planner HTTP ${response.status}: ${response.statusText}`);
    }

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("LLM planner returned an empty response body.");
    }

    return extractJsonObject(content);
  } finally {
    clearTimeout(timeout);
  }
}
