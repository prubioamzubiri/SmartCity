import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { SimEngine } from '../src/core/engine.js';
import { Store } from '../server/store.js';
import { Runtime } from '../server/runtime.js';
import { createApp } from '../server/app.js';
import { Archiver, archiveTarget } from '../server/archive.js';
import { simDate } from '../src/traffic/demand.js';

const DAY = 86400;
const iso = (s) => simDate(s).toISOString().slice(0, 19);
const cityRow = (s) => ({ timestamp: iso(s), weekday: 'lunes', cars: Math.round(s / 3600) });
const graph = () => ({ nodes: [0, 0, 400, 0, 400, 400], ways: [[2, 0, 0, 1, 2]], signals: [] });

async function serve(t, options) {
  const store = new Store();
  const engine = new SimEngine({ data: graph(), maxCars: 5 });
  engine.advanceTo(engine.simTime + 10 * DAY);
  const runtime = new Runtime({ engine, store, now: () => 1e6, checkpointMs: 1e12 });
  // Una fila de la ciudad cada 12 h desde el principio (además de las que ha grabado el motor).
  store.checkpoint({}, { city: Array.from({ length: 20 }, (_, i) => cityRow(i * DAY / 2)) });
  const server = http.createServer(createApp({ runtime, store, token: 'tk', rawKey: 'profe', ...options }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { base: `http://127.0.0.1:${server.address().port}`, engine };
}

test('students only download the last N simulated days; the teacher key gets everything', async (t) => {
  const { base, engine } = await serve(t, { downloadDays: 3 });
  const earliest = iso(engine.simTime - 3 * DAY);
  const times = async (query = '', headers = {}) => {
    const r = await fetch(`${base}/api/city.csv${query}`, { headers });
    return { status: r.status, from: r.headers.get('x-data-from'), body: await r.text() };
  };
  const all = await times();
  assert.equal(all.status, 200);
  assert.equal(all.from, earliest);
  const stamps = all.body.trim().split('\n').slice(1).map((l) => l.split(',')[0]);
  assert.ok(stamps.length > 0 && stamps.every((s) => s >= earliest), 'sin from: solo el último tramo');
  const old = await times('?from=2026-01-05');
  assert.equal(old.status, 400);
  assert.match(JSON.parse(old.body).error, /últimos 3 días simulados/);
  assert.equal((await times(`?from=${earliest.slice(0, 16)}`)).status, 200);
  const teacher = await times('?from=2026-01-05', { 'X-Raw-Key': 'profe' });
  assert.equal(teacher.status, 200);
  assert.ok(teacher.body.includes('2026-01-05T00:00:00'), 'la clave del profesor no tiene límite');
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(state.limits, { downloadDays: 3, maxSensors: 100, downloadFrom: earliest });
});

test('without a limit (0) everything can be downloaded', async (t) => {
  const { base } = await serve(t, { downloadDays: 0 });
  const r = await fetch(`${base}/api/city.csv?from=2026-01-05`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-data-from'), null);
});

test('a city has at most MAX_SENSORS sensors of each type', async (t) => {
  const { base } = await serve(t, { maxSensors: 1 });
  const post = (kind) => fetch(`${base}/api/${kind}`, { method: 'POST', headers: { Authorization: 'Bearer tk', 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 200, z: 0 }) });
  assert.equal((await post('sensors')).status, 201);
  const second = await post('sensors');
  assert.equal(second.status, 409);
  assert.match((await second.json()).error, /Límite de sensores/);
  assert.equal((await post('pedestrian-sensors')).status, 201, 'el límite es por tipo');
  assert.equal((await post('pedestrian-sensors')).status, 409);
});

test('old months are archived, sent and only then deleted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archivo-'));
  const inbox = fs.mkdtempSync(path.join(os.tmpdir(), 'destino-'));
  try {
    const store = new Store();
    const rows = Array.from({ length: 120 }, (_, i) => cityRow(i * DAY)); // ~4 meses, una fila al día
    store.checkpoint({}, { city: rows, faults: [] });
    store.db.prepare("INSERT INTO fault_records (timestamp, kind, entity_id, column_name, dato_real, dato_mostrado) VALUES ('2026-01-10T00:00:00', 'city', NULL, 'cars', 5, -47)").run();
    const now = 120 * DAY;
    let fail = true;
    const archiver = new Archiver({
      store, now: () => now, afterDays: 45, dir, name: 'grupo 1',
      send: async (file) => {
        if (fail) throw new Error('sin conexión');
        fs.copyFileSync(file, path.join(inbox, path.basename(file)));
      },
    });
    // Corte: principio del mes de «hace 45 días» (120 − 45 = día 75 → 21 de marzo) → se archivan enero y febrero.
    assert.equal(archiver.cutoff(simDate), '2026-03-01');
    await assert.rejects(archiver.run(simDate), /sin conexión/);
    assert.equal(store.count('city'), 120, 'si el envío falla no se borra nada');

    fail = false;
    const sent = await archiver.run(simDate);
    assert.deepEqual(sent.map((s) => `${s.kind} ${s.month} ${s.rows}`), ['city 2026-01 27', 'city 2026-02 28', 'faults 2026-01 1']);
    assert.deepEqual(fs.readdirSync(inbox).sort(), ['grupo_1_city_2026-01.csv.gz', 'grupo_1_city_2026-02.csv.gz', 'grupo_1_faults_2026-01.csv.gz']);
    const january = gunzipSync(fs.readFileSync(path.join(inbox, 'grupo_1_city_2026-01.csv.gz'))).toString().trim().split('\n');
    assert.equal(january.length, 28);
    assert.match(january[1], /^2026-01-05T00:00:00,/);
    assert.equal(store.count('city'), 120 - 55);
    assert.equal(store.oldest('city'), '2026-03-01T00:00:00');
    assert.equal(fs.readdirSync(dir).length, 0, 'los archivos enviados se borran del servidor');
    assert.deepEqual(await archiver.run(simDate), [], 'nada más que archivar hasta que pase otro mes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(inbox, { recursive: true, force: true });
  }
});

