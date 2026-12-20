import { prepareRoute, itemsNearRoute, projectOnRoute, haversine } from './geo.js';
import { loadStations } from './stations.js';
import { suggestPlaces, geocode, reverseGeocode, route as getRoutes, findFood, foodScore, cuisineEs } from './services.js';

/* global L */

const $ = (sel) => document.querySelector(sel);
const fmtKm = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0).replace('.', ',')} km`);
const fmtPrice = (p) => `${p.toFixed(3).replace('.', ',')} €`;
const fmtDur = (s) => {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s,.(/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

const state = {
  from: null, // { label, lat, lon }
  to: null,
  routes: [],
  routeIdx: 0,
  prepared: null,
  stationsData: null,
  stationsPromise: null,
  routeStations: [],
  food: [],
  stops: new Map(), // id -> { kind: 'glp'|'food', item }
  tab: 'glp',
  sort: 'route',
  foodRequest: 0,
  allRouteStations: [], // todas las gasolineras con GLP de la ruta
  windowFrom: 0, // metros de ruta donde empieza el tramo (tu posición)
  onRoute: false, // si la posición GPS está sobre la ruta
  scope: 'window', // 'window' = próximos 100 km · 'all' = toda la ruta
  myPos: null,
  watchId: null,
};

const WINDOW_M = 100000; // alcance de las búsquedas desde tu posición
const REFRESH_M = 25000; // al avanzar esta distancia se actualiza el tramo automáticamente

// ---------- Mapa ----------

const map = L.map('map', { zoomControl: false, attributionControl: true, zoomSnap: 0.25 }).setView([40.2, -3.7], 6);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Precios: MITECO',
}).addTo(map);
L.control.zoom({ position: 'bottomright' }).addTo(map);

const layers = {
  routes: L.layerGroup().addTo(map),
  window: L.layerGroup().addTo(map),
  me: L.layerGroup().addTo(map),
  endpoints: L.layerGroup().addTo(map),
  glp: L.layerGroup().addTo(map),
  food: L.layerGroup().addTo(map),
};
const markers = new Map(); // id -> marker

// Con poco zoom solo se muestran los sitios para comer recomendados, para no saturar el mapa.
const updateZoomClass = () => map.getContainer().classList.toggle('zoom-low', map.getZoom() < 11);
map.on('zoomend', updateZoomClass);
updateZoomClass();

// ---------- Estado / mensajes ----------

let statusTimer;
function status(msg, { error = false, sticky = false } = {}) {
  const el = $('#status');
  clearTimeout(statusTimer);
  if (!msg) { el.hidden = true; return; }
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  if (!sticky) statusTimer = setTimeout(() => (el.hidden = true), error ? 7000 : 3500);
}

function setDataInfo() {
  const d = state.stationsData;
  if (!d) return;
  const extra = d.stale ? ' (sin conexión: datos antiguos)' : '';
  $('#data-info').textContent = `Precios GLP: ${d.updated || 'fecha desconocida'} · ${d.stations.length} gasolineras${extra}`;
}

function ensureStations(force = false) {
  if (!state.stationsPromise || force) {
    state.stationsPromise = loadStations((m) => status(m, { sticky: true }), force)
      .then((d) => {
        state.stationsData = d;
        setDataInfo();
        status('');
        return d;
      })
      .catch((e) => {
        state.stationsPromise = null;
        throw e;
      });
  }
  return state.stationsPromise;
}

// ---------- Autocompletado ----------

function setupAutocomplete(inputId, key) {
  const input = $(`#${inputId}`);
  const list = $(`#${inputId}-sug`);
  let timer, seq = 0, items = [];

  const close = () => { list.innerHTML = ''; list.classList.remove('open'); };
  const choose = (it) => {
    state[key] = it;
    input.value = it.label;
    close();
  };

  input.addEventListener('input', () => {
    state[key] = null;
    clearTimeout(timer);
    const q = input.value;
    if (q.trim().length < 3) return close();
    timer = setTimeout(async () => {
      const my = ++seq;
      const near = state.from && key === 'to' ? [state.from.lat, state.from.lon] : null;
      try {
        items = await suggestPlaces(q, near);
      } catch {
        items = [];
      }
      if (my !== seq) return;
      list.innerHTML = items.map((it, i) => `<li role="option" data-i="${i}">${esc(it.label)}</li>`).join('');
      list.classList.toggle('open', items.length > 0);
    }, 300);
  });
  list.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    choose(items[+li.dataset.i]);
    if (key === 'from') $('#to').focus();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}

