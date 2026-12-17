const TR = { ç: 'c', ğ: 'g', ı: 'i', i: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };
const GENERIC = new Set(['ve', 'ile', 'ltd', 'sti', 'şti', 'san', 'tic', 'a.ş', 'aş', 'limited', 'şirketi', 'sirketi', 'the']);

function words(name) {
  return name.toLocaleLowerCase('tr').replace(/[çğıiöşüâîû]/g, c => TR[c] || c)
    .replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter(w => w && !GENERIC.has(w));
}
export function candidates(name) {
  const w = words(name).slice(0, 4);
  if (!w.length) return [];
  const stems = new Set([w.join(''), w.join('-'), w.slice(0, 2).join(''), w.slice(0, 2).join('-')]);
  const out = [];
  for (const s of stems) if (s.length >= 4) for (const tld of ['.com', '.com.tr', '.net']) out.push(s + tld);
  return [...new Set(out)].slice(0, 12);
}

async function probe(domain, nameWords, cityWord) {
  for (const url of [`https://${domain}`, `https://www.${domain}`, `http://${domain}`]) {
    try {
      const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Mozilla/5.0 (site-kontrol)' } });
      if (!r.ok) continue;
      const html = (await r.text()).slice(0, 200000).toLocaleLowerCase('tr');
      const parked = /(domain (is )?for sale|satılık alan adı|bu alan adı satılık|parked|sedoparking|hostinger.*coming soon|yapım aşamasında)/.test(html);
      const plain = html.replace(/[çğıiöşüâîû]/g, c => TR[c] || c);
      const all = nameWords.every(w => plain.includes(w));
      const strong = all && (nameWords.length >= 2 || (!!cityWord && plain.includes(cityWord)));
      return { domain, url: r.url, parked, match: strong, weak: all && !strong };
    } catch {  }
  }
  return null;
}

export async function localSiteCheck(name, city = '') {
  const list = candidates(name), nameWords = words(name), cityWord = words(city)[0] || '';
  const found = [];
  for (const d of list) { const r = await probe(d, nameWords, cityWord); if (r) found.push(r); }
  const own = found.find(f => f.match && !f.parked);
  if (own) return { status: 'var', detail: `Alan adı denemesinde işletmeye ait görünen site bulundu: ${own.url}` };
  const tried = list.join(', ') || '—';
  const other = found.filter(f => !f.match || f.parked).map(f => f.domain + (f.parked ? ' (park edilmiş)' : f.weak ? ' (OLASI SİTE, kendin kontrol et)' : ' (başka işletme)'));
  return { status: 'dogrulanmadi', detail: `Kaynak kaydında site yok. Denenen alan adları: ${tried}. ${other.length ? 'Açılan ama bu işletmeye ait olmayanlar: ' + other.join(', ') + '. ' : 'Hiçbiri bu işletmeye ait değil. '}İnternet araması yapılmadığı için kesin değil.` };
}
