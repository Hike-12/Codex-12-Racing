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
import { Player } from "./player";
import { ArcadeInput } from "./input";
import { Circuit } from "./track";
import { RaceCamera } from "./camera";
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

async function start(): Promise<void> {
  const gl = canvas.getContext("webgl2", { alpha: false, stencil: true, antialias: false,
    powerPreference: "high-performance" });
  if (!gl) throw new Error("INVERT needs WebGL 2. Enable hardware acceleration and reload.");
  const engine = new Engine(gl, false, { audioEngine: false });
  const coarse = window.matchMedia("(pointer: coarse)");
  let touchRendering = coarse.matches;
  const resize = () => {
    const scaling = 1 / Math.min(window.devicePixelRatio || 1, touchRendering ? 1.25 : 1.5);
    if (engine.getHardwareScalingLevel() !== scaling) engine.setHardwareScalingLevel(scaling);
    engine.resize();
  };
  const lifetime = new AbortController();
  let pendingResize = 0;
  const scheduleResize = () => {
    if (pendingResize) return;
    pendingResize = requestAnimationFrame(() => {
      pendingResize = 0;
      resize();
    });
  };
  resize();
  window.addEventListener("resize", scheduleResize, { signal: lifetime.signal });
  window.addEventListener("orientationchange", scheduleResize, { signal: lifetime.signal });
  window.visualViewport?.addEventListener("resize", scheduleResize, { signal: lifetime.signal });
  const audio = new RaceAudio();
  let launch = false;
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
  window.addEventListener("touchstart", () => {
    if (navigator.userActivation?.isActive) audio.unlock();
  }, { passive: true, signal: lifetime.signal });
  window.addEventListener("touchend", () => audio.unlock(), { passive: true, signal: lifetime.signal });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0.017, 0.027, 0.06, 1);
  scene.skipPointerMovePicking = true;
  scene.onDisposeObservable.addOnce(() => {
    lifetime.abort();
    if (pendingResize) cancelAnimationFrame(pendingResize);
    audio.dispose();
  });
  if (import.meta.hot) import.meta.hot.dispose(() => engine.dispose());

  const camera = new FreeCamera("Spline chase camera", Vector3.Zero(), scene);
  camera.minZ = 0.30;
  camera.maxZ = 1900;
  scene.activeCamera = camera;
  const hemi = new HemisphericLight("Orbital ambient", new Vector3(0.2, 1, 0.35), scene);
  hemi.intensity = 0.92;
  hemi.diffuse = new Color3(0.79, 0.86, 0.97);
  hemi.groundColor = new Color3(0.49, 0.50, 0.59);
  const sun = new DirectionalLight("Raking key light", new Vector3(-0.56, -0.42, 0.68), scene);
  sun.diffuse = new Color3(0.94, 0.96, 1);
  sun.intensity = 1.78;
  const rim = new DirectionalLight("Aft rim light", new Vector3(0.70, -0.24, -0.67), scene);
  rim.diffuse = new Color3(0.80, 0.88, 1);
  rim.intensity = 0.98;
  const updateSky = addOrbitalSky(scene);
  const glow = new GlowLayer("Localized emitter glow", scene, {
    mainTextureRatio: touchRendering ? 0.24 : 0.30,
    blurKernelSize: 18,
  });
  glow.intensity = 0.28;
  const pipeline = new DefaultRenderingPipeline("Race post-processing", false, scene, [camera], false);
  pipeline.samples = 1;
  pipeline.imageProcessingEnabled = false;
  pipeline.bloomEnabled = true;
  pipeline.bloomThreshold = 0.93;
  pipeline.bloomScale = touchRendering ? 0.22 : 0.29;
  pipeline.bloomWeight = 0.10;
  pipeline.bloomKernel = 24;
  pipeline.fxaaEnabled = true;
  pipeline.chromaticAberrationEnabled = true;
  pipeline.chromaticAberration.aberrationAmount = 0;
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
    const director = new RaceCamera(camera, circuit);
    const resizeCamera = () => director.setAspect(canvas.clientWidth / Math.max(1, canvas.clientHeight));
    engine.onResizeObservable.add(resizeCamera);
    resizeCamera();
    director.orbit(player, 0);
    await scene.whenReadyAsync();

    const requestLaunch = () => {
      audio.unlock();
      launch = true;
    };
    const display = new Hud(requestLaunch, () => { restart = true; }, lifetime.signal);
    hud = display;
    display.setSound(audio.enabled);
    const input = new ArcadeInput(display.touchControls, coarse, touch => {
      display.setTouchMode(touch);
      touchRendering = touch;
      scheduleResize();
    }, lifetime.signal);
    let menuTouch: { pointer: number; phase: "title" | "finished" } | undefined;
    canvas.addEventListener("pointerdown", event => {
      const phase = race.phase.kind;
      if (event.pointerType === "touch" && (phase === "title" || phase === "finished")) {
        menuTouch = { pointer: event.pointerId, phase };
      }
    }, { signal: lifetime.signal });
    canvas.addEventListener("pointerup", event => {
      if (menuTouch?.pointer !== event.pointerId) return;
      if (menuTouch.phase === race.phase.kind) {
        if (menuTouch.phase === "title") requestLaunch();
        else restart = true;
      }
      menuTouch = undefined;
    }, { signal: lifetime.signal });
    canvas.addEventListener("pointercancel", () => { menuTouch = undefined; }, { signal: lifetime.signal });
    display.sound.addEventListener("click", event => {
      toggleAudio();
      if (event.detail > 0) display.sound.blur();
    }, { signal: lifetime.signal });
    let previousCallout = "";
    let victoryTime = 0;
    engine.runRenderLoop(() => {
      const dt = Math.min(engine.getDeltaTime() / 1000, 0.05);
      if (race.phase.kind === "title") {
        const space = input.takeFlip();
        if (launch || space) {
          race.launch();
          director.launch(player, false);
        }
      }
      launch = false;
      if (restart && race.phase.kind === "finished") {
        race.reset();
        player.reset(circuit.startLine - 22, 0);
        rivals.reset();
        sparks.reset();
        input.clearTouch();
        display.reset();
        victoryTime = 0;
        director.launch(player, true);
      }
      restart = false;
      const step = race.startStep(dt);
      if (step > 0) {
        const previous = player.distance;
        const oldLane = player.offset;
        const { flipped, rail, boostStarted } = player.update(step, input);
        if (boostStarted) director.kick(7, 5.5);
        if (flipped) {
          audio.flip(player.polarity);
          director.kick(4.7, 7.5);
        }
        const physicalSide = player.flipPose < 0.5 ? 1 : -1;
        const contact = obstacles.contacts(previous, player.distance, oldLane, player.offset, physicalSide)[0];
        if (contact?.result === "barrier") {
          player.hitBarrier(contact.feature.lane);
          display.announce("BARRIER HIT");
        } else if (contact) {
          const filled = contact.result === "pad";
          player.charge(filled);
          if (filled) audio.pad();
          director.kick(filled ? 6.4 : 1.3, filled ? 6.3 : 2.5);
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
        input.takeFlip();
        if (race.phase.kind === "finished") {
          player.victory(dt, obstacles);
          player.place();
          rivals.drive(dt, race.elapsed + victoryTime, player.distance, race.finishLine, obstacles);
          victoryTime += dt;
        }
      }
      const callout = race.callout;
      if (callout !== previousCallout) {
        audio.countdown(callout);
        previousCallout = callout;
      }
      audio.update(player.speed, player.boost);
      if (race.phase.kind === "title") director.orbit(player, dt);
      else director.chase(player, dt);
      pipeline.chromaticAberration.aberrationAmount = director.fringe;
      updateSky(player.speed, director.heading);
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
