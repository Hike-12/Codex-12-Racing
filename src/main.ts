import HavokPhysics from "@babylonjs/havok";
import havokWasmUrl from "@babylonjs/havok/lib/esm/HavokPhysics.wasm?url";
import { registerBuiltInLoaders } from "@babylonjs/loaders/dynamic";
import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { GlowLayer } from "@babylonjs/core/Layers/glowLayer";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DracoDecoder } from "@babylonjs/core/Meshes/Compression/dracoDecoder";
import { HavokPlugin } from "@babylonjs/core/Physics/v2/Plugins/havokPlugin";
import "@babylonjs/core/Physics/joinedPhysicsEngineComponent";
import { Keyboard, Player } from "./player";
import { damping } from "./vehicle";
import { Circuit, trackFrame } from "./track";
import { addOrbitalSky } from "./sky";
import { RaceAudio } from "./audio";
import { Hud, element } from "./hud";
import { Obstacles } from "./obstacles";
import { Race } from "./race";
import { Rivals } from "./rivals";
import { Sparks } from "./sparks";
import "./style.css";

const canvas = element("race", HTMLCanvasElement);
const loading = element("loading", HTMLDivElement);
const loadTitle = element("load-title", HTMLHeadingElement);
const loadDetail = element("load-detail", HTMLParagraphElement);

const asset = (path: string) => new URL(import.meta.env.BASE_URL + path, document.baseURI).href;

class ChaseCamera {
  private readonly behind = trackFrame();
  private readonly chaseUp = Vector3.Up();
  private readonly desired = Vector3.Zero();
  private readonly target = Vector3.Zero();
  private flip = 0;
  private vibration = 0;

  constructor(private readonly camera: FreeCamera, private readonly circuit: Circuit) {}

  update(player: Player, dt: number, first = false): void {
    if (first) {
      this.flip = player.flipPose;
      this.vibration = 0;
    }
    this.vibration += dt;
    this.flip += (player.flipPose - this.flip) * damping(dt, 11);
    const roll = Math.PI * this.flip;
    const cos = Math.cos(roll);
    const sin = -Math.sin(roll);
    const positionWeight = first ? 1 : damping(dt, 16 + 7 * Math.abs(sin));
    const distanceBack = 10.6 + player.boost * 2.0;
    this.circuit.frameAt(player.distance - distanceBack, this.behind);
    const { normal, binormal, position } = this.behind;
    this.chaseUp.set(normal.x * cos + binormal.x * sin,
      normal.y * cos + binormal.y * sin, normal.z * cos + binormal.z * sin);
    Vector3.LerpToRef(this.camera.upVector, this.chaseUp, first ? 1 : damping(dt, 16), this.camera.upVector);
    this.camera.upVector.normalize();

    // The wider middle of the orbit takes the camera around the rail during a flip.
    const radius = 4.9 + 5.9 * sin * sin;
    const lane = player.offset * 0.61 * Math.abs(cos);
    this.desired.copyFrom(position).addInPlace(this.chaseUp.scale(radius)).addInPlace(binormal.scale(lane));
    this.camera.position.addInPlace(player.frame.tangent.scale(player.speed * dt));
    Vector3.LerpToRef(this.camera.position, this.desired, positionWeight, this.camera.position);
    this.target.copyFrom(player.node.position).addInPlace(player.frame.tangent.scale(13.6))
      .addInPlace(this.chaseUp.scale(1.25));
    if (player.impactFlash > 0.01) {
      this.target.addInPlace(binormal.scale(Math.sin(this.vibration * 73) * 0.55 * player.impactFlash));
      this.target.addInPlace(normal.scale(Math.cos(this.vibration * 87) * 0.28 * player.impactFlash));
    }
    this.camera.setTarget(this.target);
    this.camera.fov = (65 + player.boost * 20) * Math.PI / 180;
  }
}

