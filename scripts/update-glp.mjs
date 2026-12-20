// Descarga los precios del GLP y guarda las gasolineras en data/glp.json, que la app lee
// desde su propio servidor (así el navegador no choca con las restricciones del Ministerio).
// Fuente principal: Geoportal de Gasolineras (responde también desde fuera de España).
// Reserva: servicio REST de precios del Ministerio.
// Lo ejecuta la acción programada .github/workflows/update-glp.yml.
import { writeFile, mkdir } from 'node:fs/promises';
import {
  GEOPORTAL_URL, geoportalQuery, parseGeoportalResponse, MINISTRY_URL, parseMinistryResponse,
} from '../js/stations-parse.js';

async function fromGeoportal() {
  const res = await fetch(GEOPORTAL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json' },
    body: JSON.stringify(geoportalQuery()),
  });
  if (!res.ok) throw new Error(`Geoportal HTTP ${res.status}`);
  return parseGeoportalResponse(await res.json());
}

async function fromMinistry() {
  const res = await fetch(MINISTRY_URL, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Ministerio HTTP ${res.status}`);
  return parseMinistryResponse(await res.json());
}

let data;
for (const [name, fn] of [['Geoportal', fromGeoportal], ['Ministerio', fromMinistry]]) {
  try {
    data = await fn();
    if (data.stations.length < 100) throw new Error(`solo ${data.stations.length} gasolineras`);
    console.log(`${name}: ${data.stations.length} gasolineras con GLP · ${data.updated}`);
    break;
  } catch (err) {
    console.error(`${name}: ${err.message}`);
    data = null;
  }
}
if (!data) {
  console.error('No se pudo descargar ninguna fuente: se conserva la copia anterior');
  process.exit(1);
}
data.generated = new Date().toISOString();
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/glp.json', import.meta.url), JSON.stringify(data));
