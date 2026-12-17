import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';

mkdirSync('data', { recursive: true });
export const db = new DatabaseSync('data/crm.db');
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  place_id TEXT UNIQUE,
  name TEXT, sector TEXT, city TEXT, address TEXT, maps_url TEXT,
  web_status TEXT,            -- yok_dogrulandi | dogrulanmadi | var
  web_detail TEXT, web_checked_at TEXT,
  phone TEXT, phone_type TEXT, -- sabit | cep
  source TEXT DEFAULT 'google', source_detail TEXT, -- google | osm | elle
  contact_source TEXT, contact_found_at TEXT,
  stage TEXT NOT NULL,
  consent TEXT DEFAULT 'Bilinmiyor',
  opt_out INTEGER DEFAULT 0,
  last_contact_at TEXT, last_inbound_at TEXT,
  next_step TEXT, handoff_reason TEXT, elim_reason TEXT,
  needs_json TEXT, phase TEXT DEFAULT 'ilk', followups INTEGER DEFAULT 0, kaan_task TEXT, last_in_text TEXT,
  deleted INTEGER DEFAULT 0,
  created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, lead_id INTEGER REFERENCES leads(id),
  dir TEXT, kind TEXT, text TEXT, status TEXT, wa_id TEXT, handled INTEGER DEFAULT 0,
  created_at TEXT, sent_at TEXT
);
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY, lead_id INTEGER REFERENCES leads(id),
  package_id TEXT, package_name TEXT, price INTEGER, currency TEXT, vat TEXT, text TEXT, status TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, lead_id INTEGER, agent TEXT, text TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY, lead_id INTEGER, type TEXT, agent TEXT, text TEXT, meta TEXT,
  status TEXT DEFAULT 'bekliyor', created_at TEXT, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at TEXT, agent TEXT, lead_id INTEGER, text TEXT);
CREATE TABLE IF NOT EXISTS optout (key TEXT PRIMARY KEY, reason TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, sector TEXT, city TEXT, max_results INTEGER, source TEXT DEFAULT 'osm', status TEXT, created_at TEXT, info TEXT);
`);
for (const sql of ["ALTER TABLE leads ADD COLUMN source TEXT DEFAULT 'google'", 'ALTER TABLE leads ADD COLUMN source_detail TEXT', "ALTER TABLE jobs ADD COLUMN source TEXT DEFAULT 'osm'"]) { try { db.exec(sql); } catch {  } }

export const now = () => new Date().toISOString();
export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export const DEFAULT_SETTINGS = {
  senderName: '[Adınız]',
  businessName: '[İşletme / marka adınız]',
  sectors: ['Kuaför', 'Diş kliniği', 'Oto servis', 'Pastane', 'Veteriner', 'Terzi', 'Çiçekçi', 'Kafe'],
  cities: ['İzmir', 'Bursa', 'Eskişehir'],
  currency: 'TL', vat: 'KDV hariç', payment: '%50 başlangıçta, %50 teslimde',
  deliveryDays: 10, revisions: 2,
  maintenance: 'İlk yıl hosting ve alan adı dahil; sonraki yıllar için bakım ayrıca teklif edilir',
  portfolio: 'Henüz eklenmedi',
  followUpDays: 3, maxFollowUps: 1, retentionDays: 180,
  priceMin: 2000, priceMax: 8000,
  autoDiscover: false, discoverIdx: 0, maxBacklog: 15, dailyLimit: 50, autoSource: 'osm',
  sendMode: 'elle',
  waTemplateName: '',
  waTemplateLang: 'tr',
  waTemplateVars: 'yok',
  packages: [
    { id: 'baslangic', name: 'Başlangıç', price: 2500, maxPages: 1, desc: 'Tek sayfa tanıtım: hizmetler, iletişim, harita, WhatsApp butonu' },
    { id: 'standart', name: 'Standart', price: 4500, maxPages: 5, desc: '5 sayfaya kadar: hizmet/fiyat listesi, galeri, iletişim, harita, WhatsApp butonu' },
    { id: 'pro', name: 'Profesyonel', price: 7500, maxPages: 10, desc: '10 sayfaya kadar: randevu/başvuru formu, ekip tanıtımı, galeri, temel SEO' },
  ],
  confirmed: {},
};
export function getSettings() {
  const row = get('SELECT v FROM settings WHERE k = ?', 'main');
  return { ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.v) : {}) };
}
export function saveSettings(s) {
  run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', 'main', JSON.stringify(s));
  bus.emit('change', { what: 'settings' });
}

export function audit(agent, leadId, text) {
  run('INSERT INTO audit (at, agent, lead_id, text) VALUES (?, ?, ?, ?)', now(), agent, leadId ?? null, text);
  bus.emit('change', { what: 'audit' });
}
export function act(agent, text, to = null, carry = false) {
  bus.emit('agent', { agent, text, to, carry, at: now() });
}
export function touchLead(id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  run(`UPDATE leads SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map(k => fields[k]), now(), id);
  bus.emit('change', { what: 'lead', id });
}
export const lead = id => get('SELECT * FROM leads WHERE id = ?', id);

