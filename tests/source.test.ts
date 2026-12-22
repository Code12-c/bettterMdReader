import assert from "node:assert/strict";
import test from "node:test";
import { applyEdits, projectMarkdown, relocateOffset, toggleHighlight } from "../src/source.ts";

function change(source: string, text: string, color: "🟡" | "🔵" = "🟡", occurrence = 0): string {
  const projection = projectMarkdown(source);
  let index = -1;
  for (let n = 0; n <= occurrence; n++) index = projection.text.indexOf(text, index + 1);
  assert.ok(index >= 0, `Text missing: ${text} in ${projection.text}`);
  const indices = Array.from({ length: text.length }, (_, i) => index + i);
  return applyEdits(source, toggleHighlight(projection, indices, color));
}

test("highlights the selected occurrence rather than the first", () => {
  assert.equal(change("重复文字\n\n重复文字", "重复文字", "🟡", 1), "重复文字\n\n==🟡重复文字==");
});

test("removes a whole existing native highlight", () => {
  assert.equal(change("这是==🔵重要内容==。", "重要内容"), "这是重要内容。");
});

test("removes just part of an existing highlight", () => {
  assert.equal(change("==🔵甲乙丙丁==", "乙丙"), "==🔵甲==乙丙==🔵丁==");
});

test("keeps inline formatting around a selection", () => {
  assert.equal(change("Hello **important** idea.", "important"), "Hello **==🟡important==** idea.");
});

test("keeps formatted content when splitting an existing highlight", () => {
  assert.equal(change("==🔵**abc** def==", "b"), "**==🔵a==b==🔵c==** ==🔵def==");
});

test("wraps a complete wiki link atomically", () => {
  assert.equal(change("Read [[Notes|the link]] today", "the link"), "Read ==🟡[[Notes|the link]]== today");
  assert.throws(() => change("Read [[Notes|the link]] today", "link"), /entire link/);
});

test("preserves list markers and document line boundaries", () => {
  assert.equal(change("- Alpha\n- Beta", "Alpha Beta"), "- ==🟡Alpha==\n- ==🟡Beta==");
});

test("ignores frontmatter and protects code", () => {
  const projection = projectMarkdown("---\ntitle: Test\n---\n\nText `a == b`.\n\n```c\nint x;\n```\n\nEnd.");
  assert.ok(!projection.text.includes("title"));
  assert.equal(projection.highlights.length, 0);
  assert.equal(projection.units[projection.text.indexOf("int x")].editable, false);
  assert.equal(projection.units[projection.text.indexOf("End.")].editable, true);
});

test("continues normal projection after display math", () => {
  const projection = projectMarkdown("Before\n$$\nx^2\n$$\nAfter");
  assert.equal(projection.text.trim(), "Before After");
});

test("keeps an anchor when text is inserted ahead of it", () => {
  assert.equal(relocateOffset("first\nsecond", "insert\nfirst\nsecond", 6), 13);
});

test("applies the selected color to a mixed range and retains adjacent colors", () => {
  assert.equal(change("==🔵甲乙==丙丁", "乙丙"), "==🔵甲====🟡乙丙==丁");
});

test("preserves a reference link as one source range", () => {
  const source = "[A reference][id]\n\n[id]: https://example.com";
  assert.equal(change(source, "A reference"), "==🟡[A reference][id]==\n\n[id]: https://example.com");
  assert.throws(() => change(source, "reference"), /entire link/);
});

test("preserves highlighted protected code during a partial removal", () => {
  assert.equal(change("==🔵a `code` b==", "a"), "a ==🔵`code` b==");
});

test("preserves highlighted equations during a partial removal", () => {
  assert.equal(change("==🔵a $x$ b==", "a"), "a ==🔵$x$ b==");
});

test("only highlights individual table cells", () => {
  const source = "| One | Two |\n| --- | --- |\n| Alpha | Beta |";
  assert.equal(change(source, "Alpha Beta"), "| One | Two |\n| --- | --- |\n| ==🟡Alpha== | ==🟡Beta== |");
});

test("continues to support existing uncolored Markdown highlights", () => {
  assert.equal(change("==甲乙丙==", "乙"), "==甲==乙==丙==");
});
