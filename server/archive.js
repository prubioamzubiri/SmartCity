// Archivo de los históricos antiguos: lo que tiene más de `afterDays` días simulados se borra de la base de datos, por
// meses simulados completos, para que el disco no se llene en un curso entero. Con scp configurado, antes se escribe en
// CSV comprimidos (un archivo por tipo y mes), se envía a los profesores y solo se borra si el envío ha ido bien: así
// conservan todos los datos (los reales, sin los fallos de los sensores, y el registro de los fallos). Sin scp se borra
// sin más.
//
// Configuración (.env): ARCHIVE_AFTER_DAYS (0 = no se borra nunca); el destino, con ARCHIVE_HOST, ARCHIVE_USER y
// ARCHIVE_PATH (o todo junto en ARCHIVE_SCP=usuario@servidor:/carpeta/; sin destino se borra sin enviar);
// ARCHIVE_SSH_KEY (la clave privada en una línea: en base64 o con los saltos como \n; o ARCHIVE_SSH_KEY_FILE, la
// ruta de un archivo con ella), ARCHIVE_SSH_PORT, ARCHIVE_NAME (prefijo de los archivos: un nombre por ciudad) y
// ARCHIVE_DIR (carpeta temporal).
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

// Destino del archivo a partir del .env: { user, host, path, port, target, key } o null si no hay destino.
// `key` es la ruta de la clave privada: si viene en ARCHIVE_SSH_KEY se escribe en `dir/ssh_key` (permisos 600).
export function archiveTarget(env, dir) {
  let user;
  let host;
  let remotePath;
  if (env.ARCHIVE_HOST) {
    if (!env.ARCHIVE_USER) throw new Error('ARCHIVE_HOST necesita también ARCHIVE_USER (el usuario del servidor de destino)');
    user = env.ARCHIVE_USER;
    host = env.ARCHIVE_HOST;
    remotePath = env.ARCHIVE_PATH ?? '';
  } else if (env.ARCHIVE_SCP) {
    const match = /^(?:([^@]+)@)?([^:]+):(.*)$/.exec(env.ARCHIVE_SCP);
    if (!match) throw new Error(`ARCHIVE_SCP debe ser usuario@servidor:/carpeta/ (es: ${env.ARCHIVE_SCP})`);
    [, user, host, remotePath] = match;
  } else {
    return null;
  }
  const port = Number(env.ARCHIVE_SSH_PORT || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`ARCHIVE_SSH_PORT no válido: ${env.ARCHIVE_SSH_PORT}`);
  return {
    user, host, path: remotePath, port,
    target: `${user ? `${user}@` : ''}${host}:${remotePath}`,
    key: archiveKey(env, dir),
  };
}

// Clave privada: el contenido en ARCHIVE_SSH_KEY (base64 o PEM con \n), o un archivo (ARCHIVE_SSH_KEY_FILE, o
// ARCHIVE_SSH_KEY con una ruta, como antes). null = la del usuario por defecto.
function archiveKey(env, dir) {
  const value = (env.ARCHIVE_SSH_KEY ?? '').trim();
  if (value && !value.startsWith('/')) {
    let pem = value.includes('PRIVATE KEY') ? value.replace(/\\n/g, '\n') : Buffer.from(value, 'base64').toString('utf8');
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(pem)) {
      throw new Error('ARCHIVE_SSH_KEY no parece una clave privada: pega el archivo en base64 (base64 -w0 clave) o con los saltos de línea como \\n');
    }
    if (!pem.endsWith('\n')) pem += '\n';
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'ssh_key');
    fs.writeFileSync(file, pem, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return file;
  }
  const file = value || env.ARCHIVE_SSH_KEY_FILE || '';
  return file && fs.existsSync(file) ? file : null;
}

// Opciones comunes de ssh: sin preguntas, y el servidor se recuerda la primera vez (known_hosts en la carpeta).
const sshOptions = ({ port, key, knownHosts }, portFlag) => [
  portFlag, String(port), '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${knownHosts}`,
  '-o', 'ConnectTimeout=20', ...(key ? ['-i', key] : []),
];

// La línea que explica un fallo de ssh/scp/sftp (la última suele ser solo «Connection closed»).
function sshReason(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter((l) => l && !/^Warning: Permanently added/.test(l));
  return lines.find((l) => /denied|not found|refused|timed out|No route|resolve|Can't|No such|Host key/i.test(l)) ?? lines.pop() ?? String(text);
}

// Comprueba que se puede entrar en el destino y ver su carpeta (al arrancar, para saberlo ya y no a las 3 semanas).
export function checkArchive(dest, knownHosts) {
  return new Promise((resolve, reject) => {
    const child = execFile('sftp', ['-b', '-', ...sshOptions({ ...dest, knownHosts }, '-P'), `${dest.user ? `${dest.user}@` : ''}${dest.host}`],
      { timeout: 60 * 1000 }, (err, stdout, stderr) => {
        if (err) reject(new Error(sshReason(stderr || err.message)));
        else resolve();
      });
    child.stdin.end(`ls ${dest.path || '.'}\n`);
  });
}

// Envío con scp (solo con clave, sin preguntas): resuelve si ha ido bien y rechaza con el error de scp si no.
export function scpSend({ target, key, port = 22, knownHosts }) {
  return (file) => new Promise((resolve, reject) => {
    const args = ['-B', '-q', ...sshOptions({ port, key, knownHosts }, '-P')];
    execFile('scp', [...args, file, target], { timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`scp: ${sshReason(stderr || err.message)}`));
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
