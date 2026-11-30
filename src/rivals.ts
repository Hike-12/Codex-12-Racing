import { Color3 } from "@babylonjs/core/Maths/math.color";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { Obstacles } from "./obstacles";
import { wrapDistance } from "./obstacles";
import type { Player } from "./player";
import type { Circuit, Polarity } from "./track";
import { TrackCraft, craftScale, damping, exhaust, resetExhaust } from "./vehicle";
import type { ExhaustTrail } from "./vehicle";

const grid = [
  { lane: -4.5, behind: 9, cruise: 110, flipFirst: true },
  { lane: 4.3, behind: 13, cruise: 106, flipFirst: false },
  { lane: -2.5, behind: 19, cruise: 101, flipFirst: true },
  { lane: 3.4, behind: 27, cruise: 108, flipFirst: true },
  { lane: -4.6, behind: 32, cruise: 97, flipFirst: false },
];

export class Rival extends TrackCraft {
  finishTime: number | null = null;
  bumpCooldown = 0;
  private targetLane: number;
  private holdUntil = 0;
  private readonly trails: ExhaustTrail[];

  constructor(circuit: Circuit, scene: Scene, private readonly row: typeof grid[number], index: number,
    magenta: StandardMaterial, amber: StandardMaterial) {
    super(circuit, `Rival ${index + 1}`, scene);
    this.targetLane = row.lane;
    this.trails = exhaust(this.node, scene, this.node.name, index % 2 === 0 ? magenta : amber, 1.08, 23, 0.095);
    this.lineUp();
  }

  lineUp(): void {
    this.reset(this.circuit.startLine - this.row.behind, this.row.lane);
    this.targetLane = this.row.lane;
    this.holdUntil = this.bumpCooldown = 0;
    this.finishTime = null;
    resetExhaust(this.trails);
  }

  drive(dt: number, playerDistance: number, obstacles: Obstacles): void {
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);
    this.stepFlip(dt);
    if (this.finishTime !== null) {
      this.speed = Math.max(66, this.speed - 15 * dt);
      this.distance += this.speed * dt;
      this.place();
      return;
    }

    if (this.distance >= this.holdUntil) {
      this.targetLane = this.row.lane;
      const lookahead = 22 + this.speed * (this.row.flipFirst ? 0.43 : 0.57);
      const threat = obstacles.threat(this.distance, this.targetLane, this.polarity, lookahead);
      if (threat) {
        const other: Polarity = this.polarity === 1 ? -1 : 1;
        const safeOnOtherFace = !obstacles.threat(this.distance, this.offset, other, threat.ahead + 22);
        const left = threat.lane - threat.halfWidth - 2.35;
        const right = threat.lane + threat.halfWidth + 2.35;
        const paths = [left, right].filter(lane => Math.abs(lane) <= this.laneLimit);
        if (safeOnOtherFace && (this.row.flipFirst || paths.length === 0) && this.flip()) {
          this.targetLane = this.offset;
        } else if (paths.length > 0) {
          this.targetLane = paths.reduce((closest, lane) =>
            Math.abs(lane - this.offset) < Math.abs(closest - this.offset) ? lane : closest);
        }
        this.holdUntil = this.distance + threat.ahead + 6;
      }
    }
    const rubberBand = Math.max(-12, Math.min(16, (playerDistance - this.distance) * 0.095));
    const targetSpeed = this.row.cruise + rubberBand;
    this.speed += Math.max(-24 * dt, Math.min((this.row.flipFirst ? 53 : 47) * dt, targetSpeed - this.speed));
    const before = this.distance;
    const oldLane = this.offset;
    const steer = Math.max(-15, Math.min(15, (this.targetLane - this.offset) * 5.7));
    this.lateralSpeed += (steer - this.lateralSpeed) * damping(dt, 7.5);
    this.offset = Math.max(-this.laneLimit, Math.min(this.laneLimit, this.offset + this.lateralSpeed * dt));
    this.bank += (this.lateralSpeed * -0.020 * this.polarity - this.bank) * damping(dt, 9);
    this.distance += this.speed * dt;
    if (this.speed > 1.5) for (const { mesh } of this.trails) mesh.isVisible = true;
    for (const contact of obstacles.contacts(before, this.distance, oldLane, this.offset, this.polarity)) {
      if (contact.result === "barrier") {
        this.speed *= 0.64;
        this.lateralSpeed += Math.sign(this.offset - contact.feature.lane || 1) * 13;
      } else if (contact.result === "pad") this.speed = Math.min(136, this.speed + 19);
    }
    this.place();
  }
}

