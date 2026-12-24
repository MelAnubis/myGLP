import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadWithRetry } from '../scripts/retry.mjs';

const log = { log() {}, error() {} };
const good = { updated: '24/12/2026 21:15', stations: new Array(100).fill({}) };
const fail = async () => { throw new Error('HTTP 503'); };

function setup() {
  const waits = [];
  return { waits, opts: { delays: [1, 2], log, wait: async (ms) => { waits.push(ms); } } };
}

test('repite tras un 503 y devuelve los datos cuando la fuente responde', async () => {
  const { waits, opts } = setup();
  let calls = 0;
  const flaky = async () => (++calls < 3 ? fail() : good);
  assert.equal(await downloadWithRetry([['A', flaky], ['B', fail]], opts), good);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [1, 2]);
});

test('usa la fuente de reserva sin esperar', async () => {
  const { waits, opts } = setup();
  assert.equal(await downloadWithRetry([['A', fail], ['B', async () => good]], opts), good);
  assert.deepEqual(waits, []);
});

test('devuelve null si se agotan los intentos o la respuesta es incompleta', async () => {
  const { waits, opts } = setup();
  const partial = async () => ({ updated: '', stations: [{}] });
  assert.equal(await downloadWithRetry([['A', fail], ['B', partial]], opts), null);
  assert.deepEqual(waits, [1, 2]);
});
