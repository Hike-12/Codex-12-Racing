import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TrailMesh } from "@babylonjs/core/Meshes/trailMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { ImportMeshAsync } from "@babylonjs/core/Loading/sceneLoader";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsShapeBox } from "@babylonjs/core/Physics/v2/physicsShape";
import type { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import type { Scene } from "@babylonjs/core/scene";
import { Circuit, trackFrame } from "./track";
import type { Polarity } from "./track";

const controls = new Set(["KeyW", "ArrowUp", "KeyS", "ArrowDown", "KeyA", "ArrowLeft",
  "KeyD", "ArrowRight", "Space", "ShiftLeft", "ShiftRight"]);
const cruise = 103;
const overdrive = 149;
const craftScale = 0.87;
const forwardAxis = Vector3.Forward();

export function damping(dt: number, rate: number): number {
  return 1 - Math.exp(-dt * rate);
}

export class Keyboard {
  private readonly keys = new Set<string>();
  private flipQueued = false;

  constructor(signal: AbortSignal) {
    window.addEventListener("keydown", event => {
      if (!controls.has(event.code)) return;
      event.preventDefault();
      if (event.code === "Space" && !event.repeat && !this.keys.has("Space")) this.flipQueued = true;
      this.keys.add(event.code);
    }, { signal });
    window.addEventListener("keyup", event => {
      if (!controls.has(event.code)) return;
      event.preventDefault();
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

export class Player {
  readonly node: TransformNode;
  readonly frame = trackFrame();
  readonly body: PhysicsBody;
  distance = 0;
  speed = 0;
  offset = 0;
  polarity: Polarity = 1;
  flipPose = 0;
  boost = 0;
  flipFlash = 0;
  scrapeFlash = 0;

  private lateralSpeed = 0;
  private flipVelocity = 0;
  private flipCooldown = 0;
  private scrapeCooldown = 0;
  private bank = 0;
  private readonly orientation = Quaternion.Identity();
  private readonly frameRotation = Quaternion.Identity();
  private readonly localRoll = Quaternion.Identity();
  private readonly trails: TrailMesh[];
  private readonly trailMaterial: StandardMaterial;
  private readonly sparks: ParticleSystem;
  private readonly sparkOrigin = Vector3.Zero();
  private readonly sparkDirection = Vector3.Zero();
  private readonly colliderShape: PhysicsShapeBox;

  private constructor(private readonly circuit: Circuit, scene: Scene, glow: GlowLayer,
    root: TransformNode, private readonly emitters: PBRMaterial[]) {
    this.node = new TransformNode("Player spline pose", scene);
    this.node.rotationQuaternion = this.orientation;
    root.parent = this.node;
    root.scaling.scaleInPlace(craftScale);
    this.placeCraft();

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
    this.trailMaterial.alpha = 0.75;
    this.trailMaterial.backFaceCulling = false;
    this.trails = [-1, 1].map(side => {
      const nozzle = new TransformNode("Vector nozzle anchor", scene);
      nozzle.parent = this.node;
      nozzle.position.set(side * 1.04 * craftScale, -0.025 * craftScale, -2.60 * craftScale);
      nozzle.computeWorldMatrix(true);
      const trail = new TrailMesh("Cyan exhaust ribbon", nozzle, scene,
        { diameter: 0.11, length: 29, segments: 21, sections: 4 });
      trail.material = this.trailMaterial;
      trail.isPickable = false;
      trail.reset();
      glow.addIncludedOnlyMesh(trail);
      return trail;
    });

    const sparkTexture = new DynamicTexture("Spark point", 32, scene, false);
    const ctx = sparkTexture.getContext();
    const gradient = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
    gradient.addColorStop(0, "#ffffff");
    gradient.addColorStop(0.30, "#ffffffd0");
    gradient.addColorStop(1, "#ffffff00");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 32, 32);
    sparkTexture.update();
    this.sparks = new ParticleSystem("Guardrail sparks", 96, scene);
    this.sparks.particleTexture = sparkTexture;
    this.sparks.emitter = this.sparkOrigin;
    this.sparks.emitRate = 0;
    this.sparks.minSize = 0.13;
    this.sparks.maxSize = 0.34;
    this.sparks.minLifeTime = 0.13;
    this.sparks.maxLifeTime = 0.42;
    this.sparks.minEmitPower = 10;
    this.sparks.maxEmitPower = 25;
    this.sparks.updateSpeed = 0.0167;
    this.sparks.color1 = new Color4(1, 0.69, 0.24, 1);
    this.sparks.color2 = new Color4(1, 0.28, 0.11, 1);
    this.sparks.colorDead = new Color4(0.45, 0.04, 0.02, 0);
    this.sparks.blendMode = ParticleSystem.BLENDMODE_ADD;
    this.sparks.startDirectionFunction = (_matrix, direction) => {
      direction.copyFrom(this.sparkDirection);
      direction.x += (Math.random() - 0.5) * 0.9;
      direction.y += (Math.random() - 0.5) * 0.9;
      direction.z += (Math.random() - 0.5) * 0.9;
    };
    this.sparks.start();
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
    return new Player(circuit, scene, glow, root, emitters);
  }

  update(dt: number, keys: Keyboard): void {
    this.flipCooldown = Math.max(0, this.flipCooldown - dt);
    this.scrapeCooldown = Math.max(0, this.scrapeCooldown - dt);
    const wantsFlip = keys.takeFlip();
    if (wantsFlip && this.flipCooldown === 0) {
      this.polarity = this.polarity === 1 ? -1 : 1;
      this.flipCooldown = 0.22;
      this.flipFlash = 1;
    }
    this.flipFlash *= Math.exp(-dt * 5.5);
    this.scrapeFlash *= Math.exp(-dt * 9);
    const flipTarget = this.polarity === 1 ? 0 : 1;
    const displacement = this.flipPose - flipTarget;
    const spring = (this.flipVelocity + 19 * displacement) * dt;
    const decay = Math.exp(-19 * dt);
    this.flipPose = flipTarget + (displacement + spring) * decay;
    this.flipVelocity = (this.flipVelocity - 19 * spring) * decay;

    const boosting = keys.boost && !keys.brake;
    this.boost += (Number(boosting) - this.boost) * damping(dt, 8);
    if (keys.brake) this.speed = Math.max(0, this.speed - 100 * dt);
    else if (boosting || keys.throttle) {
      const limit = boosting ? overdrive : cruise;
      if (this.speed > limit) this.speed = Math.max(limit, this.speed - 26 * dt);
      else this.speed = Math.min(limit, this.speed + (boosting ? 78 : 51) * dt);
    } else this.speed = Math.max(0, this.speed - 8 * dt);
    this.distance += this.speed * dt;

    const steering = keys.steering;
    // In a right-handed camera, screen-right is forward cross up.
    const playerRight = -Math.cos(Math.PI * this.flipPose);
    const targetLateral = steering * playerRight * (3 + Math.min(this.speed / 7, 13));
    this.lateralSpeed += (targetLateral - this.lateralSpeed) * damping(dt, 7.5);
    this.offset += this.lateralSpeed * dt;
    this.bank += (steering * 0.30 - this.bank) * damping(dt, 8);
    const boundary = this.circuit.halfWidth - 1.72;
    const scraped = Math.abs(this.offset) > boundary;
    if (scraped) {
      const wall = Math.sign(this.offset);
      this.offset = wall * boundary;
      this.lateralSpeed = -wall * Math.min(8, Math.abs(this.lateralSpeed) * 0.60);
      this.bank += steering * 0.08;
    }

    this.placeCraft();
    this.body.setTargetTransform(this.node.position, this.orientation);
    if (scraped && this.scrapeCooldown === 0) {
      const wall = Math.sign(this.offset);
      this.scrapeFlash = 1;
      this.scrapeCooldown = 0.13;
      this.sparkOrigin.copyFrom(this.frame.binormal).scaleInPlace(wall * (this.circuit.halfWidth - 0.13))
        .addInPlace(this.frame.position).addInPlace(this.frame.normal.scale(this.polarity * 0.46));
      this.sparkDirection.copyFrom(this.frame.tangent).scaleInPlace(-1)
        .addInPlace(this.frame.binormal.scale(-wall * 0.46));
      this.sparks.manualEmitCount = 20;
    }

    const output = Math.min(1, this.speed / 60);
    this.trailMaterial.alpha = 0.24 + 0.47 * output + 0.23 * this.boost;
    this.trailMaterial.emissiveColor.set(0.04 + 0.16 * this.boost, 0.60 + 0.65 * this.boost,
      0.58 + 0.70 * this.boost);
    for (const trail of this.trails) trail.diameter = 0.08 + 0.06 * output + 0.11 * this.boost;
    for (const emitter of this.emitters) emitter.emissiveIntensity = 1 + 1.12 * this.boost;
  }

  private placeCraft(): void {
    this.circuit.frameAt(this.distance, this.frame);
    const { position, tangent, normal, binormal } = this.frame;
    const hover = 1.25 * (1 - 2 * this.flipPose);
    this.node.position.set(position.x + binormal.x * this.offset + normal.x * hover,
      position.y + binormal.y * this.offset + normal.y * hover,
      position.z + binormal.z * this.offset + normal.z * hover);
    Quaternion.RotationQuaternionFromAxisToRef(binormal, normal, tangent, this.frameRotation);
    Quaternion.RotationAxisToRef(forwardAxis, Math.PI * this.flipPose + this.bank, this.localRoll);
    this.frameRotation.multiplyToRef(this.localRoll, this.orientation);
  }
}
