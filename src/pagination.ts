import { DocumentMap } from "./dom-map";
import { ReadingProgress } from "./progress";

export function pageForCoordinate(coordinate: number, step: number, count: number): number {
  return Math.max(0, Math.min(count - 1, Math.floor((coordinate + 0.5) / step)));
}

export class Paginator {
  readonly root: HTMLElement;
  readonly viewport: HTMLElement;
  readonly flow: HTMLElement;
  private readonly tail: HTMLElement;
  private readonly progress: HTMLElement;
  private readingProgress?: ReadingProgress;
  private step = 1;
  private width = 1;
  private page = 0;
  private count = 1;
  private map?: DocumentMap;
  private anchor = 0;
  private observer?: ResizeObserver;
  private contentObserver?: ResizeObserver;
  private resizeFrame = 0;
  private settleTimer = 0;
  private lastWheel = 0;
  private wheelAmount = 0;
  private wheelConsumed = false;
  private disposed = false;

  constructor(
    readonly host: HTMLElement,
    readonly nativePreview: HTMLElement,
    private readonly onPage: (anchor: number | undefined, top: number | undefined) => void,
  ) {
    this.root = host.createDiv({ cls: "bmr-reader" });
    this.viewport = this.root.createDiv({ cls: "bmr-viewport" });
    this.viewport.tabIndex = 0;
    this.flow = this.viewport.createDiv({ cls: "bmr-flow markdown-rendered" });
    this.tail = this.viewport.createDiv({ cls: "bmr-tail" });
    this.progress = this.root.createDiv({ cls: "bmr-progress" });
    this.progress.setAttribute("role", "status");
    this.viewport.addEventListener("wheel", this.wheel, { passive: false });
    this.observer = new ResizeObserver(() => this.scheduleLayout());
    this.observer.observe(host);
    this.observer.observe(nativePreview);
    this.contentObserver = new ResizeObserver(() => this.scheduleLayout());
    this.root.addEventListener("load", this.handleLoad, true);
    this.root.ownerDocument.fonts?.ready.then(() => this.scheduleLayout()).catch(() => {});
    host.addClass("bmr-host");
    nativePreview.addClass("bmr-native-covered");
  }

  setMap(map: DocumentMap, anchor: number) {
    if (this.map?.projection !== map.projection) {
      this.readingProgress = new ReadingProgress(map.projection);
    }
    this.map = map;
    this.anchor = anchor;
    this.contentObserver?.disconnect();
    for (const block of this.flow.children) this.contentObserver?.observe(block);
    this.layout();
    // Images, fonts and property widgets may finish layout after the first render.
    this.scheduleLayout();
    this.root.win.clearTimeout(this.settleTimer);
    this.settleTimer = this.root.win.setTimeout(() => this.layout(), 250);
  }

  get currentAnchor(): number {
    return this.anchor;
  }

  get pageIndex(): number {
    return this.page;
  }

  get pageCount(): number {
    return this.count;
  }

  scheduleLayout() {
    if (this.disposed || this.resizeFrame) return;
    this.resizeFrame = this.root.win.requestAnimationFrame(() => {
      this.resizeFrame = 0;
      this.layout();
    });
  }

  private handleLoad = () => this.scheduleLayout();

  layout() {
    if (this.disposed || !this.root.isConnected || !this.map) return;
    const win = this.root.win;
    const style = win.getComputedStyle(this.nativePreview);
    const padding = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft];
    this.root.style.padding = padding.join(" ");
    this.root.style.fontSize = style.fontSize;
    this.root.style.fontFamily = style.fontFamily;
    this.root.style.lineHeight = style.lineHeight;
    const sizer = this.nativePreview.querySelector<HTMLElement>(".markdown-preview-sizer");
    const nativeWidth = sizer?.getBoundingClientRect().width ?? 0;
    this.viewport.style.maxWidth = nativeWidth > 0 ? `min(100%, ${nativeWidth}px)` : "100%";
    this.viewport.style.removeProperty("width");

