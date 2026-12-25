const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Esperas entre rondas (ms). Son pocas y cortas: si el Ministerio rechaza a este servidor,
// insistir no ayuda y la acción de GitHub pasa el relevo a otro.
export const RETRY_DELAYS = [10, 30].map((s) => s * 1000);

/**
 * Prueba las fuentes en orden y, si fallan todas, repite la ronda tras cada espera.
 * @param {Array<[string, () => Promise<{ updated: string, stations: Array }>]>} sources
 * @returns {Promise<object|null>} los datos de la primera fuente válida, o null si no hubo ninguna
 */
export async function downloadWithRetry(sources, { delays = RETRY_DELAYS, minStations = 100, wait = sleep, log = console } = {}) {
  for (let round = 0; ; round++) {
    for (const [name, fn] of sources) {
      try {
        const data = await fn();
        if (data.stations.length < minStations) throw new Error(`solo ${data.stations.length} gasolineras`);
        log.log(`${name}: ${data.stations.length} gasolineras con GLP · ${data.updated}`);
        return data;
      } catch (err) {
        log.error(`${name}: ${err.message}`);
      }
    }
    if (round >= delays.length) return null;
    log.log(`Intento ${round + 1} de ${delays.length + 1} fallido: se repite en ${delays[round] / 1000} s`);
    await wait(delays[round]);
  }
}
