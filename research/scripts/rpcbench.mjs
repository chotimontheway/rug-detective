// Benchmark free Solana RPC endpoints on getTransaction (v1, jsonParsed) for yesterday's txs.
import fs from 'fs';
const sigs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).filter(s => !s.err).map(s => s.signature).slice(100, 130);
const EPS = ['https://api.mainnet-beta.solana.com', 'https://solana.drpc.org', 'https://solana-rpc.publicnode.com', 'https://solana.api.onfinality.io/public', 'https://rpc.ankr.com/solana', 'https://solana.leorpc.com/?api_key=FREE', 'https://endpoints.omniatech.io/v1/sol/mainnet/public', 'https://solana-mainnet.public.blastapi.io'];
for (const ep of EPS) {
  const t = Date.now(); let ok = 0, errs = {};
  await Promise.all(sigs.slice(0, 12).map(async s => {
    try {
      const r = await fetch(ep, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [s, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }] }), signal: AbortSignal.timeout(15000) });
      const txt = await r.text(); let j; try { j = JSON.parse(txt); } catch { errs[r.status + ' nonjson'] = (errs[r.status + ' nonjson'] || 0) + 1; return; }
      if (j.result?.meta) ok++; else { const k = r.status + ' ' + (j.error?.message || 'null').slice(0, 60); errs[k] = (errs[k] || 0) + 1; }
    } catch (e) { errs[e.name] = (errs[e.name] || 0) + 1; }
  }));
  console.log(ep, 'ok', ok, '/12 in', Date.now() - t, 'ms', JSON.stringify(errs));
}
