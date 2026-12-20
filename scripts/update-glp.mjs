// Descarga los precios del Ministerio y guarda solo las gasolineras con GLP en data/glp.json.
// Lo ejecuta la acción programada de GitHub (.github/workflows/update-glp.yml).
// Si el servicio no responde, sale con error y el archivo anterior se conserva.
import { writeFile, mkdir } from 'node:fs/promises';
import { MINISTRY_URL, parseMinistryResponse } from '../js/stations-parse.js';

const res = await fetch(MINISTRY_URL, { headers: { Accept: 'application/json' } });
if (!res.ok) {
  console.error(`El servicio del Ministerio respondió HTTP ${res.status}`);
  process.exit(1);
}
const data = parseMinistryResponse(await res.json());
if (data.stations.length < 100) {
  console.error(`Solo ${data.stations.length} gasolineras con GLP: no se sobrescribe la copia`);
  process.exit(1);
}
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/glp.json', import.meta.url), JSON.stringify(data));
console.log(`${data.stations.length} gasolineras con GLP · ${data.updated}`);
