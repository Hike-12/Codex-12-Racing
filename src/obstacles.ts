import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import type { Scene } from "@babylonjs/core/scene";
import { trackFrame } from "./track";
import type { Circuit, Polarity } from "./track";

interface TrackFeature {
  distance: number;
  lane: number;
  halfWidth: number;
  side: Polarity;
}

type Feature = TrackFeature & { kind: "barrier" | "pad" };
export type CourseContact = { feature: Feature; result: "barrier" | "pad" | "close" };

// Seats and offsets are in track space, so the two faces share a readable lane pattern.
const layout: readonly [kind: Feature["kind"], fraction: number, lane: number, width: number, side: Polarity][] = [
  ["barrier", 0.135, 0, 8.8, 1], ["pad", 0.154, 0, 5.7, -1], ["pad", 0.194, -4.3, 3.5, 1],
  ["barrier", 0.275, -3.6, 8.0, -1], ["pad", 0.300, -3.9, 5.3, 1],
  ["barrier", 0.410, 3.8, 7.7, 1], ["pad", 0.430, 3.8, 4.5, -1],
  ["barrier", 0.542, 0, 8.2, -1], ["pad", 0.563, 0, 5.5, 1],
  ["barrier", 0.675, -3.7, 7.6, 1], ["pad", 0.698, -3.8, 4.6, -1],
  ["barrier", 0.805, 3.4, 8.1, -1], ["pad", 0.827, 3.7, 4.8, 1],
  ["pad", 0.920, 0, 5.0, 1], ["pad", 0.947, 0, 5.0, -1],
];

export function wrapDistance(distance: number, length: number): number {
  return ((distance % length) + length) % length;
}

export class Obstacles {
  private readonly features: readonly Feature[];
  private readonly barriers: readonly Feature[];

  constructor(private readonly circuit: Circuit) {
    this.features = layout.map(([kind, fraction, lane, width, side]) => ({
      kind, distance: wrapDistance(circuit.startLine + circuit.length * fraction, circuit.length),
      lane, halfWidth: width / 2, side,
    }));
    this.barriers = this.features.filter(feature => feature.kind === "barrier");
  }

  contacts(previous: number, distance: number, oldLane: number, lane: number, side: Polarity): CourseContact[] {
    const moved = distance - previous;
    if (moved <= 0) return [];
    const contacts: CourseContact[] = [];
    for (const feature of this.features) {
      const ahead = wrapDistance(feature.distance - previous, this.circuit.length);
      if (ahead === 0 || ahead > moved) continue;
      const crossingLane = oldLane + (lane - oldLane) * ahead / moved;
      const margin = feature.kind === "barrier" ? 1.35 : 0;
      if (Math.abs(crossingLane - feature.lane) > feature.halfWidth + margin) continue;
      if (feature.kind === "pad" && feature.side !== side) continue;
      contacts.push({ feature, result: feature.side === side ? feature.kind : "close" });
    }
    return contacts;
  }

  threat(distance: number, lane: number, side: Polarity, lookahead: number): (Feature & { ahead: number }) | undefined {
    let nearest: (Feature & { ahead: number }) | undefined;
    for (const barrier of this.barriers) {
      if (barrier.side !== side || Math.abs(lane - barrier.lane) > barrier.halfWidth + 1.5) continue;
      const ahead = wrapDistance(barrier.distance - distance, this.circuit.length);
      if (ahead <= lookahead && (!nearest || ahead < nearest.ahead)) nearest = { ...barrier, ahead };
    }
    return nearest;
  }

  async build(scene: Scene, glow: GlowLayer, modelUrl: string): Promise<void> {
    const container = await LoadAssetContainerAsync(modelUrl, scene);
    const padBase = new StandardMaterial("Induction strip plate", scene);
    padBase.diffuseColor = Color3.FromHexString("#2E3556");
    padBase.emissiveColor = Color3.FromHexString("#171A34");
    padBase.backFaceCulling = false;
    const padMark = new StandardMaterial("Ion pad chevrons", scene);
    padMark.disableLighting = true;
    padMark.backFaceCulling = false;
    padMark.emissiveColor = Color3.FromHexString("#83FFC6");
    const frame = trackFrame();
    const positions: number[] = [];
    const indices: number[] = [];
    const base: number[] = [];
    const baseIndices: number[] = [];

    const strip = (feature: Feature, outline: readonly [number, number][], height: number,
      verts: number[], faces: number[]) => {
      const offset = verts.length / 3;
      for (const [x, z] of outline) {
        this.circuit.frameAt(feature.distance + z, frame);
        const p = frame.position.add(frame.binormal.scale(feature.lane + x))
          .addInPlace(frame.normal.scale(feature.side * height));
        verts.push(p.x, p.y, p.z);
      }
      for (let i = 1; i < outline.length - 1; i++) faces.push(offset, offset + i, offset + i + 1);
    };

    for (const feature of this.features) {
      this.circuit.frameAt(feature.distance, frame);
      if (feature.kind === "barrier") {
        const mount = new TransformNode(`Barrier ${Math.round(feature.distance)} side ${feature.side}`, scene);
        mount.scaling.set(feature.halfWidth / 3.56, 1.36, 1.25);
        mount.position.copyFrom(frame.position).addInPlace(frame.binormal.scale(feature.lane))
          .addInPlace(frame.normal.scale(feature.side * (1.02 * mount.scaling.y + 0.16)));
        mount.rotationQuaternion = Quaternion.RotationQuaternionFromAxis(
          frame.binormal.scale(feature.side), frame.normal.scale(feature.side), frame.tangent);
        const instance = container.instantiateModelsToScene(name => `${mount.name} / ${name}`, false,
          { doNotInstantiate: false });
        for (const root of instance.rootNodes) root.parent = mount;
        mount.freezeWorldMatrix();
        continue;
      }
      const w = feature.halfWidth;
      for (let z = -5.5; z < 5.5; z += 2.75) {
        strip(feature, [[-w, z], [w, z], [w, z + 2.75], [-w, z + 2.75]], 0.22, base, baseIndices);
      }
      for (const z of [-4.1, -1.5, 1.1, 3.7]) {
        strip(feature, [[-w * 0.78, z], [0, z + 1.0], [0, z + 1.62], [-w * 0.78, z + 0.55]],
          0.27, positions, indices);
        strip(feature, [[0, z + 1.0], [w * 0.78, z], [w * 0.78, z + 0.55], [0, z + 1.62]],
          0.27, positions, indices);
      }
    }
    const mesh = (name: string, verts: number[], faces: number[], material: StandardMaterial) => {
      const result = new Mesh(name, scene);
      const normals: number[] = [];
      VertexData.ComputeNormals(verts, faces, normals);
      const data = new VertexData();
      Object.assign(data, { positions: verts, indices: faces, normals });
      data.applyToMesh(result);
      result.material = material;
      result.isPickable = false;
      result.freezeWorldMatrix();
      return result;
    };
    mesh("Boost induction plates", base, baseIndices, padBase);
    glow.addIncludedOnlyMesh(mesh("Boost arrows", positions, indices, padMark));
  }
}
