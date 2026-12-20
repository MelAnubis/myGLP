import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { haversine, prepareRoute, projectOnRoute, itemsNearRoute, samplePoints, simplifyIndices, parseSpanishNumber } from '../js/geo.js';
import { parseMinistryResponse, parseMinistryDate } from '../js/stations-parse.js';

// Línea recta aproximada Madrid → Valencia con muchos puntos intermedios.
const A = [40.4168, -3.7038], B = [39.4697, -0.3763];
const line = Array.from({ length: 501 }, (_, i) => [A[0] + ((B[0] - A[0]) * i) / 500, A[1] + ((B[1] - A[1]) * i) / 500]);

test('haversine Madrid–Valencia ≈ 303 km', () => {
  const d = haversine(A, B);
  assert.ok(d > 295000 && d < 310000, `${d}`);
});

test('una recta se simplifica a sus dos extremos', () => {
  assert.deepEqual(simplifyIndices(line, 25).length <= 3, true);
});

test('proyección: punto a ~1 km al norte del punto medio', () => {
  const r = prepareRoute(line);
  const mid = line[250];
  const p = projectOnRoute(r, [mid[0] + 0.009, mid[1]]);
  assert.ok(p.distance > 600 && p.distance < 1100, `distancia ${p.distance}`);
  assert.ok(Math.abs(p.along - r.length / 2) < 2000, `along ${p.along} vs ${r.length / 2}`);
});

test('itemsNearRoute filtra por distancia y ordena por km', () => {
  const r = prepareRoute(line);
  const items = [
    { id: 'lejos', lat: 41.5, lon: -1.5 },
    { id: 'final', lat: B[0] + 0.005, lon: B[1] },
    { id: 'inicio', lat: A[0], lon: A[1] + 0.005 },
  ];
  const out = itemsNearRoute(r, items, 2000);
  assert.deepEqual(out.map((o) => o.id), ['inicio', 'final']);
  assert.ok(out[1].along > out[0].along);
});

test('samplePoints reparte puntos cada N metros', () => {
  const r = prepareRoute(line);
  const pts = samplePoints(r, 10000);
  assert.ok(pts.length >= 30 && pts.length <= 33, `${pts.length}`);
});

test('parseSpanishNumber', () => {
  assert.equal(parseSpanishNumber('0,899'), 0.899);
  assert.ok(Number.isNaN(parseSpanishNumber('')));
});

test('parseMinistryResponse se queda solo con las gasolineras con GLP', async () => {
  const json = JSON.parse(await readFile(new URL('./fixtures/ministerio.json', import.meta.url), 'utf8'));
  const { updated, stations } = parseMinistryResponse(json);
  assert.equal(updated, '20/12/2026 17:30:12');
  assert.deepEqual(stations.map((s) => s.id), ['1001', '1002', '1004']);
  assert.deepEqual(stations[1], {
    id: '1002', brand: 'CEPSA', address: 'AUTOVIA A-3 KM 150', town: 'MOTILLA', province: 'CUENCA',
    hours: 'L-D: 07:00-23:00', lat: 39.9, lon: -2.1, price: 0.859,
  });
  assert.equal(parseMinistryDate(updated).getHours(), 17);
});
