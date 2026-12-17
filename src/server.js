import http from 'node:http';
import { readFile } from 'node:fs/promises';
try { process.loadEnvFile('.env'); } catch {  }

const {
  all, get, run, now, audit, act, touchLead, lead, bus, getSettings, saveSettings,
  isOptedOut, wipeLead, normPhone, DEFAULT_SETTINGS,
} = await import('./db.js');
const { startAgents, status, TYPE_LABEL, insertLead, nextDiscovery } = await import('./agents.js');
const { llmReady, llmProblem, providerLabel, webSearchReady } = await import('./llm.js');
const { placesReady } = await import('./places.js');
const wa = await import('./whatsapp.js');

const PORT = Number(process.env.PORT || 3000);

function applySent(q, l, how) {
  const meta = JSON.parse(q.meta || '{}');
  run('UPDATE messages SET status = ?, sent_at = ?, text = ? WHERE id = ?', how, now(), q.text, meta.msgId);
  const f = { last_contact_at: now() };
  if (q.type === 'ilk' || q.type === 'takip') Object.assign(f, { stage: 'mesaj_gonderildi', next_step: 'Yanıt bekleniyor' });
  if (q.type === 'yanit') Object.assign(f, { stage: 'gorusmede', next_step: 'Müşterinin yanıtı' });
  if (q.type === 'teklif') { run("UPDATE offers SET status = 'Gönderildi' WHERE id = ?", meta.offerId); Object.assign(f, { stage: 'teklif_gonderildi', next_step: 'Müşterinin teklif yanıtı' }); }
  if (q.type === 'anlasma') { run("UPDATE offers SET status = 'Anlaşıldı' WHERE id = ?", meta.offerId); Object.assign(f, { stage: 'kazanildi', consent: 'Anlaştı', next_step: 'Sözleşme ve ilk ödeme' }); }
  touchLead(l.id, f);
  run("UPDATE queue SET status = 'tamam', decided_at = ? WHERE id = ?", now(), q.id);
  audit('sen', l.id, `${TYPE_LABEL[q.type]} gönderildi (${how}).`);
  act('zeynep', 'Mesaj gönderildi', 'phone');
}

async function approve(id, text) {
  const q = get('SELECT * FROM queue WHERE id = ?', id);
  if (!q || !['bekliyor', 'gonderilecek'].includes(q.status)) throw new Error('Bu öğe artık beklemede değil');
  const l = lead(q.lead_id);
  if (q.type === 'devir') { run("UPDATE queue SET status = 'tamam', decided_at = ? WHERE id = ?", now(), id); audit('sen', q.lead_id, 'Devralındı: ' + JSON.parse(q.meta).reason); return {}; }
  if (q.type === 'iletisim') {
    run("UPDATE queue SET status = 'tamam', decided_at = ? WHERE id = ?", now(), id);
    touchLead(l.id, { stage: 'taslak_bekliyor', next_step: 'İlk temas taslağı', contact_source: l.contact_source + ' — kurumsal olduğu sen tarafından onaylandı' });
    audit('sen', l.id, 'Cep numarasının kurumsal olduğu onaylandı.');
    return {};
  }
  if (!l || l.deleted) throw new Error('Kayıt silinmiş');
  if (l.opt_out || isOptedOut(l)) { run("UPDATE queue SET status = 'iptal' WHERE id = ?", id); audit('sistem', l.id, 'Ret listesinde; gönderim engellendi.'); throw new Error('Bu işletme ret listesinde, gönderim engellendi'); }
  if (typeof text === 'string' && text.trim() && text !== q.text) { run('UPDATE queue SET text = ? WHERE id = ?', text, id); q.text = text; audit('sen', l.id, `${TYPE_LABEL[q.type]} düzenlendi.`); }
  const s = getSettings();
  if (s.sendMode === 'whatsapp_api' && wa.waReady() && l.phone_type === 'cep') {
    if (wa.within24h(l.last_inbound_at)) { await wa.sendText(l.phone, q.text); applySent(q, l, 'Gönderildi (WhatsApp API)'); return {}; }
    if ((q.type === 'ilk' || q.type === 'takip') && s.waTemplateName) {
      await wa.sendTemplate(l.phone, s.waTemplateName, s.waTemplateLang, s.waTemplateVars === 'isletme_adi' ? [l.name] : []);
      q.text = `[Şablon "${s.waTemplateName}" ile gönderildi]\n${q.text}`; applySent(q, l, 'Gönderildi (WhatsApp şablonu)'); return {};
    }
  }
  run("UPDATE queue SET status = 'gonderilecek' WHERE id = ?", id);
  audit('sen', l.id, `${TYPE_LABEL[q.type]} onaylandı; elle gönderim bekleniyor.`);
  bus.emit('change', { what: 'queue' });
  return { manual: true, link: l.phone_type === 'cep' ? wa.waLink(l.phone, q.text) : null, phone: l.phone };
}
function reject(id) {
  const q = get('SELECT * FROM queue WHERE id = ?', id); if (!q) return;
  const meta = JSON.parse(q.meta || '{}'), l = lead(q.lead_id);
  run("UPDATE queue SET status = 'reddedildi', decided_at = ? WHERE id = ?", now(), id);
  if (meta.msgId) run("UPDATE messages SET status = 'Reddedildi' WHERE id = ?", meta.msgId);
  if (meta.offerId && q.type === 'teklif') run("UPDATE offers SET status = 'Reddedildi' WHERE id = ?", meta.offerId);
  if (q.type === 'iletisim' || q.type === 'ilk') touchLead(l.id, { stage: 'elendi', elim_reason: q.type === 'iletisim' ? 'Numara kurumsal değil / emin değilsin' : 'İlk taslağı reddettin', next_step: '—' });
  else if (q.type === 'takip') touchLead(l.id, { stage: 'kapandi', next_step: '—' });
  else if (q.type !== 'devir') touchLead(l.id, { stage: 'devredildi', handoff_reason: 'Taslağı reddettin; görüşmeyi sen sürdür', next_step: 'Görüşmeyi sen sürdür' });
  audit('sen', q.lead_id, `${TYPE_LABEL[q.type]} reddedildi.`);
}
function addInbound(l, text, waId = null, at = now()) {
  if (waId && get('SELECT 1 AS x FROM messages WHERE wa_id = ?', waId)) return;
  run("INSERT INTO messages (lead_id, dir, kind, text, status, wa_id, created_at) VALUES (?, 'in', 'gelen', ?, 'Alındı', ?, ?)", l.id, text, waId, at);
  touchLead(l.id, { last_inbound_at: at, last_contact_at: at, ...(['devredildi', 'ret', 'kazanildi'].includes(l.stage) ? {} : { stage: 'yanit_geldi', next_step: 'Zeynep okuyacak' }) });
  audit('musteri', l.id, 'Yeni gelen mesaj.');
  act('zeynep', 'Yeni mesaj geldi', 'phone');
}

