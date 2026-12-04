import { rpc, getTx } from './lib.mjs';
const DEV = 'Himcqf2Y1CBLbuMWRJNf9XCC2jPht1YrX9Jw5uvyXh2N';
const sigs = (await rpc('getSignaturesForAddress', [DEV, { limit: 60 }])).filter(s => s.blockTime >= Date.parse('2026-12-02T16:59:00Z') / 1000 && s.blockTime <= Date.parse('2026-12-02T18:00:00Z') / 1000);
for (const s of sigs) {
  const t = await getTx(s.signature); const keys = t.transaction.message.accountKeys.map(k => k.pubkey); const i = keys.indexOf(DEV);
  const sol = (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9;
  const ix = (t.meta.logMessages || []).filter(l => l.includes('Instruction: ')).map(l => l.split('Instruction: ')[1]);
  if (ix.some(x => /CreateV2|CollectCoinCreatorFee/.test(x)) || Math.abs(sol) > 100) console.log(new Date(s.blockTime * 1000).toISOString().slice(11, 19), sol.toFixed(4), ix.slice(0, 2).join(','), s.signature);
}
