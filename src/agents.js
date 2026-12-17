import {
  all, get, run, now, audit, act, touchLead, lead, enqueue, hasPending, handoff,
  getSettings, saveSettings, isOptedOut, addOptout, normPhone, wipeLead, bus,
} from './db.js';
import { askJSON, askWithWebSearch, llmReady, llmProblem, webSearchReady } from './llm.js';
import { localSiteCheck } from './sitecheck.js';
import { searchPlaces, placesReady } from './places.js';
import { searchOSM } from './osm.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const money = n => Number(n).toLocaleString('tr-TR');
const priceRange = s => { const p = s.packages.map(x => x.price); return [Math.min(...p), Math.max(...p)]; };
export const status = { arda: 'Hazır', ceren: 'Hazır', mert: 'Hazır', zeynep: 'Hazır', kaan: 'Hazır' };
function say(agent, text, to = null, carry = false) { status[agent] = text; act(agent, text, to, carry); }

export const SOURCE = {
  google: { label: 'Google işletme profili (Google Places API)', seen: 'Google’daki işletme profilinizi gördüm' },
  osm: { label: 'OpenStreetMap kaydı (ODbL)', seen: 'haritadaki işletme kaydınızı gördüm' },
  elle: { label: 'Elle eklendi', seen: 'işletmenizin herkese açık iletişim bilgilerini gördüm' },
};
const srcLabel = l => l.source === 'elle' ? `Elle eklendi: ${l.source_detail || 'kaynak belirtilmedi'}` : (SOURCE[l.source] || SOURCE.google).label + (l.source === 'osm' && l.maps_url ? ` · ${l.maps_url}` : '');

export function insertLead(p, sector, city, source, sourceDetail = null) {
  const r = run(`INSERT INTO leads (place_id, name, sector, city, address, maps_url, phone, source, source_detail, web_status, web_detail, stage, next_step, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dogrulanmadi', ?, 'site_kontrol', 'Web sitesi doğrulaması', ?, ?)`,
    p.placeId, p.name, sector, city, p.address, p.mapsUrl, p.phone, source, sourceDetail, 'Kaynak kaydında web sitesi yok', now(), now());
  return Number(r.lastInsertRowid);
}