setupAutocomplete('from', 'from');
setupAutocomplete('to', 'to');

async function resolvePlace(key) {
  if (state[key]) return state[key];
  const text = $(`#${key}`).value.trim();
  if (!text) throw new Error(key === 'from' ? 'Indica el origen' : 'Indica el destino');
  const res = await geocode(text);
  if (!res.length) throw new Error(`No encuentro «${text}»`);
  state[key] = res[0];
  return res[0];
}

$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) return status('Tu navegador no permite obtener la ubicación', { error: true });
  status('Obteniendo tu ubicación…', { sticky: true });
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      state.from = { label: 'Mi ubicación', lat, lon, short: 'Mi ubicación' };
      $('#from').value = 'Mi ubicación';
      status('');
      const name = await reverseGeocode(lat, lon);
      if (state.from && state.from.lat === lat) {
        state.from.label = `Mi ubicación (${name})`;
        $('#from').value = state.from.label;
      }
    },
    (err) => status(`No se pudo obtener la ubicación: ${err.message}`, { error: true }),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
});

$('#swap').addEventListener('click', () => {
  [state.from, state.to] = [state.to, state.from];
  const a = $('#from').value;
  $('#from').value = $('#to').value;
  $('#to').value = a;
});

// ---------- Cálculo de ruta ----------

$('#route-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  document.activeElement?.blur();
  const btn = $('#go');
  btn.disabled = true;
  try {
    status('Buscando direcciones…', { sticky: true });
    const [from, to] = await Promise.all([resolvePlace('from'), resolvePlace('to')]);
    status('Calculando ruta…', { sticky: true });
    const stationsP = ensureStations().catch((err) => err);
    state.routes = await getRoutes(from, to);
    state.routeIdx = 0;
    state.stops.clear();
    localStorage.setItem('myglp.lastTrip', JSON.stringify({ from, to }));
    const st = await stationsP;
    status('');
    if (st instanceof Error) status(st.message.split('\n')[0], { error: true });
    collapseSearch(true);
    $('#sheet').hidden = false;
    drawRoutes();
    state.prepared = null;
    status('Buscando tu posición…', { sticky: true });
    await updatePosition();
    status('');
    applyRoute();
    fitWindow();
    startWatch();
  } catch (err) {
    status(err.message || String(err), { error: true });
  } finally {
    btn.disabled = false;
  }
});

function drawRoutes() {
  layers.routes.clearLayers();
  layers.endpoints.clearLayers();
  state.routes.forEach((r, i) => {
    if (i === state.routeIdx) return;
    L.polyline(r.line, { color: '#8a9aa6', weight: 6, opacity: 0.7 })
      .on('click', () => selectRoute(i))
      .addTo(layers.routes);
  });
  const sel = state.routes[state.routeIdx];
  L.polyline(sel.line, { color: '#0b3d2c', weight: 9, opacity: 0.9 }).addTo(layers.routes);
  const main = L.polyline(sel.line, { color: '#1a9e6e', weight: 6 }).addTo(layers.routes);
  const ep = (p, cls) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: `endpoint ${cls}`, iconSize: [18, 18] }) });
  ep(state.from, 'from').addTo(layers.endpoints);
  ep(state.to, 'to').addTo(layers.endpoints);
  const wide = window.innerWidth >= 760;
  map.fitBounds(main.getBounds(), wide
    ? { paddingTopLeft: [410, 30], paddingBottomRight: [30, 30], animate: false }
    : { paddingTopLeft: [20, 80], paddingBottomRight: [20, sheetHeight() + 20], animate: false });

  $('#routes').hidden = state.routes.length < 2;
  $('#routes').innerHTML = state.routes
    .map((r, i) => `<button class="chip ${i === state.routeIdx ? 'active' : ''}" data-i="${i}">${fmtDur(r.duration)} · ${fmtKm(r.distance)}</button>`)
    .join('');
}

$('#routes').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (b) selectRoute(+b.dataset.i);
});