export const normPhone = p => String(p || '').replace(/\D/g, '').replace(/^0+/, '').replace(/^(?!90)(5\d{9}|[2-4]\d{9})$/, '90$1');
const h = s => createHash('sha256').update(String(s).toLocaleLowerCase('tr').replace(/\s+/g, ' ').trim()).digest('hex');
export function optoutKeys(l) {
  const k = [];
  if (l.place_id) k.push(h('place:' + l.place_id));
  if (l.phone) k.push(h('tel:' + normPhone(l.phone)));
  return k;
}
export function addOptout(l, reason) {
  for (const key of optoutKeys(l)) run('INSERT OR IGNORE INTO optout (key, reason, at) VALUES (?, ?, ?)', key, reason, now());
  touchLead(l.id, { opt_out: 1 });
}
export const isOptedOut = l => optoutKeys(l).some(k => get('SELECT 1 AS x FROM optout WHERE key = ?', k));

export function enqueue(type, leadId, agent, text, meta = {}) {
  const r = run('INSERT INTO queue (lead_id, type, agent, text, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)', leadId, type, agent, text, JSON.stringify(meta), now());
  bus.emit('change', { what: 'queue' });
  return Number(r.lastInsertRowid);
}
export const hasPending = leadId => !!get("SELECT 1 AS x FROM queue WHERE lead_id = ? AND status = 'bekliyor' AND type != 'devir'", leadId);

export function handoff(leadId, agent, reason, text, extra = {}) {
  touchLead(leadId, { handoff_reason: reason, next_step: 'Sen devral: ' + reason, ...(extra.keepStage ? {} : { stage: 'devredildi' }) });
  enqueue('devir', leadId, agent, text || reason, { reason, wipe: !!extra.wipe });
  audit(agent, leadId, `Otomatik yanıt durduruldu, sana devredildi: ${reason}`);
  act(agent, 'Sana devrediyor', 'boss', true);
}

export function wipeLead(id, why) {
  const l = lead(id); if (!l || l.deleted) return;
  addOptout(l, why);
  run("UPDATE messages SET text = '[silindi]' WHERE lead_id = ?", id);
  run('DELETE FROM notes WHERE lead_id = ?', id);
  run("UPDATE offers SET text = '[silindi]' WHERE lead_id = ?", id);
  run("UPDATE queue SET status = 'iptal', text = '[silindi]' WHERE lead_id = ?", id);
  touchLead(id, { name: '[silindi]', address: null, maps_url: null, phone: null, needs_json: null, deleted: 1, stage: 'silindi', next_step: '—', place_id: null });
  audit('sistem', id, `Kişisel veriler silindi (${why}). Tekrar iletişimi önlemek için yalnızca tek yönlü özet anahtar tutuluyor.`);
}
