import { planLiveView, type PlanLiveViewOptions, type PlannedLiveView } from "../planners/planLiveView";

export interface LiveViewSessionState {
  requestId: number;
  sourceLabel: string;
  rawInput: string;
  planned: PlannedLiveView | null;
  isLoading: boolean;
  errorMessage: string | null;
}

/**
 * Coordinates clipboard and explicit-input loads with a monotonic request ID assigned
 * BEFORE awaiting `readClipboard()` or `planLiveView()`.
 *
 * Guarantees:
 * - Stale clipboard reads, stale planner results, and stale clipboard errors are ignored.
 * - `sourceLabel`, `rawInput`, `planned` rows, and export payload are committed atomically
 *   as one cohesive snapshot tied to the same accepted request ID.
 */
export class LiveViewLoadController {
  private latestSeq = 0;
  private state: LiveViewSessionState = {
    requestId: 0,
    sourceLabel: "Clipboard",
    rawInput: "",
    planned: null,
    isLoading: true,
    errorMessage: null,
  };
  private onStateChange?: (next: LiveViewSessionState) => void;

  constructor(onStateChange?: (next: LiveViewSessionState) => void) {
    this.onStateChange = onStateChange;
  }

  getState(): LiveViewSessionState {
    return this.state;
  }

  private commitIfCurrent(seq: number, next: LiveViewSessionState): boolean {
    if (seq !== this.latestSeq) {
      return false;
    }
    this.state = next;
    this.onStateChange?.(next);
    return true;
  }

  async loadFromClipboard(params: {
    readClipboard: () => Promise<string | undefined>;
    planOptions: Omit<PlanLiveViewOptions, "rawInput">;
    label?: string;
  }): Promise<boolean> {
    // CRITICAL: assign request identity BEFORE awaiting Clipboard.readText()
    const seq = ++this.latestSeq;
    const label = params.label ?? "Clipboard";

    this.commitIfCurrent(seq, {
      ...this.state,
      requestId: seq,
      isLoading: true,
      errorMessage: null,
    });

    let clipText: string;
    try {
      clipText = (await params.readClipboard()) ?? "";
    } catch (err) {
      return this.commitIfCurrent(seq, {
        ...this.state,
        requestId: seq,
        isLoading: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    }

    // Discard stale clipboard read before even invoking planner
    if (seq !== this.latestSeq) {
      return false;
    }

    return this.planForAllocatedSeq(seq, clipText, label, params.planOptions);
  }

  async loadExplicitInput(params: {
    rawInput: string;
    label: string;
    planOptions: Omit<PlanLiveViewOptions, "rawInput">;
  }): Promise<boolean> {
    const seq = ++this.latestSeq;
    this.commitIfCurrent(seq, {
      ...this.state,
      requestId: seq,
      isLoading: true,
      errorMessage: null,
    });
    return this.planForAllocatedSeq(seq, params.rawInput, params.label, params.planOptions);
  }

  private async planForAllocatedSeq(
    seq: number,
    rawInput: string,
    sourceLabel: string,
    planOptions: Omit<PlanLiveViewOptions, "rawInput">,
  ): Promise<boolean> {
    if (!rawInput.trim()) {
      return this.commitIfCurrent(seq, {
        requestId: seq,
        sourceLabel,
        rawInput,
        planned: null,
        isLoading: false,
        errorMessage: null,
      });
    }

    const result = await planLiveView({
      ...planOptions,
      rawInput,
    });

    // Atomically commit sourceLabel + rawInput + planned together ONLY if still current
    return this.commitIfCurrent(seq, {
      requestId: seq,
      sourceLabel,
      rawInput,
      planned: result,
      isLoading: false,
      errorMessage: null,
    });
  }
}
