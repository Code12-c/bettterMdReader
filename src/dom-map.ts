import { normalizeText, type Projection } from "./source";

interface TextPosition {
  start: number;
  end: number;
  index: number;
}

interface TextMapping {
  node: Text;
  positions: TextPosition[];
}

const generatedContent = [
  "button", "svg", ".bmr-native-header", ".math", ".math-block", ".mermaid", ".internal-embed",
  ".markdown-embed", ".footnote-ref", ".footnotes", ".metadata-container",
  ".callout-icon", ".callout-fold", ".heading-collapse-indicator",
  ".list-collapse-indicator", ".dataview", ".block-language-dataview",
].join(",");

function textNodes(root: HTMLElement): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.textContent?.trim() || node.parentElement?.closest(generatedContent)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

export class DocumentMap {
  private readonly nodes: TextMapping[] = [];
  private readonly byNode = new Map<Text, TextMapping>();

  constructor(readonly root: HTMLElement, readonly projection: Projection) {
    let cursor = 0;
    const sourceText = projection.text;
    const nodes = textNodes(root);

    for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
      const node = nodes[nodeIndex];
      const normalized = normalizeText(node.data);
      const leading = normalized.text.length - normalized.text.trimStart().length;
      const value = normalized.text.trim();
      if (!value) continue;
      while (sourceText[cursor] === " " || sourceText[cursor] === "\uFFFC") cursor++;

      let found = cursor;
      if (!sourceText.startsWith(value, cursor)) {
        const candidate = sourceText.indexOf(value, cursor);
        if (candidate < 0 || candidate - cursor > 2048) continue;

        // Reconnect after omitted or generated Markdown only with surrounding evidence.
        const nextValue = nodes[nodeIndex + 1] && normalizeText(nodes[nodeIndex + 1].data).text.trim();
        const after = candidate + value.length;
        const nextMatches = !nextValue || sourceText.slice(after).trimStart().startsWith(nextValue);
        const second = sourceText.indexOf(value, candidate + value.length);
        const distinctive = value.length >= 12 && (second < 0 || second - candidate > 2048);
        if (!distinctive && (value.length < 4 || !nextMatches || (second >= 0 && second - candidate < 256))) continue;
        found = candidate;
      }

      const positions: TextPosition[] = [];
      for (let i = 0; i < value.length; i++) {
        const range = normalized.ranges[leading + i];
        positions.push({ ...range, index: found + i });
      }

      // Preserve whitespace at inline formatting boundaries.
      if (leading && found > 0 && sourceText[found - 1] === " ") {
        positions.unshift({ ...normalized.ranges[leading - 1], index: found - 1 });
      }
      if (leading + value.length < normalized.ranges.length && sourceText[found + value.length] === " ") {
        positions.push({ ...normalized.ranges[leading + value.length], index: found + value.length });
      }
      const mapping = { node, positions };
      this.nodes.push(mapping);
      this.byNode.set(node, mapping);
      cursor = found + value.length;
    }
  }

  selectedIndices(range: Range): Set<number> {
    const indices = new Set<number>();
    for (const node of textNodes(this.root)) {
      if (!range.intersectsNode(node)) continue;
      const start = range.startContainer === node ? range.startOffset : 0;
      const end = range.endContainer === node ? range.endOffset : node.length;
      if (start >= end || !node.data.slice(start, end).trim()) continue;
      if (node.parentElement?.closest("pre, code, .math, .math-block")) {
        throw new Error("Code and equations cannot be highlighted.");
      }
      const mapped = this.byNode.get(node);
      if (!mapped) throw new Error("This text could not be located safely in the Markdown source.");
      const selected = mapped.positions.filter(position => position.end > start && position.start < end);
      if (selected.some(position => !this.projection.units[position.index]?.editable && this.projection.text[position.index] !== " ")) {
        throw new Error("Code and generated content cannot be highlighted.");
      }
      selected.filter(position => this.projection.units[position.index]?.editable)
        .forEach(position => indices.add(position.index));
    }
    return indices;
  }

  private rangeFor(mapping: TextMapping, position: TextPosition): Range {
    const range = this.root.ownerDocument.createRange();
    range.setStart(mapping.node, position.start);
    range.setEnd(mapping.node, position.end);
    return range;
  }

  rectAtSourceOffset(offset: number): DOMRect | undefined {
    let preceding: { mapping: TextMapping; position: TextPosition } | undefined;
    for (const mapping of this.nodes) {
      for (const position of mapping.positions) {
        const unit = this.projection.units[position.index];
        if (this.projection.text[position.index] === " ") continue;
        // A source line may begin with Markdown heading or list markers. Resolve
        // to its first visible character rather than the end of the previous line.
        if (unit.end > offset || unit.start >= offset) {
          return this.rangeFor(mapping, position).getBoundingClientRect();
        }
        preceding = { mapping, position };
      }
    }
    return preceding && this.rangeFor(preceding.mapping, preceding.position).getBoundingClientRect();
  }

  sourceOffsetForPage(viewport: HTMLElement, center = true): number | undefined {
    const bounds = viewport.getBoundingClientRect();
    const y = center ? bounds.top + bounds.height / 2 : bounds.top + 3;
    const doc = this.root.ownerDocument;
    for (const delta of [0, 12, -12, 24, -24, 36, -36]) {
      const pointY = y + delta;
      if (pointY < bounds.top || pointY >= bounds.bottom) continue;
      for (const ratio of [0.08, 0.4, 0.7]) {
        const caret = doc.caretRangeFromPoint?.(bounds.left + bounds.width * ratio, pointY);
        if (caret?.startContainer.nodeType !== Node.TEXT_NODE) continue;
        const mapped = this.byNode.get(caret.startContainer as Text);
        if (!mapped) continue;
        const position = mapped.positions.find(pos => pos.end > caret.startOffset) ?? mapped.positions.at(-1);
        if (!position) continue;
        const rect = this.rangeFor(mapped, position).getBoundingClientRect();
        if (rect.right > bounds.left && rect.left < bounds.right && rect.bottom > bounds.top && rect.top < bounds.bottom) {
          return this.projection.units[position.index].start;
        }
      }
    }
    let best: { offset: number; distance: number } | undefined;

    for (const mapping of this.nodes) {
      const range = this.root.ownerDocument.createRange();
      range.selectNodeContents(mapping.node);
      const rects = Array.from(range.getClientRects()).filter(rect =>
        rect.right > bounds.left + 1 && rect.left < bounds.right - 1
        && rect.bottom > bounds.top && rect.top < bounds.bottom);
      if (!rects.length) continue;

      const closest = rects.reduce((a, b) => Math.abs(a.top - y) < Math.abs(b.top - y) ? a : b);
      const candidateDistance = Math.abs(closest.top + closest.height / 2 - y);
      if (best && candidateDistance > best.distance + 1) continue;

      // Find the character on this line without scanning the whole paragraph.
      const positions = mapping.positions;
      let low = 0, high = positions.length - 1;
      const coordinate = (index: number) => this.rangeFor(mapping, positions[index]).getBoundingClientRect();
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        const rect = coordinate(mid);
        const before = rect.right <= bounds.left
          || (rect.left < bounds.right && rect.top < closest.top - 1);
        if (before) low = mid + 1;
        else high = mid;
      }
      const position = positions[low];
      const charRect = coordinate(low);
      if (charRect.right <= bounds.left || charRect.left >= bounds.right) continue;
      best = { offset: this.projection.units[position.index].start, distance: candidateDistance };
    }
    return best?.offset;
  }
}