function selectRoute(i) {
  if (i === state.routeIdx) return;
  state.routeIdx = i;
  state.stops.clear();
  drawRoutes();
  applyRoute();
}

function sheetHeight() {
  const s = $('#sheet');
  return s.hidden ? 0 : s.getBoundingClientRect().height;
}

// ---------- Gasolineras ----------

// ---------- Tu posición y el tramo de 100 km ----------

function getPosition(timeout = 10000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve([p.coords.latitude, p.coords.longitude]),
      () => resolve(null),
      { enableHighAccuracy: true, timeout, maximumAge: 30000 },
    );
  });
}

/** Sitúa tu posición sobre la ruta: el tramo empieza donde estás (o en el origen si no estás en ella). */
function placeOnRoute(pos) {
  state.myPos = pos;
  layers.me.clearLayers();
  if (pos) L.circleMarker(pos, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(layers.me);
  if (!state.prepared) return;
  const pr = pos ? projectOnRoute(state.prepared, pos) : null;
  state.onRoute = !!pr && pr.distance < 10000;
  state.windowFrom = state.onRoute ? pr.along : 0;
}

async function updatePosition() {
  if (!state.prepared) state.prepared = prepareRoute(state.routes[state.routeIdx].line, 25);
  placeOnRoute(await getPosition());
}

function startWatch() {
  if (!navigator.geolocation || state.watchId != null) return;
  state.watchId = navigator.geolocation.watchPosition(
    (p) => {
      if (!state.prepared) return;
      const pos = [p.coords.latitude, p.coords.longitude];
      const prevFrom = state.windowFrom, prevOn = state.onRoute;
      placeOnRoute(pos);
      const advanced = state.onRoute && (!prevOn || state.windowFrom - prevFrom >= REFRESH_M);
      if (advanced) {
        filterStations();
        if ($('#showfood').checked) loadFood();
        status('Tramo actualizado desde tu posición');
      } else {
        // Se mantiene el tramo hasta avanzar lo suficiente (solo se mueve el punto azul).
        state.windowFrom = prevFrom;
        state.onRoute = prevOn;
      }
    },
    () => {},
    { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 },
  );
}

const inWindow = (it) => it.along >= state.windowFrom - 1000 && it.along <= state.windowFrom + WINDOW_M;

function drawWindow() {
  layers.window.clearLayers();
  if (state.scope !== 'window' || !state.prepared) return;
  const { pts, cum } = state.prepared;
  const seg = pts.filter((_, i) => cum[i] >= state.windowFrom && cum[i] <= state.windowFrom + WINDOW_M);
  if (seg.length > 1) L.polyline(seg, { color: '#ffb300', weight: 12, opacity: 0.5, interactive: false }).addTo(layers.window);
}

/** Encaja el mapa en el tramo que tienes por delante (solo si estás sobre la ruta). */
function fitWindow() {
  if (!state.onRoute || state.scope !== 'window') return;
  const { pts, cum } = state.prepared;
  const seg = pts.filter((_, i) => cum[i] >= state.windowFrom && cum[i] <= state.windowFrom + WINDOW_M);
  if (seg.length < 2) return;
  const wide = window.innerWidth >= 760;
  map.fitBounds(L.latLngBounds(seg), wide
    ? { paddingTopLeft: [410, 30], paddingBottomRight: [30, 30], animate: false }
    : { paddingTopLeft: [20, 80], paddingBottomRight: [20, sheetHeight() + 20], animate: false });
}

function renderWindowBar() {
  const a = Math.round(state.windowFrom / 1000), total = state.routes[state.routeIdx].distance;
  const b = Math.round(Math.min(state.windowFrom + WINDOW_M, total) / 1000);
  const where = state.onRoute ? 'desde tu posición' : state.myPos ? 'desde el origen (no estás en la ruta)' : 'desde el origen (sin GPS)';
  $('#window').innerHTML = `
    <button type="button" class="chip ${state.scope === 'window' ? 'active' : ''}" data-scope="window">Próximos 100 km</button>
    <button type="button" class="chip ${state.scope === 'all' ? 'active' : ''}" data-scope="all">Toda la ruta</button>
    <button type="button" class="chip refresh" id="refresh-pos" title="Actualizar desde mi posición">⟳ Mi posición</button>
    <span class="window-info"><b>${fmtKm(total)} · ${fmtDur(state.routes[state.routeIdx].duration)}</b> · ${state.scope === 'window' ? `km ${a}–${b} ${where}` : 'GLP de toda la ruta · comida de los próximos 100 km'}</span>`;
}

$('#window').addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-scope]');
  if (chip) {
    if (state.scope === chip.dataset.scope) return;
    state.scope = chip.dataset.scope;
    filterStations();
    return;
  }
  if (e.target.closest('#refresh-pos')) {
    status('Buscando tu posición…', { sticky: true });
    await updatePosition();
    status(state.onRoute ? 'Tramo actualizado desde tu posición' : state.myPos ? 'No estás sobre la ruta: se usa el origen' : 'Sin GPS: se usa el origen');
    filterStations();
    fitWindow();
    if ($('#showfood').checked) loadFood();
  }
});

