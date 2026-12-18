// Geometrie-hulpjes: afstanden en "ligt dit station langs de route?".
// Alles in een lokale platte projectie (equirectangular), ruim nauwkeurig genoeg
// voor afstanden tot enkele tientallen kilometers van de route.

const R = 6371.0088; // aardstraal in km
const toRad = (d) => (d * Math.PI) / 180;

export function haversine(a, b) {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

// Bouwt een index over de route zodat we per station snel de dichtstbijzijnde
// plek op de route vinden. route: [[lat, lon], ...]
export class RouteIndex {
  constructor(route, cellDeg = 0.05) {
    this.route = route;
    this.cellDeg = cellDeg;
    this.cum = [0]; // cumulatieve afstand (km) per routepunt
    for (let i = 1; i < route.length; i++) {
      this.cum.push(this.cum[i - 1] + haversine(route[i - 1], route[i]));
    }
    this.length = this.cum[this.cum.length - 1];
    this.grid = new Map();
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (let i = 0; i < route.length - 1; i++) {
      const [aLat, aLon] = route[i];
      const [bLat, bLon] = route[i + 1];
      const x0 = Math.floor(Math.min(aLon, bLon) / cellDeg);
      const x1 = Math.floor(Math.max(aLon, bLon) / cellDeg);
      const y0 = Math.floor(Math.min(aLat, bLat) / cellDeg);
      const y1 = Math.floor(Math.max(aLat, bLat) / cellDeg);
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const k = x + ':' + y;
          let arr = this.grid.get(k);
          if (!arr) this.grid.set(k, (arr = []));
          arr.push(i);
        }
      }
      minLat = Math.min(minLat, aLat, bLat); maxLat = Math.max(maxLat, aLat, bLat);
      minLon = Math.min(minLon, aLon, bLon); maxLon = Math.max(maxLon, aLon, bLon);
    }
    this.bbox = [minLat, minLon, maxLat, maxLon];
  }

  // Dichtstbijzijnde punt op de route binnen maxKm.
  // Geeft {dist, along} terug (beide km) of null.
  nearest(lat, lon, maxKm) {
    const cd = this.cellDeg;
    const dLatCells = Math.ceil(maxKm / 111 / cd);
    const cosLat = Math.max(0.2, Math.cos(toRad(lat)));
    const dLonCells = Math.ceil(maxKm / (111 * cosLat) / cd);
    const cx = Math.floor(lon / cd);
    const cy = Math.floor(lat / cd);
    let best = null;
    const seen = new Set();
    for (let x = cx - dLonCells; x <= cx + dLonCells; x++) {
      for (let y = cy - dLatCells; y <= cy + dLatCells; y++) {
        const segs = this.grid.get(x + ':' + y);
        if (!segs) continue;
        for (const i of segs) {
          if (seen.has(i)) continue;
          seen.add(i);
          const r = this._segDist(lat, lon, i);
          if (!best || r.dist < best.dist) best = r;
        }
      }
    }
    if (!best || best.dist > maxKm) return null;
    return best;
  }

  _segDist(lat, lon, i) {
    const a = this.route[i];
    const b = this.route[i + 1];
    const kx = 111.32 * Math.cos(toRad(lat));
    const ky = 110.574;
    const ax = (a[1] - lon) * kx, ay = (a[0] - lat) * ky;
    const bx = (b[1] - lon) * kx, by = (b[0] - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy;
    const dist = Math.sqrt(px * px + py * py);
    const segLen = this.cum[i + 1] - this.cum[i];
    return { dist, along: this.cum[i] + t * segLen };
  }

  // Een uitgedunde versie van de route (punten om de ~stepKm), handig voor queries.
  sample(stepKm) {
    const out = [this.route[0]];
    let last = 0;
    for (let i = 1; i < this.route.length; i++) {
      if (this.cum[i] - last >= stepKm) {
        out.push(this.route[i]);
        last = this.cum[i];
      }
    }
    const end = this.route[this.route.length - 1];
    if (out[out.length - 1] !== end) out.push(end);
    return out;
  }
}

export function fmtKm(km) {
  if (km < 1) return Math.round(km * 1000) + ' m';
  if (km < 10) return km.toFixed(1).replace('.', ',') + ' km';
  return Math.round(km) + ' km';
}

export function fmtDuration(sec) {
  const m = Math.round(sec / 60);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h === 0) return mm + ' min';
  return h + ' u ' + String(mm).padStart(2, '0') + ' min';
}
