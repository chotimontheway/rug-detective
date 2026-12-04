// Probe: CoinGecko completeness (anomalous trades) and RPC batch support / speed.
import fs from 'fs';
const CG = 'https://pro-api.coingecko.com/api/v3', H = { 'x-cg-pro-api-key': process.env.CG };
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const tok = data.tok, curve = '6jHejXneh8ND5qbfJUQZXypMdVosKmoF2VsVgk1CQ15c';
const ts = d => Math.floor(Date.parse(d) / 1000);

// 1) anomalous trades on the launch window
for (const anom of [false, true]) {
  const r = await (await fetch(`${CG}/onchain/networks/solana/tokens/${tok}/trades/range?from=${ts('2026-12-02T16:59:00Z')}&to=${ts('2026-12-02T17:02:30Z')}&per_page=300&include_anomalous=${anom}`, { headers: H })).json();
  let n = r.data.length, c = r.meta?.next_cursor, pages = 1;
  while (c && pages < 10) { const x = await (await fetch(`${CG}/onchain/networks/solana/tokens/${tok}/trades/range?from=${ts('2026-12-02T16:59:00Z')}&to=${ts('2026-12-02T17:02:30Z')}&per_page=300&include_anomalous=${anom}&cursor=${encodeURIComponent(c)}`, { headers: H })).json(); n += x.data.length; c = x.meta?.next_cursor; pages++; }
  console.log('CG launch window trades, include_anomalous=' + anom + ':', n);
}
console.log('CG trades on curve pool in stored data:', data.trades.filter(t => t.pool_address === curve).length);

// 2) RPC: count all successful signatures on the curve pool
for (const RPC of ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com']) {
  const call = async body => { const t = Date.now(); const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const txt = await r.text(); return { s: r.status, ms: Date.now() - t, txt }; };
  let sigs = [], before, err = '';
  for (let p = 0; p < 5; p++) {
    const r = await call({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params: [curve, { limit: 1000, before }] });
    if (r.s !== 200) { err = r.s + ' ' + r.txt.slice(0, 120); break; }
    const j = JSON.parse(r.txt); if (j.error) { err = JSON.stringify(j.error).slice(0, 150); break; }
    sigs.push(...j.result); if (j.result.length < 1000) break; before = j.result.at(-1).signature;
  }
  const ok = sigs.filter(s => !s.err);
  console.log(RPC, 'curve sigs', sigs.length, 'successful', ok.length, 'failed', sigs.length - ok.length, err);
  // batch of 20 getTransaction
  const batch = ok.slice(0, 20).map((s, i) => ({ jsonrpc: '2.0', id: i, method: 'getTransaction', params: [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }] }));
  const r = await call(batch);
  let parsed = 0; try { const j = JSON.parse(r.txt); parsed = Array.isArray(j) ? j.filter(x => x.result).length : ('single ' + JSON.stringify(j).slice(0, 150)); } catch { parsed = r.txt.slice(0, 150); }
  console.log('  batch 20 getTransaction:', r.s, r.ms + 'ms', 'results', parsed);
  if (RPC.includes('mainnet')) fs.writeFileSync(process.argv[3], JSON.stringify(sigs));
}