/** Aplica el tramo (próximos 100 km o toda la ruta) a las gasolineras. */
function filterStations() {
  state.routeStations = state.scope === 'window' ? state.allRouteStations.filter(inWindow) : state.allRouteStations;
  renderWindowBar();
  drawWindow();
  renderStations();
  renderStats();
  renderList();
}

function applyRoute() {
  const r = state.routes[state.routeIdx];
  state.prepared = prepareRoute(r.line, 25);
  if (state.myPos) placeOnRoute(state.myPos);
  else { state.windowFrom = 0; state.onRoute = false; }
  const maxM = +$('#maxdist').value * 1000;
  const all = state.stationsData?.stations || [];
  state.allRouteStations = itemsNearRoute(state.prepared, all, maxM);
  state.food = [];
  $('#sheet').hidden = false;
  filterStations();
  updateGmaps();
  if ($('#showfood').checked) loadFood();
  else layers.food.clearLayers();
}

$('#maxdist').addEventListener('change', () => state.routes.length && applyRoute());
$('#showfood').addEventListener('change', () => {
  if (!state.routes.length) return;
  if ($('#showfood').checked) loadFood();
  else { state.food = []; layers.food.clearLayers(); renderStats(); renderList(); }
});

function priceColor(p) {
  const prices = state.routeStations.map((s) => s.price);
  const min = Math.min(...prices), max = Math.max(...prices);
  const t = max > min ? (p - min) / (max - min) : 0;
  return `hsl(${Math.round(130 * (1 - t))}, 70%, 34%)`;
}

function renderStations() {
  layers.glp.clearLayers();
  for (const id of [...markers.keys()]) if (id.startsWith('glp:')) markers.delete(id);
  const min = Math.min(...state.routeStations.map((s) => s.price));
  for (const s of state.routeStations) {
    const best = s.price === min;
    const icon = L.divIcon({
      className: 'price-pin-wrap',
      html: `<div class="price-pin ${best ? 'best' : ''}" style="--c:${priceColor(s.price)}">${s.price.toFixed(3).replace('.', ',')}</div>`,
      iconSize: null,
      iconAnchor: [28, 30],
    });
    const m = L.marker([s.lat, s.lon], { icon, zIndexOffset: best ? 1000 : 0, title: s.brand })
      .bindPopup(() => stationPopup(s), { maxWidth: 260 })
      .addTo(layers.glp);
    markers.set(`glp:${s.id}`, m);
  }
}

function stationPopup(s) {
  const id = `glp:${s.id}`;
  return `<div class="pop">
    <div class="pop-title">${esc(titleCase(s.brand || 'Gasolinera'))}</div>
    <div class="pop-price" style="color:${priceColor(s.price)}">GLP ${fmtPrice(s.price)}/l</div>
    <div>${esc(titleCase(s.address))}, ${esc(titleCase(s.town))}</div>
    <div class="muted">Km ${Math.round(s.along / 1000)} de la ruta · a ${fmtKm(s.distance)} de ella</div>
    ${s.hours ? `<div class="muted">Horario: ${esc(s.hours)}</div>` : ''}
    <div class="pop-actions">
      <button class="small ${state.stops.has(id) ? 'on' : ''}" data-stop="${id}">${state.stops.has(id) ? 'Quitar parada' : 'Parar aquí'}</button>
      <a class="small" target="_blank" rel="noopener" href="${navUrl(s)}">Ir solo aquí</a>
    </div>
  </div>`;
}

