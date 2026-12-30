import { sanitizeHtmlFragment } from "../src/adapters/codecs/index.ts";
import { type RawResourceAsset, UNIFIED_IMAGE_MAX_BYTES } from "../src/l1-input/index.ts";
import { TEST_IDS } from "./test-ids.ts";
import type { ClipboardPastePayload, ClipboardSerializeResult } from "./types.ts";

export { sanitizeHtmlFragment as sanitizeInboundHtml };

export type EditorKeyAction =
  | { readonly type: "enter" }
  | { readonly type: "shift_enter" }
  | { readonly type: "backspace" }
  | { readonly type: "delete" }
  | {
      readonly type: "arrow";
      readonly direction: "left" | "right" | "up" | "down";
      readonly shiftKey: boolean;
    }
  | { readonly type: "escape" }
  | { readonly type: "select_all" }
  | { readonly type: "bold" }
  | { readonly type: "italic" }
  | { readonly type: "underline" }
  | { readonly type: "undo" }
  | { readonly type: "redo" };

export interface ClipboardFileLike {
  readonly name?: string;
  readonly type?: string;
  readonly size?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ClipboardItemLike {
  readonly kind?: string;
  readonly type?: string;
  getAsFile(): ClipboardFileLike | null;
}

export interface ClipboardDataLike {
  getData(format: string): string;
  setData(format: string, data: string): void;
  readonly files?: ArrayLike<ClipboardFileLike> | null;
  readonly items?: ArrayLike<ClipboardItemLike> | null;
}

export interface BridgeEventLike {
  preventDefault(): void;
}

export interface CompositionEventLike extends BridgeEventLike {
  readonly data?: string | null;
}

export interface KeydownEventLike extends BridgeEventLike {
  readonly key: string;
  readonly keyCode: number;
  readonly isComposing?: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
}

export interface InputEventLike extends BridgeEventLike {
  readonly isComposing?: boolean;
  readonly inputType?: string;
  readonly data?: string | null;
}

export interface ClipboardEventLike extends BridgeEventLike {
  readonly clipboardData?: ClipboardDataLike | null;
}

export interface TextareaStyleLike {
  opacity: string;
  position: string;
  width: string;
  height: string;
  left: string;
  top: string;
  pointerEvents: string;
  zIndex: string;
  border: string;
  padding: string;
  margin: string;
  resize: string;
  overflow: string;
  background: string;
  color: string;
}

export interface TextareaLike {
  value: string;
  readonly style: TextareaStyleLike;
  focus(options?: { preventScroll?: boolean }): void;
  blur(): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
  setAttribute?(name: string, value: string): void;
  remove?(): void;
}

export interface ImeClipboardBridgeHandlers {
  readonly onCompositionStart: () => void;
  readonly onCompositionUpdate: (preeditText: string) => void;
  readonly onCompositionEnd: (committedText: string) => void;
  readonly onInsertText: (text: string) => void;
  readonly onKeyAction: (action: EditorKeyAction, event: KeydownEventLike) => void;
  readonly onCopy: () => ClipboardSerializeResult | null;
  readonly onCut: () => void;
  readonly onPaste: (payload: ClipboardPastePayload) => void;
  readonly onFocusChange?: (focused: boolean) => void;
}

export interface ImeClipboardBridgeOptions {
  /** Mount container for creating the hidden `<textarea>` (browser mode). */
  readonly container?: HTMLElement;
  /** Optional injected `<textarea>`-like element for headless tests or custom hosts. */
  readonly textarea?: TextareaLike;
  /** CSS positioning mode for the hidden `<textarea>` (default: `"absolute"`). */
  readonly positionMode?: "absolute" | "fixed";
  readonly handlers: ImeClipboardBridgeHandlers;
}

const DOCENGINE_CLIPBOARD_MIME = "application/x-docengine-json";

function extractClipboardFiles(data: ClipboardDataLike): ClipboardFileLike[] {
  const files: ClipboardFileLike[] = [];
  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i += 1) {
      const file = data.files[i];
      if (file) files.push(file);
    }
    return files;
  }
  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i += 1) {
      const item = data.items[i];
      if (!item) continue;
      if (item.kind !== undefined && item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}

function classifyKeyAction(e: KeydownEventLike): EditorKeyAction | null {
  const mod = e.metaKey || e.ctrlKey;
  const lower = e.key.toLowerCase();

  if (mod && !e.altKey) {
    if (lower === "a") return { type: "select_all" };
    if (lower === "b") return { type: "bold" };
    if (lower === "i") return { type: "italic" };
    if (lower === "u") return { type: "underline" };
    if (lower === "z") return e.shiftKey ? { type: "redo" } : { type: "undo" };
    if (lower === "y") return { type: "redo" };
    return null;
  }

  switch (e.key) {
    case "Enter":
      return e.shiftKey ? { type: "shift_enter" } : { type: "enter" };
    case "Backspace":
      return { type: "backspace" };
    case "Delete":
      return { type: "delete" };
    case "ArrowLeft":
      return { type: "arrow", direction: "left", shiftKey: e.shiftKey };
    case "ArrowRight":
      return { type: "arrow", direction: "right", shiftKey: e.shiftKey };
    case "ArrowUp":
      return { type: "arrow", direction: "up", shiftKey: e.shiftKey };
    case "ArrowDown":
      return { type: "arrow", direction: "down", shiftKey: e.shiftKey };
    case "Escape":
      return { type: "escape" };
    default:
      return null;
  }
}

/**
 * Hidden `<textarea>` CJK IME & System Clipboard State Machine.
 * - Zero focus stealing: NEVER auto-refocuses on `blur`.
 * - Blink + WebKit safe CJK IME lifecycle with `justEndedComposition` microtask guard.
 * - `keydown` first-line IME composition guard (`inComposition || e.isComposing || e.keyCode === 229`).
 * - Native `copy` / `cut` / `paste` routing with single-exit `parse5` AST HTML sanitization
 *   and binary `clipboardData.files`/`items` staging for kernel magic-byte sniffing.
 */
function wrapHtmlTextarea(el: HTMLTextAreaElement): TextareaLike {
  const listenersByType = new Map<string, Map<(event: unknown) => void, EventListener>>();
  return {
    get value(): string {
      return el.value;
    },
    set value(v: string) {
      el.value = v;
    },
    style: el.style,
    focus(options?: { preventScroll?: boolean }): void {
      el.focus(options);
    },
    blur(): void {
      el.blur();
    },
    addEventListener(type: string, listener: (event: unknown) => void): void {
      let typeMap = listenersByType.get(type);
      if (!typeMap) {
        typeMap = new Map();
        listenersByType.set(type, typeMap);
      }
      let wrapped = typeMap.get(listener);
      if (!wrapped) {
        wrapped = (ev: Event) => listener(ev);
        typeMap.set(listener, wrapped);
      }
      el.addEventListener(type, wrapped);
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      const typeMap = listenersByType.get(type);
      const wrapped = typeMap?.get(listener);
      if (wrapped) {
        el.removeEventListener(type, wrapped);
        typeMap?.delete(listener);
      }
    },
    setAttribute(name: string, value: string): void {
      el.setAttribute(name, value);
    },
    remove(): void {
      el.remove();
    },
  };
}

export class ImeClipboardBridge {
  private readonly textarea: TextareaLike;
  private readonly ownsTextarea: boolean;
  private readonly handlers: ImeClipboardBridgeHandlers;
  private inComposition = false;
  private preeditText = "";
  private justEndedComposition = false;
  private focused = false;
  private destroyed = false;
  private nextResourceSeq = 1;
  private pasteSeq = 0;

  private readonly onCompositionStartBound: (ev: unknown) => void;
  private readonly onCompositionUpdateBound: (ev: unknown) => void;
  private readonly onCompositionEndBound: (ev: unknown) => void;
  private readonly onKeydownBound: (ev: unknown) => void;
  private readonly onInputBound: (ev: unknown) => void;
  private readonly onCopyBound: (ev: unknown) => void;
  private readonly onCutBound: (ev: unknown) => void;
  private readonly onPasteBound: (ev: unknown) => void;
  private readonly onFocusBound: () => void;
  private readonly onBlurBound: () => void;

  public constructor(options: ImeClipboardBridgeOptions) {
    this.handlers = options.handlers;
    const positionMode = options.positionMode ?? "absolute";

    if (options.textarea) {
      this.textarea = options.textarea;
      this.ownsTextarea = false;
    } else if (typeof document !== "undefined") {
      const el = document.createElement("textarea");
      el.setAttribute("autocapitalize", "off");
      el.setAttribute("autocomplete", "off");
      el.setAttribute("autocorrect", "off");
      el.setAttribute("spellcheck", "false");
      el.setAttribute("aria-label", "Document editor input");
      el.setAttribute("data-testid", TEST_IDS.hiddenTextarea);
      el.tabIndex = -1;
      this.textarea = wrapHtmlTextarea(el);
      this.ownsTextarea = true;
      (options.container ?? document.body).appendChild(el);
    } else {
      throw new Error(
        "ImeClipboardBridge requires either a DOM environment or an injected `textarea`.",
      );
    }

    this.applyHiddenChromeStyles(positionMode);

    this.onCompositionStartBound = () => this.handleCompositionStart();
    this.onCompositionUpdateBound = (ev) =>
      this.handleCompositionUpdate(ev as CompositionEventLike);
    this.onCompositionEndBound = (ev) => this.handleCompositionEnd(ev as CompositionEventLike);
    this.onKeydownBound = (ev) => this.handleKeydown(ev as KeydownEventLike);
    this.onInputBound = (ev) => this.handleInput(ev as InputEventLike);
    this.onCopyBound = (ev) => this.handleCopy(ev as ClipboardEventLike);
    this.onCutBound = (ev) => this.handleCut(ev as ClipboardEventLike);
    this.onPasteBound = (ev) => this.handlePaste(ev as ClipboardEventLike);
    this.onFocusBound = () => {
      this.focused = true;
      this.handlers.onFocusChange?.(true);
    };
    this.onBlurBound = () => {
      // Zero focus stealing: NEVER auto-refocus on blur!
      this.focused = false;
      this.handlers.onFocusChange?.(false);
    };

    this.textarea.addEventListener("compositionstart", this.onCompositionStartBound);
    this.textarea.addEventListener("compositionupdate", this.onCompositionUpdateBound);
    this.textarea.addEventListener("compositionend", this.onCompositionEndBound);
    this.textarea.addEventListener("keydown", this.onKeydownBound);
    this.textarea.addEventListener("input", this.onInputBound);
    this.textarea.addEventListener("copy", this.onCopyBound);
    this.textarea.addEventListener("cut", this.onCutBound);
    this.textarea.addEventListener("paste", this.onPasteBound);
    this.textarea.addEventListener("focus", this.onFocusBound);
    this.textarea.addEventListener("blur", this.onBlurBound);
  }

  public getTextarea(): TextareaLike {
    return this.textarea;
  }

  public isComposing(): boolean {
    return this.inComposition;
  }

  public getPreeditText(): string {
    return this.preeditText;
  }

  public isFocused(): boolean {
    return this.focused;
  }

  /**
   * Focuses the hidden `<textarea>` without triggering container scroll jumps.
   * Must ONLY be called on explicit Canvas pointer gestures or toolbar actions.
   */
  public focusEditorInput(): void {
    if (this.destroyed) return;
    this.textarea.focus({ preventScroll: true });
  }

  public blurEditorInput(): void {
    if (this.destroyed) return;
    this.textarea.blur();
  }

  /**
   * Moves the hidden `<textarea>` to the active caret coordinates so OS IME candidate
   * windows (macOS/Windows Pinyin, Kana, Hangul) appear right below the caret.
   */
  public updateCaretPosition(screenX: number, screenY: number, height = 20): void {
    if (this.destroyed) return;
    this.textarea.style.left = `${Math.round(screenX)}px`;
    this.textarea.style.top = `${Math.round(screenY)}px`;
    this.textarea.style.height = `${Math.max(12, Math.round(height))}px`;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.textarea.removeEventListener("compositionstart", this.onCompositionStartBound);
    this.textarea.removeEventListener("compositionupdate", this.onCompositionUpdateBound);
    this.textarea.removeEventListener("compositionend", this.onCompositionEndBound);
    this.textarea.removeEventListener("keydown", this.onKeydownBound);
    this.textarea.removeEventListener("input", this.onInputBound);
    this.textarea.removeEventListener("copy", this.onCopyBound);
    this.textarea.removeEventListener("cut", this.onCutBound);
    this.textarea.removeEventListener("paste", this.onPasteBound);
    this.textarea.removeEventListener("focus", this.onFocusBound);
    this.textarea.removeEventListener("blur", this.onBlurBound);
    if (this.ownsTextarea) {
      this.textarea.remove?.();
    }
  }

  private applyHiddenChromeStyles(positionMode: "absolute" | "fixed"): void {
    const s = this.textarea.style;
    s.opacity = "0";
    s.position = positionMode;
    s.width = "1px";
    s.height = "20px";
    s.left = "0px";
    s.top = "0px";
    s.pointerEvents = "none";
    s.zIndex = "10";
    s.border = "0";
    s.padding = "0";
    s.margin = "0";
    s.resize = "none";
    s.overflow = "hidden";
    s.background = "transparent";
    s.color = "transparent";
  }

  private handleCompositionStart(): void {
    this.inComposition = true;
    this.preeditText = "";
    this.handlers.onCompositionStart();
  }

  private handleCompositionUpdate(e: CompositionEventLike): void {
    this.preeditText = e.data ?? "";
    this.handlers.onCompositionUpdate(this.preeditText);
  }

  private handleCompositionEnd(e: CompositionEventLike): void {
    const committed = e.data ?? this.textarea.value;
    this.inComposition = false;
    this.preeditText = "";
    this.textarea.value = "";
    this.justEndedComposition = true;
    queueMicrotask(() => {
      this.justEndedComposition = false;
      this.textarea.value = "";
    });
    this.handlers.onCompositionEnd(committed);
  }

  private handleKeydown(e: KeydownEventLike): void {
    if (this.inComposition || e.isComposing || e.keyCode === 229) return;
    const action = classifyKeyAction(e);
    if (!action) return;
    e.preventDefault();
    this.handlers.onKeyAction(action, e);
  }

  private handleInput(e: InputEventLike): void {
    if (
      this.inComposition ||
      e.isComposing ||
      this.justEndedComposition ||
      e.inputType?.includes("Paste") ||
      e.inputType?.includes("Cut") ||
      e.inputType?.startsWith("history")
    ) {
      return;
    }
    const text = this.textarea.value;
    this.textarea.value = "";
    if (text.length > 0) {
      this.handlers.onInsertText(text);
    }
  }

  private writeClipboardPayload(e: ClipboardEventLike, payload: ClipboardSerializeResult): void {
    const data = e.clipboardData;
    if (!data) return;
    if (payload.privateJson !== undefined) {
      data.setData(DOCENGINE_CLIPBOARD_MIME, payload.privateJson);
    }
    if (payload.html !== undefined) {
      data.setData("text/html", payload.html);
    }
    data.setData("text/plain", payload.plainText);
  }

  private handleCopy(e: ClipboardEventLike): void {
    e.preventDefault();
    const payload = this.handlers.onCopy();
    if (!payload) return;
    this.writeClipboardPayload(e, payload);
  }

  private handleCut(e: ClipboardEventLike): void {
    e.preventDefault();
    const payload = this.handlers.onCopy();
    if (!payload) return;
    this.writeClipboardPayload(e, payload);
    this.handlers.onCut();
  }

  private async readClipboardFilesAsResources(
    files: readonly ClipboardFileLike[],
  ): Promise<RawResourceAsset[]> {
    const settled = await Promise.all(
      files.map(async (file): Promise<RawResourceAsset | null> => {
        const localRefId = `clip_res_${this.nextResourceSeq++}`;
        const claimedFileName =
          typeof file.name === "string" && file.name.length > 0 ? file.name : undefined;
        // Avoid buffering multi-hundred-MB files into RAM while still enforcing the 20MB ledger cap in Stage 3
        if (typeof file.size === "number" && file.size > UNIFIED_IMAGE_MAX_BYTES) {
          return {
            localRefId,
            bytes: new Uint8Array(0),
            declaredByteLength: file.size,
            ...(claimedFileName !== undefined ? { claimedFileName } : {}),
          };
        }
        try {
          const buf = await file.arrayBuffer();
          return {
            localRefId,
            bytes: new Uint8Array(buf),
            ...(typeof file.size === "number" ? { declaredByteLength: file.size } : {}),
            ...(claimedFileName !== undefined ? { claimedFileName } : {}),
          };
        } catch {
          return null;
        }
      }),
    );
    return settled.filter((item): item is RawResourceAsset => item !== null);
  }

  private handlePaste(e: ClipboardEventLike): void {
    e.preventDefault();
    const data = e.clipboardData;
    if (!data) return;
    const seq = ++this.pasteSeq;
    const privateJson = data.getData(DOCENGINE_CLIPBOARD_MIME) || undefined;
    const rawHtml = data.getData("text/html") || undefined;
    const plainText = data.getData("text/plain") || undefined;
    const html = rawHtml !== undefined ? sanitizeHtmlFragment(rawHtml) : undefined;
    const basePayload: ClipboardPastePayload = {
      ...(privateJson !== undefined ? { privateJson } : {}),
      ...(html !== undefined ? { html } : {}),
      ...(plainText !== undefined ? { plainText } : {}),
    };

    const files = extractClipboardFiles(data);
    if (files.length === 0) {
      this.handlers.onPaste(basePayload);
      return;
    }

    void this.readClipboardFilesAsResources(files)
      .then((resources) => {
        // Drop stale async paste if bridge was destroyed or a newer paste superseded it
        if (this.destroyed || seq !== this.pasteSeq) return;
        this.handlers.onPaste({
          ...basePayload,
          ...(resources.length > 0 ? { resources } : {}),
        });
      })
      .catch(() => {});
  }
}