function state() {
  const leads = all('SELECT * FROM leads ORDER BY id DESC LIMIT 500');
  return {
    leads,
    messages: all('SELECT * FROM messages ORDER BY id'),
    offers: all('SELECT * FROM offers ORDER BY id'),
    notes: all('SELECT * FROM notes ORDER BY id'),
    queue: all("SELECT * FROM queue WHERE status IN ('bekliyor','gonderilecek') ORDER BY id"),
    audit: all('SELECT * FROM audit ORDER BY id DESC LIMIT 400'),
    jobs: all('SELECT * FROM jobs ORDER BY id DESC LIMIT 20'),
    optoutCount: get('SELECT COUNT(*) AS n FROM optout').n,
    settings: getSettings(), status, nextDiscovery: nextDiscovery(getSettings()),
    setup: { ai: llmReady(), aiLabel: providerLabel(), aiProblem: llmReady() ? '' : llmProblem(), webSearch: webSearchReady(), places: placesReady(), whatsapp: wa.waReady() },
  };
}

const clients = new Set();
const sse = (ev, data) => { for (const r of clients) r.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
let pending = false;
bus.on('change', () => { if (pending) return; pending = true; setTimeout(() => { pending = false; sse('change', {}); }, 300); });
bus.on('agent', e => sse('agent', e));
setInterval(() => sse('status', status), 2000);

const readBody = req => new Promise((res, rej) => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => res(Buffer.concat(c))); req.on('error', rej); });
const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/webhook' && req.method === 'GET') {
      const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === process.env.WHATSAPP_VERIFY_TOKEN && process.env.WHATSAPP_VERIFY_TOKEN;
      res.writeHead(ok ? 200 : 403); return res.end(ok ? url.searchParams.get('hub.challenge') : 'forbidden');
    }
    if (p === '/webhook' && req.method === 'POST') {
      const raw = await readBody(req);
      if (!wa.verifySignature(raw, req.headers['x-hub-signature-256'])) { res.writeHead(401); return res.end(); }
      for (const m of wa.parseInbound(JSON.parse(raw.toString() || '{}'))) {
        const l = all('SELECT * FROM leads WHERE deleted = 0 AND phone IS NOT NULL').find(x => normPhone(x.phone) === normPhone(m.from));
        if (l) addInbound(l, m.text, m.waId, m.at); else audit('sistem', null, 'CRM’de olmayan bir numaradan mesaj geldi; kaydedilmedi.');
      }
      res.writeHead(200); return res.end('ok');
    }
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'];
    if (!local) { res.writeHead(403); return res.end('Panel yalnızca bu bilgisayardan açılabilir'); }

    if (p === '/' || p === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(await readFile('public/index.html')); }
    if (p === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (p === '/api/state') return json(res, 200, state());
    if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
    const body = JSON.parse((await readBody(req)).toString() || '{}');
    let m;
    if (p === '/api/research') {
      const sector = String(body.sector || '').trim(), city = String(body.city || '').trim();
      const max = Math.min(100, Math.max(1, Number(body.max) || 10));
      const source = body.source === 'google' ? 'google' : 'osm';
      if (!sector || !city) return json(res, 400, { error: 'Sektör ve şehir gerekli' });
      if (source === 'google' && !placesReady()) return json(res, 400, { error: 'Google Places anahtarı yok. OpenStreetMap’i seç.' });
      run("INSERT INTO jobs (sector, city, max_results, source, status, created_at) VALUES (?, ?, ?, ?, 'bekliyor', ?)", sector, city, max, source, now());
      audit('sen', null, `Arama başlatıldı (${source === 'google' ? 'Google Places' : 'OpenStreetMap'}): ${sector}, ${city} (en fazla ${max} sonuç).`);
      bus.emit('change', {}); return json(res, 200, { ok: true });
    }
    if (p === '/api/leads/manual') {
      const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
      let added = 0, skipped = [];
      for (const it of items) {
        const name = String(it.name || '').trim(), sector = String(it.sector || '').trim(), city = String(it.city || '').trim();
        const phone = String(it.phone || '').trim() || null, src = String(it.source || '').trim();
        if (!name || !sector || !city) { skipped.push(`${name || '(adsız)'}: ad, sektör ve şehir gerekli`); continue; }
        if (!src) { skipped.push(`${name}: numaranın kaynağını yaz (ör. Google Haritalar profili)`); continue; }
        if (String(it.website || '').trim()) { skipped.push(`${name}: web sitesi var`); continue; }
        const placeId = 'elle:' + normPhone(phone || name + city);
        if (get('SELECT 1 AS x FROM leads WHERE place_id = ?', placeId)) { skipped.push(`${name}: zaten kayıtlı`); continue; }
        if (isOptedOut({ place_id: placeId, phone })) { skipped.push(`${name}: ret listesinde`); continue; }
        const id = insertLead({ placeId, name, address: String(it.address || '').trim() || city, mapsUrl: String(it.url || '').trim() || null, phone }, sector, city, 'elle', src);
        audit('sen', id, `Elle eklendi. Kaynak: ${src}.`);
        added++;
      }
      return json(res, 200, { added, skipped });
    }
    if ((m = p.match(/^\/api\/queue\/(\d+)\/approve$/))) return json(res, 200, await approve(Number(m[1]), body.text));
    if ((m = p.match(/^\/api\/queue\/(\d+)\/reject$/))) { reject(Number(m[1])); return json(res, 200, {}); }
    if ((m = p.match(/^\/api\/queue\/(\d+)\/sent$/))) {
      const q = get("SELECT * FROM queue WHERE id = ? AND status = 'gonderilecek'", Number(m[1]));
      if (!q) return json(res, 400, { error: 'Gönderilecek öğe bulunamadı' });
      applySent(q, lead(q.lead_id), 'Gönderildi (elle)'); return json(res, 200, {});
    }
    if ((m = p.match(/^\/api\/queue\/(\d+)\/wipe$/))) {
      const q = get('SELECT * FROM queue WHERE id = ?', Number(m[1])); if (q) wipeLead(q.lead_id, 'Silme talebi / yanlış numara');
      return json(res, 200, {});
    }
    if ((m = p.match(/^\/api\/leads\/(\d+)\/inbound$/))) {
      const l = lead(Number(m[1])); if (!l || l.deleted) return json(res, 400, { error: 'Kayıt yok' });
      if (!String(body.text || '').trim()) return json(res, 400, { error: 'Mesaj boş' });
      addInbound(l, String(body.text).trim()); return json(res, 200, {});
    }
    if ((m = p.match(/^\/api\/leads\/(\d+)\/delete$/))) { wipeLead(Number(m[1]), 'Silme talebi'); return json(res, 200, {}); }
    if (p === '/api/settings') {
      const s = { ...getSettings(), ...body };
      if (!Array.isArray(s.packages) || !s.packages.every(x => x.price >= DEFAULT_SETTINGS.priceMin && x.price <= DEFAULT_SETTINGS.priceMax))
        return json(res, 400, { error: 'Paket fiyatları 2.000–8.000 TL aralığında olmalı' });
      s.priceMin = DEFAULT_SETTINGS.priceMin; s.priceMax = DEFAULT_SETTINGS.priceMax;
      saveSettings(s); audit('sen', null, 'Ayarlar güncellendi.'); return json(res, 200, {});
    }
    res.writeHead(404); res.end();
  } catch (e) { json(res, 400, { error: e.message }); }
});

server.listen(PORT, () => {
  console.log(`Panel: http://localhost:${PORT}`);
  console.log(`Yapay zekâ: ${providerLabel()} · Google Places: ${placesReady() ? 'hazır' : 'ANAHTAR YOK'} · WhatsApp API: ${wa.waReady() ? 'hazır' : 'yok (elle gönderim)'}`);
  startAgents();
});
