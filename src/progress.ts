import type { Projection } from "./source";

interface RemainingProgress {
  total: number;
  chapter?: number;
}

function lowerBound(values: number[], target: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (values[middle] < target) start = middle + 1;
    else end = middle;
  }
  return start;
}

function percentRemaining(position: number, start: number, end: number): number {
  if (end <= start) return 0;
  return Math.ceil(100 * Math.max(0, end - Math.max(start, position)) / (end - start));
}

/** Progress is tied to the logical reading position, independently of layout. */
export class ReadingProgress {
  private readonly offsets: number[];
  private readonly length: number;
  private readonly boundaries: number[];

  constructor(projection: Projection) {
    this.offsets = projection.units.flatMap((unit, index) =>
      /\s|\uFFFC/u.test(projection.text[index]) ? [] : [unit.start]);
    this.length = this.offsets.length || projection.source.length;

    // Use the highest repeated heading level as the chapter level. A single
    // document title is often followed by multiple second-level chapters.
    const counts = new Map<number, number>();
    for (const heading of projection.headings) {
      counts.set(heading.level, (counts.get(heading.level) ?? 0) + 1);
    }
    const level = Math.min(...[...counts].filter(([, count]) => count > 1).map(([level]) => level));
    const chapterStarts = projection.headings.filter(heading => heading.level === level);
    // Introductory material belongs to the first reading section.
    this.boundaries = [0, ...chapterStarts.slice(1).map(heading => this.indexAt(heading.offset)), this.length]
      .filter((value, index, all) => index === 0 || value > all[index - 1]);
  }

  private indexAt(offset: number): number {
    if (this.offsets.length) return lowerBound(this.offsets, offset);
    return Math.max(0, Math.min(this.length, offset));
  }

  at(offset: number): RemainingProgress {
    const position = this.indexAt(offset);
    const total = percentRemaining(position, 0, this.length);
    if (this.boundaries.length < 3) return { total };

    // At a heading boundary the next chapter begins at 100%.
    let chapter = this.boundaries.length - 2;
    for (let index = 1; index < this.boundaries.length - 1; index++) {
      if (position < this.boundaries[index]) {
        chapter = index - 1;
        break;
      }
    }
    return { total, chapter: percentRemaining(position, this.boundaries[chapter], this.boundaries[chapter + 1]) };
  }

  labelAt(offset: number): string {
    const { chapter, total } = this.at(offset);
    return chapter === undefined ? `Total ${total}%` : `Chapter ${chapter}% · Total ${total}%`;
  }
}
