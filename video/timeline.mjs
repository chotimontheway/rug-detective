// The demo film's clock, shared by the picture (video/render.mjs) and the music (video/music.mjs).
// 90 beats a minute, so a bar is 2.667 s and exactly 80 frames at 30 frames a second.
export const FPS = 30;
export const BPM = 90;
export const BEAT = 60 / BPM;
export const BAR = 4 * BEAT;
export const FRAMES_PER_BAR = Math.round(BAR * FPS); // 80

// Each scene and its length in bars. `cue` marks a moment inside a scene, in bars from its start,
// that the music hits too.
export const SCENES = [
  { id: 'title', bars: 4 },
  { id: 'problem', bars: 4, cue: 2 },  // the second line: the crash
  { id: 'paste', bars: 3 },
  { id: 'progress', bars: 4 },
  { id: 'verdict', bars: 4 },
  { id: 'chart', bars: 5, cue: 3 },    // the cursor reaches the dump
  { id: 'findings', bars: 8 },
  { id: 'flow', bars: 4 },
  { id: 'wallets', bars: 3 },
  { id: 'plato', bars: 4 },
  { id: 'agent', bars: 6 },
  { id: 'outro', bars: 5 },
];

// moments inside scenes, in frames from the scene's start, that the picture and the sound share
export const MOMENTS = {
  pasteTyping: [50, 170],  // the address is typed
  pasteClick: 214,         // Investigate is clicked
  walletsClick: 64,        // the "dump seller" filter is clicked
};

let bar = 0;
for (const s of SCENES) { s.startBar = bar; s.start = bar * BAR; s.frames = s.bars * FRAMES_PER_BAR; s.firstFrame = bar * FRAMES_PER_BAR; bar += s.bars; }
export const BARS = bar;
export const DURATION = BARS * BAR;
export const FRAMES = BARS * FRAMES_PER_BAR;
export const scene = id => SCENES.find(s => s.id === id);
// seconds of a scene's cue
export const cueAt = id => { const s = scene(id); return s.start + (s.cue ?? 0) * BAR; };