export class Rivals {
  private constructor(readonly racers: readonly Rival[], private readonly circuit: Circuit) {}

  static async load(circuit: Circuit, scene: Scene, modelUrl: string): Promise<Rivals> {
    const container = await LoadAssetContainerAsync(modelUrl, scene);
    const trail = (name: string, color: string) => {
      const material = new StandardMaterial(name, scene);
      material.disableLighting = true;
      material.backFaceCulling = false;
      material.emissiveColor = Color3.FromHexString(color);
      material.alpha = 0.72;
      return material;
    };
    const magenta = trail("Rival magenta ion trail", "#FF2681");
    const amber = trail("Rival amber ion trail", "#FFBC36");
    const rivals = grid.map((row, index) => {
      const car = new Rival(circuit, scene, row, index, magenta, amber);
      const instance = container.instantiateModelsToScene(name => `${car.node.name} / ${name}`, false,
        { doNotInstantiate: false });
      for (const root of instance.rootNodes) {
        root.parent = car.node;
        if (root instanceof TransformNode) root.scaling.scaleInPlace(craftScale);
      }
      return car;
    });
    return new Rivals(rivals, circuit);
  }

  reset(): void {
    for (const rival of this.racers) rival.lineUp();
  }

  drive(dt: number, elapsed: number, playerDistance: number, finishLine: number, obstacles: Obstacles): void {
    for (const rival of this.racers) {
      const previous = rival.distance;
      rival.drive(dt, playerDistance, obstacles);
      if (rival.finishTime === null && rival.distance >= finishLine) {
        rival.finishTime = elapsed + dt * (finishLine - previous) / (rival.distance - previous);
      }
    }
  }

  rank(playerDistance: number): number {
    return 1 + this.racers.filter(rival => rival.finishTime !== null || rival.distance > playerDistance).length;
  }

  finishingRank(time: number): number {
    return 1 + this.racers.filter(rival => rival.finishTime !== null && rival.finishTime < time).length;
  }

  bump(player: Player): Rival | undefined {
    for (const rival of this.racers) {
      if (rival.bumpCooldown > 0 || !rival.onFace || !player.onFace || rival.polarity !== player.polarity) continue;
      const z = wrapDistance(rival.distance - player.distance + this.circuit.length / 2, this.circuit.length)
        - this.circuit.length / 2;
      const x = rival.offset - player.offset;
      const width = 3.13;
      const length = 4.15;
      const overlap = Math.hypot(x / width, z / length);
      if (overlap >= 1) continue;

      // Apply equal and opposite impulses in the local ribbon plane, then resync the craft poses.
      const nx = x / (width * width);
      const nz = z / (length * length);
      const norm = Math.hypot(nx, nz) || 1;
      const directionX = nx === 0 && nz === 0 ? 1 : nx / norm;
      const directionZ = nz / norm;
      const closing = (player.lateralSpeed - rival.lateralSpeed) * directionX
        + (player.speed - rival.speed) * directionZ;
      const impulse = Math.min(32, Math.max(0, closing) * 0.61 + (1 - overlap) * 5);
      player.lateralSpeed -= directionX * impulse;
      rival.lateralSpeed += directionX * impulse;
      player.speed = Math.max(0, player.speed - directionZ * impulse);
      rival.speed = Math.max(0, rival.speed + directionZ * impulse);
      rival.bumpCooldown = 0.25;
      player.impactFlash = Math.max(player.impactFlash, 0.63);
      return rival;
    }
  }
}
