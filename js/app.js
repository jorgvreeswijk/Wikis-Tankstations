import { RouteIndex, haversine, fmtKm, fmtDuration } from './geo.js';
import { geocode, reverseGeocode, route as fetchRoute } from './services.js';
import { StationData, FLAG_LABELS, FLAG_SHORT, COUNTRY } from './data.js';

/* global L */

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = (id, cls = '') => `<svg class="icon ${cls}"><use href="#i-${id}"/></svg>`;
const isMobile = () => matchMedia('(max-width: 767.98px)').matches;

const store = {
  get(k, d) {
    try { const v = localStorage.getItem('wt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem('wt.' + k, JSON.stringify(v)); } catch { /* privé-modus */ } },
};

// Filters die altijd zichtbaar zijn; de rest zit achter "Meer".
const MAIN_FILTERS = ['truck', 'h24', 'adblue', 'motorway', 'truckParking', 'shower'];
const MORE_FILTERS = ['largeTruck', 'highFlow', 'truckDiesel', 'secureParking', 'truckStop', 'food', 'shop',
  'truckWash', 'lng', 'cng', 'lpg', 'hvo', 'hydrogen', 'petrol', 'appAndGo'];
const BADGE_FLAGS = ['h24', 'truck', 'adblue', 'motorway', 'truckParking', 'shower', 'lng', 'hvo'];
const MAX_CORRIDOR = 10;
const PAGE = 50;
const BROWSE_MIN_ZOOM = 9;

const state = {
  tab: store.get('tab', 'route'),
  corridor: store.get('corridor', 2),
  radius: store.get('radius', 10),
  filters: new Set(store.get('filters', [])),
  showMore: false,
  from: null, // {label, lat, lon, me?}
  to: null,
  me: null,
  route: null, // {coords, distance, duration, index, candidates}
  results: [],
  shown: PAGE,
  view: 'browse', // browse | route | near | detail
  selected: null,
  sheet: 'peek',
};

const data = new StationData('data/');

// ---------------------------------------------------------------- kaart

const map = L.map('map', { zoomControl: false, preferCanvas: true, worldCopyJump: true, zoomSnap: 0.5 });
const lastView = store.get('view', null);
map.setView(lastView ? [lastView[0], lastView[1]] : [50.5, 8], lastView ? lastView[2] : 5);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · stations: DKV',
}).addTo(map);

const canvas = L.canvas({ padding: 0.3, tolerance: 6 });
const routeLayer = L.layerGroup().addTo(map);
const stationLayer = L.layerGroup().addTo(map);
const meLayer = L.layerGroup().addTo(map);
let markers = new Map();
let selectedRing = null;

function stationStyle(kind) {
  const primary = '#3b82f6';
  if (kind === 'browse') return { radius: 6, color: '#fff', weight: 1.5, fillColor: primary, fillOpacity: 0.9 };
  return { radius: 7, color: '#fff', weight: 2, fillColor: primary, fillOpacity: 1 };
}

function drawStations(list, kind) {
  stationLayer.clearLayers();
  markers = new Map();
  const style = stationStyle(kind);
  for (const s of list) {
    const m = L.circleMarker([s.lat, s.lon], { ...style, renderer: canvas });
    m.on('click', () => selectStation(s, { fromMap: true }));
    m.bindTooltip(esc(s.name), { direction: 'top', offset: [0, -6] });
    m.addTo(stationLayer);
    markers.set(s.id, m);
  }
  highlightMarker();
}

function highlightMarker() {
  if (selectedRing) { map.removeLayer(selectedRing); selectedRing = null; }
  const s = state.selected;
  if (!s) return;
  selectedRing = L.circleMarker([s.lat, s.lon], {
    radius: 12, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, renderer: canvas, interactive: false,
  }).addTo(map);
}

function mapPadding() {
  if (isMobile()) {
    return { paddingTopLeft: [24, 40], paddingBottomRight: [64, sheetHeights().half + 40] };
  }
  return { paddingTopLeft: [32, 32], paddingBottomRight: [72, 32] };
}

map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', [+c.lat.toFixed(4), +c.lng.toFixed(4), map.getZoom()]);
  if (state.view === 'browse') scheduleBrowse();
});

map.on('contextmenu', async (e) => {
  const { lat, lng } = e.latlng;
  setTab('route');
  setPlace('to', { label: `${lat.toFixed(4)}, ${lng.toFixed(4)}`, lat, lon: lng });
  toast('Bestemming gekozen op de kaart');
  runRoute();
  const label = await reverseGeocode(lat, lng);
  if (label && state.to && state.to.lat === lat) {
    state.to.label = label;
    $('#in-to').value = label;
    saveRoute();
  }
});

// ---------------------------------------------------------------- mijn locatie

function drawMe() {
  meLayer.clearLayers();
  if (!state.me) return;
  L.marker(state.me, {
    icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
    interactive: false,
    keyboard: false,
  }).addTo(meLayer);
}

function locate({ quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      if (!quiet) toast('Je browser kan je locatie niet bepalen', true);
      return reject(new Error('geen geolocatie'));
    }
    $('#btn-locate').classList.add('active');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        state.me = [pos.coords.latitude, pos.coords.longitude];
        drawMe();
        resolve(state.me);
      },
      (err) => {
        $('#btn-locate').classList.remove('active');
        if (!quiet) {
          toast(err.code === 1
            ? 'Geen toegang tot je locatie. Sta locatie toe in je browser, of vul een vertrekpunt in.'
            : 'Locatie bepalen lukte niet. Probeer het opnieuw.', true);
        }
        reject(err);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
  });
}

