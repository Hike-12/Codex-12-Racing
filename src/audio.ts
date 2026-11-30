import type { Polarity } from "./track";

interface Synth {
  context: AudioContext;
  master: GainNode;
  turbine: OscillatorNode;
  harmonic: OscillatorNode;
  lowpass: BiquadFilterNode;
  engineGain: GainNode;
  noise: AudioBuffer;
}

export class RaceAudio {
  enabled = true;
  private synth?: Synth;
  private lastUpdate = -1;

  unlock(): void {
    if (!this.synth) {
      const context = new AudioContext();
      const master = context.createGain();
      master.gain.value = this.enabled ? 0.58 : 0;
      master.connect(context.destination);
      const engineGain = context.createGain();
      engineGain.gain.value = 0.020;
      const lowpass = context.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 190;
      lowpass.Q.value = 1.8;
      lowpass.connect(engineGain).connect(master);
      const turbine = context.createOscillator();
      turbine.type = "sawtooth";
      turbine.frequency.value = 38;
      turbine.connect(lowpass);
      const harmonic = context.createOscillator();
      const harmonicGain = context.createGain();
      harmonicGain.gain.value = 0.54;
      harmonic.type = "triangle";
      harmonic.frequency.value = 76;
      harmonic.connect(harmonicGain).connect(lowpass);
      turbine.start();
      harmonic.start();

      const noise = context.createBuffer(1, Math.ceil(context.sampleRate * 0.28), context.sampleRate);
      const samples = noise.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
      this.synth = { context, master, turbine, harmonic, lowpass, engineGain, noise };
    }
    if (this.synth.context.state === "suspended") void this.synth.context.resume().catch(() => {});
  }

  toggle(): void {
    this.enabled = !this.enabled;
    if (this.synth) this.synth.master.gain.setTargetAtTime(this.enabled ? 0.58 : 0,
      this.synth.context.currentTime, 0.030);
  }

  update(speed: number, boost: number): void {
    const synth = this.synth;
    if (!synth || synth.context.state !== "running") return;
    const now = synth.context.currentTime;
    if (now - this.lastUpdate < 0.030) return;
    this.lastUpdate = now;
    const fundamental = 38 + speed * 0.58 + boost * 27;
    synth.turbine.frequency.setTargetAtTime(fundamental, now, 0.048);
    synth.harmonic.frequency.setTargetAtTime(fundamental * 2.07, now, 0.055);
    synth.lowpass.frequency.setTargetAtTime(190 + speed * 4.15 + boost * 520, now, 0.075);
    synth.engineGain.gain.setTargetAtTime(0.018 + speed / 4200 + boost * 0.016, now, 0.09);
  }

  flip(side: Polarity): void {
    this.tone("triangle", side === 1 ? 195 : 740, side === 1 ? 880 : 132, 0.23, 0.13);
    this.tone("sine", 470, 150, 0.15, 0.06);
  }

  pad(): void {
    for (const [index, frequency] of [293.66, 369.99, 440, 587.33].entries()) {
      this.tone("triangle", frequency * 0.57, frequency, 0.39, 0.075, index * 0.033);
    }
  }

  countdown(callout: string): void {
    if (callout === "GO!") this.tone("sine", 560, 1000, 0.19, 0.13);
    else if (callout) this.tone("sine", 390, 312, 0.10, 0.105);
  }

  contact(strength: number): void {
    const synth = this.synth;
    if (!this.enabled || !synth || synth.context.state !== "running") return;
    const { context, master, noise } = synth;
    const now = context.currentTime;
    const burst = context.createBufferSource();
    burst.buffer = noise;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.9;
    band.frequency.setValueAtTime(4200, now);
    band.frequency.exponentialRampToValueAtTime(630, now + 0.20);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(strength * 0.17, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
    burst.connect(band).connect(gain).connect(master);
    burst.onended = () => {
      burst.disconnect();
      band.disconnect();
      gain.disconnect();
    };
    burst.start(now);
    burst.stop(now + 0.24);
    if (strength > 0.7) this.tone("triangle", 118, 37, 0.17, 0.11);
  }

  dispose(): void {
    if (this.synth) void this.synth.context.close().catch(() => {});
  }

  private tone(wave: OscillatorType, from: number, to: number, duration: number, level: number, delay = 0): void {
    const synth = this.synth;
    if (!this.enabled || !synth || synth.context.state !== "running") return;
    const { context, master } = synth;
    const start = context.currentTime + delay;
    const volume = context.createGain();
    const osc = context.createOscillator();
    osc.type = wave;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + duration * 0.72);
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.linearRampToValueAtTime(level, start + 0.016);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(volume).connect(master);
    osc.onended = () => {
      osc.disconnect();
      volume.disconnect();
    };
    osc.start(start);
    osc.stop(start + duration + 0.005);
  }
}
