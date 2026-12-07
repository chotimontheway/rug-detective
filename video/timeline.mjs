// The demo film's clock, shared by the picture (video/render.mjs) and the music (video/music.mjs).
// 90 beats a minute, so a bar is 2.667 s and exactly 80 frames at 30 frames a second (a beat is 20).
export const FPS = 30;
export const BPM = 90;
export const BEAT = 60 / BPM;
export const BAR = 4 * BEAT;
export const FRAMES_PER_BAR = Math.round(BAR * FPS); // 80

// Each scene and its length in bars. `cue` marks a moment inside a scene, in bars from its start,
// that the music hits too.
export const SCENES = [
  { id: 'title', bars: 1 },
  { id: 'problem', bars: 3, cue: 1 },  // the second line: the dump
  { id: 'paste', bars: 4 },            // the agent at work on the home page, then an address is pasted
  { id: 'progress', bars: 2 },         // a saved run log, replayed fast
  { id: 'verdict', bars: 4 },
  { id: 'chart', bars: 5, cue: 3 },    // the cursor reaches the dump minute
  { id: 'findings', bars: 7 },
  { id: 'flow', bars: 3 },
  { id: 'memo', bars: 4 },
  { id: 'seal', bars: 6, cue: 2 },     // the Verify result shows up
  { id: 'plato', bars: 4 },
  { id: 'twin', bars: 3 },
  { id: 'agent', bars: 9 },
  { id: 'mcp', bars: 4 },
  { id: 'outro', bars: 4 },
];

// moments inside scenes, in frames from the scene's start, that the picture and the sound share
export const MOMENTS = {
  pasteFocus: 206,         // the cursor clicks into the address box
  pastePaste: 214,         // the address is pasted
  pasteClick: 268,         // Investigate is clicked
  sealClick: 152,          // Verify this page is clicked
  sealResult: 160,         // its result is on screen, at the cue
};

let bar = 0;
for (const s of SCENES) { s.startBar = bar; s.start = bar * BAR; s.frames = s.bars * FRAMES_PER_BAR; s.firstFrame = bar * FRAMES_PER_BAR; bar += s.bars; }
export const BARS = bar;
export const DURATION = BARS * BAR;
export const FRAMES = BARS * FRAMES_PER_BAR;
export const scene = id => SCENES.find(s => s.id === id);
// seconds of a scene's cue
export const cueAt = id => { const s = scene(id); return s.start + (s.cue ?? 0) * BAR; };
// the cue in frames from the scene's start
export const cueFrame = id => (scene(id).cue ?? 0) * FRAMES_PER_BAR;