async function arda() {
  const job = get("SELECT * FROM jobs WHERE status = 'bekliyor' ORDER BY id LIMIT 1");
  if (job) {
    const source = job.source || 'osm';
    if (source === 'google' && !placesReady()) {
      run("UPDATE jobs SET status = 'bitti', info = ? WHERE id = ?", 'Google Places anahtarı yok; OpenStreetMap ile dene', job.id);
      bus.emit('change', { what: 'jobs' }); return true;
    }
    run("UPDATE jobs SET status = 'calisiyor' WHERE id = ?", job.id);
    say('arda', `${source === 'google' ? 'Google Places' : 'OpenStreetMap'}: ${job.sector} · ${job.city}`);
    let places;
    try {
      places = source === 'google' ? await searchPlaces(`${job.sector} ${job.city}`, job.max_results) : await searchOSM(job.sector, job.city, job.max_results);
    } catch (e) {
      run("UPDATE jobs SET status = 'bitti', info = ? WHERE id = ?", 'Hata: ' + e.message, job.id);
      audit('arda', null, `Arama yapılamadı (${job.sector}, ${job.city}): ${e.message}`);
      bus.emit('change', { what: 'jobs' }); return true;
    }
    let added = 0, withSite = 0, closed = 0, known = 0, blocked = 0;
    for (const p of places) {
      if (p.status !== 'OPERATIONAL') { closed++; continue; }
      if (p.website) { withSite++; continue; }
      if (get('SELECT 1 AS x FROM leads WHERE place_id = ?', p.placeId)) { known++; continue; }
      if (isOptedOut({ place_id: p.placeId, phone: p.phone })) { blocked++; continue; }
      const id = insertLead(p, job.sector, job.city, source);
      audit('arda', id, `Bulundu: ${p.name} (${p.address}). Kaynak: ${SOURCE[source].label}. Kayıtta web sitesi yok.`);
      added++;
    }
    const info = `${places.length} sonuç: ${added} yeni aday, ${withSite} sitesi var, ${known} zaten kayıtlı, ${blocked} ret listesinde, ${closed} kapalı`;
    run("UPDATE jobs SET status = 'bitti', info = ? WHERE id = ?", info, job.id);
    audit('arda', null, `Arama bitti (${job.sector}, ${job.city}): ${info}`);
    bus.emit('change', { what: 'jobs' });
    return true;
  }
  const l = get("SELECT * FROM leads WHERE stage = 'site_kontrol' AND deleted = 0 ORDER BY id LIMIT 1");
  if (!l) { status.arda = 'Yeni arama bekliyor'; return false; }
  say('arda', `Web sitesi kontrolü: ${l.name}`);
  let verdict = 'BELIRSIZ', url = '', detail = '';
  if (!webSearchReady()) {
    const r = await localSiteCheck(l.name, l.city);
    verdict = r.status === 'var' ? 'VAR' : 'BELIRSIZ';
    url = (r.detail.match(/https?:\/\/\S+/) || [''])[0]; detail = r.detail;
  } else try {
    const text = await askWithWebSearch({
      system: 'Sen bir işletme araştırmacısısın. Yalnızca herkese açık web arama sonuçlarını kullanırsın. Tahmin yürütmezsin; kanıt yoksa BELIRSIZ dersin.',
      prompt: `İşletme: "${l.name}", adres: ${l.address}.\nBu işletmenin KENDİNE AİT bir web sitesi (kendi alan adı) var mı? Rehber, harita, sosyal medya, Yemeksepeti/Armut gibi platform sayfaları web sitesi SAYILMAZ.\nKısa bir açıklama yaz, sonra son iki satırı tam olarak şu biçimde bitir:\nSONUC: VAR veya YOK veya BELIRSIZ\nURL: (varsa site adresi, yoksa -)`,
    });
    const m = text.match(/SONUC:\s*(VAR|YOK|BELIRSIZ)/i);
    verdict = m ? m[1].toUpperCase() : 'BELIRSIZ';
    url = (text.match(/URL:\s*(\S+)/i) || [])[1] || '';
    detail = text.replace(/SONUC:.*$/ims, '').trim().slice(0, 600);
  } catch (e) { detail = 'Doğrulama yapılamadı: ' + e.message; }
  if (verdict === 'VAR') {
    touchLead(l.id, { web_status: 'var', web_detail: `Site bulundu: ${url}. ${detail}`, web_checked_at: now(), stage: 'elendi', elim_reason: 'Web sitesi var', next_step: '—' });
    audit('arda', l.id, `Web sitesi var (${url}), elendi.`);
    say('arda', 'Sitesi var, eliyor', 'crm', true);
  } else {
    const ok = verdict === 'YOK';
    touchLead(l.id, { web_status: ok ? 'yok_dogrulandi' : 'dogrulanmadi', web_detail: webSearchReady() ? `Kaynak kaydında site yok. Web araması: ${detail}` : detail, web_checked_at: now(), stage: 'iletisim_bekliyor', next_step: 'İletişim kanalı kontrolü' });
    audit('arda', l.id, ok ? 'Web sitesi yok (kaynak kaydı + web araması ile doğrulandı).' : 'Web sitesi durumu DOĞRULANMADI (kaynak kaydı ve alan adı denemesi); kayıt bu işaretle devam ediyor.');
    say('arda', 'Dosyayı Ceren’e veriyor', 'ceren', true);
  }
  return true;
}

async function ceren() {
  const l = get("SELECT * FROM leads WHERE stage = 'iletisim_bekliyor' AND deleted = 0 ORDER BY id LIMIT 1");
  if (!l) { status.ceren = 'İncelenecek kayıt yok'; return false; }
  say('ceren', `Kurumsal kanal kontrolü: ${l.name}`);
  await sleep(800);
  if (!l.phone) {
    touchLead(l.id, { stage: 'elendi', elim_reason: 'Herkese açık kurumsal telefon yok', next_step: '—' });
    audit('ceren', l.id, 'Kaynak kaydında telefon yok; başka kaynaktan numara aranmadı, elendi.');
    say('ceren', 'Kanal yok, eliyor', 'crm', true);
    return true;
  }
  const n = normPhone(l.phone);
  const mobile = /^905\d{9}$/.test(n);
  touchLead(l.id, {
    phone_type: mobile ? 'cep' : 'sabit', contact_source: srcLabel(l), contact_found_at: now(),
    stage: mobile ? 'iletisim_kontrol' : 'taslak_bekliyor',
    next_step: mobile ? 'Numaranın kurumsal olduğunu onayla' : 'İlk temas taslağı',
  });
  if (mobile) {
    enqueue('iletisim', l.id, 'ceren', `${l.name} için bir cep numarası bulundu: ${l.phone}.\nKaynak: ${srcLabel(l)}, ${new Date().toLocaleString('tr-TR')}.\nCep numarası işletme sahibinin kişisel numarası olabilir. Kurumsal hat olduğundan emin değilsen ele.`);
    audit('ceren', l.id, `Cep numarası bulundu (${l.phone}); kişisel olabilir, onayına gönderildi.`);
    say('ceren', 'Cep numarası: onayına gönderiyor', 'boss', true);
  } else {
    audit('ceren', l.id, `Sabit hat bulundu (${l.phone}). Kaynak: ${srcLabel(l)}.`);
    say('ceren', 'CRM’e işleyip Mert’e veriyor', 'mert', true);
  }
  return true;
}

