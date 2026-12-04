const B='https://pro-api.coingecko.com/api/v3',H={'x-cg-pro-api-key':process.env.CG};
const tok='FyGDTJSS1U6F3kgiAxZZAppF1XyzoByg4gTPMcADpump', pool='44KhGibwvGSpihoE843PLcLzB6sxCs48pZqb5wXpH1fW';
const f=Math.floor(Date.parse('2026-12-02T17:50:08Z')/1000), t=Math.floor(Date.parse('2026-12-02T17:50:11Z')/1000);
for (const [kind,base] of [['token',`/onchain/networks/solana/tokens/${tok}/trades/range`],['pool',`/onchain/networks/solana/pools/${pool}/trades/range`]]) {
  for (const a of [false,true]) {
    let n=0,anom=0,sol=0,c=null,p=0;
    do { const r=await (await fetch(`${B}${base}?from=${f}&to=${t}&per_page=300&include_anomalous=${a}${c?'&cursor='+encodeURIComponent(c):''}`,{headers:H})).json();
      if(!r.data){console.log(kind,a,JSON.stringify(r).slice(0,200));break}
      for(const d of r.data){n++; if(d.attributes.is_anomalous) anom++; if(d.attributes.from_token_address===tok) sol+= +d.attributes.to_token_amount;}
      c=r.meta?.next_cursor; p++; } while(c&&p<10);
    console.log(kind,'include_anomalous='+a,'trades',n,'flagged anomalous',anom,'SOL received by sellers',sol.toFixed(1));
  }
}
