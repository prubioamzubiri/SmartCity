// Primero el idioma y el escenario: fijan el idioma y las semillas antes de que se carguen el motor, el tiempo y los eventos.
import { lang } from './lang.js';
import { scenario } from './scenario.js';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { SimEngine } from '../src/core/engine.js';
import { Store } from './store.js';
import { applyFaultEnv, createFaults } from './faults.js';
import { DEFAULT_SCALE, Runtime } from './runtime.js';
import { createApp } from './app.js';
import { withStatic } from './static.js';
import { Archiver, archiveTarget, checkArchive, scpSend } from './archive.js';
import { simDate } from '../src/traffic/demand.js';
import { withBikeStations } from '../src/bikes/sharing.js';
import { CONFIG } from '../src/config.js';

const env = process.env;
const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);

const cityFile = env.CITY_FILE ?? 'public/data/city.json';
const municipalFile = env.MUNICIPAL_FILE ?? path.join(path.dirname(cityFile), 'municipal.json');
const dbFile = env.DB_FILE ?? 'data/smartcity.db';
const port = Number(env.PORT ?? 8080);

if (!fs.existsSync(cityFile)) {
  console.error(`No existe ${cityFile}. Ejecuta "npm run fetch-osm" o define CITY_FILE.`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const data = JSON.parse(fs.readFileSync(cityFile, 'utf8'));
// Sin puestos de OSM en el mapa, usa el catálogo municipal igual que el visor.
const municipal = fs.existsSync(municipalFile) ? JSON.parse(fs.readFileSync(municipalFile, 'utf8')) : null;
withBikeStations(data, municipal);
let faultSettings;
try {
  faultSettings = applyFaultEnv();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const faults = createFaults();
const store = new Store(dbFile, { faults });
const runtime = new Runtime({
  engine: new SimEngine({ data }),
  store,
  scale: Number(env.SIM_SCALE ?? DEFAULT_SCALE),
  checkpointMs: Number(env.CHECKPOINT_SECONDS ?? 30) * 1000,
  log,
});
if (scenario.seed !== undefined || scenario.start) log(`Escenario: ${JSON.stringify(scenario)} (solo cuenta si la base de datos es nueva)`);
// La semilla queda ligada a la ciudad: cambiarla con la ciudad en marcha mezclaría dos historias distintas.
const savedSeed = store.getMeta('seed');
if (savedSeed === null) store.setMeta('seed', CONFIG.sim.seed);
else if (savedSeed !== CONFIG.sim.seed) {
  console.error(`Esta ciudad se creó con SCENARIO_SEED=${savedSeed} y ahora es ${CONFIG.sim.seed}. Vuelve a poner ${savedSeed} o borra su volumen para empezar una ciudad nueva.`);
  process.exit(1);
}
if (!env.SMARTCITY_TOKEN) log('SMARTCITY_TOKEN no definido: cualquiera puede modificar la ciudad');

// Demanda en hora punta (la fija el servidor; los alumnos no la pueden cambiar).
const demand = {};
for (const [key, name] of [['maxCars', 'MAX_CARS'], ['maxPedestrians', 'MAX_PEDESTRIANS']]) {
  if (!env[name]) continue;
  const value = Number(env[name]);
  if (!Number.isFinite(value) || value < 0) {
    console.error(`${name} debe ser un número positivo: ${env[name]}`);
    process.exit(1);
  }
  demand[key] = value;
}
if (Object.keys(demand).length) {
  runtime.mutate((e) => e.setParams(demand));
  log(`Demanda en hora punta: ${JSON.stringify(runtime.engine.params)}`);
}
if (Object.keys(faultSettings).length) log(`Fallos de los sensores: ${JSON.stringify(CONFIG.faults)}`);
if (CONFIG.faults.enabled && !env.RAW_DATA_KEY) {
  log('RAW_DATA_KEY no definido: todos reciben los datos con fallos de sensores (también la métrica del profesor)');
}
// Límites: días de histórico que descargan los alumnos y sensores por tipo (0 = sin límite).
const limit = (name, fallback) => {
  if (!env[name]) return fallback;
  const value = Number(env[name]);
  if (!Number.isInteger(value) || value < 0) {
    console.error(`${name} debe ser un entero mayor o igual que 0: ${env[name]}`);
    process.exit(1);
  }
  return value;
};
const downloadDays = limit('DOWNLOAD_MAX_DAYS', CONFIG.history.downloadDays);
const maxSensors = limit('MAX_SENSORS', CONFIG.sensors.max);
const api = createApp({
  runtime, store, token: env.SMARTCITY_TOKEN, corsOrigin: env.CORS_ORIGIN ?? '*', rawKey: env.RAW_DATA_KEY ?? '', faults,
  downloadDays, maxSensors,
});
// STATIC_DIR: el propio servidor sirve también el visor compilado (imagen de los alumnos, un solo puerto).
const staticDir = env.STATIC_DIR;
if (staticDir && !fs.existsSync(path.join(staticDir, 'index.html'))) {
  console.error(`STATIC_DIR=${staticDir} no tiene index.html. Compila el visor con "npm run build".`);
  process.exit(1);
}
const server = http.createServer(staticDir ? withStatic(api, staticDir, { lang }) : api);
if (staticDir) log(`Visor en http://localhost:${port}/ (desde ${staticDir})`);
log(`Descargas de los alumnos: ${downloadDays ? `últimos ${downloadDays} días simulados` : 'sin límite'} · sensores por tipo: ${maxSensors || 'sin límite'}`);

// Lo antiguo se borra para que el disco no se llene; con ARCHIVE_SCP, antes se envía a los profesores (y si el envío
// falla no se borra). ARCHIVE_AFTER_DAYS=0: no se borra nunca.
let archiveTimer = null;
const archiveDays = limit('ARCHIVE_AFTER_DAYS', CONFIG.history.archiveAfterDays);
if (archiveDays > 0) {
  const dir = env.ARCHIVE_DIR || path.join(path.dirname(dbFile), 'archive');
  const knownHosts = path.join(dir, 'known_hosts');
  let dest;
  try {
    dest = archiveTarget(env, dir);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const archiver = new Archiver({
    store,
    now: () => runtime.engine.simTime,
    afterDays: archiveDays,
    dir,
    name: env.ARCHIVE_NAME || `smartcity-${CONFIG.sim.seed}`,
    send: dest ? scpSend({ ...dest, knownHosts }) : null,
    log,
  });
  const every = limit('ARCHIVE_CHECK_MINUTES', 60) * 60 * 1000 || 60 * 60 * 1000;
  const runArchive = () => archiver.run(simDate).catch((err) => log(`Archivo: no se ha podido enviar (se reintenta en ${every / 60000} min; no se ha borrado lo que no se ha enviado): ${err.message}`));
  archiveTimer = setInterval(runArchive, every);
  setTimeout(runArchive, 60 * 1000); // primera pasada al minuto de arrancar
  if (dest) {
    log(`Archivo: lo de más de ${archiveDays} días simulados se envía a ${dest.target} (puerto ${dest.port}${dest.key ? '' : ', sin clave'}) y, si llega, se borra`);
    // Comprobación al arrancar: si falla, se sabe ya (y no se borra nada hasta que funcione).
    checkArchive(dest, knownHosts)
      .then(() => log(`Archivo: conexión con ${dest.target} correcta`))
      .catch((err) => log(`Archivo: NO se puede conectar con ${dest.target}: ${err.message.replace(/\.+$/, "")}. Revisa ARCHIVE_HOST, ARCHIVE_USER, ARCHIVE_PATH y ARCHIVE_SSH_KEY (no se borrará nada hasta que funcione)`));
  } else {
    log(`Archivo: lo de más de ${archiveDays} días simulados se borra (sin ARCHIVE_HOST ni ARCHIVE_SCP: no se guarda copia)`);
  }
} else {
  log('ARCHIVE_AFTER_DAYS=0: los históricos no se borran nunca (el disco crece todo el curso)');
}
server.listen(port, () => log(`API en http://localhost:${port} · idioma ${lang} · escala ×${runtime.scale.toFixed(2)} · ${JSON.stringify(runtime.status())}`));

const loop = runtime.start();

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  log('Cerrando: guardando estado');
  if (archiveTimer) clearInterval(archiveTimer);
  runtime.stop();
  await loop;
  server.close();
  store.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