function outreachSystem(s) {
  const [mn] = priceRange(s);
  return `Sen ${s.businessName} adına küçük işletmelere web sitesi hizmeti tanıtan birisin. Türkçe, kısa ve dürüst ilk temas mesajı yazarsın.
Kurallar:
- En fazla 450 karakter. Samimi ama saygılı, "siz" diliyle.
- Sektöre özgü, tek cümlelik somut bir fayda yaz. Abartma, garanti verme, aciliyet ya da sahte indirim kullanma.
- Fiyat olarak yalnızca "${money(mn)} ${s.currency}'den başlayan" ifadesini kullanabilirsin.
- Son cümle: ilgilenmiyorlarsa "istemiyorum" yazmalarının yeterli olduğunu ve bir daha yazmayacağını söyle.
- İmza ekleme; imzayı sistem ekler.`;
}
const FALLBACK_BENEFIT = 'Hizmetlerinizi, çalışma saatlerinizi ve konumunuzu gösteren sade bir site, sizi arayan müşterilerin işini kolaylaştırabilir.';
const BANNED = /(doğrula|dezavantaj|kaybed|kaçır|rakip|garanti|kesinlikle|%|indirim|acele|son fırsat|güven verme|zarar|geride)/i;
const BENEFIT_SCHEMA = { type: 'object', additionalProperties: false, required: ['cumle'], properties: { cumle: { type: 'string' } } };
async function firstMessage(l, s) {
  let benefit = FALLBACK_BENEFIT;
  try {
    const { cumle } = await askJSON({ system: outreachSystem(s), schema: BENEFIT_SCHEMA,
      prompt: `İşletme: ${l.name}, sektör: ${l.sector}, şehir: ${l.city}.\nBu sektördeki küçük bir işletme için web sitesinin sağlayabileceği TEK bir somut faydayı anlatan, en fazla 160 karakterlik, olumlu ve iddiasız bir Türkçe cümle yaz. "Olabilir", "kolaylaştırabilir" gibi ölçülü fiiller kullan. İşletmenin eksikliğinden, rakiplerden, kayıptan ya da fiyattan söz etme.` });
    const c = String(cumle || '').trim();
    if (c && c.length <= 200 && !BANNED.test(c)) benefit = /[.!?]$/.test(c) ? c : c + '.';
  } catch {  }
  const [mn] = priceRange(s);
  return `Merhaba ${l.name} ekibi, ${(SOURCE[l.source] || SOURCE.google).seen} ama bir web sitenize rastlayamadım. ${benefit}\n\nKüçük işletmelere ${money(mn)} ${s.currency}’den başlayan web siteleri hazırlıyorum; isterseniz kısaca anlatayım. İlgilenmiyorsanız “istemiyorum” yazmanız yeterli, bir daha yazmam.`;
}
async function mert() {
  const s = getSettings();
  const due = all("SELECT * FROM leads WHERE stage = 'mesaj_gonderildi' AND deleted = 0 AND opt_out = 0 AND last_inbound_at IS NULL")
    .find(l => Date.now() - new Date(l.last_contact_at).getTime() >= s.followUpDays * 86400e3 && !hasPending(l.id));
  if (due) {
    if (due.followups >= s.maxFollowUps) {
      touchLead(due.id, { stage: 'kapandi', next_step: '—' });
      audit('mert', due.id, 'Yanıt yok, takip hakkı doldu; kayıt kapatıldı. Tekrar mesaj gönderilmeyecek.');
      say('mert', 'Kaydı kapatıyor', 'crm', true);
      return true;
    }
    say('mert', `Takip taslağı: ${due.name}`);
    const mesaj = `Merhaba ${due.name} ekibi, birkaç gün önce web sitesi için yazmıştım. Uygun değilse hiç sorun değil, bu son mesajım. İlgilenirseniz buradan yazmanız yeterli.`;
    touchLead(due.id, { followups: due.followups + 1, stage: 'takip_onayda', next_step: 'Takip mesajı onayın' });
    draftOut('takip', due, 'mert', mesaj, ['Bu işletmeye gidecek son mesaj. Yanıt gelmezse kayıt kapanır.']);
    say('mert', 'Takip taslağını onayına bırakıyor', 'boss', true);
    return true;
  }
  const l = get("SELECT * FROM leads WHERE stage = 'taslak_bekliyor' AND deleted = 0 ORDER BY id LIMIT 1");
  if (!l) { const n = get("SELECT COUNT(*) AS n FROM queue WHERE agent = 'mert' AND status = 'bekliyor'").n; status.mert = n ? `Onayını bekliyor (${n})` : 'Yazılacak taslak yok'; return false; }
  const dup = all('SELECT id, name, phone FROM leads WHERE id < ? AND deleted = 0 AND phone IS NOT NULL', l.id).find(o => normPhone(o.phone) === normPhone(l.phone));
  if (dup || isOptedOut(l)) {
    const why = dup ? `Mükerrer: #${dup.id} ${dup.name} ile aynı numara` : 'Ret listesinde';
    touchLead(l.id, { stage: 'elendi', elim_reason: why, next_step: '—' });
    audit('mert', l.id, `${why}; mesaj taslağı yazılmadı.`);
    say('mert', dup ? 'Mükerrer! Engelledi' : 'Ret listesinde! Yazmıyor', 'crm', true);
    return true;
  }
  if (!llmReady()) { status.mert = llmProblem(); return false; }
  say('mert', `Özel taslak yazıyor: ${l.name}`);
  const mesaj = await firstMessage(l, s);
  const warn = [];
  if (l.web_status !== 'yok_dogrulandi') warn.push('Web sitesi durumu doğrulanmadı. Göndermeden önce kendin kontrol et.');
  if (/OLASI SİTE/.test(l.web_detail || '')) warn.push('Alan adı denemesinde bu işletmeye ait olabilecek bir site açıldı. CRM ayrıntısındaki adrese bak.');
  if (l.phone_type === 'sabit') warn.push('Sabit hat: WhatsApp yerine telefonla aramak gerekebilir.');
  touchLead(l.id, { stage: 'taslak_onayda', next_step: 'İlk mesaj onayın' });
  draftOut('ilk', l, 'mert', mesaj, warn);
  say('mert', 'Taslağı onay masana bırakıyor', 'boss', true);
  return true;
}
const signature = s => `— ${s.senderName}${s.businessName.startsWith('[') ? '' : ', ' + s.businessName}`;
export function draftOut(type, l, agent, text, warn = [], meta = {}) {
  if (['ilk', 'takip', 'yanit'].includes(type)) text = text.replace(/\s*(—|--)\s*[^\n]*$/, '').replace(/\s*\[Adınız\]\s*$/, '').trim() + '\n' + signature(getSettings());
  const r =run("INSERT INTO messages (lead_id, dir, kind, text, status, created_at) VALUES (?, 'out', ?, ?, 'Taslak, onay bekliyor', ?)", l.id, type, text, now());
  const qid = enqueue(type, l.id, agent, text, { ...meta, warn, msgId: Number(r.lastInsertRowid) });
  audit(agent, l.id, `${TYPE_LABEL[type]} hazırlandı, onayına gönderildi.`);
  return qid;
}
export const TYPE_LABEL = { ilk: 'İlk mesaj taslağı', takip: 'Takip mesajı', yanit: 'Yanıt taslağı', teklif: 'Teklif önerisi', anlasma: 'Bağlayıcı anlaşma', devir: 'Sana devredildi', iletisim: 'Numara kontrolü' };