/** Expands a tap to a sentence or to the enclosing rendered paragraph. */
export function rangeAroundPoint(root: HTMLElement, x: number, y: number, paragraph: boolean): Range | undefined {
  const doc = root.ownerDocument;
  const caret = doc.caretRangeFromPoint?.(x, y);
  if (!caret || !root.contains(caret.startContainer)) return undefined;
  const element = caret.startContainer.nodeType === Node.TEXT_NODE
    ? caret.startContainer.parentElement : caret.startContainer as HTMLElement;
  const block = element?.closest("p, li, blockquote, h1, h2, h3, h4, h5, h6, td, th");
  if (!block || !root.contains(block)) return undefined;
  const nodes = textNodes(block as HTMLElement);
  if (!nodes.length) return undefined;
  const full = doc.createRange();
  if (paragraph) {
    full.selectNodeContents(block);
    return full;
  }

  let content = "";
  let caretIndex = 0;
  for (const node of nodes) {
    if (node === caret.startContainer) caretIndex = content.length + caret.startOffset;
    content += node.data;
  }
  const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : undefined;
  let start = 0, end = content.length;
  if (segmenter) {
    for (const segment of segmenter.segment(content)) {
      if (caretIndex >= segment.index && caretIndex < segment.index + segment.segment.length) {
        start = segment.index;
        end = segment.index + segment.segment.length;
        break;
      }
    }
  } else {
    for (let i = caretIndex - 1; i >= 0; i--) {
      if (/[。！？.!?]/.test(content[i])) { start = i + 1; break; }
    }
    for (let i = caretIndex; i < content.length; i++) {
      if (/[。！？.!?]/.test(content[i])) { end = i + 1; break; }
    }
  }
  while (start < end && /\s/u.test(content[start])) start++;
  while (end > start && /\s/u.test(content[end - 1])) end--;
  let offset = 0;
  let started = false;
  for (const node of nodes) {
    if (!started && start < offset + node.length) {
      full.setStart(node, start - offset);
      started = true;
    }
    if (started && end <= offset + node.length) {
      full.setEnd(node, end - offset);
      return full;
    }
    offset += node.length;
  }
  return undefined;
}
