import { DatabaseSync } from 'node:sqlite';
import { CITY_COLUMNS } from '../src/sensors/cityTracker.js';

export { CITY_COLUMNS };

export const TRAFFIC_COLUMNS = ['timestamp', 'weekday', 'sensor_id', 'sensor_name', 'x', 'z', 'count', 'count_fwd', 'count_bwd', 'avg_speed_kmh'];
export const PARKING_COLUMNS = ['timestamp', 'weekday', 'parking_id', 'parking_name', 'capacity', 'occupied', 'free', 'occupancy_pct'];

export const PEDESTRIAN_COLUMNS = ['timestamp', 'weekday', 'sensor_id', 'sensor_name', 'x', 'z', 'count', 'count_walk', 'count_cross', 'present'];
import { BUS_COLUMNS } from '../src/sensors/busTracker.js';
export { BUS_COLUMNS };
export const BIKE_COLUMNS = ['timestamp', 'weekday', 'station_id', 'station_name', 'x', 'z', 'capacity', 'bikes', 'free_docks', 'takes', 'returns', 'occupancy_pct'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, saved_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS traffic_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, sensor_id TEXT NOT NULL, sensor_name TEXT,
  x INTEGER, z INTEGER, count INTEGER, count_fwd INTEGER, count_bwd INTEGER, avg_speed_kmh REAL
);
CREATE INDEX IF NOT EXISTS traffic_time ON traffic_records (timestamp);
CREATE INDEX IF NOT EXISTS traffic_sensor ON traffic_records (sensor_id, timestamp);
CREATE TABLE IF NOT EXISTS parking_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, parking_id TEXT NOT NULL, parking_name TEXT,
  capacity INTEGER, occupied INTEGER, free INTEGER, occupancy_pct REAL
);
CREATE INDEX IF NOT EXISTS parking_time ON parking_records (timestamp);
CREATE INDEX IF NOT EXISTS parking_lot ON parking_records (parking_id, timestamp);
CREATE TABLE IF NOT EXISTS pedestrian_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, sensor_id TEXT NOT NULL, sensor_name TEXT,
  x INTEGER, z INTEGER, count INTEGER, count_walk INTEGER, count_cross INTEGER, present INTEGER
);
CREATE INDEX IF NOT EXISTS pedestrian_time ON pedestrian_records (timestamp);
CREATE INDEX IF NOT EXISTS pedestrian_sensor ON pedestrian_records (sensor_id, timestamp);
CREATE TABLE IF NOT EXISTS bus_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, line_id TEXT NOT NULL, stops INTEGER, buses INTEGER,
  passengers INTEGER, capacity INTEGER, occupancy_pct REAL, full_buses INTEGER, waiting INTEGER, left_behind INTEGER, fleet INTEGER, unserved INTEGER
);
CREATE INDEX IF NOT EXISTS bus_time ON bus_records (timestamp);
CREATE INDEX IF NOT EXISTS bus_line ON bus_records (line_id, timestamp);
CREATE TABLE IF NOT EXISTS bike_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, station_id TEXT NOT NULL, station_name TEXT,
  x INTEGER, z INTEGER, capacity INTEGER, bikes INTEGER, free_docks INTEGER, takes INTEGER, returns INTEGER, occupancy_pct REAL
);
CREATE INDEX IF NOT EXISTS bike_time ON bike_records (timestamp);
CREATE INDEX IF NOT EXISTS bike_station ON bike_records (station_id, timestamp);
CREATE TABLE IF NOT EXISTS city_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, weekday TEXT NOT NULL, cars INTEGER, stopped INTEGER, avg_speed_kmh REAL, buses INTEGER,
  bus_passengers INTEGER, full_buses INTEGER, bus_waiting INTEGER, suspended_lines INTEGER, bikes_in_use INTEGER,
  stations_empty INTEGER, stations_full INTEGER, parkings_full INTEGER, closed_m INTEGER, bus_only_m INTEGER,
  limited_m INTEGER, signals_all_red INTEGER, trips_done INTEGER, trip_min REAL, delay_min REAL, trips_lost INTEGER
);
CREATE INDEX IF NOT EXISTS city_time ON city_records (timestamp);
CREATE TABLE IF NOT EXISTS fault_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT, column_name TEXT NOT NULL, dato_real, dato_mostrado
);
CREATE INDEX IF NOT EXISTS fault_time ON fault_records (timestamp);
CREATE INDEX IF NOT EXISTS fault_kind_time ON fault_records (kind, timestamp);
`;

// Registro de los fallos de los sensores: por cada dato que se descarga mal, el real y el que se muestra.
// `column_name` = * cuando falta la fila entera (el sensor no envió nada).
export const FAULT_COLUMNS = ['timestamp', 'kind', 'entity_id', 'column_name', 'dato_real', 'dato_mostrado'];

export const TABLES = {
  traffic: { table: 'traffic_records', columns: TRAFFIC_COLUMNS, idColumn: 'sensor_id' },
  parking: { table: 'parking_records', columns: PARKING_COLUMNS, idColumn: 'parking_id' },
  pedestrians: { table: 'pedestrian_records', columns: PEDESTRIAN_COLUMNS, idColumn: 'sensor_id' },
  buses: { table: 'bus_records', columns: BUS_COLUMNS, idColumn: 'line_id' },
  bikes: { table: 'bike_records', columns: BIKE_COLUMNS, idColumn: 'station_id' },
  city: { table: 'city_records', columns: CITY_COLUMNS, idColumn: null },
  faults: { table: 'fault_records', columns: FAULT_COLUMNS, idColumn: 'entity_id' },
};

// Diferencias entre una fila guardada y la que se descarga (null = la fila no se descarga).
function faultsOf(kind, row, shown, idColumn) {
  const base = { timestamp: row.timestamp, kind, entity_id: idColumn ? row[idColumn] : null };
  if (shown === null) return [{ ...base, column_name: '*', dato_real: '(fila)', dato_mostrado: '' }];
  if (shown === row) return [];
  const out = [];
  for (const [column, value] of Object.entries(shown)) {
    if (value !== row[column]) out.push({ ...base, column_name: column, dato_real: row[column] ?? '', dato_mostrado: value ?? '' });
  }
  return out;
}

export class Store {
  // `faults`: fallos de los sensores (server/faults.js). Con ellos, cada lote de registros anota además qué datos se
  // descargarán mal (fault_records). Los registros se guardan siempre tal cual.
  constructor(file = ':memory:', { faults = null } = {}) {
    this.faults = faults?.enabled ? faults : null;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec(SCHEMA);
    // Bases de datos creadas con una versión anterior: añade las columnas nuevas del histórico global.
    const have = new Set(this.db.prepare('PRAGMA table_info(city_records)').all().map((c) => c.name));
    const types = { trips_done: 'INTEGER', trip_min: 'REAL', delay_min: 'REAL', trips_lost: 'INTEGER', bus_unserved: 'INTEGER', bus_demand: 'INTEGER', ped_wait_s: 'REAL', ped_waiting: 'INTEGER', ped_space: 'REAL', parking_search: 'INTEGER', parking_premium: 'REAL' };
    for (const [column, type] of Object.entries(types)) {
      if (!have.has(column)) this.db.exec(`ALTER TABLE city_records ADD COLUMN ${column} ${type}`);
    }
    const busHave = new Set(this.db.prepare('PRAGMA table_info(bus_records)').all().map((c) => c.name));
    for (const column of ['left_behind', 'fleet', 'unserved']) if (!busHave.has(column)) this.db.exec(`ALTER TABLE bus_records ADD COLUMN ${column} INTEGER`);
    this.inserts = {};
    for (const [kind, { table, columns }] of Object.entries(TABLES)) {
      this.inserts[kind] = this.db.prepare(
        `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
      );
    }
    this.getMetaStmt = this.db.prepare('SELECT value FROM meta WHERE key = ?');
    this.setMetaStmt = this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    this.saveSnapshotStmt = this.db.prepare(
      'INSERT INTO snapshot (id, data, saved_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, saved_at = excluded.saved_at',
    );
    this.loadSnapshotStmt = this.db.prepare('SELECT data FROM snapshot WHERE id = 1');
    // Filas por tipo, en memoria: /api/state las da en cada consulta y un COUNT(*) sobre decenas de millones de filas
    // (una ciudad que lo registra todo, al final del curso) tarda segundos. Se cuentan una vez y luego se suman las
    // que se insertan (nunca se borran filas).
    this.counts = {};
  }

  getMeta(key) {
    const row = this.getMetaStmt.get(key);
    return row ? JSON.parse(row.value) : null;
  }

  setMeta(key, value) {
    this.setMetaStmt.run(key, JSON.stringify(value));
  }

  loadSnapshot() {
    const row = this.loadSnapshotStmt.get();
    return row ? JSON.parse(row.data) : null;
  }

  // Registros y snapshot se guardan en una única transacción: tras un fallo el estado y los datos
  // vuelven juntos al último punto guardado y la simulación determinista regenera lo perdido.
  checkpoint(snapshot, records = {}, wallMs = Date.now()) {
    this.db.exec('BEGIN');
    try {
      for (const kind of Object.keys(TABLES)) {
        if (kind === 'faults') continue;
        const { columns, idColumn } = TABLES[kind];
        for (const r of records[kind] ?? []) {
          this.inserts[kind].run(...columns.map((c) => r[c] ?? null));
          if (!this.faults) continue;
          const row = Object.fromEntries(columns.map((c) => [c, r[c] ?? null]));
          for (const f of faultsOf(kind, row, this.faults.csvRow(kind, row), idColumn)) {
            this.inserts.faults.run(...FAULT_COLUMNS.map((c) => f[c] ?? null));
          }
        }
      }
      this.saveSnapshotStmt.run(JSON.stringify(snapshot), wallMs);
      this.db.exec('COMMIT');
      for (const kind of Object.keys(this.counts)) this.counts[kind] += records[kind]?.length ?? 0;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // Los límites `from` y `to` son marcas de tiempo simuladas ISO (from inclusivo, to exclusivo).
  // Lee por lotes con consultas cortas (cada lote sigue donde acabó el anterior) en vez de dejar un cursor abierto
  // durante toda la descarga mientras el simulador escribe en la misma conexión. Termina en la última fila que había
  // al empezar, así que una exportación siempre acaba aunque sigan llegando filas.
  *iterate(kind, { from, to, id } = {}, batch = 2000) {
    const { table, columns, idColumn } = TABLES[kind];
    const where = [];
    const args = [];
    if (to) { where.push('timestamp < ?'); args.push(to); }
    if (id && idColumn) { where.push(`${idColumn} = ?`); args.push(id); }
    const lastId = this.db.prepare(`SELECT MAX(id) AS id FROM ${table}`).get().id ?? 0;
    where.push('id <= ?');
    args.push(lastId);
    const base = `SELECT ${columns.join(',')}, timestamp AS _ts, id AS _id FROM ${table} WHERE ${where.join(' AND ')}`;
    const first = this.db.prepare(`${base} AND timestamp >= ? ORDER BY timestamp, id LIMIT ?`);
    // Cada lote sigue donde acabó el anterior con UNA sola cota inferior de `timestamp` (la del último leído). Con dos
    // (la de `from` y la del último), SQLite busca en el índice por la primera y recorre todo lo anterior en cada lote:
    // descargar un año entero de una ciudad que lo registra todo pasaba de segundos a más de dos minutos.
    const next = this.db.prepare(`${base} AND timestamp >= ? AND (timestamp > ? OR id > ?) ORDER BY timestamp, id LIMIT ?`);
    let rows = first.all(...args, from ?? '', batch);
    while (rows.length) {
      const { _ts: lastTs, _id: lastRowId } = rows[rows.length - 1];
      for (const row of rows) {
        delete row._ts;
        delete row._id;
        yield row;
      }
      if (rows.length < batch) return;
      rows = next.all(...args, lastTs, lastTs, lastRowId, batch);
    }
  }

  // Como `iterate`, pero con los fallos anotados al grabar cada fila (lo que ven los alumnos). Así, cambiar las
  // frecuencias de los fallos no cambia los datos ya grabados: lo descargado y el registro siempre coinciden.
  *iterateShown(kind, filters = {}, batch = 2000) {
    const { idColumn } = TABLES[kind];
    const query = this.db.prepare(
      'SELECT timestamp, entity_id, column_name, dato_mostrado FROM fault_records WHERE kind = ? AND timestamp >= ? AND timestamp <= ?',
    );
    const keyOf = (timestamp, entity) => `${timestamp}|${entity ?? ''}`;
    let rows = [];
    const shown = function* () {
      const faults = new Map();
      for (const f of query.all(kind, rows[0].timestamp, rows[rows.length - 1].timestamp)) {
        const k = keyOf(f.timestamp, f.entity_id);
        if (!faults.has(k)) faults.set(k, []);
        faults.get(k).push(f);
      }
      for (const row of rows) {
        const own = faults.get(keyOf(row.timestamp, idColumn ? row[idColumn] : null));
        if (!own) {
          yield row;
          continue;
        }
        if (own.some((f) => f.column_name === '*')) continue; // la fila no llegó
        const out = { ...row };
        for (const f of own) out[f.column_name] = f.dato_mostrado;
        yield out;
      }
      rows = [];
    };
    for (const row of this.iterate(kind, filters, batch)) {
      rows.push(row);
      if (rows.length >= batch) yield* shown();
    }
    if (rows.length) yield* shown();
  }

  // Marca de tiempo de la fila más antigua de un tipo (null si no hay ninguna).
  oldest(kind) {
    return this.db.prepare(`SELECT MIN(timestamp) AS ts FROM ${TABLES[kind].table}`).get().ts ?? null;
  }

  // Borra las filas de [from, to) de un tipo (ya archivadas). Devuelve cuántas.
  deleteRange(kind, from, to) {
    const { changes } = this.db.prepare(`DELETE FROM ${TABLES[kind].table} WHERE timestamp >= ? AND timestamp < ?`).run(from, to);
    if (this.counts[kind] !== undefined) this.counts[kind] -= Number(changes);
    return Number(changes);
  }

  count(kind) {
    this.counts[kind] ??= this.db.prepare(`SELECT COUNT(*) AS n FROM ${TABLES[kind].table}`).get().n;
    return this.counts[kind];
  }

  close() {
    this.db.close();
  }
}