const STOP = {
  ret: 'Ret', yanlis_numara: 'Yanlış numara', sikayet: 'Şikâyet', hukuki_veya_silme: 'Hukuki talep / veri silme',
  odeme_iade: 'Ödeme / iade', ozel_istek: 'Özel istek', belirsiz_kapsam: 'Belirsiz kapsam',
};
const SAFETY_NET = [
  [/(istemiyor|ihtiyacımız yok|ilgilenmiyor|yazmayın|rahatsız etmeyin|\bdur\b|\bstop\b)/i, 'ret'],
  [/yanlış numara/i, 'yanlis_numara'],
  [/(kvkk|verilerimi sil|numaramı nereden|avukat|savcılık|dava)/i, 'hukuki_veya_silme'],
  [/(şikayet|şikâyet)/i, 'sikayet'],
  [/(iade|ödeme yaptım|dekont|havale yaptım)/i, 'odeme_iade'],
];
const CLASSIFY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['kategori', 'ozet', 'sayfa_sayisi', 'ozellikler', 'bakim_istiyor', 'yanit_taslagi', 'emin'],
  properties: {
    kategori: { type: 'string', enum: ['ilgi', 'kapsam_bilgisi', 'soru', 'kabul', 'pazarlik', ...Object.keys(STOP), 'diger'] },
    ozet: { type: 'string' },
    sayfa_sayisi: { type: 'integer' },
    ozellikler: { type: 'array', items: { type: 'string' } },
    bakim_istiyor: { type: 'boolean' },
    yanit_taslagi: { type: 'string' },
    emin: { type: 'boolean' },
  },
};
function inboxSystem(s) {
  const [mn, mx] = priceRange(s);
  return `Sen ${s.businessName} adına WhatsApp'tan gelen müşteri mesajlarını değerlendiren asistansın. Türkçe yazarsın.
Görevin: mesajı sınıflandırmak, müşterinin ihtiyacını çıkarmak ve gerekiyorsa kısa bir yanıt taslağı yazmak. Taslak doğrudan gönderilmez; sahibi onaylar.
Paketler: ${s.packages.map(p => `${p.name} (${money(p.price)} ${s.currency}, en fazla ${p.maxPages} sayfa: ${p.desc})`).join('; ')}.
Koşullar: ${s.vat}; ödeme ${s.payment}; teslim yaklaşık ${s.deliveryDays} iş günü; ${s.revisions} revizyon; bakım/hosting: ${s.maintenance}. Örnek işler: ${s.portfolio}.
Kategoriler:
- ilgi: ilgileniyor ya da fiyat soruyor ama kapsam belli değil. Taslakta kapsam soruları sor (hangi bölümler, kaç sayfa, alan adı var mı) ve yalnızca ${money(mn)}-${money(mx)} ${s.currency} aralığını söyle; kesin fiyat verme.
- kapsam_bilgisi: sayfa sayısı ya da istediği bölümleri anlatıyor. sayfa_sayisi (belirtilmediyse 0) ve ozellikler alanlarını doldur. Taslak boş kalabilir.
- soru: yukarıdaki koşullarla cevaplanabilen bir soru. Cevap koşullarda açıkça yoksa emin=false yap.
- kabul: teklifi kabul ediyor. pazarlik: indirim ya da farklı fiyat istiyor.
- ret, yanlis_numara, sikayet, hukuki_veya_silme (veri silme, numaranın kaynağı, KVKK), odeme_iade, ozel_istek (e-ticaret, online ödeme, çok dilli site, uygulama, entegrasyon gibi paket dışı işler), belirsiz_kapsam: bu durumlarda yanit_taslagi boş olsun.
- diger: hiçbiri.
Asla paketlerde olmayan fiyat, indirim, teslim tarihi ya da taahhüt yazma. Taslağa imza ekleme; sistem ekler. Emin değilsen emin=false.`;
}
async function zeynep() {
  const m = get("SELECT m.*, l.stage, l.phase FROM messages m JOIN leads l ON l.id = m.lead_id WHERE m.dir = 'in' AND m.handled = 0 AND l.deleted = 0 ORDER BY m.id LIMIT 1");
  if (!m) { const n = get("SELECT COUNT(*) AS n FROM queue WHERE agent = 'zeynep' AND status = 'bekliyor' AND type != 'devir'").n; status.zeynep = n ? `Onayını bekliyor (${n})` : 'Gelen kutusu boş'; return false; }
  const l = lead(m.lead_id);
  say('zeynep', `Mesajı okuyor: ${l.name}`, 'phone');
  const done = () => run('UPDATE messages SET handled = 1 WHERE id = ?', m.id);
  if (['devredildi', 'ret', 'kazanildi'].includes(l.stage)) {
    done(); audit('zeynep', l.id, 'Bu kayıt sende; otomatik yanıt kapalı. Yeni mesaj sana bırakıldı.');
    enqueue('devir', l.id, 'zeynep', `Yeni mesaj: “${m.text}”`, { reason: 'Devredilmiş kayda yeni mesaj' });
    return true;
  }
  if (!llmReady()) { status.zeynep = llmProblem(); return false; }
  const s = getSettings();
  const history = all("SELECT dir, text FROM messages WHERE lead_id = ? AND status NOT LIKE 'Taslak%' AND status != 'Reddedildi' ORDER BY id", l.id)
    .map(x => `${x.dir === 'in' ? 'Müşteri' : 'Biz'}: ${x.text}`).join('\n');
  const r = await askJSON({ system: inboxSystem(s), schema: CLASSIFY_SCHEMA, effort: 'medium',
    prompt: `İşletme: ${l.name} (${l.sector}, ${l.city}). Görüşme aşaması: ${l.phase}.\nKonuşma geçmişi:\n${history}\n\nSon müşteri mesajı: “${m.text}”` });
  let kat = r.kategori;
  for (const [re, k] of SAFETY_NET) if (re.test(m.text)) { kat = k; break; }
  done();
  run("INSERT INTO notes (lead_id, agent, text, created_at) VALUES (?, 'zeynep', ?, ?)", l.id, `[${kat}] ${r.ozet}`, now());
  touchLead(l.id, { last_in_text: m.text });

  if (STOP[kat]) {
    if (kat === 'ret') {
      addOptout(l, 'İşletme istemedi');
      touchLead(l.id, { consent: 'Ret', stage: 'ret', next_step: 'Yeniden iletişim yok' });
      handoff(l.id, 'zeynep', 'Ret: ret listesine eklendi', `“${m.text}”\n\nRet listesine eklendi; bu işletmeye bir daha mesaj gitmez. Kapanış mesajı gerekiyorsa sen yaz.`, { keepStage: true });
    } else if (kat === 'hukuki_veya_silme' || kat === 'yanlis_numara') {
      touchLead(l.id, { consent: STOP[kat] });
      handoff(l.id, 'zeynep', STOP[kat], `“${m.text}”\n\nNumaranın kaynağı: ${l.contact_source || '—'} (${l.contact_found_at || '—'}). Gerekirse kaynağı bildir; kişisel verileri silmek için düğmeyi kullan.`, { wipe: true });
    } else {
      handoff(l.id, 'zeynep', STOP[kat], `“${m.text}”\n\nÖzet: ${r.ozet}\nTanımlı kuralların dışında; teklif uydurulmadı.`);
    }
    return true;
  }
  if (kat === 'ilgi' && l.phase === 'ilk' && r.yanit_taslagi) {
    touchLead(l.id, { consent: 'İlgileniyor', phase: 'netlestirme', stage: 'yanit_onayda', next_step: 'Netleştirme sorusu onayın' });
    draftOut('yanit', l, 'zeynep', r.yanit_taslagi, ['Fiyat vermiyor, yalnızca paket aralığını söylüyor.']);
    say('zeynep', 'Kapsam sorularını onayına bırakıyor', 'boss', true);
    return true;
  }
  if (kat === 'kapsam_bilgisi' || (kat === 'ilgi' && (r.sayfa_sayisi || r.ozellikler.length))) {
    const needs = { pages: r.sayfa_sayisi || null, feats: r.ozellikler, maintenance: r.bakim_istiyor, summary: r.ozet };
    touchLead(l.id, { needs_json: JSON.stringify(needs), consent: 'İlgileniyor', phase: 'teklif', stage: 'teklif_hazirlaniyor', kaan_task: 'teklif', next_step: 'Kaan teklif hazırlıyor' });
    audit('zeynep', l.id, `Görüşme notu CRM'e yazıldı: ${r.ozet}`);
    say('zeynep', 'Notu Kaan’a veriyor', 'kaan', true);
    return true;
  }
  if (kat === 'kabul' || kat === 'pazarlik') {
    touchLead(l.id, { kaan_task: kat, stage: 'gorusmede', next_step: kat === 'kabul' ? 'Anlaşma özeti hazırlanıyor' : 'Kaan pazarlığı değerlendiriyor' });
    say('zeynep', kat === 'kabul' ? 'Kabul geldi, Kaan’a' : 'Pazarlık var, Kaan’a', 'kaan', true);
    return true;
  }
  if (kat === 'soru' && r.emin && r.yanit_taslagi) {
    touchLead(l.id, { stage: 'yanit_onayda', next_step: 'Yanıt onayın' });
    draftOut('yanit', l, 'zeynep', r.yanit_taslagi);
    say('zeynep', 'Yanıtı onayına bırakıyor', 'boss', true);
    return true;
  }
  handoff(l.id, 'zeynep', 'Emin değil', `“${m.text}”\n\nÖzet: ${r.ozet}\nZeynep bu mesaja güvenli bir yanıt çıkaramadı.`);
  return true;
}

