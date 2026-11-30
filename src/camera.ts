import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import type { Player } from "./player";
import { trackFrame } from "./track";
import type { Circuit } from "./track";
import { damping } from "./vehicle";

const degrees = Math.PI / 180;
const sweepMilliseconds = 1500;
const kickMilliseconds = 120;

interface GridSweep {
  startedAt: number;
  eye: Vector3;
  target: Vector3;
  up: Vector3;
  fov: number;
}

export class RaceCamera {
  readonly heading = Vector3.Forward();
  fringe = 0;
  private readonly behind = trackFrame();
  private readonly up = Vector3.Up();
  private readonly eye = Vector3.Zero();
  private readonly goal = Vector3.Zero();
  private readonly focus = Vector3.Zero();
  private sweep?: GridSweep;
  private orbitTime = 0;
  private flip = 0;
  private vibration = 0;
  private kickEndsAt = 0;
  private kickFov = 0;
  private kickFringe = 0;
  private portrait = 0;

  constructor(private readonly camera: FreeCamera, private readonly circuit: Circuit) {}

  setAspect(aspect: number): void {
    this.portrait = Math.max(0, Math.min(1, (1 - aspect) * 1.85));
  }

  orbit(player: Player, dt: number): void {
    this.orbitTime += dt;
    this.circuit.frameAt(player.distance + 6, this.behind);
    const { normal, tangent, binormal, position } = this.behind;
    const azimuth = 0.89 + this.orbitTime * 0.115;
    const orbitRadius = 21 + this.portrait * 7;
    this.camera.position.copyFrom(position).addInPlace(tangent.scale(-Math.cos(azimuth) * orbitRadius))
      .addInPlace(binormal.scale(Math.sin(azimuth) * orbitRadius))
      .addInPlace(normal.scale(4.0 + this.portrait + Math.sin(this.orbitTime * 0.26) * 0.45));
    this.camera.upVector.copyFrom(normal);
    this.focus.copyFrom(position).addInPlace(normal.scale(1.65)).addInPlace(tangent.scale(2.4));
    this.aim();
    this.camera.fov = (51 + this.portrait * 16) * degrees;
    this.fringe = 0;
  }

  launch(player: Player, replay: boolean): void {
    this.flip = player.flipPose;
    this.vibration = this.kickEndsAt = 0;
    if (replay) {
      this.orbitTime = 0;
      this.orbit(player, 0);
    }
    this.sweep = {
      startedAt: performance.now(),
      eye: this.camera.position.clone(),
      target: this.focus.clone(),
      up: this.camera.upVector.clone(),
      fov: this.camera.fov,
    };
  }

  kick(fov: number, fringe: number): void {
    this.kickEndsAt = performance.now() + kickMilliseconds;
    this.kickFov = fov;
    this.kickFringe = fringe;
  }

  chase(player: Player, dt: number): void {
    this.vibration += dt;
    this.flip += (player.flipPose - this.flip) * damping(dt, 11);
    const roll = Math.PI * this.flip;
    const cos = Math.cos(roll);
    const sin = -Math.sin(roll);
    this.circuit.frameAt(player.distance - 10.4 - this.portrait * 2.6 - player.boost * 1.5, this.behind);
    const { normal, binormal, position } = this.behind;
    this.up.set(normal.x * cos + binormal.x * sin, normal.y * cos + binormal.y * sin,
      normal.z * cos + binormal.z * sin);
    // Move out beyond the rail as the camera rolls from one face to the other.
    const radius = 4.85 + this.portrait * 0.65 + 5.95 * sin * sin;
    const lane = player.offset * 0.61 * Math.abs(cos);
    this.eye.copyFrom(position).addInPlace(this.up.scale(radius)).addInPlace(binormal.scale(lane));
    this.goal.copyFrom(player.node.position).addInPlace(player.frame.tangent.scale(13.6 + this.portrait * 2))
      .addInPlace(this.up.scale(1.25));
    const chaseFov = 65 + this.portrait * 13;
    if (this.sweep) {
      this.gridSweep(this.sweep, normal, binormal, chaseFov);
      return;
    }

    Vector3.LerpToRef(this.camera.upVector, this.up, damping(dt, 16), this.camera.upVector);
    this.camera.upVector.normalize();
    this.camera.position.addInPlace(player.frame.tangent.scale(player.speed * dt));
    Vector3.LerpToRef(this.camera.position, this.eye, damping(dt, 16 + 7 * Math.abs(sin)), this.camera.position);
    this.focus.copyFrom(this.goal);
    if (player.impactFlash > 0.01) {
      this.focus.addInPlace(binormal.scale(Math.sin(this.vibration * 79) * 0.36 * player.impactFlash));
      this.focus.addInPlace(normal.scale(Math.cos(this.vibration * 91) * 0.15 * player.impactFlash));
    }
    this.aim();
    const pulse = (Math.max(0, this.kickEndsAt - performance.now()) / kickMilliseconds) ** 2;
    this.fringe = this.kickFringe * pulse;
    this.camera.fov = Math.min(85 + this.portrait * 9,
      chaseFov + player.boost * (20 - this.portrait * 4) + this.kickFov * pulse) * degrees;
  }

  private gridSweep(shot: GridSweep, normal: Vector3, binormal: Vector3, chaseFov: number): void {
    const t = Math.min(1, (performance.now() - shot.startedAt) / sweepMilliseconds);
    const ease = t * t * (3 - 2 * t);
    const arc = Math.sin(Math.PI * t);
    const side = Math.sign(Vector3.Dot(shot.eye.subtract(this.eye), binormal));
    Vector3.LerpToRef(shot.eye, this.eye, ease, this.camera.position);
    this.camera.position.addInPlace(binormal.scale(side * arc * 3.05));
    this.camera.position.addInPlace(normal.scale(-arc * 2.2));
    Vector3.LerpToRef(shot.target, this.goal, ease, this.focus);
    Vector3.LerpToRef(shot.up, this.up, ease, this.camera.upVector);
    this.aim();
    this.camera.fov = shot.fov + (chaseFov * degrees - shot.fov) * ease;
    this.fringe = 0;
    if (t === 1) this.sweep = undefined;
  }

  private aim(): void {
    this.camera.setTarget(this.focus);
    this.focus.subtractToRef(this.camera.position, this.heading).normalize();
  }
}