// ---------- Comida ----------

async function loadFood() {
  const req = ++state.foodRequest;
  layers.food.clearLayers();
  $('#food-count').textContent = '…';
  try {
    // La búsqueda de comida se limita siempre a los próximos 100 km desde tu posición.
    const from = state.windowFrom, to = state.windowFrom + WINDOW_M;
    const radius = Math.min(+$('#maxdist').value * 1000, 2000);
    const raw = await findFood(state.prepared, from, to, radius);
    if (req !== state.foodRequest) return;
    const out = [];
    for (const p of raw) {
      const pr = projectOnRoute(state.prepared, [p.lat, p.lon]);
      if (pr.distance > radius || pr.along < from - 1000 || pr.along > to) continue;
      let nearest = null, nd = Infinity;
      for (const s of state.allRouteStations) {
        const d = haversine([p.lat, p.lon], [s.lat, s.lon]);
        if (d < nd) { nd = d; nearest = s; }
      }
      const nearGlp = nd <= 1000 ? nearest : null;
      out.push({ ...p, distance: pr.distance, along: pr.along, nearGlp, glpDist: nd, score: foodScore(p, !!nearGlp) });
    }
    // Recomendados: los mejor puntuados de cada tramo de ~25 km, para repartirlos por el camino.
    const buckets = new Map();
    for (const p of out) {
      const k = Math.floor(p.along / 25000);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(p);
    }
    for (const arr of buckets.values()) {
      arr.sort((a, b) => b.score - a.score);
      arr.slice(0, 3).forEach((p) => p.score >= 5 && (p.recommended = true));
    }
    // Para no saturar el mapa: todos los recomendados y, del resto, los mejor puntuados.
    out.sort((a, b) => b.score - a.score);
    state.food = out.filter((p, i) => p.recommended || i < 120);
    renderFood();
  } catch (err) {
    if (req !== state.foodRequest) return;
    state.food = [];
    status('No se pudieron cargar los sitios para comer (OpenStreetMap). Inténtalo más tarde.', { error: true });
  }
  renderStats();
  renderList();
}

const FOOD_ICON = { restaurant: '🍽️', services: '⛽', fast_food: '🍔', cafe: '☕' };
const FOOD_KIND = { restaurant: 'Restaurante', services: 'Área de servicio', fast_food: 'Comida rápida', cafe: 'Cafetería' };