const OFFER_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['paket_id', 'uygun', 'gerekce', 'aciklama'],
  properties: { paket_id: { type: 'string' }, uygun: { type: 'boolean' }, gerekce: { type: 'string' }, aciklama: { type: 'string' } },
};
async function kaan() {
  const l = get('SELECT * FROM leads WHERE kaan_task IS NOT NULL AND deleted = 0 ORDER BY id LIMIT 1');
  if (!l) { const n = get("SELECT COUNT(*) AS n FROM queue WHERE agent = 'kaan' AND status = 'bekliyor' AND type != 'devir'").n; status.kaan = n ? `Onayını bekliyor (${n})` : 'Teklif bekleyen yok'; return false; }
  const s = getSettings(), task = l.kaan_task;
  touchLead(l.id, { kaan_task: null });
  if (task === 'pazarlik') {
    const amt = Number(((l.last_in_text || '').match(/(\d[\d.]*)\s*(tl|₺|lira)/i) || [])[1]?.replace(/\./g, '')) || null;
    const reason = amt && amt < s.priceMin ? `İndirim istisnası: ${money(amt)} TL istendi, alt sınır ${money(s.priceMin)} TL` : 'İndirim istisnası istendi; tanımlı indirim kuralı yok';
    say('kaan', 'İndirim yetkim yok', 'boss', true);
    handoff(l.id, 'kaan', reason, `Müşteri: “${l.last_in_text}”\n\n${reason}. Karar senin.`);
    return true;
  }
  const lastOffer = get("SELECT * FROM offers WHERE lead_id = ? AND status = 'Gönderildi' ORDER BY id DESC LIMIT 1", l.id);
  if (task === 'kabul') {
    if (!lastOffer) { handoff(l.id, 'kaan', 'Kabul geldi ama gönderilmiş teklif yok', `Müşteri: “${l.last_in_text}”`); return true; }
    say('kaan', 'Anlaşma özeti hazırlıyor');
    touchLead(l.id, { stage: 'anlasma_onayda', next_step: 'Anlaşma onayın' });
    draftOut('anlasma', l, 'kaan', `Harika, anlaştık! ${lastOffer.package_name} paketi, ${money(lastOffer.price)} ${lastOffer.currency} (${lastOffer.vat}). Yazılı teklif/sözleşmeyi ve ilk ödeme bilgisini ileteceğim. Teşekkürler.\n— ${s.senderName}`,
      [`BAĞLAYICI ADIM. Onaylarsan müşteriye anlaşma mesajı gider ve kayıt Kazanıldı olur. Ödeme: ${s.payment}. Kesin teslim tarihi bu mesajda yok; ayrıca sen belirle.`], { offerId: lastOffer.id });
    say('kaan', 'Bağlayıcı adım: onayına bırakıyor', 'boss', true);
    return true;
  }
  if (!llmReady()) { touchLead(l.id, { kaan_task: task }); status.kaan = llmProblem(); return false; }
  const needs = JSON.parse(l.needs_json || '{}');
  say('kaan', `Paket eşleştiriyor: ${l.name}`);
  const r = await askJSON({
    system: `Web sitesi paketlerinden müşteriye uygun olanı seçersin. Yalnızca bu paketler var: ${s.packages.map(p => `${p.id} = ${p.name}, en fazla ${p.maxPages} sayfa, kapsam: ${p.desc}`).join(' | ')}. İstek hiçbir pakete sığmıyorsa uygun=false. Fiyat yazma; fiyatı sistem ekler. aciklama: müşteriye 1-2 cümlelik, bu paketin ihtiyacını nasıl karşıladığını anlatan Türkçe metin.`,
    prompt: `Müşteri ihtiyacı: ${needs.summary || '-'}; sayfa: ${needs.pages ?? 'belirtilmedi'}; istenen bölümler: ${(needs.feats || []).join(', ') || '-'}; bakım istiyor: ${needs.maintenance ? 'evet' : 'hayır'}.`,
    schema: OFFER_SCHEMA,
  });
  const p = s.packages.find(x => x.id === r.paket_id);
  if (!r.uygun || !p) { handoff(l.id, 'kaan', 'Kapsam tanımlı paketlere uymuyor', `İhtiyaç: ${needs.summary}\nKaan: ${r.gerekce}`); return true; }
  if (!(p.price >= s.priceMin && p.price <= s.priceMax)) { handoff(l.id, 'kaan', 'Paket fiyatı 2.000–8.000 TL sınırı dışında', `${p.name}: ${p.price}`); return true; }
  const text = `${l.name} için ön teklif\n\n${r.aciklama}\n\nPaket: ${p.name}, ${money(p.price)} ${s.currency} (${s.vat})\nKapsam: ${p.desc}\nTeslim süresi: içerik tesliminden sonra yaklaşık ${s.deliveryDays} iş günü (kesin tarih anlaşmada belirlenir)\nRevizyon: ${s.revisions} tur\nÖdeme: ${s.payment}\nHosting/bakım: ${s.maintenance}\n\nBu bir ön tekliftir; uygun bulursanız yazılı teklif ve sözleşme gönderirim.\n— ${s.senderName}`;
  const o = run("INSERT INTO offers (lead_id, package_id, package_name, price, currency, vat, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'Onay bekliyor', ?)", l.id, p.id, p.name, p.price, s.currency, s.vat, text, now());
  touchLead(l.id, { stage: 'teklif_onayda', next_step: 'Teklif onayın' });
  draftOut('teklif', l, 'kaan', text, [`Fiyat kontrolü: ${money(p.price)} ${s.currency}, ${money(s.priceMin)}–${money(s.priceMax)} aralığında. Gerekçe: ${r.gerekce}`], { offerId: Number(o.lastInsertRowid) });
  say('kaan', 'Teklifi onayına bırakıyor', 'boss', true);
  return true;
}

