import type { Player } from "./player";
import { laps } from "./race";
import type { Race } from "./race";

export function element<T extends HTMLElement>(id: string, type: { new(): T }): T {
  const target = document.getElementById(id);
  if (!(target instanceof type)) throw new Error(`The page is missing #${id}.`);
  return target;
}

function put(output: HTMLOutputElement, value: string): void {
  if (output.value !== value) output.value = value;
}

function time(seconds: number | null): string {
  if (seconds === null) return "—";
  const centiseconds = Math.floor(seconds * 100);
  const minutes = Math.floor(centiseconds / 6000);
  const remainder = centiseconds % 6000;
  return `${minutes}:${String(Math.floor(remainder / 100)).padStart(2, "0")}.${String(remainder % 100).padStart(2, "0")}`;
}

export class Hud {
  private readonly hud = element("hud", HTMLElement);
  private readonly title = element("title", HTMLElement);
  private readonly launch = element("launch", HTMLButtonElement);
  private readonly speed = element("speed", HTMLOutputElement);
  private readonly rank = element("rank", HTMLOutputElement);
  private readonly lap = element("lap", HTMLOutputElement);
  private readonly lapTime = element("lap-time", HTMLOutputElement);
  private readonly bestTime = element("best-time", HTMLOutputElement);
  private readonly trackPosition = element("track-position", HTMLProgressElement);
  private readonly polarity = element("polarity", HTMLOutputElement);
  private readonly energy = element("boost-energy", HTMLProgressElement);
  private readonly energyValue = element("boost-value", HTMLOutputElement);
  private readonly callout = element("countdown", HTMLOutputElement);
  private readonly notice = element("race-notice", HTMLOutputElement);
  private readonly hint = element("controls-hint", HTMLElement);
  private readonly finish = element("finish", HTMLElement);
  private readonly resultRank = element("finish-rank", HTMLOutputElement);
  private readonly resultTime = element("finish-time", HTMLOutputElement);
  private readonly resultBest = element("finish-best", HTMLOutputElement);
  private readonly replay = element("replay", HTMLButtonElement);
  private noticeTime = 0;
  readonly sound = element("sound", HTMLButtonElement);
  readonly touchControls = element("touch-controls", HTMLDivElement);

  constructor(onLaunch: () => void, onReplay: () => void, signal: AbortSignal) {
    this.launch.addEventListener("click", () => {
      this.launch.blur();
      onLaunch();
    }, { signal });
    this.replay.addEventListener("click", onReplay, { signal });
  }

  announce(message: string): void {
    put(this.notice, message);
    this.noticeTime = 1.1;
  }

  setSound(enabled: boolean): void {
    this.sound.setAttribute("aria-pressed", String(enabled));
    this.sound.textContent = enabled ? "Sound on" : "Sound off";
  }

  setTouchMode(touch: boolean): void {
    document.documentElement.dataset.input = touch ? "touch" : "keyboard";
    this.touchControls.hidden = !touch;
    this.launch.textContent = touch ? "Tap to launch" : "Press Space to launch";
    this.replay.textContent = touch ? "Tap to race again" : "Press R to race again";
  }

  reset(): void {
    this.noticeTime = 0;
    this.replay.blur();
  }

  draw(race: Race, player: Player, rank: number, dt: number): void {
    this.title.hidden = race.phase.kind !== "title";
    this.hud.hidden = race.phase.kind === "title" || race.phase.kind === "finished";
    if (race.phase.kind === "title") return;
    if (race.phase.kind === "finished") {
      if (this.finish.hidden) {
        put(this.resultRank, `${race.phase.rank} / 6`);
        put(this.resultTime, time(race.elapsed));
        put(this.resultBest, time(race.best));
        this.finish.hidden = false;
        this.replay.focus({ preventScroll: true });
      }
      return;
    }
    this.finish.hidden = true;
    const side = player.polarity === 1 ? "top" : "underside";
    if (this.hud.dataset.side !== side) this.hud.dataset.side = side;
    const driving = player.boost > 0.30;
    if (this.hud.dataset.boost !== String(driving)) this.hud.dataset.boost = String(driving);
    put(this.speed, String(Math.round(player.speed * 3.6)).padStart(3, "0"));
    put(this.rank, `${rank} / 6`);
    put(this.lap, `${race.lap} / ${laps}`);
    put(this.lapTime, time(race.lapTime));
    put(this.bestTime, time(race.best));
    put(this.polarity, side === "top" ? "SURFACE" : "INVERTED");
    const remaining = Math.round(player.energy * 100);
    put(this.energyValue, `${remaining}%`);
    if (this.energy.value !== remaining) this.energy.value = remaining;
    this.trackPosition.value = race.progress(player.distance);

    put(this.callout, race.callout);
    this.callout.hidden = race.callout === "";
    this.callout.dataset.go = String(race.callout === "GO!");
    this.hint.classList.toggle("is-hidden", race.elapsed >= 5);
    this.noticeTime = Math.max(0, this.noticeTime - dt);
    this.notice.hidden = this.noticeTime === 0 || race.phase.kind !== "running";
  }
}
