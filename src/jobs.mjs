// One investigation runs at a time (keeps RPC and CoinGecko use inside their limits); the rest wait.
// The line survives a restart: waiting and running jobs are saved in data/jobs/state.json and go
// back in line when the server starts, and finished jobs stay readable for a week, so a job link
// still leads to its case after the job itself has left memory.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { config } from './config.mjs';
import { investigate } from './engine/investigate.mjs';
import { rpcMode } from './solana.mjs';
import { safeMessage } from './util.mjs';
import { sealCase } from './seal.mjs';

const stateDir = path.join(config.dataDir, 'jobs');
const stateFile = path.join(stateDir, 'state.json');
fs.mkdirSync(stateDir, { recursive: true });
const KEEP_FINISHED = 7 * 86400e3;

const jobs = new Map();
const queue = [];
let running = null;
let finished = {}; // id -> { id, mint, source, status, verdict, error, finished }
// how long recent investigations took, for the waiting estimate shown on the job page
const recent = [];
export const typicalSec = () => recent.length ? Math.round(recent.reduce((a, b) => a + b, 0) / recent.length) : (rpcMode() === 'public' ? 3600 : 180);

function save() {
  const open = [running, ...queue].filter(Boolean).map(j => ({ id: j.id, mint: j.mint, windowHours: j.windowHours, window: j.window || null, source: j.source, created: j.created }));
  const cutoff = Date.now() - KEEP_FINISHED;
  for (const [id, f] of Object.entries(finished)) if (f.finished < cutoff) delete finished[id];
  try {
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify({ open, finished, recent }));
    fs.renameSync(stateFile + '.tmp', stateFile);
  } catch (e) { console.error('could not save the job list:', e.message); }
}

// put jobs that were waiting or running before a restart back in line, under the same ids
export function restoreJobs() {
  let s;
  try { s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return 0; }
  finished = s.finished && typeof s.finished === 'object' ? s.finished : {};
  recent.push(...(Array.isArray(s.recent) ? s.recent.filter(Number.isFinite).slice(-10) : []));
  const open = Array.isArray(s.open) ? s.open : [];
  for (const o of open) enqueue(o.mint, { windowHours: o.windowHours, window: o.window || null, source: o.source, id: o.id, created: o.created });
  return open.length;
}

// a saved window as the engine takes it, or null when it is not a usable one
const savedWindow = w => w && Number.isFinite(+w.from) && Number.isFinite(+w.to) && +w.to > +w.from ? { from: +w.from, to: +w.to, hours: Number.isFinite(+w.hours) && +w.hours > 0 ? +w.hours : null } : null;

export const activeJob = mint => [...jobs.values()].find(j => j.mint === mint && (j.status === 'queued' || j.status === 'running')) || null;

// window: { from, to, hours } re-runs exactly that saved window (a refresh of a saved case); without it
// the engine picks the window from windowHours
export function enqueue(mint, { windowHours = 24, window = null, source = 'manual', id = null, created = null } = {}) {
  const existing = activeJob(mint);
  if (existing) return existing;
  const job = { id: id || crypto.randomUUID(), mint, windowHours, window: savedWindow(window), source, status: 'queued', log: [], created: created || Date.now(), ev: new EventEmitter() };
  job.ev.setMaxListeners(100);
  jobs.set(job.id, job);
  queue.push(job);
  save();
  pump();
  return job;
}

function push(job, entry) {
  job.log.push(entry);
  if (job.log.length > 500) job.log.shift();
  job.ev.emit('event', entry);
}

async function pump() {
  if (running || !queue.length) return;
  const job = running = queue.shift();
  job.status = 'running'; job.started = Date.now();
  save();
  push(job, { stage: 'start', message: 'Investigation started', t: Date.now() });
  try {
    const c = await investigate(job.mint, {
      windowHours: job.windowHours, window: job.window, source: job.source,
      progress: (stage, message, extra) => push(job, { stage, message, ...extra, t: Date.now() }),
    });
    job.status = 'done'; job.verdict = c.verdict;
    recent.push(Math.round((Date.now() - job.started) / 1000)); if (recent.length > 10) recent.shift();
    push(job, { stage: 'complete', message: c.verdict.label, t: Date.now() });
    // the seal goes on chain in the background; a failure is retried later and never fails the job
    sealCase(c).then(r => { if (r && (r.status === 'failed' || r.status === 'error')) console.error(`[seal] ${job.mint}: ${r.error}`); }).catch(e => console.error(`[seal] ${job.mint}:`, e.message));
  } catch (e) {
    console.error(`[job ${job.id}] ${job.mint} failed:`, e && e.stack || e);
    job.status = 'error'; job.error = safeMessage(e);
    push(job, { stage: 'error', message: job.error, t: Date.now() });
  } finally {
    job.finished = Date.now();
    running = null;
    finished[job.id] = { id: job.id, mint: job.mint, source: job.source, status: job.status, verdict: job.verdict || null, error: job.error || null, finished: job.finished };
    // finished jobs leave memory after an hour; their summary stays in the saved list
    for (const [id, j] of jobs) if (j.finished && Date.now() - j.finished > 3600e3) jobs.delete(id);
    save();
    pump();
  }
}

export const getJob = id => jobs.get(id) || (finished[id] ? { ...finished[id], log: [], gone: true } : null);
export const queueState = () => ({ running: running ? { id: running.id, mint: running.mint, source: running.source } : null, waiting: queue.map(j => ({ id: j.id, mint: j.mint, source: j.source })) });
// seconds until this job should be finished: what is left of the running job plus every job ahead
export function etaSec(j) {
  const typ = typicalSec();
  const left = r => Math.max(30, typ - Math.round((Date.now() - r.started) / 1000));
  if (j.status === 'running') return left(j);
  if (j.status !== 'queued') return 0;
  return (running ? left(running) : 0) + queue.indexOf(j) * typ + typ;
}
export const publicJob = j => j && ({ id: j.id, mint: j.mint, status: j.status, source: j.source, error: j.error || null, verdict: j.verdict || null, log: j.log, position: queue.indexOf(j) + 1 || 0, etaSec: etaSec(j), typicalSec: typicalSec(), started: j.started || null, finished: j.finished || null });
