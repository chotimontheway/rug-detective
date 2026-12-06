// Makes the agent's seal wallet. Run it ON THE SERVER, never on a desktop:
//   node scripts/seal-keygen.mjs [--env <path to .env>]
// Refuses when SEAL_SECRET is already set in that file or in the environment. Generates an ed25519
// keypair with node:crypto, writes SEAL_SECRET=<base58 of the 64 byte secret key> into the env file
// (created with mode 600 when missing) and prints only the public address. The secret is never printed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = 0n;
  for (const x of bytes) n = (n << 8n) | BigInt(x);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) s = '1' + s;
  return s;
}
const fail = msg => { console.error(msg); process.exit(1); };

const args = process.argv.slice(2);
let envFile = path.join(ROOT, '.env');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--env' && args[i + 1]) envFile = path.resolve(args[++i]);
  else if (args[i] === '--help' || args[i] === '-h') { console.log('Usage: node scripts/seal-keygen.mjs [--env <path to .env>]'); process.exit(0); }
  else fail(`Unknown argument: ${args[i]}\nUsage: node scripts/seal-keygen.mjs [--env <path to .env>]`);
}

if (process.env.SEAL_SECRET) fail('SEAL_SECRET is already set in the environment. Refusing to make a second wallet.');
const existing = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : null;
const line = /^[ \t]*(?:export[ \t]+)?SEAL_SECRET[ \t]*=(.*)$/m;
const found = existing != null ? line.exec(existing) : null;
if (found && found[1].replace(/#.*$/, '').trim().replace(/^["']|["']$/g, '')) fail(`SEAL_SECRET is already set in ${envFile}. Refusing to make a second wallet.`);

// ed25519 keypair; the Solana secret key is the 32 byte seed followed by the 32 byte public key
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
if (seed.length !== 32 || pub.length !== 32) fail('Key generation failed.');
const secretBytes = Buffer.concat([seed, pub]);
const entry = `SEAL_SECRET=${base58(secretBytes)}`;
secretBytes.fill(0); seed.fill(0);

if (existing == null) {
  try {
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, entry + '\n', { mode: 0o600, flag: 'wx' });
  } catch (e) { fail(`Could not write ${envFile} (${e.code || 'error'}). No wallet was made.`); }
} else {
  // an empty SEAL_SECRET= line (from .env.example) is filled in place; otherwise the line is appended.
  // The new file is written next to the old one (owner only), then renamed over it; on any error the
  // tmp file, which holds the new key, is removed before exiting.
  const next = found ? existing.replace(line, entry) : existing + (existing === '' || existing.endsWith('\n') ? '' : '\n') + entry + '\n';
  const tmp = `${envFile}.${process.pid}.tmp`;
  const mode = fs.statSync(envFile).mode & 0o777;
  try {
    fs.writeFileSync(tmp, next, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, envFile);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* never written */ }
    fail(`Could not write ${envFile} (${e.code || 'error'}). It was left as it was, and no wallet was made.`);
  }
  // the file now holds the wallet key: owner read and write only
  if (process.platform !== 'win32') {
    try { fs.chmodSync(envFile, 0o600); } catch { /* reported below */ }
    if (mode & 0o077) console.log(`Note: ${envFile} could be read by other users; it is now mode 600 (owner only) because it holds the wallet key.`);
  }
}

console.log(`Agent seal wallet: ${base58(pub)}`);
console.log('Fund it with about 0.02 SOL, then restart the server.');
