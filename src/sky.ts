import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { Scene } from "@babylonjs/core/scene";

export function addOrbitalSky(scene: Scene): void {
  const width = 3072;
  const height = 1536;
  const texture = new DynamicTexture("Orbital star atlas", { width, height }, scene, false);
  const ctx = texture.getContext();
  let seed = 84231;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  ctx.fillStyle = "#050711";
  ctx.fillRect(0, 0, width, height);
  for (const [x, y, rx, ry, tint] of [
    [0.49, 0.53, 0.37, 0.255, "66, 40, 133"],
    [0.40, 0.48, 0.25, 0.14, "47, 57, 156"],
    [0.60, 0.55, 0.24, 0.11, "108, 34, 108"],
    [0.17, 0.57, 0.17, 0.13, "42, 46, 100"],
    [0.86, 0.44, 0.14, 0.15, "56, 28, 97"],
  ] as const) {
    ctx.save();
    ctx.translate(x * width, y * height);
    ctx.scale(rx * width, ry * height);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    glow.addColorStop(0, `rgba(${tint}, .48)`);
    glow.addColorStop(0.44, `rgba(${tint}, .23)`);
    glow.addColorStop(1, `rgba(${tint}, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  for (let i = 0; i < 75; i++) {
    const x = (0.27 + 0.48 * random()) * width;
    const y = (0.53 + 0.07 * Math.sin(i * 0.2) + (random() - 0.5) * 0.07) * height;
    const r = 22 + random() * 111;
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, r);
    cloud.addColorStop(0, i % 3 === 0 ? "#8243a31e" : "#5157cb14");
    cloud.addColorStop(1, "#47296700");
    ctx.fillStyle = cloud;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  for (let i = 0; i < 4500; i++) {
    const x = random() * width;
    const y = random() * height;
    const intensity = random();
    const size = 0.33 + intensity ** 7 * 1.65;
    ctx.globalAlpha = 0.22 + intensity ** 4 * 0.72;
    ctx.fillStyle = i % 8 === 0 ? "#f5cbd3" : i % 3 === 0 ? "#9eb2ff" : "#e2eeff";
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
    if (i % 73 === 0) {
      ctx.globalAlpha = 0.18;
      ctx.fillRect(x - 4, y - 0.45, 8, 0.9);
      ctx.fillRect(x - 0.45, y - 4, 0.9, 8);
    }
  }
  ctx.globalAlpha = 1;

  const px = width * 0.572;
  const py = height * 0.432;
  const radius = 72;
  const atmosphere = ctx.createRadialGradient(px, py, radius * 0.88, px, py, radius * 1.48);
  atmosphere.addColorStop(0, "#7164b860");
  atmosphere.addColorStop(0.4, "#626cc327");
  atmosphere.addColorStop(1, "#616cc300");
  ctx.fillStyle = atmosphere;
  ctx.fillRect(px - radius * 1.5, py - radius * 1.5, radius * 3, radius * 3);
  ctx.save();
  ctx.beginPath();
  ctx.arc(px, py, radius, 0, Math.PI * 2);
  ctx.clip();
  const sphere = ctx.createRadialGradient(px - radius * 0.79, py - radius * 0.52, 9, px + 10, py + 9, radius * 1.21);
  sphere.addColorStop(0, "#7776ac");
  sphere.addColorStop(0.42, "#48406e");
  sphere.addColorStop(0.74, "#181729");
  sphere.addColorStop(1, "#0c0c19");
  ctx.fillStyle = sphere;
  ctx.fillRect(px - radius, py - radius, radius * 2, radius * 2);
  for (let i = 0; i < 48; i++) {
    const y = py + (random() - 0.5) * radius * 2;
    const veil = ctx.createLinearGradient(px - radius, y, px + radius, y);
    veil.addColorStop(0, i % 2 ? "#aa8bce22" : "#0b102542");
    veil.addColorStop(0.68, "#10122600");
    ctx.strokeStyle = veil;
    ctx.lineWidth = 0.5 + random() * 4;
    ctx.beginPath();
    ctx.moveTo(px - radius, y - 20);
    ctx.quadraticCurveTo(px - 9, y + 20, px + radius, y + 13);
    ctx.stroke();
  }
  ctx.restore();
  texture.update(false);

  const sky = CreateSphere("Orbital sky dome", { diameter: 1550, segments: 20, sideOrientation: Mesh.BACKSIDE }, scene);
  sky.infiniteDistance = true;
  sky.isPickable = false;
  sky.alwaysSelectAsActiveMesh = true;
  const material = new ShaderMaterial("Star atlas shader", scene, {
    vertexSource: `
      precision highp float;
      attribute vec3 position;
      uniform mat4 worldViewProjection;
      varying vec3 skyDirection;
      void main() {
        skyDirection = position;
        gl_Position = worldViewProjection * vec4(position, 1.0);
        gl_Position.z = gl_Position.w * 0.99999;
      }
    `,
    fragmentSource: `
      precision highp float;
      varying vec3 skyDirection;
      uniform sampler2D atlas;
      void main() {
        vec3 d = normalize(skyDirection);
        vec2 uv = vec2(0.5 + atan(d.x, d.z) * 0.15915494,
                       0.5 - asin(clamp(d.y, -1.0, 1.0)) * 0.31830989);
        gl_FragColor = texture2D(atlas, uv);
      }
    `,
  }, { attributes: ["position"], uniforms: ["worldViewProjection"], samplers: ["atlas"] });
  material.disableDepthWrite = true;
  material.setTexture("atlas", texture);
  sky.material = material;
}
