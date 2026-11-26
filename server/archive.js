// Archivo de los históricos antiguos: lo que tiene más de `afterDays` días simulados se borra de la base de datos, por
// meses simulados completos, para que el disco no se llene en un curso entero. Con scp configurado, antes se escribe en
// CSV comprimidos (un archivo por tipo y mes), se envía a los profesores y solo se borra si el envío ha ido bien: así
// conservan todos los datos (los reales, sin los fallos de los sensores, y el registro de los fallos). Sin scp se borra
// sin más.
//
// Configuración (.env): ARCHIVE_AFTER_DAYS (0 = no se borra nunca), ARCHIVE_SCP (destino, p. ej.
// profe@servidor:/datos/smartcity/; vacío = se borra sin enviar), ARCHIVE_SSH_KEY (clave privada), ARCHIVE_SSH_PORT,
// ARCHIVE_NAME (prefijo de los archivos: un nombre por ciudad) y ARCHIVE_DIR (carpeta temporal).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { TABLES } from './store.js';
import { csvLines } from './app.js';

// Primer día del mes siguiente al de una marca de tiempo ISO ('2026-01-31T23:55:00' -> '2026-02-01').
const nextMonth = (ts) => {
  const y = Number(ts.slice(0, 4));
  const m = Number(ts.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
};

// Envío con scp (solo con clave, sin preguntas): resuelve si ha ido bien y rechaza con el error de scp si no.
export function scpSend({ target, key, port = 22, knownHosts }) {
  return (file) => new Promise((resolve, reject) => {
    const args = ['-B', '-q', '-P', String(port), '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${knownHosts}`];
    if (key) args.push('-i', key);
    execFile('scp', [...args, file, target], { timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`scp: ${(stderr || err.message).trim()}`));
      else resolve();
    });
  });
}

export class Archiver {
  // `send(file)`: envía un archivo (scpSend en el servidor; otra función en los tests); null = se borra sin enviar.
  // `now()`: segundos simulados.
  constructor({ store, now, send = null, afterDays, dir, name = 'smartcity', log = () => {}, maxPerRun = 12 }) {
    this.store = store;
    this.now = now;
    this.send = send;
    this.afterDays = afterDays;
    this.dir = dir;
    this.name = name.replace(/[^\w.-]/g, '_');
    this.log = log;
    this.maxPerRun = maxPerRun;
    this.running = false;
    if (send) fs.mkdirSync(dir, { recursive: true });
  }

  // Fecha (AAAA-MM-DD) antes de la cual se archiva: el principio del mes que contiene «hace afterDays días».
  cutoff(simDateOf) {
    const limit = simDateOf(this.now() - this.afterDays * 86400).toISOString();
    return `${limit.slice(0, 7)}-01`;
  }

  // Archiva los meses completos anteriores al corte (como mucho `maxPerRun` archivos por pasada). Devuelve los enviados.
  async run(simDateOf) {
    if (this.running) return [];
    this.running = true;
    const sent = [];
    try {
      const cutoff = this.cutoff(simDateOf);
      for (const kind of Object.keys(TABLES)) {
        for (;;) {
          if (sent.length >= this.maxPerRun) return sent;
          const oldest = this.store.oldest(kind);
          if (!oldest || oldest >= cutoff) break;
          const from = `${oldest.slice(0, 7)}-01`;
          const to = nextMonth(oldest);
          if (!this.send) {
            const rows = this.store.deleteRange(kind, from, to);
            this.log(`Borrado ${kind} ${from.slice(0, 7)} (${rows} filas): más antiguo de ${this.afterDays} días simulados, sin ARCHIVE_SCP no se envía`);
            sent.push({ kind, month: from.slice(0, 7), rows });
            continue;
          }
          const file = path.join(this.dir, `${this.name}_${kind}_${from.slice(0, 7)}.csv.gz`);
          // Los datos reales (sin fallos) y, aparte, el registro de los fallos: con los dos se reconstruye lo descargado.
          await pipeline(Readable.from(csvLines(TABLES[kind].columns, this.store.iterate(kind, { from, to }))), createGzip(), fs.createWriteStream(file));
          await this.send(file); // si falla, no se borra nada y se reintenta en la siguiente pasada
          const rows = this.store.deleteRange(kind, from, to);
          fs.rmSync(file, { force: true });
          this.log(`Archivado y enviado ${path.basename(file)} (${rows} filas); borrado de la base de datos`);
          sent.push({ kind, month: from.slice(0, 7), rows });
        }
      }
      return sent;
    } finally {
      this.running = false;
    }
  }
}
