import fs from 'fs';
const {tok,inf,trades}=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
console.log('keys',Object.keys(trades[0]).join(','));
const T=trades.map(t=>{const buy=t.kind==='buy';return {slot:t.block_number,ts:t.block_timestamp,w:t.tx_from_address,buy,tok:+(buy?t.to_token_amount:t.from_token_amount),usd:+t.volume_in_usd,px:+(buy?t.price_to_in_usd:t.price_from_in_usd),pool:t.pool_address,anom:t.is_anomalous,tx:t.tx_hash}}).sort((a,b)=>a.slot-b.slot);
const s0=T[0].slot; console.log('first trade',T[0].ts,'slot',s0,'total',T.length,'anomalous',T.filter(t=>t.anom).length);
const SUP=1e9;
// per wallet
const W=new Map();
for(const t of T){let w=W.get(t.w);if(!w)W.set(t.w,w={w:t.w,first:t.slot,firstTs:t.ts,bTok:0,sTok:0,bUsd:0,sUsd:0,nb:0,ns:0,sellSlots:[]});
 if(t.buy){w.bTok+=t.tok;w.bUsd+=t.usd;w.nb++}else{w.sTok+=t.tok;w.sUsd+=t.usd;w.ns++;w.sellSlots.push(t.slot)}}
const ws=[...W.values()];
console.log('wallets',ws.length);
// slot 0..k buyers
for(const k of [0,1,3,10]){const e=ws.filter(w=>w.first<=s0+k&&w.bTok>0);console.log(`buyers within ${k} slots:`,e.length,'supply%',(e.reduce((a,w)=>a+w.bTok,0)/SUP*100).toFixed(1))}
const dev=W.get(inf.developer_address); console.log('dev in trades?',!!dev, dev&&JSON.stringify({first:dev.first-s0,bTok:dev.bTok,sTok:dev.sTok,bUsd:dev.bUsd.toFixed(0),sUsd:dev.sUsd.toFixed(0)}));
console.log('slot0 trades:',T.filter(t=>t.slot===s0).map(t=>`${t.w.slice(0,6)} ${t.buy?'B':'S'} ${(t.tok/SUP*100).toFixed(2)}%`).join(' | '));
// price path: per minute close
const min=new Map();for(const t of T){const m=t.ts.slice(0,16);min.set(m,t.px)}
const mins=[...min.entries()];let peak=mins.reduce((a,b)=>b[1]>a[1]?b:a);console.log('peak',peak[0],peak[1]);
let worst=null;for(let i=1;i<mins.length;i++){const d=mins[i][1]/mins[i-1][1]-1;if(!worst||d<worst.d)worst={m:mins[i][0],d}}
console.log('worst minute',worst.m,(worst.d*100).toFixed(1)+'%');
// top net sellers (profit)
const prof=ws.map(w=>({...w,net:w.sUsd-w.bUsd})).sort((a,b)=>b.net-a.net);
console.log('top 15 profit wallets: w | first slot offset | buy% | sell% | net$ | first sell time');
for(const w of prof.slice(0,15))console.log(w.w,'|',w.first-s0,'|',(w.bTok/SUP*100).toFixed(2),'|',(w.sTok/SUP*100).toFixed(2),'|',Math.round(w.net),'|',w.sellSlots.length?T.find(t=>t.slot===w.sellSlots[0]&&t.w===w.w).ts:'');
const totalProfit=prof.filter(w=>w.net>0).reduce((a,w)=>a+w.net,0);
const early=prof.filter(w=>w.first<=s0+3);
console.log('profit share of wallets that bought in first 3 slots:',(early.filter(w=>w.net>0).reduce((a,w)=>a+w.net,0)/totalProfit*100).toFixed(1)+'%','of total positive profit',Math.round(totalProfit));
// same-slot sell coordination among early wallets
const sellBySlot=new Map();for(const w of early)for(const s of new Set(w.sellSlots)){sellBySlot.set(s,(sellBySlot.get(s)||0)+1)}
console.log('slots where >=3 early wallets sold together:',[...sellBySlot.entries()].filter(([s,n])=>n>=3).map(([s,n])=>`${s-s0}:${n}`).join(' '));
fs.writeFileSync(process.argv[3],JSON.stringify({s0,early:early.map(w=>w.w),top:prof.slice(0,30).map(w=>({w:w.w,first:w.first-s0,net:Math.round(w.net),b:w.bTok,s:w.sTok}))}));
