import {
  Component, MarkdownRenderer, MarkdownView, Menu, Notice, Plugin, TFile, resolveSubpath,
  type Editor, type WorkspaceLeaf,
} from "obsidian";
import { EditorView } from "@codemirror/view";
import { DocumentMap, rangeAroundPoint } from "./dom-map";
import { Paginator } from "./pagination";
import { TouchGesture } from "./touch";
import {
  applyEdits, COLORS, lineToOffset, offsetToLine, projectMarkdown, relocateOffset,
  toggleHighlight, type PenColor, type Projection, type SourceEdit,
} from "./source";

interface HighlightHistory {
  before: string;
  after: string;
}

class ReaderSession {
  private path = "";
  private mode?: "source" | "preview";
  private source = "";
  private projection?: Projection;
  private map?: DocumentMap;
  private paginator?: Paginator;
  private renderComponent?: Component;
  private stage?: HTMLElement;
  private action?: HTMLElement;
  private color: PenColor = "🟡";
  private observer: MutationObserver;
  private renderObserver?: MutationObserver;
  private frame = 0;
  private anchor = 0;
  private lastNativeScroll = 0;
  private nativeSyncUntil = 0;
  private nativeApplyScroll?: (line: number) => void;
  private nativeGetScroll?: () => number;
  private releaseNavigation?: () => void;
  private requestedLine?: number;
  private restoreVersion = 0;
  private restoringUntil = 0;
  private generation = 0;
  private writePending = false;
  private destroyed = false;
  private pointerType = "";
  private selectionTimer = 0;
  private tapTimer = 0;
  private tapCount = 0;
  private gesture?: TouchGesture;
  private lastTap?: { x: number; y: number; time: number };
  private history: HighlightHistory[] = [];
  private document: Document;

