import fs from 'fs';
const B='https://pro-api.coingecko.com/api/v3',H={'x-cg-pro-api-key':process.env.CG};
const g=async p=>{const r=await fetch(B+p,{headers:H});return {s:r.status,j:await r.json()}};
const out=process.argv[2], swapPool=process.argv[3];
let r=await g(`/onchain/networks/solana/pools/${swapPool}?include=base_token`);
const tok=r.j.data.relationships.base_token.data.id.replace('solana_','');
console.log('token',tok);
r=await g(`/onchain/networks/solana/tokens/${tok}/info`);
const inf=r.j.data.attributes;
console.log('dev',inf.developer_address,'devHold%',inf.developer_holding_percentage,'mint',inf.mint_authority,'freeze',inf.freeze_authority,'holders',JSON.stringify(inf.holders));
r=await g(`/onchain/networks/solana/tokens/${tok}/pools?page=1`);
const pools=r.j.data.map(p=>({addr:p.attributes.address,dex:p.relationships.dex.data.id,created:p.attributes.pool_created_at,liq:p.attributes.reserve_in_usd}));
console.log('pools',JSON.stringify(pools));
const curve=pools.filter(p=>p.dex==='pump-fun').sort((a,b)=>a.created<b.created?-1:1)[0];console.log('curve',curve.addr,curve.created);
const t0=Math.floor(Date.parse(curve.created)/1000);
// all trades from launch to +36h via token trades/range with cursor
let trades=[],cursor=null,calls=0;const T1=Math.min(t0+36*3600,Math.floor(Date.now()/1000)-30);
do{ const q=`/onchain/networks/solana/tokens/${tok}/trades/range?from=${t0-60}&to=${T1}&per_page=300&include_anomalous=true${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`;
  r=await g(q); calls++; if(r.s!==200){console.log('err',r.s,JSON.stringify(r.j).slice(0,200));break}
  trades.push(...r.j.data.map(d=>d.attributes)); cursor=r.j.meta?.next_cursor;
}while(cursor && calls<400);
console.log('trades',trades.length,'calls',calls);
fs.writeFileSync(out,JSON.stringify({tok,inf,pools,trades}));
