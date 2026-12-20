// Conversión de la respuesta del servicio de precios del Ministerio (MITECO) a una lista
// compacta de gasolineras con GLP. Sin dependencias del navegador: lo usa también scripts/update-glp.mjs.

import { parseSpanishNumber } from './geo.js';

export const MINISTRY_URL =
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';

// Busca el campo de precio del GLP sin depender del nombre exacto (tildes, mayúsculas...).
function findGlpKey(sample) {
  return Object.keys(sample).find((k) => /precio/i.test(k) && /gases\s+licuados/i.test(k));
}

const pick = (o, re) => {
  const k = Object.keys(o).find((key) => re.test(key));
  return k ? o[k] : undefined;
};

/**
 * @param {object} json Respuesta completa del servicio ({ Fecha, ListaEESSPrecio: [...] }).
 * @returns {{ updated: string, stations: Array }}
 */
export function parseMinistryResponse(json) {
  const list = json && (json.ListaEESSPrecio || json.listaEESSPrecio);
  if (!Array.isArray(list) || list.length === 0) throw new Error('Respuesta sin estaciones');
  const glpKey = findGlpKey(list[0]);
  if (!glpKey) throw new Error('La respuesta no incluye el precio del GLP');
  const stations = [];
  for (const e of list) {
    const price = parseSpanishNumber(e[glpKey]);
    if (!(price > 0)) continue;
    const lat = parseSpanishNumber(pick(e, /^latitud/i));
    const lon = parseSpanishNumber(pick(e, /^longitud/i));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    stations.push({
      id: String(pick(e, /^ideess$/i) ?? `${lat},${lon}`),
      brand: (pick(e, /^r[óo]tulo$/i) || '').trim(),
      address: (pick(e, /^direcci[óo]n$/i) || '').trim(),
      town: (pick(e, /^localidad$/i) || pick(e, /^municipio$/i) || '').trim(),
      province: (pick(e, /^provincia$/i) || '').trim(),
      hours: (pick(e, /^horario$/i) || '').trim(),
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
      price,
    });
  }
  return { updated: json.Fecha || '', stations };
}

/** Convierte "20/12/2026 17:30:12" en un Date (hora peninsular aproximada) o null. */
export function parseMinistryDate(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(s || '');
  if (!m) return null;
  return new Date(+m[3], +m[2] - 1, +m[1], +m[4], +m[5], +(m[6] || 0));
}
