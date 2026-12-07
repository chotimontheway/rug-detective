// The music of the Rug Detective demo, made from arithmetic alone: no sample, no loop and no
// recording of anybody's, so there is nothing to license. 90 beats a minute in A minor, one bar per
// 80 frames of the film. Its turns sit on the film's scenes (video/timeline.mjs):
//
//   title     one bar: a pad and a pluck
//   problem   a soft pulse; at the crash a low hit and falling bells, then the pulse again
//   paste     the groove starts under the agent at work; a tick for the paste, a blip for the click
//   progress  sixteenths: the saved run log
//   verdict   a hit, the full beat
//   chart     the full beat, which drops out two beats before the cursor reaches the dump: a hit,
//             then a bar with no drums and no bass
//   findings  a steady groove under the reading
//   flow      the full beat again
//   memo      a calm groove under the reading
//   seal      a lighter groove, the click, and a chime when the Verify result shows up
//   plato     a breakdown: pad and bells, no drums
//   twin      the breakdown goes on, then a rise
//   agent     the beat builds back
//   mcp       the full beat with sixteenths
//   outro     everything at once, then the chord rings out
//
// The instruments and the mix come from the Own the Sky intro (constellation/video/music.mjs).
// Run: node video/music.mjs        writes dist/video/music.wav (stereo, 44.1 kHz, 16 bit)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BARS, BPM, FPS, MOMENTS, SCENES, DURATION, cueAt, scene } from './timeline.mjs';

const SR = 44100;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
const STEP = BEAT / 4; // a sixteenth

