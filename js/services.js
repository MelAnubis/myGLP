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

const FOOD = 'restaurant|fast_food|cafe';

// Servidores Overpass (todos admiten peticiones desde el navegador). Se prueban en orden.
const OVERPASS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

async function overpass(query) {
  let lastErr;
  for (const url of OVERPASS) {
    try {
      const data = await fetchJson(url, { method: 'POST', body: new URLSearchParams({ data: query }) }, 20000);
      if (data && Array.isArray(data.elements)) return data;
      throw new Error('respuesta no válida');
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

/**
 * Busca sitios para comer y áreas de servicio en un tramo de la ruta (de fromM a toM metros).
 * La consulta se hace con cajas pequeñas de ~10 km a lo largo del tramo (mucho más ligera que
 * buscar alrededor de toda la ruta); después se filtran por distancia real a la ruta en el móvil.
 */
export async function findFood(routePrepared, fromM, toM, radiusM = 1000) {
  const pts = samplePoints(routePrepared, 1000).filter((_, i) => i * 1000 >= fromM - 1000 && i * 1000 <= toM + 1000);
  if (pts.length < 2) return [];
  const padLat = radiusM / 111000;
  const boxes = [];
  for (let i = 0; i < pts.length - 1; i += 10) {
    const seg = pts.slice(i, i + 11);
    const la = seg.map((p) => p[0]), lo = seg.map((p) => p[1]);
    const padLon = padLat / Math.cos((la[0] * Math.PI) / 180);
    boxes.push([Math.min(...la) - padLat, Math.min(...lo) - padLon, Math.max(...la) + padLat, Math.max(...lo) + padLon].map((x) => x.toFixed(4)).join(','));
  }
  const parts = boxes.map((b) => `nwr["amenity"~"^(${FOOD})$"](${b});nwr["highway"="services"](${b});`);
  const q = `[out:json][timeout:20];(${parts.join('')});out tags center 2500;`;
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
