import { t } from '../i18n/index.js';
const TIME_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

export function normalizeBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  // Una ruta como "/" se resuelve contra el origen de la página (visor y API tras el mismo proxy).
  const url = new URL(text, globalThis.location?.origin);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(t('La URL debe empezar por http:// o https://'));
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// El servidor trata `to` como límite exclusivo: para incluir el último día completo se usa el día siguiente.
export function nextDay(date) {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(t('Fecha no válida'));
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export class ApiClient {
  constructor({ baseUrl, token = '', fetchFn = globalThis.fetch.bind(globalThis), timeoutMs = 8000 }) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = token;
    this.fetchFn = fetchFn;
    this.timeoutMs = timeoutMs;
  }

  async request(path, { method = 'GET', body, timeoutMs = this.timeoutMs } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await this.fetchFn(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, payload.error ?? `HTTP ${res.status}`);
    return payload;
  }

  state() {
    return this.request('/api/state');
  }

  weather(hours) {
    return this.request(`/api/weather${hours ? `?hours=${hours}` : ''}`);
  }

  cars() {
    return this.request('/api/cars');
  }

  pedestrians() {
    return this.request('/api/pedestrians');
  }

  setSignalPlan(plan) {
    return this.request('/api/signals/plan', { method: 'PUT', body: { plan } });
  }

  addSensor(x, z, name = '') {
    return this.request('/api/sensors', { method: 'POST', body: { x, z, name } });
  }

  renameSensor(id, name) {
    return this.request(`/api/sensors/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
  }

  removeSensor(id) {
    return this.request(`/api/sensors/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  addPedestrianSensor(x, z, name = '') {
    return this.request('/api/pedestrian-sensors', { method: 'POST', body: { x, z, name } });
  }

  renamePedestrianSensor(id, name) {
    return this.request(`/api/pedestrian-sensors/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
  }

  removePedestrianSensor(id) {
    return this.request(`/api/pedestrian-sensors/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  setTrackedParkings(ids) {
    return this.request('/api/parking/tracked', { method: 'PUT', body: { ids } });
  }

  // Tarifa de mañana de un parking (se aplica a las 0:00): precio base y franjas [{ from, to, price }].
  setParkingTariff(id, price, schedule = []) {
    return this.request(`/api/parking/${encodeURIComponent(id)}`, { method: 'PATCH', body: { price, schedule } });
  }

  // Pregunta al chatbot de la ciudad: messages = [{ role: 'user' | 'assistant', content }]. Devuelve { reply }.
  chat(messages) {
    return this.request('/api/chat', { method: 'POST', body: { messages }, timeoutMs: 620_000 });
  }

  setTrackedBuses(ids) {
    return this.request('/api/buses/tracked', { method: 'PUT', body: { ids } });
  }

  setBikeCapacities(changes) {
    return this.request('/api/bikes/capacity', { method: 'PUT', body: { changes } });
  }

  // Furgoneta: mueve hasta `bikes` bicis del puesto `from` al `to` (201 con las horas de carga y descarga; 409 si no hay libre).
  moveBikes(from, to, bikes) {
    return this.request('/api/bikes/moves', { method: 'POST', body: { from, to, bikes } });
  }

  setTrackedBikes(ids) {
    return this.request('/api/bikes/tracked', { method: 'PUT', body: { ids } });
  }

  // Un semáforo: { mode, green, greenA, greenB, yellow, schedule } (null quita un ajuste) o { reset: true }.
  setSignal(id, settings) {
    return this.request(`/api/signals/${encodeURIComponent(id)}`, { method: 'PATCH', body: settings });
  }

  setBusFleet(line, fleet) {
    return this.request(`/api/buses/${encodeURIComponent(line)}`, { method: 'PATCH', body: { fleet } });
  }

  // Restricción: { mode, x, z, radius } o { mode, ways }, con limit (entry_limit) y name opcionales.
  addRestriction(definition) {
    return this.request('/api/restrictions', { method: 'POST', body: definition });
  }

  updateRestriction(id, changes) {
    return this.request(`/api/restrictions/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes });
  }

  removeRestriction(id) {
    return this.request(`/api/restrictions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  // Guía de la API que publica el servidor (docs/API.md) o su explorador ('explorer').
  docsUrl(page = 'docs') {
    return `${this.baseUrl}/api/${page}`;
  }

  // URL de descarga directa: el navegador hace streaming del CSV sin cargarlo en memoria.
  csvUrl(kind, { from, to, id, type } = {}) {
    if (!['traffic', 'parking', 'pedestrians', 'buses', 'bikes', 'events', 'weather', 'city'].includes(kind)) throw new Error(t('Tipo de CSV desconocido'));
    const query = new URLSearchParams();
    for (const [key, value] of [['from', from], ['to', to]]) {
      if (!value) continue;
      if (!TIME_RE.test(value)) throw new Error(t('{key} debe ser una fecha AAAA-MM-DD', { key }));
      query.set(key, value);
    }
    if (id) query.set('id', id);
    if (type) query.set('type', type); // solo el CSV de eventos lo usa
    const qs = query.toString();
    return `${this.baseUrl}/api/${kind}.csv${qs ? `?${qs}` : ''}`;
  }
}