const AGENTS = { arda, ceren, mert, zeynep, kaan };
export function startAgents() {
  for (const [name, fn] of Object.entries(AGENTS)) {
    (async () => {
      for (;;) {
        let worked = false;
        try { worked = await fn(); }
        catch (e) { status[name] = 'Hata: ' + e.message.slice(0, 80); audit(name, null, 'Hata: ' + e.message); act(name, 'Hata oluştu'); await sleep(15000); }
        await sleep(worked ? 1500 : 4000);
      }
    })();
  }
  const cleanup = () => {
    const s = getSettings();
    const closed = all("SELECT id, stage, updated_at FROM leads WHERE deleted = 0 AND stage IN ('elendi','kapandi','ret')");
    for (const l of closed) {
      const days = l.stage === 'elendi' ? Math.min(30, s.retentionDays) : s.retentionDays;
      if (Date.now() - new Date(l.updated_at).getTime() > days * 86400e3) wipeLead(l.id, `Saklama süresi (${days} gün) doldu`);
    }
  };
  cleanup(); setInterval(cleanup, 6 * 3600e3);
  setInterval(() => { try { autoDiscover(); } catch (e) { audit('arda', null, 'Otomatik keşif hatası: ' + e.message); } }, 30000);
}

export const PROVINCES = ['İstanbul', 'Ankara', 'İzmir', 'Bursa', 'Antalya', 'Konya', 'Adana', 'Şanlıurfa', 'Gaziantep', 'Kocaeli',
  'Mersin', 'Diyarbakır', 'Hatay', 'Manisa', 'Kayseri', 'Samsun', 'Balıkesir', 'Kahramanmaraş', 'Van', 'Aydın', 'Denizli',
  'Sakarya', 'Tekirdağ', 'Muğla', 'Eskişehir', 'Mardin', 'Malatya', 'Trabzon', 'Erzurum', 'Ordu', 'Afyonkarahisar', 'Sivas',
  'Tokat', 'Adıyaman', 'Zonguldak', 'Kütahya', 'Elazığ', 'Batman', 'Çorum', 'Osmaniye', 'Şırnak', 'Çanakkale', 'Isparta',
  'Ağrı', 'Giresun', 'Yozgat', 'Edirne', 'Aksaray', 'Muş', 'Düzce', 'Kastamonu', 'Uşak', 'Kırklareli', 'Niğde', 'Rize',
  'Siirt', 'Bitlis', 'Amasya', 'Karaman', 'Bolu', 'Kırıkkale', 'Hakkari', 'Bingöl', 'Yalova', 'Kırşehir', 'Erzincan',
  'Karabük', 'Burdur', 'Sinop', 'Nevşehir', 'Bartın', 'Iğdır', 'Artvin', 'Çankırı', 'Gümüşhane', 'Kilis', 'Ardahan',
  'Tunceli', 'Bayburt', 'Bilecik', 'Kars'];