// ---------------------------------------------------------------- mobiel paneel

const panel = $('#panel');

// Op mobiel klapt het formulier in tot één regel zodra er resultaten zijn,
// zodat de lijst ruimte krijgt. Tikken op de regel klapt het weer uit.
function updateCompact() {
  const compact = isMobile() && !state.editing &&
    (state.view === 'near' || state.view === 'detail' || (state.view === 'route' && !!state.route));
  panel.classList.toggle('compact', compact);
  panel.classList.toggle('detail-mode', state.view === 'detail');
  const showBar = state.tab === 'route' && !!state.route && !!state.to;
  $('#route-bar').hidden = !showBar;
  if (showBar) {
    $('#rb-from').textContent = state.from ? (state.from.me ? 'Mijn locatie' : state.from.label.split(', ')[0]) : 'Mijn locatie';
    $('#rb-to').textContent = state.to.label.split(', ')[0];
  }
}

function sheetHeights() {
  const full = panel.offsetHeight;
  let peek;
  if (panel.classList.contains('detail-mode') && isMobile()) {
    peek = 200;
  } else if (panel.classList.contains('compact')) {
    const sum = $('#summary');
    peek = $('#panel-body').offsetTop + (sum.hidden ? 0 : sum.offsetHeight) + 8;
  } else {
    const opts = state.tab === 'route' ? $('#row-corridor') : $('#row-radius');
    peek = (opts ? opts.offsetTop : 240) - 2;
  }
  peek = Math.min(full, peek);
  const half = Math.max(peek + 140, Math.round(window.innerHeight * 0.6));
  return { peek, half: Math.min(half, full), full };
}

function setSheet(name) {
  state.sheet = name;
  updateCompact();
  if (!isMobile()) return;
  panel.style.setProperty('--sheet-visible', sheetHeights()[name] + 'px');
}

(function sheetDrag() {
  let startY = 0, startVisible = 0, dragging = false, moved = false, lastY = 0, lastT = 0, v = 0;
  const head = $('#panel-head');
  const handle = $('#sheet-handle');

  function down(e) {
    if (!isMobile()) return;
    if (e.target.closest('input, button, a, .suggest, .seg, .chips')) return;
    dragging = true; moved = false;
    startY = lastY = e.clientY; lastT = performance.now(); v = 0;
    startVisible = sheetHeights()[state.sheet];
    panel.classList.add('dragging');
  }
  function move(e) {
    if (!dragging) return;
    const dy = e.clientY - startY;
    if (Math.abs(dy) > 4) moved = true;
    const now = performance.now();
    v = (e.clientY - lastY) / Math.max(1, now - lastT);
    lastY = e.clientY; lastT = now;
    const h = sheetHeights();
    const vis = Math.max(h.peek - 40, Math.min(h.full, startVisible - dy));
    panel.style.setProperty('--sheet-visible', vis + 'px');
  }
  function up(e) {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove('dragging');
    const h = sheetHeights();
    if (!moved) {
      setSheet(state.sheet === 'peek' ? 'half' : state.sheet === 'half' ? 'full' : 'half');
      return;
    }
    const vis = startVisible - (e.clientY - startY);
    let target;
    if (v < -0.5) target = vis > h.half ? 'full' : 'half';
    else if (v > 0.5) target = vis < h.half ? 'peek' : 'half';
    else {
      target = ['peek', 'half', 'full'].reduce((a, b) => (Math.abs(h[a] - vis) < Math.abs(h[b] - vis) ? a : b));
    }
    setSheet(target);
  }
  for (const el of [handle, head]) el.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('resize', () => setSheet(state.sheet));
})();

// ---------------------------------------------------------------- toast

let toastTimer;
function toast(msg, error = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', !!error);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), error ? 5000 : 3000);
}

// ---------------------------------------------------------------- navigatie-links

const ll = (p) => `${(+p.lat).toFixed(6)},${(+p.lon).toFixed(6)}`;

function gmapsUrl({ origin, destination, waypoints = [] }) {
  const q = new URLSearchParams({ api: '1', travelmode: 'driving', destination: ll(destination) });
  if (origin && !origin.me) q.set('origin', ll(origin));
  if (waypoints.length) q.set('waypoints', waypoints.map(ll).join('|'));
  return 'https://www.google.com/maps/dir/?' + q.toString().replace(/%2C/g, ',').replace(/%7C/g, '|');
}

function navUrlFor(s) {
  if (state.route && state.to) {
    return gmapsUrl({ origin: state.from, destination: state.to, waypoints: [s] });
  }
  return gmapsUrl({ destination: s });
}

// ---------------------------------------------------------------- filters & opties

function renderChips() {
  const el = $('#chips');
  const list = state.showMore ? [...MAIN_FILTERS, ...MORE_FILTERS] : MAIN_FILTERS;
  const hiddenActive = state.showMore ? 0 : [...state.filters].filter((f) => !MAIN_FILTERS.includes(f)).length;
  el.innerHTML =
    list.map((f) => `<button class="chip" data-f="${f}" aria-pressed="${state.filters.has(f)}">${esc(FLAG_LABELS[f])}</button>`).join('') +
    `<button class="chip more" id="chip-more" aria-expanded="${state.showMore}">${state.showMore ? 'Minder' : 'Meer filters'}${hiddenActive ? ` (${hiddenActive})` : ''}</button>`;
}

