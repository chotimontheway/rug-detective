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
  watch: env.WATCH === '1',
  watchIntervalMin: num(env.WATCH_INTERVAL_MIN, 30),
  watchMaxPerRun: num(env.WATCH_MAX_PER_RUN, 2),
  // watch mode pauses once this many Helius credits are used in a month, leaving the rest for requests
  watchCreditCap: num(env.WATCH_CREDIT_CAP, 600000),
  dataDir: path.join(ROOT, 'data'),
};

export const dirs = {
  cases: path.join(config.dataDir, 'cases'),
  cache: path.join(config.dataDir, 'cache'),
  tx: path.join(config.dataDir, 'cache', 'tx'),
  cg: path.join(config.dataDir, 'cache', 'cg'),
  hist: path.join(config.dataDir, 'cache', 'hist'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });

export const WSOL = 'So11111111111111111111111111111111111111112';