  constructor(readonly plugin: BetterMdReader, readonly view: MarkdownView) {
    this.document = view.containerEl.ownerDocument;
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(view.contentEl, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });
    view.containerEl.addEventListener("scroll", this.onScroll, true);
    view.containerEl.addEventListener("pointerdown", this.beforePointer, true);
    this.document.addEventListener("keydown", this.onKey, true);
    this.document.addEventListener("selectionchange", this.onSelectionChange);
    this.sync();
  }

  schedule() {
    if (this.destroyed || this.frame) return;
    this.frame = this.view.containerEl.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.sync();
    });
  }

  sync() {
    if (this.destroyed) return;
    const file = this.view.file;
    const mode = this.view.getMode();
    if (!file) {
      this.stop();
      this.path = "";
      this.mode = undefined;
      return;
    }
    const changedFile = file.path !== this.path;
    const hadFile = !!this.path;
    if (changedFile) {
      this.stop();
      this.path = file.path;
      this.source = "";
      this.anchor = 0;
      this.history = [];
      this.requestedLine = undefined;
      this.mode = undefined;
    }
    if (mode === this.mode) return;

    const previous = this.mode;
    this.mode = mode;
    if (mode === "preview") {
      if (previous !== "source" && (!changedFile || !hadFile)) {
        this.anchor = lineToOffset(this.view.getViewData(), this.view.currentMode.getScroll());
      }
      this.restoreVersion++;
      this.restoringUntil = 0;
      this.start(file);
    } else {
      const wasReading = !!this.paginator;
      const target = this.paginator?.currentAnchor ?? this.anchor;
      this.stop();
      if (wasReading) this.restoreEditor(target);
      else this.captureEditor();
    }
  }

  private captureEditor() {
    if (this.view.getMode() !== "source" || !this.view.file || performance.now() < this.restoringUntil) return;
    const editor = this.view.editor;
    const element = this.view.contentEl.querySelector<HTMLElement>(".cm-editor");
    const cm = element && EditorView.findFromDOM(element);
    let offset: number | null = null;
    if (cm) {
      const rect = cm.scrollDOM.getBoundingClientRect();
      const content = cm.contentDOM.getBoundingClientRect();
      if (rect.height > 0) {
        const x = Math.max(rect.left + 2, Math.min(rect.right - 2, content.left + Math.min(content.width / 2, 40)));
        offset = cm.posAtCoords({ x, y: rect.top + rect.height / 2 });
        if (offset === null && cm.visibleRanges.length) {
          const visible = cm.visibleRanges;
          offset = Math.floor((visible[0].from + visible[visible.length - 1].to) / 2);
        }
        if (editor.getScrollInfo().top < 2) offset = 0;
      }
    }
    this.anchor = offset ?? editor.posToOffset(editor.getCursor());
  }

  private restoreEditor(offset: number) {
    const win = this.view.containerEl.win;
    const version = ++this.restoreVersion;
    const path = this.path;
    this.restoringUntil = performance.now() + 450;
    const restore = () => {
      if (this.destroyed || this.restoreVersion !== version || this.path !== path || this.view.getMode() !== "source") return;
      const editor = this.view.editor;
      const position = editor.offsetToPos(Math.min(offset, editor.getValue().length));
      editor.setCursor(position);
      editor.scrollIntoView({ from: position, to: position }, true);
      this.anchor = offset;
    };
    // Native view restoration and cursor-memory plugins can run after a mode switch.
    win.requestAnimationFrame(() => win.requestAnimationFrame(restore));
    win.setTimeout(restore, 90);
    win.setTimeout(restore, 240);
  }

  private start(file: TFile) {
    const host = this.view.previewMode.containerEl;
    const native = host.querySelector<HTMLElement>(".markdown-preview-view");
    if (!native) return;
    this.paginator = new Paginator(host, native, (anchor, top) => {
      if (anchor !== undefined) this.anchor = anchor;
      this.syncNative(top ?? anchor);
    });
    this.color = "🟡";
    this.installNavigationBridge();
    this.paginator.flow.createDiv({ cls: "bmr-reader-loading", text: "Loading pages…" });
    this.action = this.view.addAction("highlighter", "Highlight color", event => this.openColors(event));
    this.action.addClass("bmr-color-action");
    this.updateColor();
    const viewport = this.paginator.viewport;
    viewport.addEventListener("pointerup", this.onPointerUp);
    viewport.addEventListener("click", this.onClick, true);
    viewport.addEventListener("touchstart", this.onTouchStart, { passive: true });
    viewport.addEventListener("touchmove", this.onTouchMove, { passive: true });
    viewport.addEventListener("touchend", this.onTouchEnd, { passive: true });
    viewport.addEventListener("touchcancel", this.onTouchCancel, { passive: true });
    this.nativeSyncUntil = performance.now() + 900;
    void this.render(file);
  }

  private stop() {
    this.generation++;
    this.restoreVersion++;
    this.restoringUntil = 0;
    this.renderObserver?.disconnect();
    this.renderObserver = undefined;
    this.releaseNavigation?.();
    this.releaseNavigation = undefined;
    this.nativeApplyScroll = undefined;
    this.nativeGetScroll = undefined;
    if (this.renderComponent) this.view.removeChild(this.renderComponent);
    this.renderComponent = undefined;
    this.stage?.remove();
    this.stage = undefined;
    const viewport = this.paginator?.viewport;
    viewport?.removeEventListener("pointerup", this.onPointerUp);
    viewport?.removeEventListener("click", this.onClick, true);
    viewport?.removeEventListener("touchstart", this.onTouchStart);
    viewport?.removeEventListener("touchmove", this.onTouchMove);
    viewport?.removeEventListener("touchend", this.onTouchEnd);
    viewport?.removeEventListener("touchcancel", this.onTouchCancel);
    this.paginator?.destroy();
    this.paginator = undefined;
    this.action?.remove();
    this.action = undefined;
    this.projection = undefined;
    this.map = undefined;
    this.document.defaultView?.clearTimeout(this.selectionTimer);
    this.onTouchCancel();
  }

  refresh() {
    if (!this.paginator || !this.view.file || this.mode !== "preview") return;
    void this.render(this.view.file);
  }

  relayout() {
    this.paginator?.scheduleLayout();
  }

  private async render(file: TFile) {
    const paginator = this.paginator;
    if (!paginator) return;
    const generation = ++this.generation;
    let data: string;
    try {
      data = await this.plugin.readContent(file);
    } catch (error) {
      console.error("Better MD Reader: could not read file", error);
      this.fail("Could not read this note.");
      return;
    }
    if (generation !== this.generation || paginator !== this.paginator) return;
    if (data === this.source && this.map) return;
    const nextAnchor = this.source ? relocateOffset(this.source, data, this.anchor) : this.anchor;
    const component = this.view.addChild(new Component());
    const stage = paginator.root.createDiv({ cls: "bmr-render-stage markdown-rendered" });
    stage.style.width = `${paginator.viewport.clientWidth || paginator.root.clientWidth}px`;
    this.stage?.remove();
    this.stage = stage;
    try {
      await MarkdownRenderer.render(this.plugin.app, data, stage, file.path, component);
      if (generation !== this.generation || paginator !== this.paginator) {
        stage.remove();
        this.view.removeChild(component);
        return;
      }
      this.renderObserver?.disconnect();
      if (this.renderComponent) this.view.removeChild(this.renderComponent);
      this.renderComponent = component;
      const header = this.readOnlyHeader(paginator.nativePreview);
      paginator.flow.replaceChildren(...(header ? [header] : []), ...stage.childNodes);
      stage.remove();
      this.stage = undefined;
      this.source = data;
      this.projection = projectMarkdown(data);
      this.map = new DocumentMap(paginator.flow, this.projection);
      const anchor = this.requestedLine === undefined ? nextAnchor : lineToOffset(data, this.requestedLine);
      this.requestedLine = undefined;
      paginator.setMap(this.map, anchor);
      this.renderObserver = new MutationObserver(() => {
        if (!this.paginator || !this.projection) return;
        this.map = new DocumentMap(this.paginator.flow, this.projection);
        this.paginator.setMap(this.map, this.anchor);
      });
      this.renderObserver.observe(paginator.flow, { childList: true, subtree: true, characterData: true });
    } catch (error) {
      stage.remove();
      if (component !== this.renderComponent) this.view.removeChild(component);
      console.error("Better MD Reader: render failed", error);
      if (generation === this.generation) this.fail("Could not paginate this note. Original reading view restored.");
    }
  }

  private readOnlyHeader(native: HTMLElement): HTMLElement | undefined {
    // The native renderer may temporarily detach its header when virtualizing
    // content. Use the public DOM first, with an optional guarded fallback.
    const preview = this.view.previewMode as typeof this.view.previewMode & {
      renderer?: { header?: { el?: HTMLElement } };
    };
    const original = native.querySelector<HTMLElement>(".mod-header") ?? preview.renderer?.header?.el;
    if (!original) return undefined;
    const header = original.cloneNode(true) as HTMLElement;
    header.addClass("bmr-native-header");
    for (const selector of [".inline-title", ".metadata-container"]) {
      const element = original.querySelector<HTMLElement>(selector);
      const clone = header.querySelector<HTMLElement>(selector);
      if (!element || !clone) continue;
      const hiddenInNative = original.isConnected && (element.win.getComputedStyle(element).display === "none" || element.offsetHeight === 0);
      const hiddenProperties = selector === ".metadata-container"
        && (!native.classList.contains("show-properties") || element.getAttribute("data-property-count") === "0");
      if (hiddenInNative || hiddenProperties) clone.remove();
    }
    for (const element of header.querySelectorAll<HTMLElement>("[contenteditable], [tabindex]")) {
      element.removeAttribute("contenteditable");
      element.removeAttribute("tabindex");
    }
    for (const input of header.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")) {
      input.disabled = true;
    }
    return header.childElementCount ? header : undefined;
  }

  private fail(message: string) {
    new Notice(message);
    this.stop();
  }

  private installNavigationBridge() {
    const view = this.view;
    const preview = view.previewMode;
    const applyScrollDescriptor = Object.getOwnPropertyDescriptor(preview, "applyScroll");
    const getScrollDescriptor = Object.getOwnPropertyDescriptor(preview, "getScroll");
    const ephemeralDescriptor = Object.getOwnPropertyDescriptor(view, "setEphemeralState");
    const applyScroll = preview.applyScroll.bind(preview);
    const getScroll = preview.getScroll.bind(preview);
    const ephemeral = view.setEphemeralState.bind(view);
    this.nativeApplyScroll = applyScroll;
    this.nativeGetScroll = getScroll;

    const navigate = (line: number) => {
      if (!Number.isFinite(line) || view.getMode() !== "preview") return;
      if (view.file?.path !== this.path) this.sync();
      if (this.map && this.paginator) this.paginator.goToOffset(lineToOffset(this.source, line));
      else this.requestedLine = line;
    };

    // Keep the public Markdown navigation methods useful for native outline, links,
    // and plugins that navigate to a source line while the reader is active.
    const wrappedApply = (line: number) => {
      applyScroll(line);
      navigate(line);
    };
    const wrappedGet = () => this.map && this.paginator ? this.lastNativeScroll : getScroll();
    const wrappedEphemeral = (state: unknown) => {
      ephemeral(state);
      if (!state || typeof state !== "object") return;
      const position = state as { line?: unknown; scroll?: unknown; subpath?: unknown };
      if (typeof position.line === "number") navigate(position.line);
      else if (typeof position.scroll === "number") navigate(position.scroll);
      else if (typeof position.subpath === "string" && view.file) {
        const cache = this.plugin.app.metadataCache.getFileCache(view.file);
        const location = cache && resolveSubpath(cache, position.subpath);
        if (location) navigate(location.start.line);
      }
    };

    preview.applyScroll = wrappedApply;
    preview.getScroll = wrappedGet;
    view.setEphemeralState = wrappedEphemeral;

    const restore = (target: object, name: string, descriptor: PropertyDescriptor | undefined) => {
      if (descriptor) Object.defineProperty(target, name, descriptor);
      else Reflect.deleteProperty(target, name);
    };
    this.releaseNavigation = () => {
      if (preview.applyScroll === wrappedApply) restore(preview, "applyScroll", applyScrollDescriptor);
      if (preview.getScroll === wrappedGet) restore(preview, "getScroll", getScrollDescriptor);
      if (view.setEphemeralState === wrappedEphemeral) restore(view, "setEphemeralState", ephemeralDescriptor);
    };
  }

  private syncNative(offset: number | undefined) {
    if (offset === undefined || !this.paginator || this.view.getMode() !== "preview") return;
    const line = offsetToLine(this.source, offset);
    this.lastNativeScroll = line;
    this.nativeSyncUntil = Math.max(this.nativeSyncUntil, performance.now() + 650);
    this.nativeApplyScroll?.(line);
    this.paginator.nativePreview.dispatchEvent(new Event("scroll"));
  }

  private onScroll = (event: Event) => {
    if (this.view.getMode() === "source") {
      if ((event.target as HTMLElement)?.classList?.contains("cm-scroller")) this.captureEditor();
      return;
    }
    if (!this.paginator || !this.map || performance.now() < this.nativeSyncUntil
      || event.target !== this.paginator.nativePreview) return;
    const line = this.nativeGetScroll?.() ?? this.view.previewMode.getScroll();
    if (!Number.isFinite(line) || Math.abs(line - this.lastNativeScroll) < 0.6) return;
    this.lastNativeScroll = line;
    this.paginator.goToOffset(lineToOffset(this.source, line));
  };

  private beforePointer = (event: PointerEvent) => {
    if (this.view.getMode() === "source") {
      const target = event.target as Element;
      if (target?.closest(".view-action")) {
        this.restoringUntil = 0;
        this.captureEditor();
      } else if (target?.closest(".cm-editor")) {
        this.restoreVersion++;
        this.restoringUntil = 0;
      }
      return;
    }
    if (this.paginator?.viewport.contains(event.target as Node)) this.pointerType = event.pointerType;
  };

  private isActive() {
    return this.plugin.app.workspace.getActiveViewOfType(MarkdownView) === this.view && !!this.paginator
      && this.view.getMode() === "preview";
  }

  private onKey = (event: KeyboardEvent) => {
    if (this.plugin.app.workspace.getActiveViewOfType(MarkdownView) !== this.view) return;
    if (this.view.getMode() === "source") {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "e") {
        this.restoringUntil = 0;
        this.captureEditor();
      } else {
        this.restoreVersion++;
        this.restoringUntil = 0;
      }
      return;
    }
    if (!this.isActive()) return;
    const target = event.target as HTMLElement;
    if (target?.closest("input, textarea, [contenteditable=true], .modal, .menu, .prompt")) return;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      void this.undo();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    let direction = 0;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") direction = 1;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") direction = -1;
    if (direction) {
      event.preventDefault();
      event.stopPropagation();
      this.paginator?.turn(direction);
    }
  };

  private openColors(event: MouseEvent) {
    const menu = new Menu();
    for (const item of COLORS) {
      menu.addItem(entry => {
        entry.setTitle(item.marker + " " + item.name);
        entry.setIcon("highlighter");
        entry.setChecked(this.color === item.marker);
        entry.onClick(() => {
          this.color = item.marker;
          this.updateColor();
        });
      });
    }
    menu.showAtMouseEvent(event);
  }

  private updateColor() {
    const color = COLORS.find(c => c.marker === this.color)!;
    this.action?.style.setProperty("--bmr-pen-color", color.css);
    this.action?.setAttribute("aria-label", `Highlight color: ${color.name}`);
    this.action?.setAttribute("title", `Highlight color: ${color.name}`);
  }

  private onPointerUp = (event: PointerEvent) => {
    if (event.pointerType === "touch" || event.button !== 0 || event.altKey) return;
    this.document.defaultView?.setTimeout(() => this.applySelection(), 0);
  };

  private onSelectionChange = () => {
    if (this.pointerType !== "touch" || !this.isActive()) return;
    if (this.document.getSelection()?.isCollapsed === false) this.gesture?.blockTurn();
    this.document.defaultView?.clearTimeout(this.selectionTimer);
    this.selectionTimer = this.document.defaultView?.setTimeout(() => {
      if (this.tapCount < 2) this.applySelection();
    }, 550) ?? 0;
  };

  private onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) return this.onTouchCancel();
    this.pointerType = "touch";
    this.gesture = new TouchGesture(event.touches[0], event.timeStamp);
    if (this.document.getSelection()?.isCollapsed === false) this.gesture.blockTurn();
    for (let el = event.target as HTMLElement | null; el && el !== this.paginator?.viewport; el = el.parentElement) {
      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll > 2 && /^(auto|scroll)$/.test(el.win.getComputedStyle(el).overflowY)) {
        this.gesture.reserveScroll(el.scrollTop, maxScroll);
      }
    }
  };

  private onTouchMove = (event: TouchEvent) => {
    if (event.touches.length !== 1) return this.onTouchCancel();
    this.gesture?.move(event.touches[0]);
  };

  private onTouchCancel = () => {
    this.gesture = undefined;
    this.document.defaultView?.clearTimeout(this.tapTimer);
    this.tapCount = 0;
    this.lastTap = undefined;
  };

  private onTouchEnd = (event: TouchEvent) => {
    const touch = event.changedTouches[0];
    if (!touch || event.touches.length || !this.paginator) return this.onTouchCancel();
    const gesture = this.gesture?.finish(touch, event.timeStamp);
    this.gesture = undefined;
    if (gesture !== "tap") {
      this.onTouchCancel();
      if (gesture && this.document.getSelection()?.isCollapsed !== false) this.paginator.turn(gesture);
      return;
    }
    const now = performance.now();
    const previous = this.lastTap;
    this.tapCount = previous && now - previous.time < 350
      && Math.hypot(touch.clientX - previous.x, touch.clientY - previous.y) < 25
      ? this.tapCount + 1 : 1;
    this.lastTap = { x: touch.clientX, y: touch.clientY, time: now };
    this.document.defaultView?.clearTimeout(this.tapTimer);
    this.document.defaultView?.clearTimeout(this.selectionTimer);
    this.tapTimer = this.document.defaultView?.setTimeout(() => {
      const count = this.tapCount;
      this.tapCount = 0;
      const root = this.paginator?.flow;
      if (!root || count < 3) {
        if (count === 2) this.applySelection();
        return;
      }
      const range = rangeAroundPoint(root, touch.clientX, touch.clientY, count >= 4);
      if (range) void this.applyRange(range);
    }, this.tapCount >= 4 ? 0 : 350) ?? 0;
  };

  private onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const link = target.closest<HTMLAnchorElement>("a.internal-link");
    if (link && this.view.file) {
      if (!this.document.getSelection()?.isCollapsed) return;
      const href = link.getAttribute("data-href") ?? link.getAttribute("href");
      if (!href) return;
      event.preventDefault();
      event.stopPropagation();
      void this.plugin.app.workspace.openLinkText(href, this.view.file.path, event.metaKey || event.ctrlKey);
    } else if (target.closest("input[type=checkbox]")) {
      event.preventDefault();
    }
  };

  private applySelection() {
    if (!this.isActive() || !this.paginator || this.writePending) return;
    const selection = this.document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    if (!this.paginator.flow.contains(range.startContainer) || !this.paginator.flow.contains(range.endContainer)) return;
    void this.applyRange(range.cloneRange());
  }

  private async applyRange(range: Range) {
    if (!this.map || !this.projection || !this.view.file || this.writePending) return;
    try {
      const indices = this.map.selectedIndices(range);
      const edits = toggleHighlight(this.projection, indices, this.color);
      if (!edits.length) return;
      const file = this.view.file;
      const before = this.source;
      const after = applyEdits(before, edits);
      if (projectMarkdown(after).text !== this.projection.text) {
        throw new Error("This selection crosses Markdown syntax that cannot be safely highlighted.");
      }
      this.writePending = true;
      this.document.getSelection()?.removeAllRanges();
      await this.plugin.writeContent(file, before, edits);
      if (this.path === file.path) {
        this.history.push({ before, after });
        if (this.history.length > 30) this.history.shift();
      }
      this.refresh();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Could not update this highlight.");
      this.refresh();
    } finally {
      this.writePending = false;
    }
  }

  private async undo() {
    const change = this.history[this.history.length - 1];
    const file = this.view.file;
    if (!change || !file || this.writePending) return;
    try {
      this.writePending = true;
      await this.plugin.writeContent(file, change.after, [{ from: 0, to: change.after.length, text: change.before }]);
      this.history.pop();
      this.refresh();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Could not undo the highlight.");
    } finally {
      this.writePending = false;
    }
  }

  destroy() {
    this.destroyed = true;
    if (this.frame) this.view.containerEl.win.cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.view.containerEl.removeEventListener("scroll", this.onScroll, true);
    this.view.containerEl.removeEventListener("pointerdown", this.beforePointer, true);
    this.document.removeEventListener("keydown", this.onKey, true);
    this.document.removeEventListener("selectionchange", this.onSelectionChange);
    this.stop();
  }
}

