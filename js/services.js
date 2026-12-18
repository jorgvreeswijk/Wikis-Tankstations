// Externe diensten: adres zoeken, route berekenen en DKV-stations ophalen.
// Alles werkt vanuit de browser, zonder API-key, zodat de app op GitHub Pages draait.

const PHOTON = 'https://photon.komoot.io';
const ROUTERS = [
  'https://router.project-osrm.org/route/v1/driving/',
  'https://routing.openstreetmap.de/routed-car/route/v1/driving/',
];

async function fetchJson(url, opts = {}, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

// ---------- Adressen ----------

function photonLabel(p) {
  const parts = [];
  const street = p.street ? p.street + (p.housenumber ? ' ' + p.housenumber : '') : '';
  if (p.name && p.name !== street) parts.push(p.name);
  if (street) parts.push(street);
  const place = p.city || p.town || p.village || p.district || p.county;
  if (place && place !== p.name) parts.push(place);
  if (p.country && p.countrycode !== 'NL') parts.push(p.country);
  return parts.join(', ') || p.name || 'Onbekende plek';
}

export async function geocode(q, bias) {
  const params = new URLSearchParams({ q, limit: '6' });
  if (bias) {
    params.set('lat', bias[0].toFixed(4));
    params.set('lon', bias[1].toFixed(4));
  }
  let data;
  try {
    data = await fetchJson(`${PHOTON}/api/?${params}`, {}, 8000);
  } catch {
    // Photon hapert soms even; één keer opnieuw proberen.
    await new Promise((r) => setTimeout(r, 700));
    data = await fetchJson(`${PHOTON}/api/?${params}`, {}, 10000);
  }
  const seen = new Set();
  const out = [];
  for (const f of data.features || []) {
    const label = photonLabel(f.properties);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push({
      label,
      type: f.properties.osm_value,
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
    });
  }
  return out;
}

export async function reverseGeocode(lat, lon) {
  try {
    const data = await fetchJson(`${PHOTON}/reverse?lat=${lat}&lon=${lon}`, {}, 8000);
    const f = data.features && data.features[0];
    return f ? photonLabel(f.properties) : null;
  } catch {
    return null;
  }
}

// ---------- Route ----------

export async function route(points) {
  const coords = points.map((p) => `${p[1].toFixed(6)},${p[0].toFixed(6)}`).join(';');
  let lastErr;
  for (const [i, base] of ROUTERS.entries()) {
    try {
      const data = await fetchJson(
        `${base}${coords}?overview=full&geometries=geojson&steps=false`,
        {},
        i === 0 ? 12000 : 25000
      );
      if (data.code !== 'Ok' || !data.routes || !data.routes.length) {
        throw new Error(data.message || 'Geen route gevonden');
      }
      const r = data.routes[0];
      return {
        coords: r.geometry.coordinates.map((c) => [c[1], c[0]]),
        distance: r.distance / 1000,
        duration: r.duration,
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('Route mislukt');
}
