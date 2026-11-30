import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Curve3 } from "@babylonjs/core/Maths/math.path";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import type { Scene } from "@babylonjs/core/scene";

export type Polarity = 1 | -1;

export interface TrackFrame {
  position: Vector3;
  tangent: Vector3;
  normal: Vector3;
  binormal: Vector3;
}

const samples = 264;
const thickness = 0.16;
const route = [
  [-88, 10, 0], [-89, 15, 50], [-59, 38, 98], [-5, 63, 112],
  [54, 48, 94], [95, 17, 61], [108, -6, 2], [86, -14, -53],
  [47, 9, -98], [-7, 30, -114], [-63, 30, -92], [-91, 13, -49],
].map(([x, y, z]) => new Vector3(x, y, z));

export function trackFrame(): TrackFrame {
  return { position: Vector3.Zero(), tangent: Vector3.Forward(),
    normal: Vector3.Up(), binormal: Vector3.Right() };
}

export class Circuit {
  readonly halfWidth = 8.5;
  readonly length: number;
  readonly startLine: number;
  readonly frames: readonly TrackFrame[];

  constructor() {
    const curve = Curve3.CreateCatmullRomSpline(route, 48, true).getPoints();
    const distances = [0];
    for (let i = 1; i < curve.length; i++) {
      distances.push(distances[i - 1] + Vector3.Distance(curve[i - 1], curve[i]));
    }
    this.length = distances[distances.length - 1];
    this.startLine = this.length * 0.045;
    let segment = 0;
    const positions = Array.from({ length: samples }, (_, index) => {
      const distance = index * this.length / samples;
      while (distances[segment + 1] < distance) segment++;
      const fraction = (distance - distances[segment]) / (distances[segment + 1] - distances[segment]);
      return Vector3.Lerp(curve[segment], curve[segment + 1], fraction);
    });
    const tangents = positions.map((_, index) =>
      positions[(index + 1) % samples].subtract(positions[(index + samples - 1) % samples]).normalize());
    const normals = [perpendicular(Vector3.Up(), tangents[0])];
    for (let i = 1; i < samples; i++) {
      normals.push(perpendicular(normals[i - 1], tangents[i]));
    }
    const lastNormal = perpendicular(normals[samples - 1], tangents[0]);
    const closure = Math.atan2(Vector3.Dot(tangents[0], Vector3.Cross(lastNormal, normals[0])),
      Vector3.Dot(lastNormal, normals[0]));

    this.frames = positions.map((position, index) => {
      const fraction = index / samples;
      const tangent = tangents[index];
      const bank = Math.sin(fraction * 4 * Math.PI) * 0.24 + Math.sin(fraction * 6 * Math.PI) * 0.10;
      const twist = Quaternion.RotationAxis(tangent, (Math.PI * 2 + closure) * fraction + bank);
      const normal = Vector3.Zero();
      normals[index].rotateByQuaternionToRef(twist, normal);
      return { position, tangent, normal, binormal: Vector3.Cross(normal, tangent).normalize() };
    });
  }

  frameAt(distance: number, out: TrackFrame): void {
    const wrapped = ((distance % this.length) + this.length) % this.length;
    const index = wrapped / this.length * samples;
    const first = Math.floor(index);
    const t = index - first;
    const a = this.frames[first];
    const b = this.frames[(first + 1) % samples];
    Vector3.LerpToRef(a.position, b.position, t, out.position);
    Vector3.LerpToRef(a.tangent, b.tangent, t, out.tangent);
    out.tangent.normalize();
    Vector3.LerpToRef(a.normal, b.normal, t, out.normal);
    Vector3.CrossToRef(out.normal, out.tangent, out.binormal);
    out.binormal.normalize();
    Vector3.CrossToRef(out.tangent, out.binormal, out.normal);
  }

  buildRibbon(scene: Scene, glow: GlowLayer): void {
    const width = this.halfWidth;
    for (const side of [1, -1] as const) {
      const road = new StandardMaterial(side === 1 ? "Cyan carbon surface" : "Amber carbon surface", scene);
      road.diffuseTexture = roadTexture(scene, side);
      road.specularColor = new Color3(0.12, 0.14, 0.16);
      road.specularPower = 47;
      road.backFaceCulling = false;
      road.twoSidedLighting = true;
      this.band(scene, "Ribbon deck", [-width + 0.32, side * thickness], [width - 0.32, side * thickness], road, side);
    }

    const edge = new StandardMaterial("Beveled titanium ribbon edge", scene);
    edge.diffuseColor = new Color3(0.09, 0.13, 0.17);
    edge.specularColor = new Color3(0.24, 0.33, 0.43);
    edge.specularPower = 69;
    for (const railSide of [1, -1] as const) {
      const corners: [number, number][] = [
        [railSide * (width - 0.32), thickness], [railSide * width, 0.045],
        [railSide * width, -0.045], [railSide * (width - 0.32), -thickness],
      ];
      for (let i = 1; i < corners.length; i++) {
        this.band(scene, "Ribbon bevel", corners[i - 1], corners[i], edge, railSide);
      }
    }

    const lightStrip = (name: string, color: string) => {
      const material = new StandardMaterial(name, scene);
      material.disableLighting = true;
      material.emissiveColor = Color3.FromHexString(color);
      material.backFaceCulling = false;
      return material;
    };
    const ice = lightStrip("Ice-cyan edge lighting", "#82CDDA");
    const rose = lightStrip("Rose edge lighting", "#DB658F");
    const amber = lightStrip("Amber edge lighting", "#D79962");
    for (const side of [1, -1] as const) {
      for (const railSide of [1, -1] as const) {
        const x = width * railSide;
        const tip: [number, number] = [x - 0.11 * railSide, side * 0.28];
        glow.addIncludedOnlyMesh(this.band(scene, "Inner energy rail",
          [x - 0.24 * railSide, side * 0.10], tip, side === 1 ? ice : amber, side * railSide));
        glow.addIncludedOnlyMesh(this.band(scene, "Outer energy rail",
          tip, [x, side * 0.035], side === 1 ? ice : rose, side * railSide));
      }
    }
  }

