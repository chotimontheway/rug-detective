// Loads .env (if present) and exposes typed settings. Keys stay on the server side only.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const num = (v, d) => (v === undefined || v === '' || isNaN(+v) ? d : +v);
const env = process.env;

export const config = {
  cgKey: env.COINGECKO_API_KEY || '',
  cgRpm: num(env.CG_RPM, 400),
  cgMonthlyCap: num(env.CG_MONTHLY_CAP, 450000),
  heliusKey: env.HELIUS_API_KEY || '',
  rpcUrl: env.SOLANA_RPC_URL || '',
  rpcRps: num(env.SOLANA_RPC_RPS, 8),
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-5',
  port: num(env.PORT, 8810),
  perIpPerHour: num(env.INVESTIGATIONS_PER_IP_PER_HOUR, 4),
  // new investigations for the whole server per hour, and how many may wait in line
  perHour: num(env.INVESTIGATIONS_PER_HOUR, 20),
  queueMax: num(env.QUEUE_MAX, 10),
  // requested investigations stop once this many Helius credits are used in a month
  manualCreditCap: num(env.MANUAL_CREDIT_CAP, 900000),
  // re-running a saved case needs this token in the x-admin-token header
  adminToken: env.ADMIN_TOKEN || '',
  // requests through the Vercel rewrite arrive under /via/<PROXY_SECRET>; only they may name the visitor's IP
  proxySecret: env.PROXY_SECRET || '',
  // browser origins allowed to start investigations besides the server's own host
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  watch: env.WATCH === '1',
  watchIntervalMin: num(env.WATCH_INTERVAL_MIN, 30),
  watchMaxPerRun: num(env.WATCH_MAX_PER_RUN, 2),
  // watch mode pauses once this many Helius credits are used in a month, leaving the rest for requests
  watchCreditCap: num(env.WATCH_CREDIT_CAP, 600000),
  // the agent's own wallet, used only to write case seals (SPL Memo); generated on the server with
  // `npm run seal-keygen` and never copied anywhere else. Empty means cases are not sealed.
  sealSecret: env.SEAL_SECRET || '',
  // where seals are sent and read; defaults to the main RPC (Helius or public mainnet)
  sealRpcUrl: env.SEAL_RPC_URL || '',
  sealCluster: env.SEAL_CLUSTER || 'mainnet-beta',
  dataDir: path.join(ROOT, 'data'),
};

export const dirs = {
  // CASES_DIR lets a test run write its cases somewhere else while still using the shared cache
  cases: env.CASES_DIR ? path.resolve(env.CASES_DIR) : path.join(config.dataDir, 'cases'),
  // SEALS_DIR keeps test seals out of data/seals
  seals: env.SEALS_DIR ? path.resolve(env.SEALS_DIR) : path.join(config.dataDir, 'seals'),
  cache: path.join(config.dataDir, 'cache'),
  tx: path.join(config.dataDir, 'cache', 'tx'),
  cg: path.join(config.dataDir, 'cache', 'cg'),
  hist: path.join(config.dataDir, 'cache', 'hist'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

export const WSOL = 'So11111111111111111111111111111111111111112';
