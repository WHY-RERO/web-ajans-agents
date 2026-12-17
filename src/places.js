export const placesReady = () => !!process.env.GOOGLE_PLACES_API_KEY;

const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.websiteUri',
  'places.nationalPhoneNumber', 'places.internationalPhoneNumber', 'places.businessStatus',
  'places.googleMapsUri', 'places.primaryTypeDisplayName', 'nextPageToken',
].join(',');

export async function searchPlaces(query, maxResults = 20) {
  const out = [];
  let pageToken;
  while (out.length < maxResults) {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': process.env.GOOGLE_PLACES_API_KEY,
        'X-Goog-FieldMask': FIELDS,
      },
      body: JSON.stringify({ textQuery: query, languageCode: 'tr', regionCode: 'TR', pageSize: 20, ...(pageToken ? { pageToken } : {}) }),
    });
    if (!res.ok) throw new Error(`Places API hatası ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    out.push(...(data.places || []));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return out.slice(0, maxResults).map(p => ({
    placeId: p.id,
    name: p.displayName?.text || '',
    address: p.formattedAddress || '',
    website: p.websiteUri || null,
    phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null,
    status: p.businessStatus || 'UNKNOWN',
    mapsUrl: p.googleMapsUri || null,
    type: p.primaryTypeDisplayName?.text || '',
  }));
}