export function renderMusic() {
  const N = Math.round(DURATION * SR);
  const len = N + SR * 3; // room for tails while mixing; the file is cut at DURATION
  const buf = () => new Float32Array(len);
  const drumL = buf(), drumR = buf();
  const bass = buf();
  const padL = buf(), padR = buf();
  const arpL = buf(), arpR = buf();
  const fxL = buf(), fxR = buf();
  const revIn = buf();
  const duck = new Float32Array(len).fill(1);

  let seed = 20261203;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = () => rand() * 2 - 1;
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const at = t => Math.round(t * SR);
  const TAU = Math.PI * 2;

  class Filter {
    constructor(fc = 1000, q = 0.707) { this.a = 0; this.b = 0; this.bp = 0; this.hp = 0; this.set(fc, q); }
    set(fc, q = 0.707) {
      const g = Math.tan((Math.PI * Math.min(fc, SR * 0.45)) / SR);
      this.k = 1 / q; this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
    }
    run(x) {
      const v3 = x - this.b;
      const v1 = this.a1 * this.a + this.a2 * v3;
      const v2 = this.b + this.a2 * this.a + this.a3 * v3;
      this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b; this.bp = v1; this.hp = x - this.k * v1 - v2;
      return v2;
    }
  }
  const blep = (t, dt) => {
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
  };

  // The instruments

  function kick(t0, amp = 1) {
    const i0 = at(t0), n = at(0.45);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += (TAU * (46 + 120 * Math.exp(-t / 0.03))) / SR;
      let s = Math.sin(ph) * Math.exp(-t / 0.13);
      if (i < 220) s += noise() * Math.exp(-t / 0.0015) * 0.35;
      s = Math.tanh(s * 1.8) * 0.6 * amp;
      drumL[i0 + i] += s; drumR[i0 + i] += s;
    }
    const m = at(0.34);
    for (let i = 0; i < m; i++) { const u = 1 - i / m; const g = 1 - 0.72 * amp * u * u; if (g < duck[i0 + i]) duck[i0 + i] = g; }
  }
  function clap(t0, amp = 1) {
    const i0 = at(t0), n = at(0.4);
    const fl = new Filter(1700, 1.1), fr = new Filter(1900, 1.1);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let env = t >= 0.03 ? Math.exp(-(t - 0.03) / 0.085) : 0;
      for (const d of [0, 0.011, 0.022]) if (t >= d && t < d + 0.011) env = Math.max(env, Math.exp(-(t - d) / 0.004));
      fl.run(noise()); fr.run(noise());
      const l = fl.bp * env * 1.25 * amp, r = fr.bp * env * 1.25 * amp;
      drumL[i0 + i] += l; drumR[i0 + i] += r; revIn[i0 + i] += (l + r) * 0.18;
    }
  }
  function hat(t0, amp, decay = 0.022, pan = 0.12) {
    const i0 = at(t0), n = at(decay * 7);
    const f = new Filter(8200, 0.8);
    for (let i = 0; i < n; i++) {
      f.run(noise());
      const s = f.hp * Math.exp(-i / SR / decay) * amp * 0.9;
      drumL[i0 + i] += s * (1 - pan); drumR[i0 + i] += s * (1 + pan);
    }
  }
  function bassNote(t0, midi, dur, vel = 1) {
    const f = mtof(midi), i0 = at(t0), n = at(dur + 0.08);
    const flt = new Filter(), dt = f / SR;
    let ph = rand(), sub = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      if ((i & 15) === 0) flt.set(260 + 1900 * vel * Math.exp(-t / 0.085), 1.3);
      ph += dt; if (ph >= 1) ph -= 1;
      sub += dt / 2; if (sub >= 1) sub -= 1;
      const env = Math.min(1, t / 0.004) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.018));
      bass[i0 + i] += (flt.run(2 * ph - 1 - blep(ph, dt)) * 0.66 + Math.sin(TAU * sub) * 0.2) * env * vel * 0.42;
    }
  }
  function pad(t0, dur, notes) {
    const i0 = at(t0), n = at(dur + 0.9);
    for (const m of notes)
      for (const [out, cents] of [[padL, [-9, 3, 12]], [padR, [-12, -3, 9]]])
        for (const c of cents) {
          const dt = (mtof(m) * Math.pow(2, c / 1200)) / SR;
          let ph = rand();
          for (let i = 0; i < n; i++) {
            const t = i / SR;
            const up = t < 0.35 ? (t / 0.35) * Math.sqrt(t / 0.35) : 1;
            const down = t < dur ? 1 : Math.max(0, 1 - (t - dur) / 0.9) ** 2;
            ph += dt; if (ph >= 1) ph -= 1;
            out[i0 + i] += (2 * ph - 1 - blep(ph, dt)) * up * down * 0.045;
          }
        }
  }
  function pluck(t0, midi, vel, bright, dur = 0.1) {
    const f = mtof(midi), i0 = at(t0), n = at(dur + 0.45);
    const fa = new Filter(), fb = new Filter();
    const d1 = (f * 0.9965) / SR, d2 = (f * 1.0035) / SR;
    let p1 = rand(), p2 = rand();
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      if ((i & 15) === 0) { const fc = 950 + 5600 * bright * Math.exp(-t / 0.085); fa.set(fc, 2); fb.set(fc, 2); }
      p1 += d1; if (p1 >= 1) p1 -= 1;
      p2 += d2; if (p2 >= 1) p2 -= 1;
      const s1 = fa.run(2 * p1 - 1 - blep(p1, d1)), s2 = fb.run(2 * p2 - 1 - blep(p2, d2));
      const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.17) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.09)) * vel * 0.34;
      arpL[i0 + i] += (s1 * 0.8 + s2 * 0.2) * env; arpR[i0 + i] += (s1 * 0.2 + s2 * 0.8) * env;
    }
  }
  function bell(t0, midi, vel, ring = 0.55, send = 0.06, outL = arpL, outR = arpR) {
    const f = mtof(midi), i0 = at(t0), n = at(Math.min(2.2, ring * 4.5));
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const bend = 2.4 * Math.exp(-t / 0.16) + 0.25;
      const env = (1 - Math.exp(-t / 0.003)) * Math.exp(-t / ring) * vel * 0.21;
      const l = Math.sin(TAU * f * t + bend * Math.sin(TAU * 2 * f * t));
      const r = Math.sin(TAU * f * 1.003 * t + bend * Math.sin(TAU * 2 * f * 1.003 * t));
      outL[i0 + i] += l * env; outR[i0 + i] += r * env; revIn[i0 + i] += (l + r) * env * (send / 0.21);
    }
  }
  function riser(t0, t1, amp) {
    const i0 = at(t0), n = at(t1 - t0);
    const fl = new Filter(), fr = new Filter();
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      if ((i & 31) === 0) { const fc = 260 * Math.pow(36, u); fl.set(fc, 1.6); fr.set(fc * 1.07, 1.6); }
      fl.run(noise()); fr.run(noise());
      const env = Math.pow(u, 2.2) * (i > n - 300 ? (n - i) / 300 : 1) * amp;
      ph += (TAU * 180 * Math.pow(9, u)) / SR;
      const tone = Math.sin(ph) * 0.12;
      fxL[i0 + i] += (fl.bp + tone) * env; fxR[i0 + i] += (fr.bp + tone) * env;
      revIn[i0 + i] += (fl.bp + fr.bp) * env * 0.15;
    }
  }
  function impact(t0, amp, crash = 1) {
    const i0 = at(t0), n = at(2.4);
    const hl = new Filter(2600, 0.7), hr = new Filter(3000, 0.7);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += (TAU * (36 + 70 * Math.exp(-t / 0.1))) / SR;
      const boom = Math.tanh(Math.sin(ph) * 1.5) * Math.exp(-t / 0.4) * 0.62 * amp;
      hl.run(noise()); hr.run(noise());
      const e = Math.exp(-t / 0.7) * 0.2 * amp * crash * Math.min(1, t / 0.002);
      fxL[i0 + i] += boom + hl.hp * e; fxR[i0 + i] += boom + hr.hp * e;
      revIn[i0 + i] += (hl.hp + hr.hp) * e * 0.35;
    }
  }
  function blip(t0, f0, f1, dur, amp) {
    const i0 = at(t0), n = at(dur);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      ph += (TAU * (f0 + (f1 - f0) * u)) / SR;
      const s = Math.sin(ph) * Math.sin(Math.PI * u) ** 0.6 * amp;
      fxL[i0 + i] += s; fxR[i0 + i] += s; revIn[i0 + i] += s * 0.4;
    }
  }
  function tick(t0, amp, pan = 0) {
    const i0 = at(t0), n = at(0.03);
    const f = new Filter(3800, 1.2);
    for (let i = 0; i < n; i++) {
      f.run(noise());
      const s = f.bp * Math.exp(-i / SR / 0.004) * amp;
      fxL[i0 + i] += s * (1 - pan); fxR[i0 + i] += s * (1 + pan);
    }
  }

  // The piece

  const CHORDS = {
    Am: { bass: 45, pad: [52, 57, 60, 64], arp: [45, 52, 57, 60, 64, 67, 69, 72] },
    F: { bass: 41, pad: [53, 57, 60, 65], arp: [41, 48, 53, 57, 60, 65, 69, 72] },
    C: { bass: 48, pad: [52, 55, 60, 64], arp: [48, 52, 55, 60, 64, 67, 72, 76] },
    G: { bass: 43, pad: [50, 55, 59, 62], arp: [43, 50, 55, 59, 62, 67, 71, 74] },
    Dm: { bass: 38, pad: [53, 57, 62, 65], arp: [50, 53, 57, 62, 65, 69, 74, 77] },
    E: { bass: 40, pad: [52, 56, 59, 64], arp: [40, 47, 52, 56, 59, 64, 68, 71] },
  };
  const PROG = {
    title: ['Am'], problem: ['Am', 'Dm', 'E'], paste: ['Am', 'F', 'C', 'G'], progress: ['F', 'E'],
    verdict: ['Am', 'F', 'C', 'G'], chart: ['Am', 'F', 'C', 'E', 'E'], findings: ['Am', 'F', 'C', 'G', 'Am', 'F', 'E'],
    flow: ['Am', 'F', 'C'], memo: ['Am', 'F', 'C', 'G'], seal: ['F', 'G', 'C', 'G', 'Am', 'E'], plato: ['F', 'C', 'Dm', 'E'],
    twin: ['F', 'C', 'E'], agent: ['Am', 'F', 'C', 'G', 'Am', 'F', 'C', 'G', 'E'], mcp: ['Am', 'F', 'C', 'G'], outro: ['Am', 'F', 'C', 'Am'],
  };
  const chordOf = [], partOf = [], barIn = [];
  for (const s of SCENES) {
    if (!PROG[s.id] || PROG[s.id].length !== s.bars) throw new Error(`the music has no chords for every bar of the scene ${s.id}`);
    for (let k = 0; k < s.bars; k++) { chordOf.push(PROG[s.id][k]); partOf.push(s.id); barIn.push(k); }
  }
  const P16 = [0, 2, 4, 2, 5, 4, 2, 4, 6, 4, 2, 4, 5, 4, 7, 4];
  const P8 = [0, 2, 4, 5, 6, 5, 4, 2];

  for (let b = 0; b < BARS; ) {
    let e = b + 1;
    while (e < BARS && chordOf[e] === chordOf[b] && partOf[e] === partOf[b]) e++;
    pad(b * BAR, (e - b) * BAR, CHORDS[chordOf[b]].pad);
    b = e;
  }

  const sixteenHats = (T, open) => {
    for (let s = 0; s < 16; s++) {
      const off = s % 4 === 2;
      if (off && open) hat(T + s * STEP, 0.3, 0.07, 0.2);
      else hat(T + s * STEP, off ? 0.4 : s % 4 === 0 ? 0.1 : 0.12 + rand() * 0.06, 0.02, s % 2 ? 0.2 : 0.05);
    }
  };
  const groove = (T, root, vel = 1) => {
    for (const s of [2, 6, 10, 14]) bassNote(T + s * STEP, root, 0.2, vel);
    bassNote(T + 11 * STEP, root, 0.1, 0.6 * vel);
    bassNote(T + 15 * STEP, root + 12, 0.1, 0.65 * vel);
  };
  const fourKicks = (T, amp) => { for (let k = 0; k < 4; k++) kick(T + k * BEAT, amp); };
  const claps = (T, amp) => { for (const k of [1, 3]) clap(T + k * BEAT, amp); };

  for (let b = 0; b < BARS; b++) {
    const T = b * BAR, ch = CHORDS[chordOf[b]], p = partOf[b], k = barIn[b];
    switch (p) {
      case 'title':
        P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.26 : 0.34, 0.35));
        bassNote(T, ch.bass, BAR * 0.9, 0.35);
        break;
      case 'problem': {
        const crash = k === scene('problem').cue;
        if (!crash) { kick(T, 0.6); kick(T + 2 * BEAT, 0.5); for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.25); }
        if (!crash) P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.36 : 0.48, 0.45));
        bassNote(T, ch.bass, crash ? BAR : BAR * 0.45, crash ? 0.5 : 0.7);
        if (crash) [7, 6, 4, 2].forEach((n, q) => bell(T + q * BEAT, ch.arp[n], 0.6 - q * 0.08, 0.9, 0.12));
        break;
      }
      case 'paste':
        fourKicks(T, 0.7);
        for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.3);
        groove(T, ch.bass, 0.8);
        P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.4 : 0.52, 0.55));
        break;
      case 'progress':
        fourKicks(T, 0.8);
        sixteenHats(T, false);
        groove(T, ch.bass, 0.9);
        P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.4 : 0.55, 0.6 + 0.06 * k));
        if (k === scene('progress').bars - 1) claps(T, 0.7);
        break;
      case 'verdict': case 'flow':
        fourKicks(T, 0.9);
        claps(T, 0.8);
        sixteenHats(T, p !== 'verdict');
        groove(T, ch.bass);
        P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.42 : 0.58, 0.78));
        break;
      case 'seal':
        if (k < 2) { kick(T, 0.7); kick(T + 2 * BEAT, 0.6); for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.28); groove(T, ch.bass, 0.7); P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.36 : 0.46, 0.5)); }
        else {
          // the Verify result: a rising chime, then the beat comes back in full
          if (k === 2) [2, 4, 5, 7].forEach((n, q) => bell(T + q * 2 * STEP, ch.arp[n] + 12, 0.5 - q * 0.04, 0.8, 0.12));
          fourKicks(T, 0.85); claps(T, 0.7); sixteenHats(T, k >= 4); groove(T, ch.bass, 0.9);
          P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.4 : 0.54, 0.7));
        }
        break;
      case 'memo':
        kick(T, 0.7); kick(T + 2 * BEAT, 0.6);
        for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.28);
        groove(T, ch.bass, 0.7);
        P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.36 : 0.46, 0.5));
        break;
      case 'mcp':
        fourKicks(T, 0.85);
        claps(T, 0.75);
        sixteenHats(T, k >= 2);
        groove(T, ch.bass, 0.95);
        P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.42 : 0.56, 0.72 + 0.04 * k));
        break;
      case 'chart':
        if (k < 2) { fourKicks(T, 0.9); claps(T, 0.8); sixteenHats(T, true); groove(T, ch.bass); P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.42 : 0.58, 0.8)); }
        // the bar before the dump: the beat for two beats, then only the plucks, thinning out
        if (k === 2) {
          kick(T, 0.9); kick(T + BEAT, 0.9); clap(T + BEAT, 0.8);
          for (let s = 0; s < 8; s++) hat(T + s * STEP, s % 4 === 2 ? 0.4 : 0.14);
          for (const s of [2, 6]) bassNote(T + s * STEP, ch.bass, 0.2);
          P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], (s % 4 ? 0.42 : 0.58) * (s < 8 ? 1 : 0.55 - (s - 8) * 0.05), 0.8));
        }
        // the dump: the hit alone, then falling bells with no drums and no bass
        if (k === 3) [7, 5, 4, 1].forEach((n, q) => bell(T + (q + 1) * BEAT, ch.arp[n], 0.42 - q * 0.07, 0.9, 0.12));
        if (k === 4) { kick(T, 0.7); kick(T + 2 * BEAT, 0.7); for (let q = 0; q < 8; q++) hat(T + q * 2 * STEP, q % 2 ? 0.3 : 0.14); bassNote(T, ch.bass, BAR * 0.45, 0.7); P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], 0.42, 0.5)); }
        break;
      case 'findings':
        fourKicks(T, 0.75);
        for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.32);
        if (k % 2) for (let q = 0; q < 4; q++) hat(T + q * BEAT + STEP, 0.12);
        groove(T, ch.bass, 0.8);
        P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], s % 2 ? 0.38 : 0.5, 0.55));
        if (k === 6) claps(T, 0.6);
        break;
      case 'plato': case 'twin':
        bassNote(T, ch.bass, BAR * 0.95, 0.4);
        [4, 5, 6, 7].forEach((n, q) => bell(T + q * BEAT, ch.arp[n], 0.5 - q * 0.05, 0.9, 0.1));
        if (k >= 2 || p === 'twin') P8.forEach((n, s) => s % 2 === 0 && pluck(T + s * 2 * STEP, ch.arp[n], 0.3, 0.3));
        if (p === 'twin' && k === 2) for (let q = 0; q < 8; q++) hat(T + q * 2 * STEP, 0.08 + q * 0.03);
        break;
      case 'agent':
        if (k < 2) { kick(T, 0.7); kick(T + 2 * BEAT, 0.6); for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.28); groove(T, ch.bass, 0.7); P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], 0.45, 0.5)); }
        else { fourKicks(T, 0.85); claps(T, k >= 4 ? 0.8 : 0.6); sixteenHats(T, k >= 4); groove(T, ch.bass, 0.9); P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n], s % 4 ? 0.42 : 0.56, 0.7 + 0.04 * k)); }
        break;
      case 'outro':
        if (k < 2) { fourKicks(T, k ? 0.8 : 0.95); claps(T, k ? 0.7 : 0.85); sixteenHats(T, !k); groove(T, ch.bass, k ? 0.85 : 1); P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n] + (k === 1 && s % 4 === 3 ? 12 : 0), s % 4 === 0 ? 0.6 : 0.45, 0.9 - 0.15 * k)); }
        else if (k < 3) { bassNote(T, ch.bass, BAR * 0.9, 0.5); P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n], 0.34, 0.4)); }
        else { bassNote(T, ch.bass, BAR * 0.95, 0.6); [7, 4, 2, 0].forEach((n, q) => pluck(T + q * BEAT, ch.arp[n], 0.32 - q * 0.05, 0.4, 0.3)); bell(T, 81, 0.5, 1.2, 0.14); }
        break;
    }
  }

  // What the picture does, made heard (times from video/timeline.mjs).
  const t = id => scene(id).start;
  const f2s = f => f / FPS;
  riser(t('problem') - BAR * 0.8, t('problem'), 0.22);
  impact(cueAt('problem'), 0.75, 0.6); // the crash on the card
  riser(t('paste') - BAR, t('paste'), 0.3);
  tick(t('paste') + f2s(MOMENTS.pasteFocus), 0.22, -0.1);
  tick(t('paste') + f2s(MOMENTS.pastePaste), 0.3, 0.1); tick(t('paste') + f2s(MOMENTS.pastePaste) + 0.05, 0.24, 0.15);
  blip(t('paste') + f2s(MOMENTS.pasteClick), 700, 1400, 0.09, 0.07);
  riser(t('verdict') - BAR, t('verdict'), 0.5);
  impact(t('verdict'), 0.85);
  blip(t('seal') + f2s(MOMENTS.sealClick), 700, 1400, 0.09, 0.07);
  impact(cueAt('seal'), 0.35, 0.3); // the Verify result
  impact(cueAt('chart'), 1.15, 1.25); // the dump
  impact(t('plato'), 0.4, 0.3);
  riser(t('agent') - BAR, t('agent'), 0.35);
  riser(t('outro') - BAR, t('outro'), 0.55);
  impact(t('outro'), 1);
  kick(t('outro'), 0.9);

  // The mix

  const quiet = new Set(['title', 'plato', 'twin']);
  const padCut = s => {
    const b = Math.min(BARS - 1, Math.floor(s / BAR));
    const p = partOf[b];
    if (p === 'title') return 700 + (s / t('problem')) * 900;
    if (p === 'plato' || p === 'twin') return 1000;
    if (p === 'chart' && barIn[b] === 3) return 1100;
    if (p === 'outro' && barIn[b] >= 2) return 3200 * Math.pow(0.3, Math.max(0, s - (DURATION - 4)) / 4);
    return quiet.has(p) ? 1200 : p === 'problem' || p === 'findings' || p === 'memo' ? 2000 : 3400;
  };
  const padGain = s => { const p = partOf[Math.min(BARS - 1, Math.floor(s / BAR))]; return p === 'title' || p === 'plato' || p === 'twin' ? 1.5 : p === 'problem' ? 1.25 : 1.0; };
  {
    const fl = new Filter(), fr = new Filter(), thinL = new Filter(170, 0.7), thinR = new Filter(170, 0.7);
    for (let i = 0; i < len; i++) {
      if ((i & 31) === 0) { const fc = padCut(i / SR); fl.set(fc, 0.9); fr.set(fc, 0.9); }
      const g = padGain(i / SR);
      thinL.run(fl.run(padL[i])); thinR.run(fr.run(padR[i]));
      padL[i] = thinL.hp * g; padR[i] = thinR.hp * g;
      revIn[i] += (padL[i] + padR[i]) * 0.1;
    }
  }
  {
    const D = at(STEP * 3), bl = new Float32Array(D), br = new Float32Array(D);
    let lpL = 0, lpR = 0;
    for (let i = 0; i < len; i++) {
      const k = i % D, dl = bl[k], dr = br[k];
      lpL += 0.45 * (dl - lpL); lpR += 0.45 * (dr - lpR);
      const inL = arpL[i], inR = arpR[i];
      bl[k] = (inL + inR) * 0.5 + lpR * 0.42; br[k] = lpL * 0.42;
      arpL[i] = inL + dl * 0.4; arpR[i] = inR + dr * 0.4;
      revIn[i] += (inL + inR) * 0.12 + (dl + dr) * 0.06;
    }
  }
  const wetL = buf(), wetR = buf();
  {
    const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], PASSES = [556, 441, 341, 225];
    const lowCut = new Filter(260, 0.7);
    for (const [wet, spread] of [[wetL, 0], [wetR, 23]]) {
      const combs = COMBS.map(n => ({ b: new Float32Array(n + spread), i: 0, s: 0 }));
      const passes = PASSES.map(n => ({ b: new Float32Array(n + spread), i: 0 }));
      if (spread) lowCut.a = lowCut.b = 0;
      for (let i = 0; i < len; i++) {
        lowCut.run(revIn[i]);
        const x = lowCut.hp * 0.03;
        let y = 0;
        for (const c of combs) { const o = c.b[c.i]; c.s = o * 0.65 + c.s * 0.35; c.b[c.i] = x + c.s * 0.86; if (++c.i === c.b.length) c.i = 0; y += o; }
        for (const a of passes) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; if (++a.i === a.b.length) a.i = 0; y = o - y; }
        wet[i] = y;
      }
    }
  }

  const outL = new Float32Array(N), outR = new Float32Array(N);
  let dry = 0, wet = 0;
  for (let i = 0; i < N; i++) {
    const d = duck[i], half = 1 - 0.5 * (1 - d);
    outL[i] = drumL[i] + fxL[i] + (bass[i] + padL[i]) * d + arpL[i] * half * 0.9;
    outR[i] = drumR[i] + fxR[i] + (bass[i] + padR[i]) * d + arpR[i] * half * 0.9;
    dry += outL[i] * outL[i] + outR[i] * outR[i];
    wet += wetL[i] * wetL[i] + wetR[i] * wetR[i];
  }
  const room = 0.28 * Math.sqrt(dry / Math.max(wet, 1e-12));
  const lowL = new Filter(28, 0.7), lowR = new Filter(28, 0.7);
  let top = 0;
  for (let i = 0; i < N; i++) {
    lowL.run(outL[i] + wetL[i] * room); lowR.run(outR[i] + wetR[i] * room);
    outL[i] = lowL.hp; outR[i] = lowR.hp;
    top = Math.max(top, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  const drive = 1.5 / top;
  let peak = 0;
  for (let i = 0; i < N; i++) {
    const s = i / SR;
    const fade = Math.min(1, s / 0.03) * (s > DURATION - 1.6 ? 0.5 + 0.5 * Math.cos((Math.PI * (s - (DURATION - 1.6))) / 1.6) : 1);
    outL[i] = Math.tanh(outL[i] * drive) * fade; outR[i] = Math.tanh(outR[i] * drive) * fade;
    peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  const gain = 0.89 / peak;
  const wav = Buffer.alloc(44 + N * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 4, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(SR, 24);
  wav.writeUInt32LE(SR * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(N * 4, 40);
  for (let i = 0; i < N; i++) {
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, outL[i] * gain)) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, outR[i] * gain)) * 32767), 46 + i * 4);
  }
  return wav;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'video', 'music.wav');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const t0 = Date.now();
  fs.writeFileSync(out, renderMusic());
  console.log(`wrote ${out} (${DURATION.toFixed(1)} s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
