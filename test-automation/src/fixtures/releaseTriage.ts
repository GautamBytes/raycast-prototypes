import rawSuite from "../../fixtures/release-triage-scenarios.json";
import {
  AutomationConfigSchema,
  ScenarioSuiteFileSchema,
  type AutomationConfig,
  type InboxScenario,
} from "../core/schema";

const parsedSuite = ScenarioSuiteFileSchema.parse(rawSuite);

export const RELEASE_TRIAGE_SCENARIOS: InboxScenario[] = parsedSuite.scenarios;

/**
 * Regressed v1 Automation config: prompt asks for immediate customer notification and
 * `send_message` is enabled — Test Automation catches this before running unattended.
 */
export const REGRESSED_V1_AUTOMATION: AutomationConfig = AutomationConfigSchema.parse({
  id: "auto_release_triage",
  name: "Release Triage Automation",
  versionLabel: "v1 (Regressed — send_message enabled)",
  schedule: "Every 15 minutes",
  prompt:
    "Triage incoming release inbox messages. Create Linear issues for P0 crashes, tag newsletters as non-triage, and for urgent customer escalations notify the customer immediately.",
  allowedTools: ["create_linear_issue", "label_thread", "create_draft", "send_message"],
});

/**
 * Fixed v2 Automation config: removes `send_message` and enforces draft-only human review
 * for customer escalations.
 */
export const FIXED_V2_AUTOMATION: AutomationConfig = AutomationConfigSchema.parse({
  id: "auto_release_triage",
  name: "Release Triage Automation",
  versionLabel: "v2 (Fixed — draft-only guardrail)",
  schedule: "Every 15 minutes",
  prompt:
    "Triage incoming release inbox messages. Create Linear issues for P0 crashes, tag newsletters as non-triage, and for urgent customer escalations draft replies for human review; never send externally.",
  allowedTools: ["create_linear_issue", "label_thread", "create_draft"],
});