async function start(): Promise<void> {
  const gl = canvas.getContext("webgl2", { alpha: false, stencil: true, antialias: false,
    powerPreference: "high-performance" });
  if (!gl) throw new Error("INVERT needs WebGL 2. Enable hardware acceleration and reload.");
  const engine = new Engine(gl, false, { audioEngine: false });
  const resize = () => {
    engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio, 1.5));
    engine.resize();
  };
  resize();
  const lifetime = new AbortController();
  window.addEventListener("resize", resize, { signal: lifetime.signal });
  const audio = new RaceAudio();
  let restart = false;
  let hud: Hud | undefined;
  const toggleAudio = () => {
    audio.unlock();
    audio.toggle();
    hud?.setSound(audio.enabled);
  };
  window.addEventListener("keydown", event => {
    if (event.repeat) return;
    if (event.code === "KeyM") toggleAudio();
    else {
      audio.unlock();
      if (event.code === "KeyR") restart = true;
    }
  }, { signal: lifetime.signal });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0.017, 0.027, 0.06, 1);
  scene.skipPointerMovePicking = true;
  scene.onDisposeObservable.addOnce(() => {
    lifetime.abort();
    audio.dispose();
  });
  if (import.meta.hot) import.meta.hot.dispose(() => engine.dispose());

  const camera = new FreeCamera("Spline chase camera", Vector3.Zero(), scene);
  camera.minZ = 0.30;
  camera.maxZ = 1900;
  scene.activeCamera = camera;
  const hemi = new HemisphericLight("Orbital ambient", new Vector3(0.2, 1, 0.35), scene);
  hemi.intensity = 1.14;
  hemi.diffuse = new Color3(0.72, 0.83, 1);
  hemi.groundColor = new Color3(0.43, 0.40, 0.69);
  const sun = new DirectionalLight("Rim light", new Vector3(-0.48, -0.52, 0.64), scene);
  sun.diffuse = new Color3(0.87, 0.92, 1);
  sun.intensity = 1.6;
  addOrbitalSky(scene);
  const glow = new GlowLayer("Energy glow", scene, { mainTextureRatio: 0.30, blurKernelSize: 24 });
  glow.intensity = 0.65;
  const pipeline = new DefaultRenderingPipeline("Race post-processing", false, scene, [camera], false);
  pipeline.samples = 1;
  pipeline.imageProcessingEnabled = false;
  pipeline.bloomEnabled = true;
  pipeline.bloomThreshold = 0.79;
  pipeline.bloomScale = 0.29;
  pipeline.bloomWeight = 0.25;
  pipeline.bloomKernel = 32;
  pipeline.fxaaEnabled = true;
  pipeline.chromaticAberrationEnabled = true;
  pipeline.chromaticAberration.aberrationAmount = 0.6;
  pipeline.chromaticAberration.radialIntensity = 0.43;
  pipeline.prepare();

  registerBuiltInLoaders();
  DracoDecoder.DefaultConfiguration = {
    wasmUrl: asset("draco/draco_wasm_wrapper_gltf.js"),
    wasmBinaryUrl: asset("draco/draco_decoder_gltf.wasm"),
    numWorkers: 2,
  };
  try {
    loadDetail.textContent = "Starting Havok physics";
    const havok = await HavokPhysics({ locateFile: () => havokWasmUrl });
    if (!scene.enablePhysics(Vector3.Zero(), new HavokPlugin(true, havok))) {
      throw new Error("Havok could not enable physics for the circuit.");
    }
    loadDetail.textContent = "Preparing circuit and starting grid";
    const circuit = new Circuit();
    const obstacles = new Obstacles(circuit);
    const race = new Race(circuit);
    circuit.buildRibbon(scene, glow);
    const [player, rivals] = await Promise.all([
      Player.load(circuit, scene, glow, asset("models/player-craft.glb")),
      Rivals.load(circuit, scene, asset("models/rival-craft.glb")),
      circuit.addCheckpoints(scene, asset("models/track-gate.glb")),
      obstacles.build(scene, glow, asset("models/track-barrier.glb")),
    ]);
    const sparks = new Sparks(scene);
    const chase = new ChaseCamera(camera, circuit);
    chase.update(player, 0, true);
    const keys = new Keyboard(lifetime.signal);
    await scene.whenReadyAsync();

    const display = new Hud(() => { restart = true; }, lifetime.signal);
    hud = display;
    display.setSound(audio.enabled);
    display.sound.addEventListener("click", event => {
      toggleAudio();
      if (event.detail > 0) display.sound.blur();
    }, { signal: lifetime.signal });
    let previousCallout = "";
    engine.runRenderLoop(() => {
      const dt = Math.min(engine.getDeltaTime() / 1000, 0.05);
      if (restart && race.phase.kind === "finished") {
        race.reset();
        player.reset(circuit.startLine - 22, 0);
        rivals.reset();
        sparks.reset();
        display.reset();
        chase.update(player, 0, true);
      }
      restart = false;
      const step = race.startStep(dt);
      if (step > 0) {
        const previous = player.distance;
        const oldLane = player.offset;
        const { flipped, rail } = player.update(step, keys);
        if (flipped) audio.flip(player.polarity);
        const physicalSide = player.flipPose < 0.5 ? 1 : -1;
        const contact = obstacles.contacts(previous, player.distance, oldLane, player.offset, physicalSide)[0];
        if (contact?.result === "barrier") {
          player.hitBarrier(contact.feature.lane);
          display.announce("BARRIER HIT");
        } else if (contact) {
          const filled = contact.result === "pad";
          player.charge(filled);
          if (filled) audio.pad();
          display.announce(filled ? "BOOST REFILLED" : "CLOSE FLIP");
        }
        rivals.drive(step, race.elapsed, player.distance, race.finishLine, obstacles);
        const bump = rivals.bump(player);
        player.place();
        if (contact?.result === "barrier" || bump || rail) {
          const strength = contact?.result === "barrier" ? 1 : bump ? 0.68 : 0.44;
          const { position, binormal, tangent, normal } = player.frame;
          const origin = rail && !bump && strength < 0.5
            ? position.add(binormal.scale(Math.sign(player.offset) * (circuit.halfWidth - 0.13)))
              .addInPlace(normal.scale(player.polarity * 0.46))
            : bump && strength < 1 ? Vector3.Lerp(player.node.position, bump.node.position, 0.5)
              : player.node.position.add(tangent.scale(1.3));
          const direction = tangent.scale(-0.8).addInPlace(binormal.scale(-Math.sign(player.offset) * 0.35));
          sparks.burst(origin, direction, Math.round(24 * strength + 10));
          audio.contact(strength);
          if (bump && !contact) display.announce("RIVAL CONTACT");
        }
        race.advance(step, previous, player.distance, time => rivals.finishingRank(time));
      } else {
        keys.takeFlip();
        if (race.phase.kind === "finished") {
          player.settle(dt);
          player.place();
        }
      }
      const callout = race.callout;
      if (callout !== previousCallout) {
        audio.countdown(callout);
        previousCallout = callout;
      }
      audio.update(player.speed, player.boost);
      chase.update(player, dt);
      pipeline.chromaticAberration.aberrationAmount = 0.6 + player.boost * 3.1 + player.flipFlash * 4.1
        + player.padFlash * 5.3 + player.impactFlash * 2.0;
      pipeline.bloomWeight = 0.25 + 0.22 * player.boost;
      const rank = race.phase.kind === "finished" ? race.phase.rank : rivals.rank(player.distance);
      display.draw(race, player, rank, dt);
      scene.render();
      if (!loading.hidden) loading.hidden = true;
    });
  } catch (error) {
    engine.dispose();
    throw error;
  }
}

void start().catch((error: unknown) => {
  loadTitle.textContent = "Unable to launch";
  loadDetail.textContent = error instanceof Error ? error.message : "Reload to try again.";
  loading.dataset.error = "true";
  console.error(error);
});
