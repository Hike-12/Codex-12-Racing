import type { Circuit } from "./track";

export const laps = 3;
const countdownDuration = 2.25;
const countdownBeat = countdownDuration / 3;

type RacePhase = { kind: "title" }
  | { kind: "grid"; remaining: number }
  | { kind: "running" }
  | { kind: "finished"; rank: number };

export class Race {
  phase: RacePhase = { kind: "title" };
  elapsed = 0;
  lap = 1;
  best: number | null = null;
  readonly finishLine: number;
  private lapStarted = 0;

  constructor(private readonly circuit: Circuit) {
    this.finishLine = circuit.startLine + laps * circuit.length;
  }

  get callout(): string {
    if (this.phase.kind === "grid") return String(Math.ceil(this.phase.remaining / countdownBeat));
    return this.phase.kind === "running" && this.elapsed < 0.70 ? "GO!" : "";
  }

  get lapTime(): number { return this.elapsed - this.lapStarted; }

  launch(): void {
    if (this.phase.kind === "title") this.reset();
  }

  reset(): void {
    this.phase = { kind: "grid", remaining: countdownDuration };
    this.elapsed = this.lapStarted = 0;
    this.lap = 1;
    this.best = null;
  }

  startStep(dt: number): number {
    if (this.phase.kind === "running") return dt;
    if (this.phase.kind !== "grid") return 0;
    const remaining = this.phase.remaining - dt;
    if (remaining > 0) {
      this.phase.remaining = remaining;
      return 0;
    }
    this.phase = { kind: "running" };
    return -remaining;
  }

  progress(distance: number): number {
    return this.phase.kind === "finished" ? 1 : Math.max(0, Math.min(1,
      (distance - this.circuit.startLine) / this.circuit.length - (this.lap - 1)));
  }

  advance(dt: number, previous: number, distance: number, rank: (time: number) => number): void {
    const nextLine = this.circuit.startLine + this.lap * this.circuit.length;
    if (distance >= nextLine) {
      const crossed = this.elapsed + dt * (nextLine - previous) / (distance - previous);
      const split = crossed - this.lapStarted;
      this.best = this.best === null ? split : Math.min(this.best, split);
      if (this.lap === laps) {
        this.phase = { kind: "finished", rank: rank(crossed) };
        this.elapsed = crossed;
        return;
      }
      this.lap++;
      this.lapStarted = crossed;
    }
    this.elapsed += dt;
  }
}