    // A dragged sidebar can leave a fractional CSS width. clientWidth rounds
    // that width, while CSS columns retain the fraction. The difference grows
    // with every page, so give both the viewport and the columns the same
    // whole-pixel width before calculating the page stride.
    const availableWidth = this.viewport.getBoundingClientRect().width;
    const height = this.viewport.clientHeight;
    if (availableWidth < 20 || height < 20) return;
    this.width = Math.floor(availableWidth);
    this.viewport.style.width = `${this.width}px`;
    this.progress.style.width = `${this.width}px`;

    const gap = 24;
    this.step = this.width + gap;
    this.flow.style.setProperty("--bmr-page-width", `${this.width}px`);
    this.flow.style.setProperty("--bmr-page-height", `${height}px`);
    this.flow.style.setProperty("--bmr-page-gap", `${gap}px`);
    this.updatePageCount();
    this.goToOffset(this.anchor);
  }

  private updatePageCount() {
    if (this.width < 20) return;
    const gap = this.step - this.width;
    // The final column also receives a full-sized viewport.
    this.count = Math.max(1, Math.ceil((this.flow.scrollWidth + gap - 1) / this.step));
    this.tail.style.left = `${(this.count - 1) * this.step + this.width - 1}px`;
  }

  goToOffset(offset: number) {
    this.anchor = offset;
    if (offset <= 0) {
      this.showPage(0, false);
      return;
    }
    const rect = this.map?.rectAtSourceOffset(offset);
    if (rect && this.width > 0) {
      const bounds = this.viewport.getBoundingClientRect();
      const coordinate = rect.left - bounds.left + this.viewport.scrollLeft;
      this.showPage(pageForCoordinate(coordinate, this.step, this.count), false);
    } else {
      this.showPage(this.page, false);
    }
  }

  turn(direction: number) {
    this.updatePageCount();
    const next = Math.max(0, Math.min(this.count - 1, this.page + direction));
    if (next !== this.page) this.showPage(next, true);
  }

  private showPage(index: number, updateAnchor: boolean) {
    this.page = Math.max(0, Math.min(this.count - 1, index));
    this.viewport.scrollLeft = this.page * this.step;
    const center = this.map?.sourceOffsetForPage(this.viewport);
    const top = this.map?.sourceOffsetForPage(this.viewport, false);
    if (updateAnchor && center !== undefined) this.anchor = center;
    const label = this.readingProgress?.labelAt(this.anchor) ?? "";
    if (this.progress.textContent !== label) this.progress.textContent = label;
    this.onPage(this.anchor, top);
  }

  private wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.deltaY === 0) return;
    const target = event.target as HTMLElement | null;
    const scrollable = target?.closest<HTMLElement>(".bmr-flow pre, .bmr-flow .table-wrapper, .bmr-flow .callout");
    if (scrollable && scrollable.scrollHeight > scrollable.clientHeight + 2) {
      const canScroll = event.deltaY > 0
        ? scrollable.scrollTop + scrollable.clientHeight < scrollable.scrollHeight - 2
        : scrollable.scrollTop > 1;
      if (canScroll) return;
    }
    event.preventDefault();
    event.stopPropagation();
    const now = performance.now();
    if (now - this.lastWheel > 150) {
      this.wheelConsumed = false;
      this.wheelAmount = 0;
    }
    this.lastWheel = now;
    if (this.wheelConsumed) return;
    const pixels = event.deltaMode === 1 ? event.deltaY * 24 : event.deltaMode === 2 ? event.deltaY * this.viewport.clientHeight : event.deltaY;
    if (Math.sign(this.wheelAmount) !== Math.sign(pixels)) this.wheelAmount = 0;
    this.wheelAmount += pixels;
    if (Math.abs(this.wheelAmount) >= 30) {
      this.wheelConsumed = true;
      this.turn(Math.sign(this.wheelAmount));
    }
  };

  destroy() {
    this.disposed = true;
    if (this.resizeFrame) this.root.win.cancelAnimationFrame(this.resizeFrame);
    this.root.win.clearTimeout(this.settleTimer);
    this.observer?.disconnect();
    this.contentObserver?.disconnect();
    this.viewport.removeEventListener("wheel", this.wheel);
    this.root.removeEventListener("load", this.handleLoad, true);
    this.nativePreview.removeClass("bmr-native-covered");
    this.host.removeClass("bmr-host");
    this.root.remove();
  }
}
