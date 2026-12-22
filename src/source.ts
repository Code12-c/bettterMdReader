export const COLORS = [
  { name: "Red", marker: "🔴", css: "#e55b5b" },
  { name: "Orange", marker: "🟠", css: "#e59548" },
  { name: "Yellow", marker: "🟡", css: "#e5c74d" },
  { name: "Green", marker: "🟢", css: "#65b779" },
  { name: "Blue", marker: "🔵", css: "#5999e4" },
  { name: "Purple", marker: "🟣", css: "#a77bd9" },
] as const;

export type PenColor = typeof COLORS[number]["marker"];
export type Color = PenColor | "";

export interface Highlight {
  start: number;
  contentStart: number;
  contentEnd: number;
  end: number;
  color: Color;
}

interface AtomicRange {
  start: number;
  end: number;
}

export interface SourceUnit {
  start: number;
  end: number;
  highlight?: Highlight;
  atomic?: AtomicRange;
  editable: boolean;
}

export interface SourceHeading {
  offset: number;
  level: number;
}

export interface Projection {
  source: string;
  text: string;
  units: SourceUnit[];
  highlights: Highlight[];
  headings: SourceHeading[];
}

export interface SourceEdit {
  from: number;
  to: number;
  text: string;
}

export interface NormalizedText {
  text: string;
  ranges: Array<{ start: number; end: number }>;
}

/** Normalizes HTML's collapsible whitespace while retaining UTF-16 offsets. */
export function normalizeText(text: string): NormalizedText {
  const ranges: NormalizedText["ranges"] = [];
  let normalized = "";
  for (let i = 0; i < text.length; i++) {
    if (/\s/u.test(text[i])) {
      const start = i;
      while (i + 1 < text.length && /\s/u.test(text[i + 1])) i++;
      normalized += " ";
      ranges.push({ start, end: i + 1 });
    } else {
      normalized += text[i];
      ranges.push({ start: i, end: i + 1 });
    }
  }
  return { text: normalized, ranges };
}

function escapedAt(source: string, index: number): boolean {
  let count = 0;
  while (index > 0 && source[--index] === "\\") count++;
  return count % 2 !== 0;
}

function findClosing(source: string, marker: string, from: number, end: number): number {
  let next = source.indexOf(marker, from);
  while (next >= 0 && next + marker.length <= end) {
    if (!escapedAt(source, next)) return next;
    next = source.indexOf(marker, next + marker.length);
  }
  return -1;
}

function matchingBracket(source: string, start: number, end: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    if (escapedAt(source, i)) continue;
    if (source[i] === open) depth++;
    if (source[i] === close && --depth === 0) return i;
  }
  return -1;
}

function decodeEntity(entity: string): string | undefined {
  if (/^&#x[\da-f]+;$/i.test(entity)) {
    const value = Number.parseInt(entity.slice(3, -1), 16);
    if (value <= 0x10ffff) return String.fromCodePoint(value);
  }
  if (/^&#\d+;$/.test(entity)) {
    const value = Number.parseInt(entity.slice(2, -1), 10);
    if (value <= 0x10ffff) return String.fromCodePoint(value);
  }
  const entities: Record<string, string> = {
    "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"',
    "&apos;": "'", "&nbsp;": " ", "&ndash;": "–", "&mdash;": "—",
    "&hellip;": "…", "&ldquo;": "“", "&rdquo;": "”",
  };
  return entities[entity];
}

/**
 * Produces a character-level representation of visible Markdown text.
 * Syntax that cannot safely be rewritten is kept opaque or marked atomic.
 */
