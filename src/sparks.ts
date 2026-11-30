import { Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { GPUParticleSystem } from "@babylonjs/core/Particles/gpuParticleSystem";
import "@babylonjs/core/Particles/webgl2ParticleSystem";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import type { Scene } from "@babylonjs/core/scene";

export class Sparks {
  private readonly system: GPUParticleSystem;
  private readonly position = Vector3.Zero();

  constructor(scene: Scene) {
    const texture = new DynamicTexture("Spark falloff", 32, scene, false);
    const ctx = texture.getContext();
    const fade = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    fade.addColorStop(0, "#fff");
    fade.addColorStop(0.24, "#ffffffd9");
    fade.addColorStop(1, "#ffffff00");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 32, 32);
    texture.update();
    this.system = new GPUParticleSystem("Track contact sparks", { capacity: 96 }, scene);
    this.system.particleTexture = texture;
    this.system.emitter = this.position;
    this.system.emitRate = 0;
    this.system.emitRateControl = true;
    this.system.minSize = 0.13;
    this.system.maxSize = 0.34;
    this.system.minLifeTime = 0.18;
    this.system.maxLifeTime = 0.45;
    this.system.minEmitPower = 8;
    this.system.maxEmitPower = 25;
    this.system.updateSpeed = 0.0167;
    this.system.color1 = new Color4(1, 0.86, 0.48, 1);
    this.system.color2 = new Color4(1, 0.31, 0.095, 1);
    this.system.colorDead = new Color4(0.50, 0.06, 0.025, 0);
    this.system.blendMode = GPUParticleSystem.BLENDMODE_ADD;
    this.system.createBoxEmitter(Vector3.Zero(), Vector3.Zero(),
      new Vector3(-0.28, -0.13, -0.28), new Vector3(0.28, 0.13, 0.28));
    this.system.start();
  }

  burst(origin: Vector3, direction: Vector3, count: number): void {
    this.position.copyFrom(origin);
    this.system.direction1.set(direction.x - 0.66, direction.y - 0.66, direction.z - 0.66);
    this.system.direction2.set(direction.x + 0.66, direction.y + 0.66, direction.z + 0.66);
    this.system.manualEmitCount = count;
  }

  reset(): void {
    this.system.manualEmitCount = 0;
    this.system.reset();
  }
}
