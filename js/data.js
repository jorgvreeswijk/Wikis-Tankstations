// DKV-stationsdata: statische kaartvakken die de GitHub Action bijwerkt.

export const FLAG_LABELS = {
  truck: 'Vrachtwagen',
  largeTruck: 'Grote vrachtwagen',
  h24: '24 uur open',
  adblue: 'AdBlue-pomp',
  truckDiesel: 'Truckdiesel',
  diesel: 'Diesel',
  petrol: 'Benzine',
  lng: 'LNG',
  cng: 'CNG',
  lpg: 'LPG',
  hvo: 'HVO',
  hydrogen: 'Waterstof',
  motorway: 'Aan de snelweg',
  truckParking: 'Truckparking',
  secureParking: 'Beveiligd parkeren',
  truckStop: 'Truckstop',
  shower: 'Douche',
  food: 'Eten',
  shop: 'Shop',
  truckWash: 'Truckwash',
  highFlow: 'Hogedrukpomp',
  appAndGo: 'DKV App & Go',
};

// Korte labels voor in de lijst.
export const FLAG_SHORT = {
  h24: '24/7',
  truck: 'Truck',
  adblue: 'AdBlue',
  motorway: 'Snelweg',
  shower: 'Douche',
  truckParking: 'Parking',
  lng: 'LNG',
  hvo: 'HVO',
};

export const COUNTRY = {
  NL: 'Nederland', BE: 'België', DE: 'Duitsland', FR: 'Frankrijk', LU: 'Luxemburg',
  ES: 'Spanje', PT: 'Portugal', IT: 'Italië', AT: 'Oostenrijk', CH: 'Zwitserland',
  GB: 'Verenigd Koninkrijk', IE: 'Ierland', DK: 'Denemarken', SE: 'Zweden', NO: 'Noorwegen',
  FI: 'Finland', PL: 'Polen', CZ: 'Tsjechië', SK: 'Slowakije', HU: 'Hongarije',
  SI: 'Slovenië', HR: 'Kroatië', RO: 'Roemenië', BG: 'Bulgarije', GR: 'Griekenland',
  TR: 'Turkije', EE: 'Estland', LV: 'Letland', LT: 'Litouwen', RS: 'Servië',
  BA: 'Bosnië', MK: 'Noord-Macedonië', AD: 'Andorra', LI: 'Liechtenstein', MA: 'Marokko',
  UA: 'Oekraïne', MD: 'Moldavië', BY: 'Belarus', GE: 'Georgië', AZ: 'Azerbeidzjan',
  ME: 'Montenegro', AL: 'Albanië', XK: 'Kosovo', MC: 'Monaco', SM: 'San Marino',
};

const SMALL_WORDS = new Set(['DE', 'DEN', 'DER', 'DIE', 'DAS', 'LA', 'LE', 'LES', 'DU', 'DI', 'DEL', 'EL', 'VAN', 'HET', 'AUX', 'AM', 'AN', 'ZUM', 'AUF', 'TOP', 'VIA', 'OIL', 'GAS', 'SUD', 'NORD', 'EST', 'OST', 'WEST']);

// "SHELL Station" -> "Shell", "Station CEPSA MOEVE Ibi" -> "Cepsa Moeve Ibi"
export function prettyName(raw) {
  const words = (raw || '')
    .split(/\s+/)
    .filter((w) => w && !/^station$/i.test(w))
    .map((w) => {
      if (/^[A-ZÀ-Þ'!&-]{4,}$/.test(w) || SMALL_WORDS.has(w)) return w.charAt(0) + w.slice(1).toLowerCase();
      return w;
    });
  return words.join(' ') || 'DKV-station';
}

function titleCase(s) {
  if (!s) return '';
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-/(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}

export class StationData {
  constructor(base = 'data/') {
    this.base = base;
    this.meta = null;
    this.tiles = new Map(); // key -> Promise<Station[]>
  }

  async init() {
    const res = await fetch(this.base + 'meta.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error('Stationsdata niet gevonden');
    this.meta = await res.json();
    this.flagBits = {};
    this.meta.flags.forEach((f, i) => (this.flagBits[f] = 1 << i));
    return this.meta;
  }

  tileKey(lat, lon) {
    const d = this.meta.tileDeg;
    return `${Math.floor(lat / d)}_${Math.floor(lon / d)}`;
  }

  keysForBBox(minLat, minLon, maxLat, maxLon) {
    const d = this.meta.tileDeg;
    const keys = [];
    for (let y = Math.floor(minLat / d); y <= Math.floor(maxLat / d); y++) {
      for (let x = Math.floor(minLon / d); x <= Math.floor(maxLon / d); x++) {
        const k = `${y}_${x}`;
        if (this.meta.tiles[k]) keys.push(k);
      }
    }
    return keys;
  }

  loadTile(key) {
    if (!this.tiles.has(key)) {
      const p = fetch(`${this.base}tiles/${key}.json?v=${encodeURIComponent(this.meta.updated)}`)
        .then((r) => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then((rows) => rows.map((r) => this._row(r)))
        .catch((e) => {
          this.tiles.delete(key);
          throw e;
        });
      this.tiles.set(key, p);
    }
    return this.tiles.get(key);
  }

  async load(keys) {
    const parts = await Promise.all([...new Set(keys)].map((k) => this.loadTile(k)));
    return parts.flat();
  }

  _row([id, lat, lon, name, street, zip, city, country, flags]) {
    return {
      id, lat, lon, flags,
      rawName: name,
      name: prettyName(name),
      street: titleCase(street),
      zip,
      city: titleCase(city),
      country,
    };
  }

  has(station, flag) {
    return (station.flags & this.flagBits[flag]) !== 0;
  }

  matches(station, mask) {
    return (station.flags & mask) === mask;
  }

  maskFor(flags) {
    let m = 0;
    for (const f of flags) m |= this.flagBits[f] || 0;
    return m;
  }
}