let lastAuto = 0;
export function nextDiscovery(s) {
  const sectors = s.sectors.length ? s.sectors : ['Kuaför'];
  const i = (s.discoverIdx || 0) % (sectors.length * PROVINCES.length);
  return { sector: sectors[i % sectors.length], city: PROVINCES[Math.floor(i / sectors.length)], idx: i };
}
function autoDiscover() {
  const s = getSettings();
  if (!s.autoDiscover) return;
  if (get("SELECT 1 AS x FROM jobs WHERE status IN ('bekliyor','calisiyor')")) return;
  if (Date.now() - lastAuto < 90000) return;
  const backlog = get("SELECT COUNT(*) AS n FROM leads WHERE deleted = 0 AND stage IN ('site_kontrol','iletisim_bekliyor','iletisim_kontrol','taslak_bekliyor','taslak_onayda')").n;
  if (backlog >= (s.maxBacklog || 15)) { status.arda = `Otomatik keşif: onay masan dolu (${backlog}), bekliyor`; return; }
  const today = new Date().toISOString().slice(0, 10);
  const addedToday = get("SELECT COUNT(*) AS n FROM leads WHERE created_at >= ?", today).n;
  if (addedToday >= (s.dailyLimit || 50)) { status.arda = `Otomatik keşif: günlük sınıra ulaşıldı (${addedToday})`; return; }
  const n = nextDiscovery(s);
  s.discoverIdx = n.idx + 1;
  saveSettings(s);
  run("INSERT INTO jobs (sector, city, max_results, source, status, created_at) VALUES (?, ?, ?, ?, 'bekliyor', ?)",
    n.sector, n.city, Math.max(5, Math.min(20, (s.maxBacklog || 15) - backlog)), placesReady() && s.autoSource === 'google' ? 'google' : 'osm', now());
  audit('arda', null, `Otomatik keşif: ${n.sector} · ${n.city} aranıyor.`);
  lastAuto = Date.now();
  bus.emit('change', { what: 'jobs' });
}