  async addCheckpoints(scene: Scene, modelUrl: string): Promise<void> {
    const container = await LoadAssetContainerAsync(modelUrl, scene);
    for (const distance of [this.startLine, this.length * 0.28, this.length * 0.53, this.length * 0.78]) {
      const frame = trackFrame();
      this.frameAt(distance, frame);
      for (const side of [1, -1] as const) {
        const mount = new TransformNode(`Checkpoint ${Math.round(distance)}, side ${side}`, scene);
        mount.scaling.set(2.35, 1.48, 1.20);
        mount.position.copyFrom(frame.normal).scaleInPlace(side * (2.71 * mount.scaling.y + thickness))
          .addInPlace(frame.position);
        mount.rotationQuaternion = Quaternion.RotationQuaternionFromAxis(
          frame.binormal.scale(side), frame.normal.scale(side), frame.tangent);
        const instance = container.instantiateModelsToScene(name => `${mount.name}: ${name}`, false,
          { doNotInstantiate: false });
        for (const root of instance.rootNodes) root.parent = mount;
      }
    }
  }

  private band(scene: Scene, name: string, a: [number, number], b: [number, number],
    material: StandardMaterial, facing: number): Mesh {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const uvs: number[] = [];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const magnitude = Math.hypot(dx, dy);
    const textureRepeats = Math.round(this.length / 14);
    for (let i = 0; i <= samples; i++) {
      const { position, binormal, normal } = this.frames[i % samples];
      const surfaceNormal = normal.scale(dx * facing / magnitude)
        .addInPlace(binormal.scale(-dy * facing / magnitude));
      for (const [x, y] of [a, b]) {
        positions.push(position.x + binormal.x * x + normal.x * y,
          position.y + binormal.y * x + normal.y * y, position.z + binormal.z * x + normal.z * y);
        normals.push(surfaceNormal.x, surfaceNormal.y, surfaceNormal.z);
      }
      uvs.push(0, i * textureRepeats / samples, 1, i * textureRepeats / samples);
      if (i === samples) continue;
      const v = i * 2;
      if (facing === 1) indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
      else indices.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
    }
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    Object.assign(data, { positions, normals, indices, uvs });
    data.applyToMesh(mesh);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }
}

function perpendicular(vector: Vector3, tangent: Vector3): Vector3 {
  return vector.subtract(tangent.scale(Vector3.Dot(vector, tangent))).normalize();
}

function roadTexture(scene: Scene, side: Polarity): DynamicTexture {
  const width = 1024;
  const height = 256;
  const texture = new DynamicTexture("Tiled carbon and lane markings", { width, height }, scene, true);
  texture.wrapV = Texture.WRAP_ADDRESSMODE;
  const ctx = texture.getContext();
  const cool = side === 1;
  const accent = cool ? "#80a2af" : "#a27787";
  const lane = cool ? "#aad3dc" : "#d6a77c";
  ctx.fillStyle = cool ? "#2a333d" : "#1c1e24";
  ctx.fillRect(0, 0, width, height);
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      ctx.fillStyle = ((x + y * 2) % 16 < 8) ? "#ffffff0b" : "#00000015";
      ctx.fillRect(x, y, 4, 3);
    }
  }
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.36;
  for (let x = 64; x < width; x += 64) ctx.fillRect(x, 0, 2, height);
  for (let y = 0; y < height; y += 32) ctx.fillRect(0, y, width, 1);
  ctx.globalAlpha = 0.59;
  for (const x of [26, width - 29]) ctx.fillRect(x, 0, 3, height);
  ctx.globalAlpha = 0.76;
  ctx.fillStyle = lane;
  for (const x of [width * 0.25, width * 0.75]) {
    ctx.fillRect(x - 1, 16, 3, 35);
    ctx.fillRect(x - 1, 144, 3, 35);
  }
  ctx.globalAlpha = 0.66;
  for (const x of [56, width - 70]) ctx.fillRect(x, 121, 14, 12);
  ctx.fillRect(width * 0.5 - 1, 109, 3, 38);
  ctx.globalAlpha = 1;
  texture.update();
  texture.anisotropicFilteringLevel = 4;
  return texture;
}
