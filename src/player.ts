import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { ImportMeshAsync } from "@babylonjs/core/Loading/sceneLoader";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import type { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import type { Scene } from "@babylonjs/core/scene";
import type { Obstacles } from "./obstacles";
import type { Circuit } from "./track";
import { TrackCraft, craftScale, damping, exhaust, resetExhaust } from "./vehicle";
import type { ExhaustTrail } from "./vehicle";

const controls = new Set(["KeyW", "ArrowUp", "KeyS", "ArrowDown", "KeyA", "ArrowLeft",
  "KeyD", "ArrowRight", "Space", "ShiftLeft", "ShiftRight"]);
const cruise = 103;
const overdrive = 149;

export class Keyboard {
  private readonly keys = new Set<string>();
  private flipQueued = false;

  constructor(signal: AbortSignal) {
    window.addEventListener("keydown", event => {
      if (!controls.has(event.code) || (event.code === "Space" && event.target instanceof HTMLButtonElement)) return;
      event.preventDefault();
      if (event.code === "Space" && !event.repeat && !this.keys.has("Space")) this.flipQueued = true;
      this.keys.add(event.code);
    }, { signal });
    window.addEventListener("keyup", event => {
      if (!controls.has(event.code)) return;
      this.keys.delete(event.code);
    }, { signal });
    window.addEventListener("blur", () => {
      this.keys.clear();
      this.flipQueued = false;
    }, { signal });
  }

  get throttle(): boolean { return this.keys.has("KeyW") || this.keys.has("ArrowUp"); }
  get brake(): boolean { return this.keys.has("KeyS") || this.keys.has("ArrowDown"); }
  get boost(): boolean { return this.keys.has("ShiftLeft") || this.keys.has("ShiftRight"); }
  get steering(): number {
    return Number(this.keys.has("KeyD") || this.keys.has("ArrowRight"))
      - Number(this.keys.has("KeyA") || this.keys.has("ArrowLeft"));
  }

  takeFlip(): boolean {
    const requested = this.flipQueued;
    this.flipQueued = false;
    return requested;
  }
}

export class Player extends TrackCraft {
  readonly body: PhysicsBody;
  boost = 0;
  energy = 1;
  impactFlash = 0;
  private surgeTime = 0;
  private boostDepleted = false;
  private manualBoost = false;
  private scrapeCooldown = 0;
  private readonly trails: ExhaustTrail[];
  private readonly trailMaterial: StandardMaterial;
  private readonly colliderShape: PhysicsShapeBox;

  private constructor(circuit: Circuit, scene: Scene,
    root: TransformNode, private readonly emitters: PBRMaterial[]) {
    super(circuit, "Player spline pose", scene);
    root.parent = this.node;
    root.scaling.scaleInPlace(craftScale);
    this.body = new PhysicsBody(this.node, PhysicsMotionType.ANIMATED, false, scene);
    this.body.disableSync = true;
    this.colliderShape = new PhysicsShapeBox(new Vector3(0, 0, -0.05), Quaternion.Identity(),
      new Vector3(3.65, 0.92, 4.42), scene);
    this.body.shape = this.colliderShape;
    this.body.setCollisionCallbackEnabled(true);
    scene.onDisposeObservable.addOnce(() => {
      this.body.dispose();
      this.colliderShape.dispose();
    });

    this.trailMaterial = new StandardMaterial("Ion exhaust trail", scene);
    this.trailMaterial.emissiveColor = new Color3(0.04, 0.72, 0.66);
    this.trailMaterial.disableLighting = true;
    this.trailMaterial.backFaceCulling = false;
    this.trails = exhaust(this.node, scene, "Player", this.trailMaterial, 1.04, 27, 0.08);
    this.reset(circuit.startLine - 22, 0);
  }

  static async load(circuit: Circuit, scene: Scene, glow: GlowLayer, modelUrl: string): Promise<Player> {
    const { meshes } = await ImportMeshAsync(modelUrl, scene);
    const root = meshes[0];
    if (!root) throw new Error("The player GLB has no root mesh.");
    const emitters: PBRMaterial[] = [];
    for (const mesh of meshes) {
      mesh.isPickable = false;
      if (mesh instanceof Mesh && mesh.material instanceof PBRMaterial
        && mesh.material.name === "Emissive Thruster Cores") {
        glow.addIncludedOnlyMesh(mesh);
        emitters.push(mesh.material);
      }
    }
    return new Player(circuit, scene, root, emitters);
  }

  override reset(distance: number, offset: number): void {
    super.reset(distance, offset);
    this.boost = this.impactFlash = this.surgeTime = this.scrapeCooldown = 0;
    this.energy = 1;
    this.boostDepleted = this.manualBoost = false;
    this.updateExhaust();
    resetExhaust(this.trails);
  }

  update(dt: number, keys: Keyboard): { flipped: boolean; rail: boolean; boostStarted: boolean } {
    const flipped = keys.takeFlip() && this.flip();
    this.stepFlip(dt);
    this.impactFlash *= Math.exp(-dt * 22);
    this.scrapeCooldown = Math.max(0, this.scrapeCooldown - dt);
    this.surgeTime = Math.max(0, this.surgeTime - dt);

    if (!keys.boost) this.boostDepleted = false;
    const usingEnergy = keys.boost && !keys.brake && !this.boostDepleted && this.energy > 0;
    const boostStarted = usingEnergy && !this.manualBoost;
    this.manualBoost = usingEnergy;
    this.energy = Math.max(0, Math.min(1, this.energy + (usingEnergy ? -0.255 : 0.045) * dt));
    if (this.energy === 0) this.boostDepleted = true;
    const surging = this.surgeTime > 0 && !keys.brake;
    const boosting = usingEnergy || surging;
    this.boost += (Number(boosting) - this.boost) * damping(dt, 8);
    if (keys.brake) this.speed = Math.max(0, this.speed - 100 * dt);
    else if (boosting || keys.throttle) {
      const limit = boosting ? overdrive : cruise;
      if (this.speed > limit) this.speed = Math.max(limit, this.speed - 26 * dt);
      else this.speed = Math.min(limit, this.speed + (boosting ? 78 : 51) * dt);
    } else this.speed = Math.max(0, this.speed - 8 * dt);
    this.distance += this.speed * dt;

    const steering = keys.steering;
    // On either face, screen-right is forward cross camera-up.
    const playerRight = -Math.cos(Math.PI * this.flipPose);
    const targetLateral = steering * playerRight * (3 + Math.min(this.speed / 7, 13));
    this.lateralSpeed += (targetLateral - this.lateralSpeed) * damping(dt, 7.5);
    this.offset += this.lateralSpeed * dt;
    this.bank += (steering * 0.30 - this.bank) * damping(dt, 8);
    let rail = false;
    if (Math.abs(this.offset) > this.laneLimit) {
      const wall = Math.sign(this.offset);
      this.offset = wall * this.laneLimit;
      this.lateralSpeed = -wall * Math.min(8, Math.abs(this.lateralSpeed) * 0.60);
      this.bank += steering * 0.08;
      if (this.scrapeCooldown === 0) {
        rail = true;
        this.impactFlash = Math.max(this.impactFlash, 0.43);
        this.scrapeCooldown = 0.13;
      }
    }
    this.updateExhaust();
    return { flipped, rail, boostStarted };
  }

  hitBarrier(lane: number): void {
    this.speed *= 0.58;
    this.lateralSpeed = Math.sign(this.offset - lane || this.lateralSpeed || 1) * 23;
    this.surgeTime = 0;
    this.impactFlash = 1;
  }

  charge(full: boolean): void {
    if (full) {
      this.energy = 1;
      this.boostDepleted = false;
      this.speed = Math.min(overdrive, Math.max(122, this.speed + 26));
      this.surgeTime = 1.12;
      this.boost = Math.max(this.boost, 0.42);
    } else {
      this.energy = Math.min(1, this.energy + 0.10);
      this.speed = Math.min(overdrive, this.speed + 8);
    }
  }

  victory(dt: number, obstacles: Obstacles): void {
    if (obstacles.threat(this.distance, this.offset, this.polarity, 50)) this.flip();
    this.speed += (84 - this.speed) * damping(dt, 1.6);
    this.distance += this.speed * dt;
    this.offset *= Math.exp(-dt * 2.6);
    this.bank *= Math.exp(-dt * 5);
    this.boost *= Math.exp(-dt * 6);
    this.impactFlash *= Math.exp(-dt * 22);
    this.stepFlip(dt);
    this.updateExhaust();
  }

  protected override syncPose(): void {
    this.body.setTargetTransform(this.node.position, this.orientation);
  }

  private updateExhaust(): void {
    const output = Math.min(1, this.speed / 60);
    this.trailMaterial.alpha = 0.18 + 0.46 * output + 0.15 * this.boost;
    this.trailMaterial.emissiveColor.set(0.11 + 0.09 * this.boost, 0.64 + 0.22 * this.boost,
      0.71 + 0.22 * this.boost);
    for (const { mesh } of this.trails) {
      mesh.diameter = 0.055 + 0.04 * output + 0.045 * this.boost;
      mesh.isVisible = this.speed > 1.5;
    }
    for (const emitter of this.emitters) emitter.emissiveIntensity = 0.95 + 0.54 * this.boost;
  }
}
