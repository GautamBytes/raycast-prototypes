/**
 * Minimal, dependency-free LCS unified diff generator for readable Markdown code blocks.
 */
export function generateUnifiedDiff(
  filePath: string,
  beforeText: string | null,
  afterText: string | null,
): string {
  const beforeLines = beforeText === null ? [] : beforeText.replace(/\r\n/g, "\n").split("\n");
  const afterLines = afterText === null ? [] : afterText.replace(/\r\n/g, "\n").split("\n");

  const m = beforeLines.length;
  const n = afterLines.length;

  // Guard against huge files with a bounded summary diff
  if (m * n > 250_000) {
    return [
      `--- a/${filePath}`,
      `+++ b/${filePath}`,
      `@@ large file diff (${m} -> ${n} lines) @@`,
    ].join("\n");
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops: Array<{ kind: " " | "-" | "+"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (beforeLines[i] === afterLines[j]) {
      ops.push({ kind: " ", line: beforeLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ kind: "-", line: beforeLines[i] });
      i += 1;
    } else {
      ops.push({ kind: "+", line: afterLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    ops.push({ kind: "-", line: beforeLines[i++] });
  }
  while (j < n) {
    ops.push({ kind: "+", line: afterLines[j++] });
  }

  const headerA = beforeText === null ? "--- /dev/null" : `--- a/${filePath}`;
  const headerB = afterText === null ? "+++ /dev/null" : `+++ b/${filePath}`;
  const body = ops.map((op) => `${op.kind}${op.line}`);
  return [headerA, headerB, ...body].join("\n");
}
