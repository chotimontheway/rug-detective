// The case memo. Without an Anthropic key it is assembled from the findings (template mode).
// With a key, Claude writes it from the findings only, and a validator checks that every number
// in the memo appears in the facts; a memo with an ungrounded number is retried once, then
// replaced by the template.
import { config } from './config.mjs';

const ADDRESS = /[1-9A-HJ-NP-Za-km-z]{32,90}/g;

// Every number in a text, with k/M suffixes and percent signs handled; addresses and signatures removed.
export function numbersIn(text) {
  const clean = String(text).replace(ADDRESS, ' ');
  const out = [];
  for (const m of clean.matchAll(/(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*([kKmM](?![a-z]))?/g)) {
    let v = parseFloat(m[1].replace(/,/g, ''));
    if (m[2]) v *= /k/i.test(m[2]) ? 1e3 : 1e6;
    out.push({ raw: m[0].trim(), v });
  }
  return out;
}

export function factSheet(c) {
  return {
    token: { name: c.token.name, symbol: c.token.symbol, mint: c.mint },
    verdict: c.verdict,
    findings: c.findings.map(f => ({ level: f.level, title: f.title, text: f.text })),
    limits: c.limits,
  };
}

// A memo number is grounded when it matches a fact number exactly or after rounding.
export function ungroundedNumbers(memo, facts) {
  const allowed = numbersIn(JSON.stringify(facts)).map(x => x.v);
  const bad = [];
  for (const n of numbersIn(memo)) {
    if (n.v <= 3 && Number.isInteger(n.v)) continue;
    const ok = allowed.some(a => a === n.v || (a !== 0 && Math.abs(a - n.v) / Math.abs(a) <= 0.005) || Math.round(a) === n.v || Math.round(a * 10) / 10 === n.v);
    if (!ok) bad.push(n.raw);
  }
  return [...new Set(bad)];
}

// Without an Anthropic key: a short summary made of the first sentence of the key findings
// (so every number is one the findings already state), in three paragraphs.
const MEMO_PARAS = [['operator_group', 'dev_funding', 'launch_control'], ['dump_0', 'creator_fees', 'group_pnl'], ['no_group', 'fake_volume']];
const firstSentence = t => t.split(/(?<=\.)\s+(?=[A-Z0-9])/)[0];
export function templateMemo(c) {
  const byId = new Map(c.findings.map(f => [f.id, f]));
  const head = `${c.token.name} (${c.token.symbol}): ${c.verdict.label}.`;
  const paras = MEMO_PARAS.map(ids => ids.filter(id => byId.has(id)).map(id => firstSentence(byId.get(id).text)).join(' ')).filter(Boolean);
  if (paras.length) paras[0] = `${head} ${paras[0]}`; else paras.push(head);
  if (c.limits?.length) paras.push(`What this cannot show: ${c.limits[0]}`);
  return paras.join('\n\n');
}

const SYSTEM = `You write the memo of an on-chain investigation into a Solana token, for crypto traders who want to know what happened and how sure the evidence is.
Use only the facts you are given. Every number you write must appear in the facts; never compute new numbers, never estimate, never round differently than the facts do.
Keep the evidence levels: say "proven" only for findings marked proven, "likely" for likely ones, and present info findings as context.
Write 3 short paragraphs, plain English, no headings, no bullet lists, no em dashes. Write wallet addresses in full when you mention them. End with one sentence on what the evidence cannot show, taken from the limits.`;

export async function writeMemo(c) {
  const template = templateMemo(c);
  if (!config.anthropicKey) return { mode: 'template', text: template };
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: config.anthropicKey });
  const facts = factSheet(c);
  const messages = [{ role: 'user', content: `Facts (JSON):\n${JSON.stringify(facts, null, 1)}\n\nWrite the memo.` }];
  let lastBad = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await client.beta.messages.create({
        model: config.anthropicModel,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        system: SYSTEM,
        messages,
      });
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return { mode: 'template', text: template, note: 'Anthropic key rejected; template memo used' };
      if (e instanceof Anthropic.RateLimitError) return { mode: 'template', text: template, note: 'Anthropic rate limit; template memo used' };
      if (e instanceof Anthropic.APIError) return { mode: 'template', text: template, note: `Anthropic API error ${e.status}; template memo used` };
      throw e;
    }
    if (res.stop_reason === 'refusal') return { mode: 'template', text: template, note: 'model declined; template memo used' };
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
    lastBad = ungroundedNumbers(text, facts);
    if (!lastBad.length && text) return { mode: 'claude', model: res.model, text, validated: true };
    messages.push({ role: 'assistant', content: res.content }); // passed back unchanged (thinking blocks included)
    messages.push({ role: 'user', content: `These numbers are not in the facts: ${lastBad.join(', ')}. Rewrite the memo using only numbers that appear in the facts.` });
  }
  return { mode: 'template', text: template, note: `Claude memo had ungrounded numbers (${lastBad.join(', ')}); template memo used` };
}
