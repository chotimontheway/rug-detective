import fs from 'fs';
import path from 'path';
const DEV = 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N', TOK = 'FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump';
import { rpc } from './lib.mjs';
const sigs = (await rpc('getSignaturesForAddress', [DEV, { limit: 60 }])).filter(s => s.blockTime >= Date.parse('2026-11-29T00:00:00Z') / 1000);
for (const s of [...sigs].reverse()) {
  const p = path.join('cache/tx', s.signature + '.json'); if (!fs.existsSync(p)) continue;
  const t = JSON.parse(fs.readFileSync(p, 'utf8'));
  const keys = t.transaction.message.accountKeys.map(k => k.pubkey); const i = keys.indexOf(DEV);
  const sol = i >= 0 ? (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9 : 0;
  const tk = {}; for (const [arr, sg] of [[t.meta.postTokenBalances, 1], [t.meta.preTokenBalances, -1]]) for (const b of arr || []) if (b.owner === DEV) tk[b.mint] = (tk[b.mint] || 0) + sg * (+b.uiTokenAmount.uiAmount || 0);
  const tks = Object.entries(tk).filter(([, v]) => Math.abs(v) > 1e-6).map(([m, v]) => (m === TOK ? 'PUP' : m) + ' ' + (m === TOK ? (v / 1e7).toFixed(2) + '%' : v.toFixed(2)));
  const ix = (t.meta.logMessages || []).filter(l => l.includes('Instruction: ')).map(l => l.split('Instruction: ')[1]).slice(0, 4).join(',');
  console.log(new Date(t.blockTime * 1000).toISOString().slice(5, 19), 'SOL', sol.toFixed(4).padStart(10), t.meta.err ? 'FAILED' : '', tks.join(' | '), '|', ix);
}