function renderFood() {
  layers.food.clearLayers();
  for (const id of [...markers.keys()]) if (id.startsWith('food:')) markers.delete(id);
  for (const p of state.food) {
    const icon = L.divIcon({
      className: 'food-pin-wrap',
      html: `<div class="food-pin ${p.recommended ? 'rec' : ''}">${FOOD_ICON[p.kind] || '🍴'}</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    const m = L.marker([p.lat, p.lon], { icon, zIndexOffset: p.recommended ? 500 : -500, title: p.name })
      .bindPopup(() => foodPopup(p), { maxWidth: 260 })
      .addTo(layers.food);
    markers.set(`food:${p.id}`, m);
  }
}

function foodPopup(p) {
  const id = `food:${p.id}`;
  const g = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name} ${p.lat},${p.lon}`)}`;
  return `<div class="pop">
    <div class="pop-title">${p.recommended ? '★ ' : ''}${esc(p.name)}</div>
    <div>${FOOD_KIND[p.kind] || 'Comida'}${p.cuisine.length ? ' · ' + esc(p.cuisine.map(cuisineEs).join(', ')) : ''}</div>
    <div class="muted">Km ${Math.round(p.along / 1000)} · a ${fmtKm(p.distance)} de la ruta</div>
    ${p.nearGlp ? `<div class="good">GLP a ${fmtKm(p.glpDist)}: ${esc(titleCase(p.nearGlp.brand))} ${fmtPrice(p.nearGlp.price)}</div>` : ''}
    ${p.hours ? `<div class="muted">Horario: ${esc(p.hours)}</div>` : ''}
    <div class="pop-actions">
      <button class="small ${state.stops.has(id) ? 'on' : ''}" data-stop="${id}">${state.stops.has(id) ? 'Quitar parada' : 'Parar aquí'}</button>
      <a class="small" target="_blank" rel="noopener" href="${g}">Ver reseñas</a>
      ${p.website ? `<a class="small" target="_blank" rel="noopener" href="${esc(p.website)}">Web</a>` : ''}
    </div>
  </div>`;
}

// ---------- Lista y resumen ----------

function renderStats() {
  const st = state.routeStations;
  const cheapest = st.length ? st.reduce((a, b) => (b.price < a.price ? b : a)) : null;
  const avg = st.length ? st.reduce((a, b) => a + b.price, 0) / st.length : 0;
  $('#stats').innerHTML = `
    <div><b>${st.length}</b><span>con GLP${state.scope === 'window' ? ' (100 km)' : ''}</span></div>
    <div><b>${cheapest ? fmtPrice(cheapest.price) : '—'}</b><span>más barata${cheapest ? ` (km ${Math.round(cheapest.along / 1000)})` : ''}</span></div>
    <div><b>${st.length ? fmtPrice(avg) : '—'}</b><span>media</span></div>`;
  $('#glp-count').textContent = st.length;
  $('#food-count').textContent = state.food.length;
}

function renderList() {
  const list = $('#list');
  if (state.tab === 'glp') {
    const items = [...state.routeStations];
    if (state.sort === 'price') items.sort((a, b) => a.price - b.price);
    const min = items.length ? Math.min(...items.map((s) => s.price)) : 0;
    list.innerHTML = items.length
      ? items.map((s) => {
          const id = `glp:${s.id}`;
          return `<li data-id="${id}" class="${state.stops.has(id) ? 'stop' : ''}">
            <div class="km">km<br><b>${Math.round(s.along / 1000)}</b></div>
            <div class="info"><b>${esc(titleCase(s.brand || 'Gasolinera'))}</b>${s.price === min ? ' <span class="tag">Más barata</span>' : ''}
              <span class="muted">${esc(titleCase(s.town))} · a ${fmtKm(s.distance)} de la ruta</span></div>
            <div class="price" style="color:${priceColor(s.price)}">${fmtPrice(s.price)}</div>
            <button class="stop-btn" data-stop="${id}" aria-label="Parar aquí">${state.stops.has(id) ? '✓' : '+'}</button>
          </li>`;
        }).join('')
      : `<li class="empty">No hay gasolineras con GLP a menos de ${$('#maxdist').value} km de ${state.scope === 'window' ? 'los próximos 100 km de ruta' : 'esta ruta'}. Prueba a ampliar la distancia${state.scope === 'window' ? ' o mira «Toda la ruta»' : ''}.</li>`;
  } else {
    const items = [...state.food];
    if (state.sort === 'price') items.sort((a, b) => b.score - a.score); // en comida, «precio» = mejor valorados
    else items.sort((a, b) => a.along - b.along);
    list.innerHTML = !$('#showfood').checked
      ? '<li class="empty">Activa «Comida» para ver sitios donde parar.</li>'
      : items.length
        ? items.map((p) => {
            const id = `food:${p.id}`;
            return `<li data-id="${id}" class="${state.stops.has(id) ? 'stop' : ''}">
              <div class="km">km<br><b>${Math.round(p.along / 1000)}</b></div>
              <div class="info"><b>${p.recommended ? '★ ' : ''}${esc(p.name)}</b>
                <span class="muted">${FOOD_KIND[p.kind] || ''}${p.cuisine.length ? ' · ' + esc(p.cuisine.slice(0, 2).map(cuisineEs).join(', ')) : ''}${p.nearGlp ? ' · <span class="good">GLP al lado</span>' : ''}</span></div>
              <div class="emoji">${FOOD_ICON[p.kind] || '🍴'}</div>
              <button class="stop-btn" data-stop="${id}" aria-label="Parar aquí">${state.stops.has(id) ? '✓' : '+'}</button>
            </li>`;
          }).join('')
        : `<li class="empty">${$('#food-count').textContent === '…' ? 'Buscando sitios para comer…' : 'No se encontraron sitios para comer en los próximos 100 km.'}</li>`;
  }
  $('#sort').textContent = state.sort === 'route' ? 'Orden: ruta' : state.tab === 'glp' ? 'Orden: precio' : 'Orden: valoración';
}

document.querySelector('.tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  state.tab = t.dataset.tab;
  document.querySelectorAll('.tab').forEach((b) => {
    b.classList.toggle('active', b === t);
    b.setAttribute('aria-selected', b === t);
  });
  renderList();
});

$('#sort').addEventListener('click', () => {
  state.sort = state.sort === 'route' ? 'price' : 'route';
  renderList();
});

$('#list').addEventListener('click', (e) => {
  const stopBtn = e.target.closest('[data-stop]');
  if (stopBtn) return toggleStop(stopBtn.dataset.stop);
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const m = markers.get(li.dataset.id);
  if (m) {
    if (window.innerWidth < 760) setSheet(false);
    map.setView(m.getLatLng(), Math.max(map.getZoom(), 14));
    m.openPopup();
  }
});

// Botones dentro de los popups
map.on('popupopen', (e) => {
  const el = e.popup.getElement();
  el.querySelectorAll('[data-stop]').forEach((b) =>
    b.addEventListener('click', () => {
      toggleStop(b.dataset.stop);
      const on = state.stops.has(b.dataset.stop);
      b.textContent = on ? 'Quitar parada' : 'Parar aquí';
      b.classList.toggle('on', on);
    }),
  );
});

function findItem(id) {
  const [kind, ...rest] = id.split(':');
  const key = rest.join(':');
  return kind === 'glp' ? state.routeStations.find((s) => `${s.id}` === key) : state.food.find((p) => p.id === key);
}

function toggleStop(id) {
  if (state.stops.has(id)) state.stops.delete(id);
  else {
    if (state.stops.size >= 8) return status('Google Maps admite como máximo 8 paradas intermedias', { error: true });
    const item = findItem(id);
    if (!item) return;
    state.stops.set(id, item);
  }
  renderList();
  updateGmaps();
}

// ---------- Google Maps ----------

const ll = (p) => `${p.lat},${p.lon}`;

function navUrl(p) {
  return `https://www.google.com/maps/dir/?api=1&destination=${ll(p)}&travelmode=driving`;
}

function updateGmaps() {
  const stops = [...state.stops.values()].sort((a, b) => a.along - b.along);
  const params = new URLSearchParams({ api: '1', origin: ll(state.from), destination: ll(state.to), travelmode: 'driving' });
  if (stops.length) params.set('waypoints', stops.map(ll).join('|'));
  $('#gmaps').href = `https://www.google.com/maps/dir/?${params}`;
  $('#stops-info').textContent = stops.length
    ? `${stops.length} parada${stops.length > 1 ? 's' : ''}: ${stops.map((s) => `km ${Math.round(s.along / 1000)}`).join(', ')}`
    : 'Toca + para añadir paradas';
}

// ---------- Paneles ----------

function collapseSearch(collapsed) {
  $('#route-form').hidden = collapsed;
  const sum = $('#search-summary');
  sum.hidden = !collapsed;
  if (collapsed) {
    const short = (p) => esc(p.short || p.label.split(',')[0]);
    sum.innerHTML = `<span class="dot dot-from"></span>${short(state.from)} <span class="arrow">→</span> <span class="dot dot-to"></span>${short(state.to)} <span class="edit">Editar</span>`;
  }
}
$('#search-summary').addEventListener('click', () => collapseSearch(false));

function setSheet(expanded) {
  $('#sheet').classList.toggle('expanded', expanded);
}
$('#sheet-handle').addEventListener('click', () => setSheet(!$('#sheet').classList.contains('expanded')));
$('#data-info').addEventListener('click', () => ensureStations(true).then(() => state.routes.length && applyRoute()).catch((e) => status(e.message.split('\n')[0], { error: true })));

// ---------- Arranque ----------

try {
  const last = JSON.parse(localStorage.getItem('myglp.lastTrip') || 'null');
  if (last?.from && last?.to) {
    state.from = last.from;
    state.to = last.to;
    $('#from').value = last.from.label;
    $('#to').value = last.to.label;
  }
} catch { /* sin viaje anterior */ }

ensureStations().catch((e) => {
  status(e.message.split('\n')[0], { error: true });
  $('#data-info').textContent = 'Sin precios de GLP · toca aquí para reintentar';
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
