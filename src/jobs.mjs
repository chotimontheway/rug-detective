// One investigation runs at a time (keeps RPC and CoinGecko use inside their limits); the rest wait.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { investigate } from './engine/investigate.mjs';
import { rpcMode } from './solana.mjs';

const jobs = new Map();
const queue = [];
let running = null;
// how long recent investigations took, for the waiting estimate shown on the job page
const recent = [];
export const typicalSec = () => recent.length ? Math.round(recent.reduce((a, b) => a + b, 0) / recent.length) : (rpcMode() === 'public' ? 3600 : 180);

export function enqueue(mint, { windowHours = 24, source = 'manual' } = {}) {
  const existing = [...jobs.values()].find(j => j.mint === mint && (j.status === 'queued' || j.status === 'running'));
  if (existing) return existing;
  const job = { id: crypto.randomUUID(), mint, windowHours, source, status: 'queued', log: [], created: Date.now(), ev: new EventEmitter() };
  job.ev.setMaxListeners(100);
  jobs.set(job.id, job);
  queue.push(job);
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
  push(job, { stage: 'start', message: 'Investigation started', t: Date.now() });
  try {
    const c = await investigate(job.mint, {
      windowHours: job.windowHours, source: job.source,
      progress: (stage, message, extra) => push(job, { stage, message, ...extra, t: Date.now() }),
    });
    job.status = 'done'; job.verdict = c.verdict;
    recent.push(Math.round((Date.now() - job.started) / 1000)); if (recent.length > 10) recent.shift();
    push(job, { stage: 'complete', message: c.verdict.label, t: Date.now() });
  } catch (e) {
    job.status = 'error'; job.error = e.message;
    push(job, { stage: 'error', message: e.message, t: Date.now() });
  } finally {
    job.finished = Date.now();
    running = null;
    // forget finished jobs after an hour
    for (const [id, j] of jobs) if (j.finished && Date.now() - j.finished > 3600e3) jobs.delete(id);
    pump();
  }
}

export const getJob = id => jobs.get(id);
export const queueState = () => ({ running: running ? { id: running.id, mint: running.mint, source: running.source } : null, waiting: queue.map(j => ({ id: j.id, mint: j.mint, source: j.source })) });
// seconds until this job should be finished: what is left of the running job plus every job ahead
export function etaSec(j) {
  const typ = typicalSec();
  const left = r => Math.max(30, typ - Math.round((Date.now() - r.started) / 1000));
  if (j.status === 'running') return left(j);
  if (j.status !== 'queued') return 0;
  return (running ? left(running) : 0) + queue.indexOf(j) * typ + typ;
}
export const publicJob = j => j && ({ id: j.id, mint: j.mint, status: j.status, source: j.source, error: j.error || null, verdict: j.verdict || null, log: j.log, position: queue.indexOf(j) + 1 || 0, etaSec: etaSec(j), typicalSec: typicalSec() });