export function projectMarkdown(source: string): Projection {
  const units: SourceUnit[] = [];
  const highlights: Highlight[] = [];
  const headings: SourceHeading[] = [];
  const referenceLabels = new Set(
    Array.from(source.matchAll(/^\s{0,3}\[([^\]^][^\]]*)\]:\s*\S+/gm),
      match => match[1].trim().replace(/\s+/g, " ").toLowerCase()),
  );
  let text = "";

  function append(value: string, unit: SourceUnit) {
    const normalized = normalizeText(value).text;
    for (let i = 0; i < normalized.length; i++) {
      const char = normalized[i];
      if (char === " " && text.endsWith(" ")) continue;
      text += char;
      units.push(unit);
    }
  }

  function inline(start: number, end: number, highlight?: Highlight, atomic?: AtomicRange, editable = true) {
    const unit = (from: number, to: number): SourceUnit =>
      ({ start: from, end: to, highlight, atomic, editable });

    for (let i = start; i < end;) {
      const char = source[i];
      const rest = source.slice(i, end);

      if (char === "\\" && i + 1 < end && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(source[i + 1])) {
        append(source[i + 1], unit(i, i + 2));
        i += 2;
        continue;
      }

      if (rest.startsWith("%%")) {
        const close = findClosing(source, "%%", i + 2, end);
        if (close >= 0) { i = close + 2; continue; }
      }

      if (char === "`" || char === "$") {
        const marker = rest.match(char === "`" ? /^`+/ : /^\$+/)?.[0] ?? char;
        const close = findClosing(source, marker, i + marker.length, end);
        if (close >= 0) {
          // Code and equations are atomic source ranges; their syntax stays intact.
          const protectedRange = { start: i, end: close + marker.length };
          if (char === "`") {
            for (let j = i + marker.length; j < close; j++) {
              append(source[j], { ...unit(j, j + 1), atomic: protectedRange, editable: false });
            }
          } else if (highlight) {
            append("\uFFFC", { ...unit(i, protectedRange.end), atomic: protectedRange, editable: false });
          }
          i = protectedRange.end;
          continue;
        }
      }

      if (rest.startsWith("==") && !highlight) {
        const close = findClosing(source, "==", i + 2, end);
        if (close > i + 2) {
          const color = COLORS.find(c => c.marker && source.startsWith(c.marker, i + 2))?.marker ?? "";
          const span: Highlight = {
            start: i, contentStart: i + 2 + color.length,
            contentEnd: close, end: close + 2, color,
          };
          highlights.push(span);
          inline(span.contentStart, span.contentEnd, span, atomic, editable);
          i = span.end;
          continue;
        }
      }

      const wikiStart = rest.startsWith("![[") ? i + 1 : rest.startsWith("[[") ? i : -1;
      if (wikiStart >= 0) {
        const close = findClosing(source, "]]", wikiStart + 2, end);
        if (close >= 0) {
          if (wikiStart === i) {
            const target = source.slice(wikiStart + 2, close);
            const pipe = target.lastIndexOf("|");
            const labelStart = pipe < 0 ? wikiStart + 2 : wikiStart + 3 + pipe;
            const group = { start: i, end: close + 2 };
            for (let j = labelStart; j < close; j++) {
              append(source[j], { ...unit(j, j + 1), atomic: group });
            }
          }
          i = close + 2;
          continue;
        }
      }

      const bracket = char === "[" ? i : rest.startsWith("![") ? i + 1 : -1;
      if (bracket >= 0) {
        const close = matchingBracket(source, bracket, end, "[", "]");
        if (close >= 0 && source[close + 1] === "(") {
          const targetEnd = matchingBracket(source, close + 1, end, "(", ")");
          if (targetEnd >= 0) {
            if (bracket === i) {
              inline(bracket + 1, close, highlight, { start: i, end: targetEnd + 1 }, editable);
            }
            i = targetEnd + 1;
            continue;
          }
        }
        if (close >= 0 && source[bracket + 1] === "^") {
          i = close + 1;
          continue;
        }
        if (close >= 0) {
          const referenceEnd = source[close + 1] === "["
            ? matchingBracket(source, close + 1, end, "[", "]") : -1;
          const label = source.slice(bracket + 1, close);
          const id = referenceEnd >= 0 ? source.slice(close + 2, referenceEnd) || label : label;
          if (referenceLabels.has(id.trim().replace(/\s+/g, " ").toLowerCase())) {
            const group = { start: i, end: (referenceEnd >= 0 ? referenceEnd : close) + 1 };
            if (bracket === i) inline(bracket + 1, close, highlight, group, editable);
            i = group.end;
            continue;
          }
        }
      }

      if (char === "<") {
        const url = rest.match(/^<(?:https?:\/\/|mailto:)[^<>]+>/i)?.[0];
        if (url) {
          const group = { start: i, end: i + url.length };
          for (let j = i + 1; j < group.end - 1; j++) {
            append(source[j], { ...unit(j, j + 1), atomic: group });
          }
          i = group.end;
          continue;
        }
        const tag = rest.match(/^<\/?[a-z][^<>]*>/i)?.[0];
        if (tag) {
          const open = tag.match(/^<([a-z][\w-]*)\b/i);
          if (open && !tag.endsWith("/>")) {
            const close = source.toLowerCase().indexOf("</" + open[1].toLowerCase() + ">", i + tag.length);
            if (close >= 0 && close < end) {
              const group = { start: i, end: close + open[1].length + 3 };
              inline(i + tag.length, close, highlight, group, false);
              i = group.end;
              continue;
            }
          }
          // HTML attributes must never receive Markdown delimiters.
          i += tag.length;
          continue;
        }
      }

      if (char === "&") {
        const match = rest.match(/^&(?:#[\da-fx]+|[a-z]+);/i)?.[0];
        const value = match && decodeEntity(match);
        if (match && value !== undefined) {
          append(value, unit(i, i + match.length));
          i += match.length;
          continue;
        }
      }

      const style = ["***", "___", "**", "__", "~~", "*", "_"].find(marker =>
        rest.startsWith(marker) && !/\s/.test(source[i + marker.length] ?? " ")
        && !(marker === "_" && /[\p{L}\p{N}]/u.test(source[i - 1] ?? " ")));
      if (style) {
        const close = findClosing(source, style, i + style.length, end);
        if (close > i + style.length && !/\s/.test(source[close - 1])) {
          inline(i + style.length, close, highlight, atomic, editable);
          i = close + style.length;
          continue;
        }
      }

      append(char, unit(i, i + 1));
      i++;
    }
  }

  const lines = source.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean) ?? [];
  let offset = 0;
  let fence: string | undefined;
  let comment = false;
  let frontmatter = false;
  let table = false;

  const tableSeparator = (line: string) =>
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const lineStart = offset;
    offset += line.length;
    const body = line.replace(/\r?\n$/, "");
    const trimmed = body.trim();
    if (lineIndex === 0 && trimmed === "---") { frontmatter = true; continue; }
    if (frontmatter) {
      if (trimmed === "---" || trimmed === "...") frontmatter = false;
      continue;
    }
    if (trimmed.startsWith("%%")) {
      if (comment || !trimmed.slice(2).includes("%%")) comment = !comment;
      continue;
    }
    if (comment) continue;

    const prefix = body.match(/^\s*(?:>\s*)*/)?.[0].length ?? 0;
    const afterQuote = body.slice(prefix);
    const fenceStart = afterQuote.match(/^(`{3,}|~{3,})/);
    if (fence) {
      if (fence === "$$") {
        if (trimmed === "$$") fence = undefined;
      } else if (fenceStart?.[1][0] === fence[0] && fenceStart[1].length >= fence.length) {
        fence = undefined;
      } else {
        for (let j = lineStart + prefix; j < lineStart + body.length; j++) {
          append(source[j], { start: j, end: j + 1, editable: false });
        }
        append(" ", { start: offset - 1, end: offset, editable: false });
      }
      continue;
    }
    if (fenceStart) { fence = fenceStart[1]; continue; }
    if (/^\s*\$\$\s*$/.test(body)) { fence = "$$"; continue; }
    if (/^\s*\[[^\]]+\]:/.test(body)) continue;
    if (/^\s{0,3}(?:\*\s*){3,}$|^\s{0,3}(?:-\s*){3,}$|^\s{0,3}(?:_\s*){3,}$/.test(body)) continue;
    if (/^\s*(?:=+|-+)\s*$/.test(body) && lineIndex > 0) continue;

    let start = lineStart + prefix;
    let end = lineStart + body.length;
    const blockMarker = source.slice(start, end).match(/^(?:#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[[ xX-]\]\s+)?|\[![^\]]+\][+-]?\s*)/);
    const heading = body.match(/^ {0,3}(#{1,6})[ \t]+\S/);
    const setext = lines[lineIndex + 1]?.match(/^ {0,3}(=+|-+)[ \t]*(?:\r?\n)?$/);
    if (heading) {
      headings.push({ offset: lineStart, level: heading[1].length });
    } else if (trimmed && !blockMarker && prefix <= 3 && !body.includes("|") && setext) {
      headings.push({ offset: lineStart, level: setext[1][0] === "=" ? 1 : 2 });
    }
    if (blockMarker) start += blockMarker[0].length;
    const blockId = source.slice(start, end).match(/\s+\^[\w-]+\s*$/);
    if (blockId) end -= blockId[0].length;
    const closingHeading = blockMarker?.[0].startsWith("#") && source.slice(start, end).match(/\s+#+\s*$/);
    if (closingHeading) end -= closingHeading[0].length;

    if (tableSeparator(body)) { table = true; continue; }
    if (tableSeparator(lines[lineIndex + 1] ?? "")) table = true;
    if (table && !body.includes("|")) table = false;
    if (table) {
      let cellStart = start;
      for (let j = start; j <= end; j++) {
        if (j === end || (source[j] === "|" && !escapedAt(source, j))) {
          inline(cellStart, j);
          append(" ", { start: j, end: j, editable: false });
          cellStart = j + 1;
        }
      }
    } else {
      inline(start, end);
    }
    append(" ", { start: end, end: offset, editable: false });
  }
  return { source, text, units, highlights, headings };
}

interface PaintRange {
  start: number;
  end: number;
  color: Color;
}

function coloredRuns(source: string, units: SourceUnit[], colorOf: (unit: SourceUnit) => Color | undefined): PaintRange[] {
  const ranges: PaintRange[] = [];
  const seen = new Set<string>();
  for (const unit of units) {
    const color = colorOf(unit);
    if (color === undefined || (!unit.editable && !(unit.atomic && unit.highlight))) continue;
    const start = unit.atomic?.start ?? unit.start;
    const end = unit.atomic?.end ?? unit.end;
    const key = start + ":" + end + ":" + color;
    if (seen.has(key)) continue;
    seen.add(key);
    const previous = ranges[ranges.length - 1];
    if (previous && previous.end === start && previous.color === color) previous.end = end;
    else ranges.push({ start, end, color });
  }
  return ranges.flatMap(range => {
    const raw = source.slice(range.start, range.end);
    const start = range.start + raw.length - raw.trimStart().length;
    const end = range.end - (raw.length - raw.trimEnd().length);
    return start < end ? [{ ...range, start, end }] : [];
  });
}

function renderColored(source: string, start: number, end: number, ranges: PaintRange[]): string {
  let result = "";
  let cursor = start;
  for (const range of ranges) {
    if (range.start < cursor || range.end > end) continue;
    result += source.slice(cursor, range.start)
      + "==" + range.color + source.slice(range.start, range.end) + "==";
    cursor = range.end;
  }
  return result + source.slice(cursor, end);
}

/** Toggling is based on the selected range, including a partial existing highlight. */
export function toggleHighlight(projection: Projection, selectedIndices: Iterable<number>, color: Color): SourceEdit[] {
  const selected = new Set(selectedIndices);
  const selectedUnits = [...selected].sort((a, b) => a - b)
    .filter(index => projection.units[index]?.editable)
    .map(index => projection.units[index]);
  if (!selectedUnits.length) return [];

  // An entire link is rewritten as a unit. Its link syntax must remain intact.
  const atomic = new Set(selectedUnits.flatMap(unit => unit.atomic ? [unit.atomic] : []));
  for (const group of atomic) {
    const complete = projection.units.every((unit, index) => unit.atomic !== group
      || projection.text[index] === " " || selected.has(index));
    if (!complete) throw new Error("Select the entire link to highlight it.");
  }

  const substantive = [...selected].filter(index => projection.units[index]?.editable && projection.text[index] !== " ");
  if (!substantive.length) return [];
  const remove = substantive.every(index => !!projection.units[index].highlight);
  const unitSet = new Set(selectedUnits);
  const affected = new Set(selectedUnits.flatMap(unit => unit.highlight ? [unit.highlight] : []));
  const edits: SourceEdit[] = [];

  for (const span of affected) {
    const inside = projection.units.filter(unit => unit.highlight === span);
    const ranges = coloredRuns(projection.source, inside, unit =>
      unitSet.has(unit) ? (remove ? undefined : color) : span.color);
    edits.push({
      from: span.start,
      to: span.end,
      text: renderColored(projection.source, span.contentStart, span.contentEnd, ranges),
    });
  }

  if (!remove) {
    const added = coloredRuns(projection.source, selectedUnits.filter(unit => !unit.highlight), () => color);
    for (const range of added) {
      edits.push({
        from: range.start,
        to: range.end,
        text: "==" + range.color + projection.source.slice(range.start, range.end) + "==",
      });
    }
  }
  const merged: SourceEdit[] = [];
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    const previous = merged.at(-1);
    if (previous?.to === edit.from && previous.text.endsWith("==") && edit.text.startsWith("==")) {
      const last = projectMarkdown(previous.text).highlights.at(-1);
      const first = projectMarkdown(edit.text).highlights[0];
      if (last?.end === previous.text.length && first?.start === 0 && last.color === first.color) {
        previous.text = previous.text.slice(0, -2) + edit.text.slice(first.contentStart);
        previous.to = edit.to;
        continue;
      }
    }
    merged.push(edit);
  }
  return merged;
}

export function applyEdits(source: string, edits: SourceEdit[]): string {
  let result = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.from < cursor || edit.to < edit.from || edit.to > source.length) {
      throw new Error("Invalid or overlapping source edits.");
    }
    result += source.slice(cursor, edit.from) + edit.text;
    cursor = edit.to;
  }
  return result + source.slice(cursor);
}

export function lineToOffset(source: string, line: number): number {
  let offset = 0;
  for (let index = 0; index < Math.floor(line) && offset < source.length; index++) {
    const newline = source.indexOf("\n", offset);
    if (newline < 0) return source.length;
    offset = newline + 1;
  }
  return offset;
}

export function offsetToLine(source: string, offset: number): number {
  return source.slice(0, Math.max(0, offset)).split("\n").length - 1;
}

/** Keeps a content anchor stable for insertions or deletions around it. */
export function relocateOffset(previous: string, next: string, offset: number): number {
  offset = Math.max(0, Math.min(previous.length, offset));
  if (previous === next) return offset;
  let prefix = 0;
  while (prefix < previous.length && prefix < next.length && previous[prefix] === next[prefix]) prefix++;
  if (offset <= prefix) return offset;
  let suffix = 0;
  while (suffix < previous.length - prefix && suffix < next.length - prefix
    && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  if (offset >= previous.length - suffix) return Math.max(0, offset + next.length - previous.length);
  const quote = previous.slice(offset, offset + 24);
  if (quote) {
    const match = next.indexOf(quote, prefix);
    if (match >= 0 && next.indexOf(quote, match + 1) < 0) return match;
  }
  return prefix;
}
