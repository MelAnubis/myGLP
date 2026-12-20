// Servicios externos gratuitos: búsqueda de direcciones, rutas en coche y lugares de OpenStreetMap.

import { samplePoints } from './geo.js';

async function fetchJson(url, opts = {}, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Búsqueda de direcciones ----------

function photonLabel(p) {
  const parts = [p.name, p.street && (p.housenumber ? `${p.street} ${p.housenumber}` : p.street), p.city || p.town || p.village, p.state];
  return [...new Set(parts.filter(Boolean))].join(', ');
}

/** Sugerencias mientras se escribe (Photon, con Nominatim como reserva). */
export async function suggestPlaces(query, near) {
  const q = query.trim();
  if (q.length < 3) return [];
  try {
    const params = new URLSearchParams({ q, limit: '6', lang: 'es' });
    // Sesgo hacia España (o hacia la posición actual si se conoce)
    params.set('lat', near ? near[0] : 40.2);
    params.set('lon', near ? near[1] : -3.7);
    const data = await fetchJson(`https://photon.komoot.io/api/?${params}`, {}, 8000);
    const out = data.features.map((f) => ({
      label: photonLabel(f.properties),
      lat: f.geometry.coordinates[1],
      lon: f.geometry.coordinates[0],
    }));
    if (out.length) return out;
  } catch {
    /* pasamos a Nominatim */
  }
  return geocode(q);
}

/** Geocodificación de una dirección completa (Nominatim). */
export async function geocode(query) {
  const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '5', countrycodes: 'es,pt,fr,ad', 'accept-language': 'es' });
  const data = await fetchJson(`https://nominatim.openstreetmap.org/search?${params}`, {}, 12000);
  return data.map((d) => ({ label: d.display_name, lat: Number(d.lat), lon: Number(d.lon) }));
}

/** Nombre legible de unas coordenadas. */
export async function reverseGeocode(lat, lon) {
  try {
    const params = new URLSearchParams({ lat, lon, format: 'jsonv2', zoom: '16', 'accept-language': 'es' });
    const d = await fetchJson(`https://nominatim.openstreetmap.org/reverse?${params}`, {}, 8000);
    const a = d.address || {};
    return [a.road, a.city || a.town || a.village].filter(Boolean).join(', ') || d.display_name;
  } catch {
    return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  }
}

// ---------- Rutas ----------

/**
 * Calcula rutas en coche (OSRM). Devuelve hasta 3 alternativas:
 * [{ line: [[lat, lon], ...], distance (m), duration (s) }]
 */
export async function route(from, to) {
  const coords = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&alternatives=3`;
  const data = await fetchJson(url, {}, 30000);
  if (data.code !== 'Ok' || !data.routes?.length) throw new Error('No se encontró una ruta en coche');
  return data.routes.map((r) => ({
    line: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
    distance: r.distance,
    duration: r.duration,
  }));
}

// ---------- Sitios para comer (OpenStreetMap / Overpass) ----------

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

async function overpass(query) {
  let lastErr;
  for (const url of OVERPASS) {
    try {
      return await fetchJson(url, { method: 'POST', body: new URLSearchParams({ data: query }) }, 40000);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

const FOOD = 'restaurant|fast_food|cafe';

/**
 * Busca sitios para comer:
 *  - alrededor de cada gasolinera con GLP de la ruta (radio `stationRadius`),
 *  - y áreas de servicio / restaurantes junto a la propia ruta (radio `routeRadius`).
 */
export async function findFood(routePrepared, stations, { stationRadius = 800, routeRadius = 300 } = {}) {
  const parts = [];
  for (const s of stations.slice(0, 60)) {
    parts.push(`nwr(around:${stationRadius},${s.lat},${s.lon})["amenity"~"^(${FOOD})$"];`);
  }
  // Polilínea muestreada: Overpass admite "around" sobre una línea de puntos.
  const pts = samplePoints(routePrepared, 2000).map(([la, lo]) => `${la.toFixed(5)},${lo.toFixed(5)}`);
  // Se divide en tramos para no superar el tamaño de consulta.
  for (let i = 0; i < pts.length; i += 150) {
    const chunk = pts.slice(Math.max(0, i - 1), i + 150).join(',');
    parts.push(`nwr(around:${routeRadius},${chunk})["highway"="services"];`);
    parts.push(`nwr(around:${routeRadius},${chunk})["amenity"="restaurant"];`);
  }
  const q = `[out:json][timeout:35];(${parts.join('')});out center tags 600;`;
  const data = await overpass(q);
  const seen = new Set();
  const out = [];
  for (const el of data.elements || []) {
    const key = `${el.type}/${el.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) continue;
    const t = el.tags || {};
    out.push({
      id: key,
      lat,
      lon,
      name: t.name || t.brand || (t.highway === 'services' ? 'Área de servicio' : 'Sin nombre'),
      kind: t.highway === 'services' ? 'services' : t.amenity,
      cuisine: t.cuisine ? t.cuisine.split(';').map((c) => c.trim().replace(/_/g, ' ')) : [],
      hours: t.opening_hours || '',
      website: t.website || t['contact:website'] || '',
      phone: t.phone || t['contact:phone'] || '',
      tags: t,
    });
  }
  return out;
}

/**
 * Puntuación orientativa de un sitio para comer (OpenStreetMap no tiene valoraciones):
 * favorece restaurantes con nombre, tipo de cocina, horario y web, y los que están junto a una gasolinera con GLP.
 */
export function foodScore(place, nearGlp) {
  let s = 0;
  if (place.kind === 'restaurant') s += 3;
  else if (place.kind === 'services') s += 2.5;
  else if (place.kind === 'cafe') s += 1.5;
  else s += 1;
  if (place.name && place.name !== 'Sin nombre') s += 1;
  if (place.cuisine.length) s += 1;
  if (place.hours) s += 1;
  if (place.website) s += 0.5;
  if (place.phone) s += 0.25;
  if (place.cuisine.some((c) => /regional|spanish|española|tapas|asador|grill|mediterr/i.test(c))) s += 0.5;
  if (nearGlp) s += 2;
  if (place.tags?.brand && place.kind === 'fast_food') s -= 0.5;
  return s;
}

const CUISINE_ES = {
  regional: 'regional', spanish: 'española', tapas: 'tapas', pizza: 'pizzería', burger: 'hamburguesas',
  kebab: 'kebab', chinese: 'china', italian: 'italiana', coffee_shop: 'cafetería', sandwich: 'bocadillos',
  seafood: 'marisco', mediterranean: 'mediterránea', grill: 'parrilla', steak_house: 'asador',
  chicken: 'pollo', mexican: 'mexicana', japanese: 'japonesa', sushi: 'sushi', indian: 'india', asian: 'asiática',
  breakfast: 'desayunos', international: 'internacional', vegetarian: 'vegetariana',
};
export const cuisineEs = (c) => CUISINE_ES[c.replace(/ /g, '_')] || c;
