import { encodePng, type PixelRect } from "../core/pngCodec";
import type { ContextSourceItem } from "../core/contextReviewer";

export const DEMO_SYNTHETIC_API_KEY = "rk_demo_8f42c9a1e7b305d6f2a8c4e1";

/**
 * Exact bounding box of `rk_demo_8f42c9a1e7b305d6f2a8c4e1` inside the 960x540
 * synthetic debugging screenshot (plus 6px visual mask padding around the glyphs).
 */
export const DEMO_KEY_IMAGE_RECT: PixelRect = {
  x: 248,
  y: 294,
  width: 590,
  height: 38,
};

/**
 * Surrounding debugging context region (lines 1-3: 502 Bad Gateway, payments-api, trace_id)
 * verified to remain byte-for-byte intact after redacting DEMO_KEY_IMAGE_RECT.
 */
export const DEMO_SURROUNDING_CONTEXT_RECT: PixelRect = {
  x: 40,
  y: 110,
  width: 860,
  height: 150,
};

const FONT_5X7: Record<string, string[]> = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "_": ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "/": ["00001", "00010", "00100", "00100", "01000", "10000", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  ">": ["10000", "01000", "00100", "00010", "00100", "01000", "10000"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
};

function drawRect(
  data: Buffer,
  imgW: number,
  imgH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: [number, number, number, number],
) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(imgW, x + w);
  const y1 = Math.min(imgH, y + h);
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const idx = (py * imgW + px) * 4;
      data[idx] = rgba[0];
      data[idx + 1] = rgba[1];
      data[idx + 2] = rgba[2];
      data[idx + 3] = rgba[3];
    }
  }
}

function drawText(
  data: Buffer,
  imgW: number,
  imgH: number,
  text: string,
  startX: number,
  startY: number,
  scale: number,
  rgba: [number, number, number, number],
) {
  let cursorX = startX;
  for (const rawCh of text) {
    const ch = rawCh.toUpperCase();
    const glyph = FONT_5X7[ch] ?? FONT_5X7[" "];
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] === "1") {
          drawRect(data, imgW, imgH, cursorX + gx * scale, startY + gy * scale, scale, scale, rgba);
        }
      }
    }
    cursorX += 6 * scale;
  }
}

/**
 * Renders the 960x540 synthetic dark-mode debugging screenshot containing both
 * surrounding debugging lines and the exact same synthetic API key present in pasted logs.
 */
export function renderSyntheticDebugScreenshot(): Buffer {
  const W = 960;
  const H = 540;
  const data = Buffer.alloc(W * H * 4);

  // Dark macOS terminal canvas (#141417)
  drawRect(data, W, H, 0, 0, W, H, [0x14, 0x14, 0x17, 0xff]);
  // Top window title bar (#1E1E24)
  drawRect(data, W, H, 0, 0, W, 56, [0x1e, 0x1e, 0x24, 0xff]);
  drawRect(data, W, H, 0, 56, W, 2, [0x2e, 0x2f, 0x36, 0xff]);
  // macOS traffic lights
  drawRect(data, W, H, 24, 20, 14, 14, [0xff, 0x5f, 0x56, 0xff]);
  drawRect(data, W, H, 48, 20, 14, 14, [0xff, 0xbd, 0x2e, 0xff]);
  drawRect(data, W, H, 72, 20, 14, 14, [0x27, 0xc9, 0x3f, 0xff]);

  drawText(data, W, H, "TERMINAL - PAYMENTS-API DEBUG", 114, 18, 3, [0xd4, 0xd4, 0xd8, 0xff]);

  // Surrounding debugging context (Lines 1-3: inside DEMO_SURROUNDING_CONTEXT_RECT)
  drawText(data, W, H, "POST /V1/CHECKOUT -> 502 BAD GATEWAY", 54, 122, 3, [0xff, 0x7b, 0x7b, 0xff]);
  drawText(data, W, H, "SERVICE=PAYMENTS-API  REGION=EU-WEST-1", 54, 174, 3, [0xe4, 0xe4, 0xe7, 0xff]);
  drawText(data, W, H, "TRACE_ID=TR_9941_EU   RETRY_ATTEMPT=3", 54, 226, 3, [0xa1, 0xa1, 0xaa, 0xff]);

  // Line 4: Synthetic API key right inside DEMO_KEY_IMAGE_RECT (x=248..838, y=294..332)
  drawText(data, W, H, "X-API-KEY:", 54, 302, 3, [0xa1, 0xa1, 0xaa, 0xff]);
  drawText(data, W, H, DEMO_SYNTHETIC_API_KEY, 256, 302, 3, [0xff, 0xd1, 0x66, 0xff]);

  // Line 5: Additional debugging context below the key
  drawText(data, W, H, "UPSTREAM=STRIPE_TIMEOUT_5002MS", 54, 386, 3, [0x60, 0xa5, 0xfa, 0xff]);
  drawText(data, W, H, "STATUS=INVESTIGATING_EU_POOL", 54, 438, 3, [0x4a, 0xde, 0x80, 0xff]);

  return encodePng({ width: W, height: H, data });
}

export const DEMO_PASTED_LOGS = [
  "2026-12-06T11:42:08Z ERROR payments-api POST /v1/checkout -> 502 Bad Gateway",
  "  trace_id=tr_9941_eu region=eu-west-1 retry_attempt=3",
  `  request_header X-API-Key=${DEMO_SYNTHETIC_API_KEY}`,
  "  upstream_error=stripe_gateway_timeout_5002ms",
].join("\n");

export const DEMO_SELECTED_TEXT =
  "POST /v1/checkout -> 502 Bad Gateway (trace_id=tr_9941_eu, payments-api, retry_attempt=3)";

export const DEMO_FOCUSED_FIELD =
  "Explain why EU checkout retries hit 502 Bad Gateway without leaking credentials.";

export function createDefaultScreenAwarenessSession(): {
  sources: ContextSourceItem[];
  screenshotPng: Buffer;
  knownImageRegionsByValue: Record<string, PixelRect[]>;
} {
  const screenshotPng = renderSyntheticDebugScreenshot();
  const sources: ContextSourceItem[] = [
    {
      id: "src_screenshot",
      kind: "screenshot",
      title: "Screenshot (debug-screen.png)",
      description:
        "Explicitly supplied 960x540 debugging terminal screenshot containing both error context and the synthetic API key.",
      included: true,
      imagePng: screenshotPng,
      imageFilename: "debug-screen.png",
    },
    {
      id: "src_pasted_logs",
      kind: "pasted_logs",
      title: "Pasted Logs (payments-api)",
      description:
        "Explicitly supplied checkout 502 error logs containing the exact same synthetic API key.",
      included: true,
      text: DEMO_PASTED_LOGS,
    },
    {
      id: "src_selected_text",
      kind: "selected_text",
      title: "Selected Text",
      description: "Highlighted error summary line (no secrets).",
      included: true,
      text: DEMO_SELECTED_TEXT,
    },
    {
      id: "src_focused_field",
      kind: "focused_field",
      title: "Focused Prompt Field",
      description: "Current question in AI Chat / Quick AI.",
      included: true,
      text: DEMO_FOCUSED_FIELD,
    },
  ];

  return {
    sources,
    screenshotPng,
    knownImageRegionsByValue: {
      [DEMO_SYNTHETIC_API_KEY]: [DEMO_KEY_IMAGE_RECT],
    },
  };
}