$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  if (b.id === 'chip-more') { state.showMore = !state.showMore; renderChips(); setSheet(state.sheet); return; }
  const f = b.dataset.f;
  state.filters.has(f) ? state.filters.delete(f) : state.filters.add(f);
  store.set('filters', [...state.filters]);
  renderChips();
  refresh();
});

function bindSeg(sel, key) {
  const el = $(sel);
  const sync = () => el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === state[key])));
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    state[key] = +b.dataset.v;
    store.set(key, state[key]);
    sync();
    refresh();
  });
  sync();
}
bindSeg('#seg-corridor', 'corridor');
bindSeg('#seg-radius', 'radius');

function filterMask() { return data.meta ? data.maskFor(state.filters) : 0; }

// Opnieuw tonen na een filterwijziging, zonder alles opnieuw op te halen.
function refresh() {
  if (state.view === 'detail') state.view = state.prevView || 'browse';
  if (state.view === 'route' && state.route) showRouteResults();
  else if (state.view === 'near' && state.nearCandidates) showNearResults();
  else if (state.view === 'browse') browse();
}

// ---------------------------------------------------------------- tabs

function setTab(tab) {
  state.tab = tab;
  store.set('tab', tab);
  $('#tab-route').setAttribute('aria-selected', String(tab === 'route'));
  $('#tab-near').setAttribute('aria-selected', String(tab === 'near'));
  $('#route-form').hidden = tab !== 'route';
  $('#near-form').hidden = tab !== 'near';
  $('#row-corridor').hidden = tab !== 'route';
  $('#row-radius').hidden = tab !== 'near';
  setSheet(state.sheet);
}

$('#tab-route').addEventListener('click', () => {
  setTab('route');
  if (state.route) { state.view = 'route'; showRouteResults(); fitRoute(); }
  else { state.view = 'browse'; browse(); }
});
$('#tab-near').addEventListener('click', () => { setTab('near'); runNear(); });
$('#btn-near').addEventListener('click', () => runNear());

// ---------------------------------------------------------------- invoervelden

const recent = () => store.get('recent', []);
function addRecent(p) {
  if (!p || p.me) return;
  const list = recent().filter((r) => r.label !== p.label);
  list.unshift({ label: p.label, lat: p.lat, lon: p.lon });
  store.set('recent', list.slice(0, 6));
}

function setPlace(which, p) {
  state[which] = p;
  const input = $(which === 'from' ? '#in-from' : '#in-to');
  input.value = p ? (p.me ? 'Mijn locatie' : p.label) : '';
  input.classList.toggle('is-me', !!(p && p.me));
  input.closest('.field').classList.toggle('has-value', !!input.value);
}

function saveRoute() {
  store.set('route', { from: state.from, to: state.to });
}

function setupAutocomplete(which) {
  const input = $(which === 'from' ? '#in-from' : '#in-to');
  const list = $(which === 'from' ? '#sug-from' : '#sug-to');
  let items = [];
  let active = -1;
  let timer;
  let seq = 0;

  function render(entries, head) {
    items = entries;
    active = -1;
    if (!entries.length) { list.hidden = true; list.innerHTML = ''; return; }
    list.innerHTML =
      (head ? `<li class="s-head">${esc(head)}</li>` : '') +
      entries.map((it, i) => `<li role="option" data-i="${i}" aria-selected="false">${icon(it.icon || 'pin')}<div><div class="s-main">${esc(it.main)}</div>${it.sub ? `<div class="s-sub">${esc(it.sub)}</div>` : ''}</div></li>`).join('');
    list.hidden = false;
  }

  function showDefaults() {
    const entries = [];
    if (which === 'from') entries.push({ main: 'Mijn locatie', icon: 'locate', place: { label: 'Mijn locatie', me: true } });
    for (const r of recent()) {
      const [main, ...rest] = r.label.split(', ');
      entries.push({ main, sub: rest.join(', '), icon: 'history', place: r });
    }
    render(entries);
  }

  async function search(q) {
    const my = ++seq;
    try {
      const c = map.getCenter();
      const res = await geocode(q, state.me || [c.lat, c.lng]);
      if (my !== seq || document.activeElement !== input) return;
      render(res.map((r) => {
        const [main, ...rest] = r.label.split(', ');
        return { main, sub: rest.join(', '), place: r };
      }));
    } catch {
      if (my === seq) render([{ main: 'Zoeken lukt nu niet', sub: 'Controleer je verbinding', icon: 'x', place: null }]);
    }
  }

  function choose(i) {
    const it = items[i];
    if (!it || !it.place) return;
    list.hidden = true;
    setPlace(which, it.place);
    if (which === 'to') addRecent(it.place);
    input.blur();
    if (which === 'from' && !state.to) { $('#in-to').focus(); return; }
    runRoute();
  }

  input.addEventListener('focus', () => {
    if (input.classList.contains('is-me')) input.select();
    if (!state.editing || state.sheet !== 'full') openEditor(null);
    if (!input.value.trim() || input.classList.contains('is-me')) showDefaults();
  });
  input.addEventListener('input', () => {
    input.classList.remove('is-me');
    input.closest('.field').classList.toggle('has-value', !!input.value);
    state[which] = null;
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { showDefaults(); return; }
    timer = setTimeout(() => search(q), 220);
  });
  input.addEventListener('keydown', async (e) => {
    const lis = [...list.querySelectorAll('li[data-i]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!lis.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length;
      lis.forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0) return choose(active);
      if (items.length && items[0].place) return choose(0);
      const q = input.value.trim();
      if (q.length >= 2) {
        clearTimeout(timer);
        await search(q);
        if (items.length && items[0].place) choose(0);
      }
    } else if (e.key === 'Escape') {
      list.hidden = true;
    }
  });
  let prev = null;
  input.addEventListener('focus', () => { prev = state[which]; });
  input.addEventListener('blur', () => setTimeout(() => {
    list.hidden = true;
    // Niets gekozen: vorige waarde terugzetten.
    if (!state[which] && prev && document.activeElement !== input) setPlace(which, prev);
    const active = document.activeElement;
    if (active && (active.id === 'in-from' || active.id === 'in-to')) return;
    // iOS laat de pagina soms verschoven staan als het toetsenbord sluit.
    resetScroll();
    if (state.editing) {
      state.editing = false;
      setSheet(state.view === 'browse' ? 'peek' : 'half');
    }
  }, 180));
  list.addEventListener('pointerdown', (e) => e.preventDefault());
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) choose(+li.dataset.i);
  });
}
setupAutocomplete('from');
setupAutocomplete('to');

