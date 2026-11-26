import { CONFIG } from '../src/config.js';
import { simDate } from '../src/traffic/demand.js';

// Una semana real equivale a un año simulado.
export const DEFAULT_SCALE = 365 / 7;

const RETRY_MS = 5000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));

// Enlaza el motor con el reloj real: el tiempo simulado avanza aunque no haya ningún cliente conectado,
// y tras una parada se recupera el tiempo perdido simulando hasta "ahora".
export class Runtime {
  constructor({ engine, store, now = Date.now, scale = DEFAULT_SCALE, checkpointMs = 30000, sliceSteps = 300, log = () => {} }) {
    this.engine = engine;
    this.store = store;
    this.now = now;
    this.checkpointMs = checkpointMs;
    this.sliceSteps = sliceSteps;
    this.log = log;
    this.running = false;
    this.lastCheckpoint = now();
    this.anchor = store.getMeta('anchor');
    if (!this.anchor) {
      this.anchor = { wallMs: now(), simSeconds: CONFIG.sim.startSeconds, scale };
      store.setMeta('anchor', this.anchor);
    } else if (this.anchor.scale !== scale) {
      log(`SIM_SCALE=${scale} ignorado: la base de datos se creó con escala ${this.anchor.scale}`);
    }
    engine.scale = this.anchor.scale; // los autobuses dependen de la escala del reloj
    const snapshot = store.loadSnapshot();
    if (snapshot) {
      if (!engine.restore(snapshot)) log('Snapshot incompatible con los datos de la ciudad: los coches se reinician');
    } else {
      this.checkpoint();
    }
  }

  get scale() {
    return this.anchor.scale;
  }

  simTimeAt(wallMs) {
    return this.anchor.simSeconds + ((wallMs - this.anchor.wallMs) / 1000) * this.anchor.scale;
  }

  // Un tramo de simulación acotado para no bloquear el servidor durante la recuperación. true = al día.
  tick() {
    const caughtUp = this.engine.advanceTo(this.simTimeAt(this.now()), this.sliceSteps);
    if (this.now() - this.lastCheckpoint >= this.checkpointMs) this.checkpoint();
    return caughtUp;
  }

  // Si guardar falla (disco lleno, base de datos bloqueada...), los registros sacados del motor se guardan para el
  // siguiente intento: si no, se perderían y quedaría un hueco en los históricos aunque la ciudad siguiera.
  checkpoint() {
    const records = this.engine.drainRecords();
    if (this.unsaved) {
      for (const [kind, rows] of Object.entries(records)) (this.unsaved[kind] ??= []).push(...rows);
    }
    const batch = this.unsaved ?? records;
    try {
      this.store.checkpoint(this.engine.snapshot(), batch, this.now());
    } catch (err) {
      this.unsaved = batch;
      throw err;
    }
    this.unsaved = null;
    this.lastCheckpoint = this.now();
  }

  // Aplica un cambio de configuración y lo persiste de inmediato.
  mutate(fn) {
    const result = fn(this.engine);
    this.checkpoint();
    return result;
  }

  status() {
    const target = this.simTimeAt(this.now());
    const behind = Math.max(0, target - this.engine.simTime);
    return {
      scale: this.scale,
      simSeconds: this.engine.simTime,
      simTime: simDate(this.engine.simTime).toISOString().slice(0, 19),
      behindSimSeconds: Math.round(behind),
      caughtUp: behind <= this.scale, // menos de 1 s real de retraso
      cars: this.engine.sim.activeCount,
    };
  }

  // Un error al simular o al guardar no tumba el servidor (la API sigue respondiendo): se registra y se reintenta.
  // Lo pendiente de guardar no se pierde (ver checkpoint).
  async start() {
    this.running = true;
    let lastError = '';
    while (this.running) {
      let caughtUp;
      try {
        caughtUp = this.tick();
        lastError = '';
      } catch (err) {
        const text = err?.stack ?? String(err);
        if (text !== lastError) this.log(`Error en la simulación (se reintenta cada ${RETRY_MS / 1000} s): ${text}`);
        lastError = text;
        this.lastError = { message: err?.message ?? String(err), at: this.now() };
        await sleep(RETRY_MS);
        continue;
      }
      this.lastError = null;
      await (caughtUp ? sleep(100) : yieldToEventLoop());
    }
  }

  stop() {
    this.running = false;
    try {
      this.checkpoint();
    } catch (err) {
      this.log(`No se ha podido guardar al cerrar: ${err.message}`);
    }
  }
}
