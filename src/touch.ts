type Point = Pick<Touch, "identifier" | "clientX" | "clientY">;

const tapSlop = 12;
const swipeDistance = 45;
const axisRatio = 1.5;

export class TouchGesture {
  private readonly start: Point;
  private readonly startTime: number;
  private canSwipeUp = true;
  private canSwipeDown = true;
  private moved = false;

  constructor({ identifier, clientX, clientY }: Point, startTime: number) {
    this.start = { identifier, clientX, clientY };
    this.startTime = startTime;
  }

  blockTurn() {
    this.canSwipeUp = this.canSwipeDown = false;
  }

  // Snapshot each scrollable ancestor at touchstart. Reaching an edge mid-drag
  // should never also turn the page.
  reserveScroll(scrollTop: number, maxScroll: number) {
    if (scrollTop < maxScroll - 2) this.canSwipeUp = false;
    if (scrollTop > 1) this.canSwipeDown = false;
  }

  move(point: Point) {
    const dx = Math.abs(point.clientX - this.start.clientX);
    const dy = Math.abs(point.clientY - this.start.clientY);
    if (dx > tapSlop || dy > tapSlop) this.moved = true;
    // A sidebar drag can finish diagonally as the finger lifts.
    if (dx > swipeDistance && dx > dy * axisRatio) this.blockTurn();
  }

  finish(point: Point, time: number): -1 | 1 | "tap" | undefined {
    if (point.identifier !== this.start.identifier) return;
    this.move(point);
    const dx = point.clientX - this.start.clientX;
    const dy = point.clientY - this.start.clientY;
    if (Math.abs(dy) > swipeDistance && Math.abs(dy) > Math.abs(dx) * axisRatio) {
      if (dy > 0 && this.canSwipeDown) return 1;
      if (dy < 0 && this.canSwipeUp) return -1;
    }
    if (!this.moved && time - this.startTime <= 300) return "tap";
  }
}