test('without scp the old months are deleted without sending anything', async () => {
  const dir = path.join(os.tmpdir(), `sin-scp-${process.pid}`);
  const store = new Store();
  store.checkpoint({}, { city: Array.from({ length: 120 }, (_, i) => cityRow(i * DAY)) });
  const logs = [];
  const archiver = new Archiver({ store, now: () => 120 * DAY, afterDays: 45, dir, log: (m) => logs.push(m) });
  const done = await archiver.run(simDate);
  assert.deepEqual(done.map((s) => `${s.kind} ${s.month} ${s.rows}`), ['city 2026-01 27', 'city 2026-02 28']);
  assert.equal(store.count('city'), 65);
  assert.equal(store.oldest('city'), '2026-03-01T00:00:00');
  assert.equal(fs.existsSync(dir), false, 'sin scp no se escribe ningún archivo');
  assert.match(logs[0], /sin ARCHIVE_SCP no se envía/);
});

test('the archive destination comes from ARCHIVE_HOST, ARCHIVE_USER, ARCHIVE_PATH and the key in the .env', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'destino-'));
  try {
    const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk=\n-----END OPENSSH PRIVATE KEY-----\n';
    assert.equal(archiveTarget({}, dir), null, 'sin destino: se borra sin enviar');
    const a = archiveTarget({ ARCHIVE_HOST: '10.14.4.200', ARCHIVE_USER: 'archivo', ARCHIVE_PATH: '/smartcity/', ARCHIVE_SSH_KEY: Buffer.from(pem).toString('base64') }, dir);
    assert.deepEqual({ ...a, key: undefined }, { user: 'archivo', host: '10.14.4.200', path: '/smartcity/', port: 22, target: 'archivo@10.14.4.200:/smartcity/', key: undefined });
    assert.equal(fs.readFileSync(a.key, 'utf8'), pem, 'la clave en base64 se escribe tal cual');
    assert.equal(fs.statSync(a.key).mode & 0o777, 0o600);
    // La clave pegada con los saltos como \n, y otro puerto.
    const b = archiveTarget({ ARCHIVE_HOST: 'h', ARCHIVE_USER: 'u', ARCHIVE_SSH_PORT: '2222', ARCHIVE_SSH_KEY: pem.trim().replace(/\n/g, '\\n') }, dir);
    assert.equal(fs.readFileSync(b.key, 'utf8'), pem);
    assert.equal(b.port, 2222);
    assert.equal(b.target, 'u@h:');
    // Todo junto, como antes, con la clave en un archivo.
    const keyFile = path.join(dir, 'k');
    fs.writeFileSync(keyFile, pem);
    const c = archiveTarget({ ARCHIVE_SCP: 'profe@servidor:/datos/', ARCHIVE_SSH_KEY: keyFile }, dir);
    assert.deepEqual([c.user, c.host, c.path, c.key], ['profe', 'servidor', '/datos/', keyFile]);
    assert.equal(archiveTarget({ ARCHIVE_SCP: 'profe@servidor:/datos/', ARCHIVE_SSH_KEY_FILE: '/no/existe' }, dir).key, null);
    // Errores claros al arrancar.
    assert.throws(() => archiveTarget({ ARCHIVE_HOST: 'h' }, dir), /ARCHIVE_USER/);
    assert.throws(() => archiveTarget({ ARCHIVE_HOST: 'h', ARCHIVE_USER: 'u', ARCHIVE_SSH_KEY: 'no es una clave' }, dir), /no parece una clave privada/);
    assert.throws(() => archiveTarget({ ARCHIVE_HOST: 'h', ARCHIVE_USER: 'u', ARCHIVE_SSH_PORT: 'x' }, dir), /ARCHIVE_SSH_PORT/);
    assert.throws(() => archiveTarget({ ARCHIVE_SCP: 'sin-dos-puntos' }, dir), /usuario@servidor/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
