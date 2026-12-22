import assert from "node:assert/strict";
import test from "node:test";
import { ReadingProgress } from "../src/progress.ts";
import { projectMarkdown } from "../src/source.ts";

test("uses the highest repeated heading level for chapter boundaries", () => {
  const source = "# Book\n\n## First\n\nabcdef\n\n### Detail\n\nfghij\n\n## Second\n\nklmnop\n\n### More\n\nqrstu";
  const progress = new ReadingProgress(projectMarkdown(source));
  assert.deepEqual(progress.at(0), { total: 100, chapter: 100 });
  assert.ok(progress.at(source.indexOf("### Detail")).chapter! < 100);
  assert.equal(progress.at(source.indexOf("## Second")).chapter, 100);
  assert.deepEqual(progress.at(source.length), { total: 0, chapter: 0 });
});

test("shows only total progress when there are no chapter divisions", () => {
  const source = "# Title\n\nA short article.";
  const progress = new ReadingProgress(projectMarkdown(source));
  assert.equal(progress.labelAt(0), "Total 100%");
  assert.equal(progress.labelAt(source.length), "Total 0%");
});

test("does not treat a heading in a fenced code block as a chapter", () => {
  const source = "# Title\n\n```md\n# Example\n# Other example\n```\n\nText";
  const projection = projectMarkdown(source);
  assert.equal(projection.headings.length, 1);
  assert.equal(new ReadingProgress(projection).labelAt(0), "Total 100%");
});

test("recognizes setext chapter headings", () => {
  const source = "First\n-----\n\nabc\n\nSecond\n------\n\ndef";
  const progress = new ReadingProgress(projectMarkdown(source));
  assert.equal(progress.at(source.indexOf("Second")).chapter, 100);
  assert.equal(progress.at(source.length).chapter, 0);
});

test("native highlight markup does not change reading progress", () => {
  const source = "First text. Second text. Third text.";
  const marked = "==🟡First text.== Second text. Third text.";
  const first = new ReadingProgress(projectMarkdown(source));
  const second = new ReadingProgress(projectMarkdown(marked));
  assert.deepEqual(first.at(source.indexOf("Second")), second.at(marked.indexOf("Second")));
});

test("handles empty and image-only documents", () => {
  assert.equal(new ReadingProgress(projectMarkdown("")).labelAt(0), "Total 0%");
  const source = "![[image.png]]";
  const progress = new ReadingProgress(projectMarkdown(source));
  assert.equal(progress.labelAt(0), "Total 100%");
  assert.equal(progress.labelAt(source.length), "Total 0%");
});
