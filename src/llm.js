import Anthropic from '@anthropic-ai/sdk';

const PROVIDER = () => (process.env.AI_PROVIDER || 'ollama').toLowerCase();
const OLLAMA_URL = () => (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
const OLLAMA_MODEL = () => process.env.OLLAMA_MODEL || 'qwen3.5:9b';
const CLAUDE_MODEL = 'claude-opus-5-5';

export const providerLabel = () => PROVIDER() === 'claude' ? `Claude (${CLAUDE_MODEL})` : `Ollama (${OLLAMA_MODEL()})`;

let ollamaOk = false;
async function pingOllama() {
  try {
    const r = await fetch(`${OLLAMA_URL()}/api/tags`, { signal: AbortSignal.timeout(3000) });
    const d = await r.json();
    ollamaOk = (d.models || []).some(m => m.name === OLLAMA_MODEL() || m.model === OLLAMA_MODEL());
  } catch { ollamaOk = false; }
}
pingOllama(); setInterval(pingOllama, 15000);

export const llmReady = () => PROVIDER() === 'claude' ? !!process.env.ANTHROPIC_API_KEY : ollamaOk;
export const llmProblem = () => PROVIDER() === 'claude'
  ? 'Claude API anahtarı yok'
  : `Ollama çalışmıyor ya da ${OLLAMA_MODEL()} modeli yüklü değil`;
export const webSearchReady = () => !!process.env.ANTHROPIC_API_KEY && (process.env.WEB_CHECK || 'yerel') === 'claude';

async function ollamaJSON({ system, prompt, schema }) {
  const body = {
    model: OLLAMA_MODEL(), stream: false, format: schema, think: false, keep_alive: '30m',
    options: { temperature: 0.3, num_ctx: 8192 },
    messages: [
      { role: 'system', content: system + '\nYanıtın yalnızca verilen şemaya uyan geçerli bir JSON nesnesi olsun. Metinler Türkçe olsun.' },
      { role: 'user', content: prompt },
    ],
  };
  let res = await fetch(`${OLLAMA_URL()}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(300000) });
  if (res.status === 400 && /think/i.test(await res.clone().text())) {
    delete body.think;
    res = await fetch(`${OLLAMA_URL()}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(300000) });
  }
  if (!res.ok) throw new Error(`Ollama hatası ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const d = await res.json();
  const text = (d.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(json);
}

let client = null;
const claude = () => client ??= new Anthropic();
const base = { model: CLAUDE_MODEL, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' };
const textOf = msg => msg.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
function check(msg) {
  if (msg.stop_reason === 'refusal') throw new Error('Model isteği reddetti');
  if (msg.stop_reason === 'max_tokens') throw new Error('Yanıt yarıda kesildi (max_tokens)');
}
async function claudeJSON({ system, prompt, schema, effort, maxTokens }) {
  const msg = await claude().beta.messages.create({
    ...base, max_tokens: maxTokens, system,
    output_config: { effort, format: { type: 'json_schema', schema } },
    messages: [{ role: 'user', content: prompt }],
  });
  check(msg);
  return JSON.parse(textOf(msg));
}

export async function askJSON({ system, prompt, schema, effort = 'low', maxTokens = 4000 }) {
  return PROVIDER() === 'claude' ? claudeJSON({ system, prompt, schema, effort, maxTokens }) : ollamaJSON({ system, prompt, schema });
}

export async function askWithWebSearch({ system, prompt, maxUses = 5, effort = 'medium' }) {
  const messages = [{ role: 'user', content: prompt }];
  for (let i = 0; i < 4; i++) {
    const msg = await claude().beta.messages.create({
      ...base, max_tokens: 8000, system, output_config: { effort },
      tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: maxUses }],
      messages,
    });
    if (msg.stop_reason === 'pause_turn') { messages.push({ role: 'assistant', content: msg.content }); continue; }
    check(msg);
    return textOf(msg);
  }
  throw new Error('Web araması tamamlanamadı');
}
