const actions = [
  ["context", "Review Context", "Redact & verify"],
  ["log", "Live Views", "Filter 5xx & export"],
  ["flight", "Flight Recorder", "Undo changes"],
  ["flow", "Flow Compiler", "Compile & run"],
  ["automation", "Test Automation", "Run draft-only fix"],
];
const get = (q) => document.querySelector(q);
const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
let index = 0,
  result,
  selected = 0,
  after = false,
  loading = false;
const tabs = actions.map(([, title], i) => {
  const button = node("button");
  button.append(node("kbd", i + 1), title);
  button.onclick = () => run(i, false);
  get("nav").append(button);
  return button;
});
function inspect(i) {
  selected = i;
  const row = result.rows[i],
    panel = get("article"),
    heading = node("div");
  heading.append(node("h2", row.title), node("span", row.status, "badge " + row.tone));
  panel.replaceChildren(heading, node("p", row.detail));
  if (row.image) {
    const img = node("img");
    img.src = row.image;
    img.alt = after ? "Redacted sample screenshot" : "Original synthetic screenshot";
    panel.append(img);
  }
  if (row.code) panel.append(node("pre", row.code));
  Array.from(get("#list").children).forEach((b, j) => b.setAttribute("aria-pressed", String(i === j)));
}
async function run(next, phase) {
  if (loading) return;
  loading = true;
  get("#error").textContent = "";
  const btn = get("#run");
  btn.disabled = true;
  btn.textContent = "Running…";
  try {
    const response = await fetch("/run/" + actions[next][0] + "/" + (phase ? "after" : "before"), {
      method: "POST",
      headers: { "X-Replay": "fixture" },
    });
    if (!response.ok) throw Error("Run failed");
    result = await response.json();
    after = phase;
    index = next;
    tabs.forEach((el, j) => el.setAttribute("aria-current", String(index === j)));
    get("#phase").textContent =
      "0" + (index + 1) + " / " + actions[index][1] + " · " + (after ? "Result" : "Start");
    get("h1").textContent = result.title;
    get("#summary").textContent = result.summary;
    get("#metrics").replaceChildren(
      ...result.metrics.map(([label, value]) => {
        let block = node("div", label);
        block.append(node("b", value));
        return block;
      }),
    );
    get("#list").replaceChildren(
      ...result.rows.map((row, i) => {
        const el = node("button", null, "row");
        el.append(node("b", row.title), node("span", row.status, "badge " + row.tone));
        el.onclick = () => inspect(i);
        return el;
      }),
    );
    inspect(0);
  } catch (e) {
    get("#error").textContent = "Unable to complete the sample. Check the local server and try again.";
  } finally {
    btn.disabled = false;
    btn.replaceChildren(after ? "Reset sample" : actions[index][2], node("kbd", "↵"));
    loading = false;
  }
}
get("#run").onclick = () => run(index, !after);
window.onkeydown = (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat || loading) return;
  if (/^[1-5]$/.test(e.key)) run(Number(e.key) - 1, false);
  if (e.key === "Escape") run(index, false);
  if (
    e.key === "Enter" &&
    (document.activeElement === document.body || document.activeElement.matches("nav button,.row"))
  ) {
    e.preventDefault();
    run(index, !after);
  }
  if (result && ["ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    inspect((selected + (e.key === "ArrowUp" ? -1 : 1) + result.rows.length) % result.rows.length);
  }
};
run(0, false);
