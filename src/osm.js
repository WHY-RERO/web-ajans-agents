const UA = 'web-ajans-ajanlari/0.1 (yerel isletme arastirma araci)';
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

const SECTOR_TAGS = {
  'kuaför': ['shop=hairdresser', 'shop=beauty'], 'berber': ['shop=hairdresser'], 'güzellik': ['shop=beauty'],
  'diş': ['amenity=dentist', 'healthcare=dentist'], 'oto': ['shop=car_repair', 'shop=tyres', 'craft=car_repair'],
  'pastane': ['shop=pastry', 'shop=confectionery', 'shop=bakery'], 'fırın': ['shop=bakery'],
  'veteriner': ['amenity=veterinary'], 'terzi': ['shop=tailor', 'craft=tailor'], 'çiçek': ['shop=florist'],
  'kafe': ['amenity=cafe'], 'restoran': ['amenity=restaurant'], 'spor': ['leisure=fitness_centre'],
  'emlak': ['office=estate_agent'], 'eczane': ['amenity=pharmacy'], 'market': ['shop=convenience', 'shop=supermarket'],
  'nalbur': ['shop=hardware', 'shop=doityourself'], 'optik': ['shop=optician'], 'kuru temizleme': ['shop=dry_cleaning', 'shop=laundry'],
};
function tagsFor(sector) {
  const s = sector.toLocaleLowerCase('tr');
  const hit = Object.entries(SECTOR_TAGS).find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}

async function geocode(place) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=tr&q=${encodeURIComponent(place)}`;
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'tr' } });
  if (!r.ok) throw new Error(`Konum bulunamadı (Nominatim ${r.status})`);
  const [hit] = await r.json();
  if (!hit) throw new Error(`"${place}" haritada bulunamadı. Şehir ya da ilçe adını kontrol et.`);
  const [s, n, w, e] = hit.boundingbox.map(Number);
  return { bbox: `${s},${w},${n},${e}`, label: hit.display_name };
}

const first = (t, ...keys) => keys.map(k => t[k]).find(Boolean) || null;

export async function searchOSM(sector, city, maxResults = 20) {
  const { bbox } = await geocode(city);
  const tags = tagsFor(sector);
  const esc = s => s.replace(/["\\]/g, '');
  const filters = tags
    ? tags.map(t => { const [k, v] = t.split('='); return `nwr["${k}"="${v}"]["name"](${bbox});`; }).join('\n')
    : `nwr["name"~"${esc(sector)}",i]["shop"](${bbox});\nnwr["name"~"${esc(sector)}",i]["amenity"](${bbox});\nnwr["name"~"${esc(sector)}",i]["craft"](${bbox});`;
  const q = `[out:json][timeout:60];(\n${filters}\n);out center tags 300;`;
  let data = null, lastErr = '';
  for (let round = 0; round < 4 && !data; round++) {
    if (round) await new Promise(r => setTimeout(r, 5000 * 2 ** (round - 1)));
    for (const server of OVERPASS) {
      try {
        const r = await fetch(server, {
          method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(90000),
        });
        const text = await r.text();
        if (r.ok && text.trimStart().startsWith('{')) { data = JSON.parse(text); break; }
        lastErr = `${new URL(server).host} ${r.status}`;
      } catch (e) { lastErr = `${new URL(server).host} ${e.message}`; }
    }
  }
  if (!data) throw new Error(`OpenStreetMap sunucuları şu an yanıt vermiyor (${lastErr}). Biraz sonra tekrar dene.`);
  const out = (data.elements || []).map(el => {
    const t = el.tags || {};
    const addr = [t['addr:street'] && `${t['addr:street']} ${t['addr:housenumber'] || ''}`.trim(), t['addr:district'] || t['addr:suburb'], t['addr:city']].filter(Boolean).join(', ');
    return {
      placeId: `osm:${el.type}/${el.id}`,
      name: t.name,
      address: addr || city,
      website: first(t, 'website', 'contact:website', 'url'),
      phone: first(t, 'phone', 'contact:phone', 'contact:mobile', 'mobile'),
      status: t.disused || t['disused:shop'] ? 'CLOSED' : 'OPERATIONAL',
      mapsUrl: `https://www.openstreetmap.org/${el.type}/${el.id}`,
      type: sector,
    };
  });
  out.sort((a, b) => (b.phone ? 1 : 0) - (a.phone ? 1 : 0));
  return out.slice(0, maxResults);
}
