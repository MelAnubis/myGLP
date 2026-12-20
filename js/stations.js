// Carga de gasolineras con GLP.
// 1) data/glp.json: copia que una acción de GitHub descarga del Geoportal del Ministerio cada 3 horas
//    y que se sirve desde la propia web (rápida y sin bloqueos del navegador).
// 2) Si no hay conexión: la última copia guardada en el móvil.
// 3) Último recurso: el servicio del Ministerio directamente o a través de proxies públicos.

import { MINISTRY_URL, parseMinistryResponse } from './stations-parse.js';

const CACHE_KEY = 'myglp.stations.v2';
const FRESH_MS = 30 * 60 * 1000;

const PROXIES = [
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
];

async function fetchJson(url, timeoutMs, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function readCache() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
  } catch {
    return null;
  }
}

function writeCache(data) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    /* almacenamiento lleno o modo privado: seguimos sin caché */
  }
}

/**
 * Devuelve { updated, stations, fetchedAt, source, stale? }.
 * @param {(msg: string) => void} onStatus mensajes de progreso para la interfaz
 * @param {boolean} force ignora la caché reciente
 */
export async function loadStations(onStatus = () => {}, force = false) {
  const cached = readCache();
  if (!force && cached && Date.now() - cached.fetchedAt < FRESH_MS) return { ...cached, source: 'caché' };

  const attempts = [
    { label: 'datos del Ministerio', run: () => fetchJson(`./data/glp.json?t=${Math.floor(Date.now() / 600000)}`, 20000) },
    { label: 'Ministerio (directo)', run: () => fetchJson(MINISTRY_URL, 30000).then(parseMinistryResponse) },
    ...PROXIES.map((p, i) => ({
      label: `Ministerio (vía proxy ${i + 1})`,
      run: () => fetchJson(p(MINISTRY_URL), 45000).then(parseMinistryResponse),
    })),
  ];

  const errors = [];
  for (const a of attempts) {
    try {
      onStatus(`Descargando precios de GLP (${a.label})…`);
      const data = await a.run();
      if (!data || !Array.isArray(data.stations) || data.stations.length === 0) throw new Error('vacío');
      const result = { updated: data.updated, stations: data.stations, fetchedAt: Date.now() };
      writeCache(result);
      return { ...result, source: a.label };
    } catch (err) {
      errors.push(`${a.label}: ${err.message || err}`);
      // Si la copia propia falla por falta de conexión, mejor usar la caché que esperar a los demás.
      if (cached && !navigator.onLine) break;
    }
  }
  if (cached) return { ...cached, source: 'caché antigua', stale: true };
  throw new Error(`No se pudieron obtener los precios.\n${errors.join('\n')}`);
}
