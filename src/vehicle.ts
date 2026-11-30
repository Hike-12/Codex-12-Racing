import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TrailMesh } from "@babylonjs/core/Meshes/trailMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { trackFrame } from "./track";
import type { Circuit, Polarity } from "./track";

const forward = Vector3.Forward();
export const craftScale = 0.87;
export const craftHalfWidth = 1.72;

export function damping(dt: number, rate: number): number {
  return 1 - Math.exp(-dt * rate);
}

export class TrackCraft {
  readonly node: TransformNode;
  readonly frame = trackFrame();
  distance = 0;
  speed = 0;
  offset = 0;
  lateralSpeed = 0;
  polarity: Polarity = 1;
  flipPose = 0;
  bank = 0;
  protected readonly orientation = Quaternion.Identity();
  private flipVelocity = 0;
  private flipCooldown = 0;
  private readonly frameRotation = Quaternion.Identity();
  private readonly localRoll = Quaternion.Identity();

  constructor(protected readonly circuit: Circuit, name: string, scene: Scene) {
    this.node = new TransformNode(name, scene);
    this.node.rotationQuaternion = this.orientation;
  }

  get onFace(): boolean {
    return this.polarity === 1 ? this.flipPose < 0.30 : this.flipPose > 0.70;
  }

  get laneLimit(): number { return this.circuit.halfWidth - craftHalfWidth; }

  reset(distance: number, offset: number): void {
    this.distance = distance;
    this.offset = offset;
    this.speed = this.lateralSpeed = this.bank = 0;
    this.polarity = 1;
    this.flipPose = this.flipVelocity = this.flipCooldown = 0;
    this.place();
  }

  flip(): boolean {
    if (this.flipCooldown > 0) return false;
    this.polarity = this.polarity === 1 ? -1 : 1;
    this.flipCooldown = 0.22;
    return true;
  }

  protected stepFlip(dt: number): void {
    this.flipCooldown = Math.max(0, this.flipCooldown - dt);
    const target = this.polarity === 1 ? 0 : 1;
    const displacement = this.flipPose - target;
    const spring = (this.flipVelocity + 19 * displacement) * dt;
    const decay = Math.exp(-19 * dt);
    this.flipPose = target + (displacement + spring) * decay;
    this.flipVelocity = (this.flipVelocity - 19 * spring) * decay;
  }

  place(): void {
    this.circuit.frameAt(this.distance, this.frame);
    const { position, tangent, normal, binormal } = this.frame;
    const hover = 1.25 * (1 - 2 * this.flipPose);
    this.node.position.set(position.x + binormal.x * this.offset + normal.x * hover,
      position.y + binormal.y * this.offset + normal.y * hover,
      position.z + binormal.z * this.offset + normal.z * hover);
    Quaternion.RotationQuaternionFromAxisToRef(binormal, normal, tangent, this.frameRotation);
    Quaternion.RotationAxisToRef(forward, Math.PI * this.flipPose + this.bank, this.localRoll);
    this.frameRotation.multiplyToRef(this.localRoll, this.orientation);
    this.syncPose();
  }

  protected syncPose(): void {}
}

export interface ExhaustTrail { nozzle: TransformNode; mesh: TrailMesh }

export function exhaust(node: TransformNode, scene: Scene, label: string, material: Material,
  nozzleX: number, length: number, diameter: number): ExhaustTrail[] {
  return [-1, 1].map(side => {
    const nozzle = new TransformNode(`${label} nozzle`, scene);
    nozzle.parent = node;
    nozzle.position.set(side * nozzleX * craftScale, -0.025 * craftScale, -2.60 * craftScale);
    nozzle.computeWorldMatrix(true);
    const trail = new TrailMesh(`${label} exhaust`, nozzle, scene,
      { diameter, length, segments: Math.round(length * 0.72), sections: 4 });
    trail.material = material;
    trail.isPickable = false;
    trail.isVisible = false;
    return { nozzle, mesh: trail };
  });
}

export function resetExhaust(trails: readonly ExhaustTrail[]): void {
  for (const { nozzle, mesh } of trails) {
    nozzle.computeWorldMatrix(true);
    mesh.reset();
    mesh.isVisible = false;
  }
}