document.querySelectorAll('.field .clear').forEach((b) =>
  b.addEventListener('click', () => {
    const which = b.dataset.clear;
    setPlace(which, null);
    if (which === 'to') {
      clearRoute();
    }
    $(which === 'from' ? '#in-from' : '#in-to').focus();
  })
);

$('#btn-swap').addEventListener('click', () => {
  const from = state.from && !state.from.me ? state.from : null;
  const to = state.to;
  if (!to) return;
  setPlace('from', to);
  setPlace('to', from || null);
  if (!from) {
    // Van "mijn locatie" naar X wordt: van X naar mijn locatie.
    state.to = state.me ? { label: 'Mijn locatie', lat: state.me[0], lon: state.me[1], me: true } : null;
    if (!state.to) { $('#in-to').focus(); return; }
    $('#in-to').value = 'Mijn locatie';
    $('#in-to').classList.add('is-me');
    $('#in-to').closest('.field').classList.add('has-value');
  }
  runRoute();
});

$('#route-form').addEventListener('submit', (e) => { e.preventDefault(); runRoute(); });

// ---------------------------------------------------------------- route

function clearRoute() {
  state.route = null;
  routeLayer.clearLayers();
  store.set('route', null);
  state.view = 'browse';
  updateUrl();
  browse();
}

async function resolveFrom() {
  if (state.from && !state.from.me) return state.from;
  const txt = $('#in-from').value.trim();
  if (txt && txt !== 'Mijn locatie') {
    const res = await geocode(txt, state.me);
    if (!res.length) throw new Error(`Vertrekpunt "${txt}" niet gevonden`);
    setPlace('from', res[0]);
    return res[0];
  }
  const me = await locate();
  const p = { label: 'Mijn locatie', lat: me[0], lon: me[1], me: true };
  setPlace('from', p);
  return p;
}

async function resolveTo() {
  if (state.to) {
    if (state.to.me) {
      const me = await locate();
      state.to = { ...state.to, lat: me[0], lon: me[1] };
    }
    return state.to;
  }
  const txt = $('#in-to').value.trim();
  if (!txt) throw new Error('Kies eerst een bestemming');
  const c = map.getCenter();
  const res = await geocode(txt, state.me || [c.lat, c.lng]);
  if (!res.length) throw new Error(`"${txt}" niet gevonden`);
  setPlace('to', res[0]);
  addRecent(res[0]);
  return res[0];
}

// Paneel direct (zonder animatie) naar boven zetten vóór de focus. Anders kijkt iOS
// waar het veld staat terwijl het paneel nog schuift, en verschuift het de hele pagina.
function openEditor(input) {
  state.editing = true;
  panel.classList.add('dragging');
  setSheet('full');
  void panel.offsetHeight;
  panel.classList.remove('dragging');
  if (input && document.activeElement !== input) input.focus({ preventScroll: true });
  if (input) input.select();
  resetScroll();
}
function resetScroll() {
  for (const t of [0, 60, 350]) {
    setTimeout(() => {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }, t);
  }
}

$('#route-bar').addEventListener('click', () => openEditor($('#in-to')));

let routeSeq = 0;
async function runRoute() {
  const my = ++routeSeq;
  state.editing = false;
  setTab('route');
  state.view = 'route';
  state.selected = null;
  showLoading('Route berekenen…');
  try {
    const [from, to] = await Promise.all([resolveFrom(), resolveTo()]);
    if (my !== routeSeq) return;
    if (haversine([from.lat, from.lon], [to.lat, to.lon]) < 0.05) throw new Error('Vertrek en bestemming liggen op dezelfde plek');
    const r = await fetchRoute([[from.lat, from.lon], [to.lat, to.lon]]);
    if (my !== routeSeq) return;
    const index = new RouteIndex(r.coords);
    state.route = { ...r, index, candidates: null };
    saveRoute();
    updateUrl();
    drawRoute();
    fitRoute();
    showLoading('DKV-stations langs de route zoeken…');
    state.route.candidates = await routeCandidates(index);
    if (my !== routeSeq) return;
    showRouteResults();
    setSheet('half');
  } catch (e) {
    if (my !== routeSeq) return;
    console.error(e);
    showState({
      icon: 'route',
      title: 'Route lukt niet',
      text: e.message === 'Failed to fetch' || e.name === 'AbortError'
        ? 'De routeplanner is even niet bereikbaar. Controleer je verbinding en probeer het opnieuw.'
        : e.message,
      actions: [{ label: 'Opnieuw', primary: true, onClick: runRoute }],
    });
  }
}

