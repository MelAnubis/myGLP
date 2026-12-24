// Descarga los precios del GLP y guarda las gasolineras en data/glp.json, que la app lee
// desde su propio servidor (así el navegador no choca con las restricciones del Ministerio).
// Fuente principal: Geoportal de Gasolineras (responde también desde fuera de España).
// Reserva: servicio REST de precios del Ministerio.
// Lo ejecuta la acción programada .github/workflows/update-glp.yml.
import { writeFile, mkdir } from 'node:fs/promises';
import {
  GEOPORTAL_URL, geoportalQuery, parseGeoportalResponse, MINISTRY_URL, parseMinistryResponse,
} from '../js/stations-parse.js';
import { downloadWithRetry } from './retry.mjs';

const TIMEOUT_MS = 60000; // por petición, para que una conexión colgada no bloquee la acción

async function fromGeoportal() {
  const res = await fetch(GEOPORTAL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json' },
    body: JSON.stringify(geoportalQuery()),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Geoportal HTTP ${res.status}`);
  return parseGeoportalResponse(await res.json());
}

async function fromMinistry() {
  const res = await fetch(MINISTRY_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Ministerio HTTP ${res.status}`);
  return parseMinistryResponse(await res.json());
}

const data = await downloadWithRetry([['Geoportal', fromGeoportal], ['Ministerio', fromMinistry]]);
if (!data) {
  console.error('No se pudo descargar ninguna fuente: se conserva la copia anterior');
  process.exit(1);
}
data.generated = new Date().toISOString();
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/glp.json', import.meta.url), JSON.stringify(data));