export default class BetterMdReader extends Plugin {
  private sessions = new Map<MarkdownView, ReaderSession>();

  async onload() {
    this.app.workspace.onLayoutReady(() => this.syncViews());
    this.registerEvent(this.app.workspace.on("layout-change", () => this.syncViews()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.syncViews()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.syncViews()));
    this.registerEvent(this.app.workspace.on("css-change", () => {
      this.sessions.forEach(session => session.relayout());
    }));
    this.registerEvent(this.app.workspace.on("editor-change", (_editor, info) => {
      if (info.file) this.refreshFile(info.file);
    }));
    this.registerEvent(this.app.vault.on("modify", file => {
      if (file instanceof TFile) this.refreshFile(file);
    }));
    this.registerEvent(this.app.vault.on("rename", () => this.syncViews()));
    this.registerEvent(this.app.vault.on("delete", () => this.syncViews()));
  }

  private syncViews() {
    const views = new Set<MarkdownView>();
    this.app.workspace.getLeavesOfType("markdown").forEach(leaf => {
      if (leaf.view instanceof MarkdownView) views.add(leaf.view);
    });
    for (const [view, session] of this.sessions) {
      if (!views.has(view)) {
        session.destroy();
        this.sessions.delete(view);
      }
    }
    for (const view of views) {
      if (!this.sessions.has(view)) this.sessions.set(view, new ReaderSession(this, view));
      else this.sessions.get(view)?.sync();
    }
  }