function drawRoute() {
  routeLayer.clearLayers();
  const r = state.route;
  L.polyline(r.coords, { color: '#1d4ed8', weight: 8, opacity: 0.25, interactive: false }).addTo(routeLayer);
  L.polyline(r.coords, { color: '#3b82f6', weight: 5, opacity: 0.95, interactive: false }).addTo(routeLayer);
  const start = r.coords[0];
  const end = r.coords[r.coords.length - 1];
  L.marker(start, { icon: L.divIcon({ className: '', html: '<div class="start-pin"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(routeLayer);
  L.marker(end, { icon: L.divIcon({ className: '', html: '<div class="end-pin"></div>', iconSize: [22, 22], iconAnchor: [11, 22] }), interactive: false }).addTo(routeLayer);
}

function fitRoute() {
  if (!state.route) return;
  map.fitBounds(L.latLngBounds(state.route.coords), mapPadding());
}

async function routeCandidates(index) {
  const marginDeg = MAX_CORRIDOR / 111 + 0.01;
  const keys = new Set();
  for (const [lat, lon] of index.sample(5)) {
    const mLon = marginDeg / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
    for (const k of data.keysForBBox(lat - marginDeg, lon - mLon, lat + marginDeg, lon + mLon)) keys.add(k);
  }
  const stations = await data.load([...keys]);
  const [minLat, minLon, maxLat, maxLon] = index.bbox;
  const out = [];
  for (const s of stations) {
    if (s.lat < minLat - 0.2 || s.lat > maxLat + 0.2 || s.lon < minLon - 0.3 || s.lon > maxLon + 0.3) continue;
    const n = index.nearest(s.lat, s.lon, MAX_CORRIDOR);
    if (n) out.push({ ...s, off: n.dist, along: n.along });
  }
  out.sort((a, b) => a.along - b.along);
  return out;
}

function showRouteResults() {
  const r = state.route;
  if (!r || !r.candidates) return;
  state.view = 'route';
  const mask = filterMask();
  state.results = r.candidates.filter((s) => s.off <= state.corridor && data.matches(s, mask));
  state.shown = PAGE;
  drawStations(state.results, 'route');
  const n = state.results.length;
  setSummary(
    `${n.toLocaleString('nl-NL')} station${n === 1 ? '' : 's'} langs je route`,
    `${fmtKm(r.distance)} · ${fmtDuration(r.duration)} · tot ${state.corridor} km ernaast`,
    gmapsUrl({ origin: state.from, destination: state.to })
  );
  if (!n) {
    showState({
      icon: 'fuel',
      title: 'Geen stations gevonden',
      text: state.filters.size
        ? 'Er liggen geen stations langs deze route die aan je filters voldoen. Haal een filter weg of kijk verder van de route.'
        : 'Kijk verder van de route.',
      actions: [
        state.corridor < MAX_CORRIDOR && { label: `Tot ${nextCorridor()} km van de route`, primary: true, onClick: () => { state.corridor = nextCorridor(); store.set('corridor', state.corridor); bindSegSync(); refresh(); } },
        state.filters.size && { label: 'Filters wissen', onClick: clearFilters },
      ].filter(Boolean),
    });
    return;
  }
  renderList('route');
}

function nextCorridor() { return [1, 2, 5, 10].find((v) => v > state.corridor) || 10; }
function bindSegSync() {
  document.querySelectorAll('#seg-corridor button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === state.corridor)));
  document.querySelectorAll('#seg-radius button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.v === state.radius)));
}
function clearFilters() {
  state.filters.clear();
  store.set('filters', []);
  renderChips();
  refresh();
}

// ---------------------------------------------------------------- in de buurt

async function runNear() {
  setTab('near');
  state.view = 'near';
  state.selected = null;
  showLoading('Je locatie bepalen…');
  try {
    const me = await locate();
    showLoading('DKV-stations in de buurt zoeken…');
    const R = 50; // max straal; filteren gebeurt daarna
    const dLat = R / 111;
    const dLon = R / (111 * Math.cos((me[0] * Math.PI) / 180));
    const stations = await data.load(data.keysForBBox(me[0] - dLat, me[1] - dLon, me[0] + dLat, me[1] + dLon));
    state.nearCandidates = stations
      .map((s) => ({ ...s, dist: haversine(me, [s.lat, s.lon]) }))
      .filter((s) => s.dist <= R)
      .sort((a, b) => a.dist - b.dist);
    if (state.view === 'near') {
      showNearResults(true);
      setSheet('half');
    }
  } catch (e) {
    showState({
      icon: 'locate',
      title: 'Locatie onbekend',
      text: 'Sta locatietoegang toe om stations bij jou in de buurt te vinden. Of plan een route en kijk wat er onderweg ligt.',
      actions: [
        { label: 'Opnieuw proberen', primary: true, onClick: runNear },
        { label: 'Route plannen', onClick: () => { $('#tab-route').click(); $('#in-to').focus(); } },
      ],
    });
  }
}

function showNearResults(fit = false) {
  state.view = 'near';
  const mask = filterMask();
  state.results = state.nearCandidates.filter((s) => s.dist <= state.radius && data.matches(s, mask));
  state.shown = PAGE;
  routeLayer.clearLayers();
  drawStations(state.results, 'route');
  L.circle(state.me, { radius: state.radius * 1000, color: '#3b82f6', weight: 1, opacity: 0.5, fillOpacity: 0.04, interactive: false }).addTo(routeLayer);
  if (fit) map.fitBounds(L.latLng(state.me).toBounds(state.radius * 2000), mapPadding());
  const n = state.results.length;
  setSummary(`${n.toLocaleString('nl-NL')} station${n === 1 ? '' : 's'} in de buurt`, `binnen ${state.radius} km van je locatie, dichtstbij eerst`);
  if (!n) {
    const next = [5, 10, 25, 50].find((v) => v > state.radius);
    showState({
      icon: 'fuel',
      title: 'Niets binnen ' + state.radius + ' km',
      text: state.filters.size ? 'Haal een filter weg of zoek verder weg.' : 'Zoek verder weg.',
      actions: [
        next && { label: `Zoek binnen ${next} km`, primary: true, onClick: () => { state.radius = next; store.set('radius', next); bindSegSync(); showNearResults(true); } },
        state.filters.size && { label: 'Filters wissen', onClick: clearFilters },
      ].filter(Boolean),
    });
    return;
  }
  renderList('near');
}

// ---------------------------------------------------------------- bladeren op de kaart

let browseTimer;
function scheduleBrowse() {
  clearTimeout(browseTimer);
  browseTimer = setTimeout(browse, 200);
}

let browseSeq = 0;
async function browse() {
  if (state.view !== 'browse' || !data.meta) return;
  const my = ++browseSeq;
  updateCompact();
  routeLayer.clearLayers();
  const z = map.getZoom();
  $('#map-hint').hidden = z >= BROWSE_MIN_ZOOM;
  if (z < BROWSE_MIN_ZOOM) {
    stationLayer.clearLayers();
    markers = new Map();
    setSummary(null);
    showState({
      icon: 'route',
      title: 'Waar ga je heen?',
      text: 'Vul hierboven je bestemming in en je ziet alle DKV-stations langs de route. Je kunt ook lang op de kaart drukken om een bestemming te kiezen.',
      actions: [{ label: 'In de buurt', primary: true, onClick: () => $('#tab-near').click() }],
      extra: `${data.meta.count.toLocaleString('nl-NL')} stations in ${Object.keys(data.meta.countries).length} landen`,
    });
    return;
  }
  const b = map.getBounds().pad(0.05);
  const stations = await data.load(data.keysForBBox(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()));
  if (my !== browseSeq || state.view !== 'browse') return;
  const mask = filterMask();
  const ref = state.me || [map.getCenter().lat, map.getCenter().lng];
  state.results = stations
    .filter((s) => b.contains([s.lat, s.lon]) && data.matches(s, mask))
    .map((s) => ({ ...s, dist: haversine(ref, [s.lat, s.lon]) }))
    .sort((a, b2) => a.dist - b2.dist);
  state.shown = PAGE;
  drawStations(state.results.slice(0, 4000), 'browse');
  const n = state.results.length;
  setSummary(`${n.toLocaleString('nl-NL')} station${n === 1 ? '' : 's'} op de kaart`,
    state.me ? 'dichtstbij jou eerst' : 'dichtstbij het midden van de kaart eerst');
  if (!n) {
    showState({ icon: 'fuel', title: 'Geen stations in dit gebied', text: state.filters.size ? 'Haal een filter weg of schuif de kaart op.' : 'Schuif de kaart op of zoom uit.',
      actions: state.filters.size ? [{ label: 'Filters wissen', onClick: clearFilters }] : [] });
    return;
  }
  renderList('browse');
}

// ---------------------------------------------------------------- lijst

function setSummary(title, sub, gmaps) {
  const el = $('#summary');
  if (!title) { el.hidden = true; return; }
  el.hidden = false;
  $('#summary-title').textContent = title;
  $('#summary-sub').textContent = sub || '';
  const a = $('#btn-gmaps-route');
  a.hidden = !gmaps;
  if (gmaps) a.href = gmaps;
}

function badges(s) {
  const on = BADGE_FLAGS.filter((f) => data.has(s, f)).slice(0, 4);
  return on.map((f) => `<span class="badge${state.filters.has(f) ? ' on' : ''}">${esc(FLAG_SHORT[f])}</span>`).join('');
}

function addr(s) {
  return [s.street, [s.zip, s.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function renderList(kind) {
  const items = state.results.slice(0, state.shown);
  const rows = items.map((s) => {
    let km, off = '';
    if (kind === 'route') {
      km = `<b>${Math.round(s.along)}</b><small>km</small>`;
      off = `<span class="r-off">${s.off < 0.15 ? 'aan de route' : fmtKm(s.off) + ' van route'}</span>`;
    } else {
      const d = fmtKm(s.dist).split(' ');
      km = `<b>${d[0]}</b><small>${d[1]}</small>`;
    }
    return `<li class="result${state.selected && state.selected.id === s.id ? ' active' : ''}" data-id="${esc(s.id)}">
      <div class="km">${km}</div>
      <div class="r-main">
        <div class="r-name">${esc(s.name)}</div>
        <div class="r-addr">${esc(addr(s))}${s.country && s.country !== 'NL' ? ' · ' + esc(s.country) : ''}</div>
        <div class="r-meta">${off}${badges(s)}</div>
      </div>
      <a class="go" href="${navUrlFor(s)}" target="_blank" rel="noopener" title="Navigeer met Google Maps" aria-label="Navigeer naar ${esc(s.name)} met Google Maps">${icon('nav')}</a>
    </li>`;
  });
  const more = state.results.length > state.shown
    ? `<div class="load-more"><button class="btn btn-secondary btn-block" id="btn-more">Toon meer (${(state.results.length - state.shown).toLocaleString('nl-NL')})</button></div>`
    : '';
  $('#content').innerHTML = `<ul class="results">${rows.join('')}</ul>${more}`;
  state.listKind = kind;
}

$('#content').addEventListener('click', (e) => {
  if (e.target.closest('#btn-more')) {
    state.shown += PAGE;
    renderList(state.listKind);
    return;
  }
  if (e.target.closest('.go')) return; // gewoon de link volgen
  const li = e.target.closest('.result');
  if (li) {
    const s = state.results.find((x) => x.id === li.dataset.id);
    if (s) selectStation(s);
  }
});

$('#content').addEventListener('mouseover', (e) => {
  const li = e.target.closest('.result');
  if (!li) return;
  const m = markers.get(li.dataset.id);
  if (m) m.openTooltip();
});

// ---------------------------------------------------------------- details

function selectStation(s, { fromMap = false } = {}) {
  if (state.view !== 'detail') {
    state.prevView = state.view;
    state.listScroll = $('#panel-body').scrollTop;
  }
  state.view = 'detail';
  state.selected = s;
  highlightMarker();
  if (!fromMap || isMobile()) {
    const z = Math.max(map.getZoom(), 13);
    if (isMobile()) {
      // Station boven het paneel in beeld brengen.
      const h = sheetHeights().half;
      const pt = map.project([s.lat, s.lon], z).add([0, h / 2 - 20]);
      map.setView(map.unproject(pt, z), z, { animate: true });
    } else {
      map.setView([s.lat, s.lon], z, { animate: true });
    }
  }
  updateCompact();
  renderDetail(s);
  setSheet('half');
}

function renderDetail(s) {
  const features = data.meta.flags.filter((f) => data.has(s, f));
  const fuels = features.filter((f) => ['diesel', 'truckDiesel', 'petrol', 'adblue', 'lng', 'cng', 'lpg', 'hvo', 'hydrogen'].includes(f));
  const other = features.filter((f) => !fuels.includes(f));
  const facts = [];
  if (s.along != null) facts.push(`<div class="fact"><b>km ${Math.round(s.along)}</b><span>op je route</span></div>`);
  if (s.off != null) facts.push(`<div class="fact"><b>${s.off < 0.15 ? '0 km' : fmtKm(s.off)}</b><span>van de route</span></div>`);
  if (s.dist != null) facts.push(`<div class="fact"><b>${fmtKm(s.dist)}</b><span>${state.me ? 'hemelsbreed van jou' : 'van kaartmidden'}</span></div>`);
  const country = COUNTRY[s.country] || s.country;
  const inRoute = !!(state.route && state.to && state.prevView === 'route');
  const fullAddr = [s.street, [s.zip, s.city].filter(Boolean).join(' '), country].filter(Boolean).join(', ');

  $('#content').innerHTML = `
    <div class="detail">
      <div class="detail-top">
        <button class="btn btn-ghost btn-sm" id="btn-back">${icon('back', 'sm')}Terug</button>
      </div>
      <h2>${esc(s.name)}</h2>
      <p class="addr">${esc(fullAddr)}</p>
      ${facts.length ? `<div class="facts">${facts.join('')}</div>` : ''}
      <div class="actions">
        ${inRoute
          ? `<a class="btn btn-primary" href="${gmapsUrl({ origin: state.from, destination: state.to, waypoints: [s] })}" target="_blank" rel="noopener">${icon('nav')}Tussenstop op je route</a>
             <a class="btn btn-outline" href="${gmapsUrl({ destination: s })}" target="_blank" rel="noopener">${icon('pin')}Alleen hierheen</a>`
          : `<a class="btn btn-primary" href="${gmapsUrl({ destination: s })}" target="_blank" rel="noopener">${icon('nav')}Navigeer met Google Maps</a>`}
        <div class="actions-row">
          <a class="btn btn-secondary btn-sm" href="https://www.waze.com/ul?ll=${ll(s)}&navigate=yes" target="_blank" rel="noopener">Waze</a>
          <button class="btn btn-secondary btn-sm" id="btn-copy">${icon('copy', 'sm')}Kopieer adres</button>
        </div>
      </div>
      ${fuels.length ? `<h4>Brandstof</h4><div class="feature-list">${fuels.map((f) => `<span class="badge on">${esc(FLAG_LABELS[f])}</span>`).join('')}</div>` : ''}
      ${other.length ? `<h4>Voorzieningen</h4><div class="feature-list">${other.map((f) => `<span class="badge">${esc(FLAG_LABELS[f])}</span>`).join('')}</div>` : ''}
      <p class="src">Stationsnummer ${esc(s.id)} · gegevens van DKV, bijgewerkt ${fmtDate(data.meta.updated)}.
        <a href="https://my.dkv-mobility.com/maps/?detailsId=${encodeURIComponent(s.id)}" target="_blank" rel="noopener">Bekijk bij DKV ${icon('ext', 'sm')}</a></p>
    </div>`;
  $('#panel-body').scrollTop = 0;
  $('#btn-back').addEventListener('click', backToList);
  $('#btn-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${s.name}, ${fullAddr}`);
      toast('Adres gekopieerd');
    } catch {
      toast('Kopiëren lukte niet', true);
    }
  });
}

function backToList() {
  state.view = state.prevView || 'browse';
  const keep = state.selected;
  state.selected = null;
  highlightMarker();
  if (state.view === 'route') { renderList('route'); setSummaryVisibleForRoute(); }
  else if (state.view === 'near') renderList('near');
  else browse();
  updateCompact();
  // Station nog even oplichten in de lijst.
  if (keep) {
    const li = document.querySelector(`.result[data-id="${CSS.escape(keep.id)}"]`);
    if (li) li.scrollIntoView({ block: 'center' });
  } else {
    $('#panel-body').scrollTop = state.listScroll || 0;
  }
}

function setSummaryVisibleForRoute() { $('#summary').hidden = false; }

function fmtDate(iso) {
  try {
    return new Date(iso).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch { return iso; }
}

// ---------------------------------------------------------------- status-schermen

function showLoading(msg) {
  setSummary(null);
  $('#content').innerHTML =
    `<div class="state" style="padding-bottom:8px"><p>${esc(msg)}</p></div>` +
    Array.from({ length: 5 }, () => '<div class="skeleton-row"><div class="sk" style="height:34px"></div><div><div class="sk" style="height:14px;width:60%;margin-bottom:6px"></div><div class="sk" style="height:12px;width:85%"></div></div></div>').join('');
}

function showState({ icon: ic, title, text, actions = [], extra }) {
  if (state.view !== 'browse') setSummary(state.view === 'route' && state.route ? $('#summary-title').textContent : null);
  const el = $('#content');
  el.innerHTML = `<div class="state">
      <div class="state-icon">${icon(ic, 'lg')}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      <div>${actions.map((a, i) => `<button class="btn ${a.primary ? 'btn-primary' : 'btn-outline'}" data-a="${i}">${esc(a.label)}</button>`).join('')}</div>
      ${extra ? `<p style="margin-top:16px;font-size:12px">${esc(extra)}</p>` : ''}
    </div>`;
  el.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => actions[+b.dataset.a].onClick()));
}

// ---------------------------------------------------------------- kaartknoppen

$('#btn-zoom-in').addEventListener('click', () => map.zoomIn());
$('#btn-zoom-out').addEventListener('click', () => map.zoomOut());
$('#btn-locate').addEventListener('click', async () => {
  try {
    const me = await locate();
    map.setView(me, Math.max(map.getZoom(), 12));
  } catch { /* melding staat al */ }
});

function syncThemeIcon() {
  const dark = document.documentElement.classList.contains('dark');
  $('#btn-theme use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
}
$('#btn-theme').addEventListener('click', () => {
  const dark = !document.documentElement.classList.contains('dark');
  document.documentElement.classList.toggle('dark', dark);
  store.set('theme', dark ? 'dark' : 'light');
  localStorage.setItem('wt.theme', dark ? 'dark' : 'light');
  syncThemeIcon();
});
syncThemeIcon();

// ---------------------------------------------------------------- URL (route delen)

function placeParam(p) {
  if (!p) return null;
  if (p.me) return 'mijn-locatie';
  return `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)},${p.label}`;
}
function parsePlace(v) {
  if (!v) return null;
  if (v === 'mijn-locatie') return { label: 'Mijn locatie', me: true };
  const m = v.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(.*))?$/);
  if (!m) return null;
  return { lat: +m[1], lon: +m[2], label: m[3] || `${m[1]}, ${m[2]}` };
}
function updateUrl() {
  const q = new URLSearchParams();
  if (state.route && state.to) {
    const f = placeParam(state.from);
    if (f && f !== 'mijn-locatie') q.set('van', f);
    q.set('naar', placeParam(state.to));
  }
  const s = q.toString();
  history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
}

// ---------------------------------------------------------------- start

async function start() {
  renderChips();
  setTab(state.tab);
  setSheet('peek');
  showLoading('Stations laden…');
  try {
    const meta = await data.init();
    $('#brand-tag').textContent = `${meta.count.toLocaleString('nl-NL')} DKV-stations in Europa`;
  } catch (e) {
    showState({ icon: 'fuel', title: 'Stationsdata niet geladen', text: 'Controleer je verbinding en laad de pagina opnieuw.', actions: [{ label: 'Opnieuw laden', primary: true, onClick: () => location.reload() }] });
    return;
  }

  // Locatie stil ophalen als daar al toestemming voor is.
  let granted = false;
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' });
    granted = p && p.state === 'granted';
  } catch { /* niet ondersteund */ }

  const params = new URLSearchParams(location.search);
  const urlTo = parsePlace(params.get('naar'));
  const urlFrom = parsePlace(params.get('van'));
  const saved = store.get('route', null);

  if (urlTo || (saved && saved.to)) {
    const to = urlTo || saved.to;
    const from = urlTo ? (urlFrom || { label: 'Mijn locatie', me: true }) : (saved.from || { label: 'Mijn locatie', me: true });
    setPlace('from', from);
    setPlace('to', to);
    runRoute();
    return;
  }

  if (state.tab === 'near') {
    runNear();
    return;
  }

  state.view = 'browse';
  if (granted) {
    try {
      const me = await locate({ quiet: true });
      if (!lastView) map.setView(me, 11);
    } catch { /* geen locatie */ }
  }
  browse();
}

start();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
