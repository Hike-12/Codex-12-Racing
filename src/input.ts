export interface DriveInput {
  readonly throttle: boolean;
  readonly brake: boolean;
  readonly boost: boolean;
  readonly steering: number;
  takeFlip(): boolean;
}

type Action = "left" | "right" | "flip" | "boost" | "brake";
const drivingKeys = new Set(["KeyW", "ArrowUp", "KeyS", "ArrowDown", "KeyA", "ArrowLeft",
  "KeyD", "ArrowRight", "Space", "ShiftLeft", "ShiftRight"]);

export class ArcadeInput implements DriveInput {
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, Action>();
  private readonly buttons = new Map<Action, HTMLButtonElement>();
  private flipQueued = false;
  private boostUntil = 0;
  private hasTouched = false;
  private touch = false;

  constructor(root: HTMLElement, coarse: MediaQueryList, onMode: (touch: boolean) => void, signal: AbortSignal) {
    const syncMode = () => {
      const next = coarse.matches || this.hasTouched;
      if (next === this.touch) return;
      this.touch = next;
      if (!next) this.clearTouch();
      onMode(next);
    };
    coarse.addEventListener("change", syncMode, { signal });
    window.addEventListener("pointerdown", event => {
      if (event.pointerType === "touch" && !this.hasTouched) {
        this.hasTouched = true;
        syncMode();
      }
    }, { capture: true, passive: true, signal });

    window.addEventListener("keydown", event => {
      if (!drivingKeys.has(event.code) || (event.code === "Space" && event.target instanceof HTMLButtonElement)) return;
      event.preventDefault();
      if (event.code === "Space" && !event.repeat && !this.keys.has("Space")) this.flipQueued = true;
      this.keys.add(event.code);
    }, { signal });
    window.addEventListener("keyup", event => { this.keys.delete(event.code); }, { signal });
    window.addEventListener("blur", () => this.clear(), { signal });
    window.addEventListener("orientationchange", () => this.clearTouch(), { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clear();
    }, { signal });

    for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>("button[data-drive]"))) {
      const action = button.dataset.drive;
      if (action !== "left" && action !== "right" && action !== "flip" && action !== "boost" && action !== "brake") continue;
      this.buttons.set(action, button);
      button.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        this.pointers.set(event.pointerId, action);
        button.setPointerCapture(event.pointerId);
        this.tap(action);
        this.updateButton(action);
      }, { signal });
      const release = (event: PointerEvent) => {
        this.pointers.delete(event.pointerId);
        this.updateButton(action);
      };
      button.addEventListener("pointerup", release, { signal });
      button.addEventListener("pointercancel", release, { signal });
      button.addEventListener("lostpointercapture", release, { signal });
      button.addEventListener("click", event => {
        if (event.detail === 0 && (!(event instanceof PointerEvent) || event.pointerType === "")) this.tap(action);
      }, { signal });
      button.addEventListener("contextmenu", event => event.preventDefault(), { signal });
    }
    this.touch = coarse.matches;
    onMode(this.touch);
  }

  get throttle(): boolean { return this.touch || this.keys.has("KeyW") || this.keys.has("ArrowUp"); }
  get brake(): boolean { return this.held("brake") || this.keys.has("KeyS") || this.keys.has("ArrowDown"); }
  get boost(): boolean {
    return this.boostUntil > performance.now() || this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
  }
  get steering(): number {
    const right = this.held("right") || this.keys.has("KeyD") || this.keys.has("ArrowRight");
    const left = this.held("left") || this.keys.has("KeyA") || this.keys.has("ArrowLeft");
    return Number(right) - Number(left);
  }

  takeFlip(): boolean {
    const requested = this.flipQueued;
    this.flipQueued = false;
    return requested;
  }

  clearTouch(): void {
    for (const [pointer, action] of this.pointers) {
      const button = this.buttons.get(action);
      if (button?.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
    }
    this.pointers.clear();
    for (const action of this.buttons.keys()) this.updateButton(action);
    this.boostUntil = 0;
    this.flipQueued = false;
  }

  private clear(): void {
    this.keys.clear();
    this.clearTouch();
  }

  private tap(action: Action): void {
    if (action === "flip") this.flipQueued = true;
    if (action === "boost") this.boostUntil = performance.now() + 850;
  }

  private held(action: Action): boolean {
    for (const pointerAction of this.pointers.values()) {
      if (pointerAction === action) return true;
    }
    return false;
  }

  private updateButton(action: Action): void {
    const button = this.buttons.get(action);
    if (button) button.dataset.active = String(this.held(action));
  }
}