  private editingView(file: TFile): MarkdownView | undefined {
    return this.app.workspace.getLeavesOfType("markdown")
      .map((leaf: WorkspaceLeaf) => leaf.view)
      .find((view): view is MarkdownView => view instanceof MarkdownView
        && view.file?.path === file.path && view.getMode() === "source");
  }

  async readContent(file: TFile): Promise<string> {
    const edit = this.editingView(file);
    return edit ? edit.editor.getValue() : this.app.vault.cachedRead(file);
  }

  async writeContent(file: TFile, expected: string, edits: SourceEdit[]) {
    const next = applyEdits(expected, edits);
    if (next === expected) return;
    const edit = this.editingView(file);
    const stale = () => new Error("The note changed. Select the text again after the page refreshes.");
    if (edit) {
      const editor: Editor = edit.editor;
      if (editor.getValue() !== expected) throw stale();
      editor.transaction({ changes: edits.map(change => ({
        from: editor.offsetToPos(change.from),
        to: editor.offsetToPos(change.to),
        text: change.text,
      })) });
    } else {
      await this.app.vault.process(file, current => {
        if (current !== expected) throw stale();
        return next;
      });
    }
  }

  private refreshFile(file: TFile) {
    for (const [view, session] of this.sessions) {
      if (view.file?.path === file.path) session.refresh();
    }
  }

  onunload() {
    this.sessions.forEach(session => session.destroy());
    this.sessions.clear();
  }
}
