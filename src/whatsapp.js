import { createHmac, timingSafeEqual } from 'node:crypto';
import { normPhone } from './db.js';

const API = `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v27.0'}`;
export const waReady = () => !!(process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);

async function post(body) {
  const res = await fetch(`${API}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`WhatsApp API hatası ${res.status}: ${JSON.stringify(data.error || data).slice(0, 300)}`);
  return data.messages?.[0]?.id || null;
}

export function within24h(lastInboundAt) {
  return !!lastInboundAt && Date.now() - new Date(lastInboundAt).getTime() < 24 * 3600e3;
}

export const sendText = (to, text) => post({ to: normPhone(to), type: 'text', text: { body: text, preview_url: false } });

export const sendTemplate = (to, name, lang, params = []) => post({
  to: normPhone(to), type: 'template',
  template: { name, language: { code: lang }, components: params.length ? [{ type: 'body', parameters: params.map(t => ({ type: 'text', text: t })) }] : [] },
});

export function verifySignature(rawBody, header) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return true;
  if (!header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(header.slice(7)), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseInbound(body) {
  const out = [];
  for (const e of body?.entry || []) for (const ch of e.changes || []) {
    for (const m of ch.value?.messages || []) {
      out.push({ from: m.from, waId: m.id, text: m.type === 'text' ? m.text?.body : `[${m.type} mesajı]`, at: new Date(Number(m.timestamp) * 1000).toISOString() });
    }
  }
  return out;
}

export const waLink = (phone, text) => `https://wa.me/${normPhone(phone)}?text=${encodeURIComponent(text)}`;
