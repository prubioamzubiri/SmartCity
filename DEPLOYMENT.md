# GitHub Pages

The production URL is https://rbarrenago.github.io/SmartCity/.
`vite.config.js` sets `/SmartCity/` as the base for assets and the existing
`CONFIG.dataUrl`, which uses Vite's `import.meta.env.BASE_URL`.

In the GitHub repository, select **Settings → Pages → Build and deployment →
Source → GitHub Actions** before deploying.

`.github/workflows/deploy.yml` runs on pushes to `main` or manual dispatch.
It installs locked dependencies with Node 24, runs `npm run fetch-osm` to
generate the ignored `public/data/city.json`, builds with Vite, uploads `dist`,
and deploys the artifact to the `github-pages` environment. Generation requires
the public Overpass service; a failed download stops the build and deployment.

To reproduce locally:

```sh
npm ci
npm run fetch-osm
npm run build
npm run preview
```

Open http://localhost:4173/SmartCity/. Confirm the city and traffic render and
that the browser loads JavaScript and CSS under `/SmartCity/assets/` and JSON
at `/SmartCity/data/city.json` successfully. Vite copies `public/data/city.json`
into `dist/data/city.json`; the JSON should contain nonempty buildings, nodes,
and ways arrays. An existing local dataset can be reused for previewing by
skipping `fetch-osm`.

# Simulation server (continuous sensors)

GitHub Pages only serves the static viewer. To keep the sensors recording while
no browser is open, run the headless simulation server (`server/`). It reuses
the same engine as the viewer (`src/core/engine.js`), ties simulated time to the
wall clock and stores everything in SQLite.

- **Time scale**: one real week is one simulated year (`365/7 ≈ ×52.14`). It is
  fixed when the database is created; `SIM_SCALE` only applies to a new
  database.
- **Catch-up**: the engine state (cars, signals, sensors, RNG) is checkpointed
  every `CHECKPOINT_SECONDS` (default 30) in one transaction together with the
  records produced since the previous checkpoint. After a restart or crash the
  server resumes from the last checkpoint and simulates up to "now"; because the
  simulation is deterministic, the CSV is identical to an uninterrupted run. See
  «A whole course» below for how long it takes to catch up. The API stays responsive and
  `GET /api/state` reports `caughtUp` and `behindSimSeconds`.
- **Requirements**: Node ≥ 24 (uses the built-in `node:sqlite`) and the map in
  `public/data/city.json` (`npm run fetch-osm`).
- **A whole course (11 real weeks = 11 simulated years)**, measured with a city that records everything (every line,
  bike station and car park, 7 traffic and 7 pedestrian sensors, sensor faults on):
  - **Disk**: about 3 MB per simulated day, plus ~47 KB per simulated day for each traffic or pedestrian sensor (bikes
    and car parks are most of it). Never deleting (`ARCHIVE_AFTER_DAYS=0`), **~13 GB per city** at the end of 11 weeks, plus ~190 MB per
    sensor (with 100 + 100 sensors, ~50 GB). **By default** (`ARCHIVE_AFTER_DAYS`, below) only the last 3 simulated years
    stay: ~3.5 GB per city, plus ~50 MB per sensor (~14 GB with 100 + 100). SQLite does not shrink its file when rows are
    deleted, but it reuses the space: with archiving the file stops growing.
  - **Memory**: ~250 MB per city, stable (no growth over the simulated days). The teacher panel runs one reference city
    per group, so count two per group.
  - **CPU**: with the default demand (3400 cars at the peak) one simulated weekday takes ~4 min of one core (route
    recalculation with the traffic and car following are most of it). At ×52 a city needs **~15 % of a core**, and the
    panel's reference city for that group as much again: **~0.3 cores per group**. Catching up after a stop goes only
    **~7 times faster than real time** with a whole core: one day stopped ≈ 3.5 h to catch up (more if several cities
    catch up at once on the same cores). Avoid long stops; restart quickly after an update.
  - **Dates**: holidays (Easter included), events and weather are generated for any year; tested up to 2040, and a
    city crossing from 2036 into 2037.
  - **Large databases**: `/api/state` keeps the row counts in memory, and CSV downloads read by batches from an index,
    so a month of one station takes milliseconds and a full year of every bike station a few seconds even with ~26
    million rows.

```sh
SMARTCITY_TOKEN=change-me npm run serve   # http://localhost:8080
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | HTTP port |
| `DB_FILE` | `data/smartcity.db` | SQLite file (keep it on a persistent disk) |
| `CITY_FILE` | `public/data/city.json` | Map data |
| `SMARTCITY_TOKEN` | – | Optional bearer token for writes. Without it, anyone can modify the city |
| `CORS_ORIGIN` | `*` | Allowed browser origin (e.g. the GitHub Pages URL) |
| `CHECKPOINT_SECONDS` | `30` | Checkpoint interval |
| `MAX_SENSORS` | `100` | Traffic and pedestrian sensors of each type per city (`409` beyond; `0` = no limit) |
| `DOWNLOAD_MAX_DAYS` | `365` | Students only download the histories of the last N simulated days (`400` for an earlier `from`), so they have to store them periodically. The teacher key (`X-Raw-Key`) has no limit. `0` = no limit |
| `ARCHIVE_AFTER_DAYS` | `1095` | Simulated days kept in the database (3 years = 3 real weeks). Every hour, whole simulated months older than that are deleted. `0` = never delete (the disk grows all course long) |
| `ARCHIVE_HOST` / `ARCHIVE_USER` / `ARCHIVE_PATH` | – | Server, user and folder (as that user sees it; with a chroot, e.g. `/smartcity/`) where the old months are sent before deleting them, as `<ARCHIVE_NAME>_<kind>_<YYYY-MM>.csv.gz` (real data without sensor faults, plus `faults`, the fault log), and they are deleted **only after scp succeeds** (if it fails, nothing is deleted and it is retried). Empty = deleted without a copy |
| `ARCHIVE_NAME` | `smartcity-<seed>` | Prefix of the archived files: use one per city if several send to the same place |
| `ARCHIVE_SCP` | – | The same destination in one variable: `user@host:/path/` (instead of the three above) |
| `ARCHIVE_SSH_KEY` / `ARCHIVE_SSH_PORT` | – / `22` | Private key of that user, on one line: `base64 -w0 key` (or the key with its line breaks written as `\n`); its public key goes in `~/.ssh/authorized_keys` of the destination. Instead, the key can be a file: `./archive-key/id_ed25519` (`chmod 600`) in Docker, or `ARCHIVE_SSH_KEY_FILE`. The first connection trusts the destination host and remembers it (`ARCHIVE_DIR/known_hosts`). At start-up the log says whether the destination can be reached |
| `ARCHIVE_DIR` | `<db folder>/archive` | Temporary folder for the files until they are sent |
| `SMARTCITY_LANG` | `es` | Language of the service: `es` (Spanish), `eu` (Basque) or `en` (English). See README, «Languages» |

## API

Reads are public; `POST`/`PUT`/`PATCH`/`DELETE` need
`Authorization: Bearer $SMARTCITY_TOKEN`. Positions are scene coordinates in
metres (`x`, `z`), as in the viewer. Dates are simulated ISO timestamps
(`from` inclusive, `to` exclusive, e.g. `2026-03-01T00:00`).

| Endpoint | Description |
| --- | --- |
| `GET /api/docs` / `GET /api/docs.md` | The API guide ([docs/API.md](docs/API.md)) as a web page / as Markdown. The viewer opens it from **Conexión** or **Datos → Abrir la guía de la API** |
| `GET /api/state` | Simulated time, scale, graph key, traffic stats, sensors (with current count), pedestrian sensors (with expected present and total), expected pedestrians on the street, parkings (with occupancy, current `price`, `today`'s and `tomorrow`'s tariff), params, signal plan, record counts |
| `GET /api/events?from=&to=` | City events overlapping the range (default: next 30 simulated days, max 366): `id`, `type`, `name`, `series`, `venue`, `venueName`, `x`, `z`, `start`, `end`, and `attendance` / `extraDemand`, which are `null` until the event has ended. `GET /api/state` adds `events.active` (events with effect now, with `intensity`) and `events.boost` (extra demand now) |
| `GET /api/events.csv?from=&to=&type=` | The same events as a CSV (`eventos.csv`), one row per event: `id`, `type`, `name`, `series`, `venue`, `venue_name`, `x`, `z`, `start`, `end`, `duration_h`, `status` (`upcoming`, `in_progress`, `finished`), `attendance`, `extra_demand`. The last two are empty until the event is `finished`, so a file never reveals the attendance of future events. `type` (optional) is one of `football`, `basketball`, `concert`, `film`, `fiesta`, `jazz`, `protest`; `GET /api/events` accepts it too |
| `GET /api/weather?hours=` | Weather now (`current`: `time`, `temperature_c`, `rain_mm_h`, `cloud_pct`, `condition`) and the hourly forecast for the next 1–48 simulated hours (`forecast`: `time`, `lead_h`, `temperature_c`, `rain_probability`, `rain_mm_h`, `cloud_pct`, `condition`). The error of the forecast grows with `lead_h`; the real future weather is never published |
| `GET /api/weather.csv?from=&to=` | Observed weather hour by hour (`tiempo.csv`: `time`, `temperature_c`, `rain_mm_h`, `cloud_pct`, `condition`). Default: the last 7 simulated days; hours after the simulated now are not included. `GET /api/state` also has `weather` (the current observation) |
| `GET /api/holidays?from=&to=` | Holidays of the range (`holidays`: `date`, `name`; default: the next 365 days, max 3 years). `GET /api/state` has `holiday` (name of today's holiday or `null`). Days before and after a holiday change the demand, so use them as features |
| `GET /api/cars` | Car positions (base64 typed arrays: `edge`, `pos`, `speed`) for the viewer |
| `GET /api/pedestrians` | Pedestrians (walking along sidewalks or crossing at crossings) at the current simulated time, on their real-time clock (base64 `Float32Array`s `x`, `z`, `heading`, in scene metres). The viewer does not poll it: it computes the same pedestrians every frame from the server clock |
| `GET /api/city.csv?from=&to=` | The whole city every 5 simulated minutes, always recorded: cars, speed, buses, bikes, parkings, closures, trips (`trips_done`, `delay_min`, `trips_lost`), people without a bus, pedestrians waiting and pedestrian space, cars searching for a parking space, parking price premium (columns in [docs/API.md](docs/API.md)) |
| `GET /api/traffic.csv?from=&to=&id=` | Sensor records (`id` = sensor id, optional) |
| `GET /api/parking.csv?from=&to=&id=` | Parking occupancy records |
| `GET /api/pedestrians.csv?from=&to=&id=` | Pedestrian sensor records every 5 simulated minutes: `count` (= `count_walk` on the sidewalks + `count_cross` at crossings), `present` (people in the sensor area) |
| `GET /api/buses` | Current state of each bus line at the simulated time: `fleet` (assigned buses already running), `target` (counting the ones on the way), `pending` (`[{count, readyAt}]`), `active` buses, `passengers`, `full` buses, `waiting` people at the stops, `leftBehind`, `suspended`, `tracked`; and for the city `fleetTotal`, `reserve`, `deployMinutes` and `today` (`busHours`, `includedHours`, `overtimeHours`) |
| `GET /api/buses/:line` | The same for one line plus its `stops` in order (`x`, `z`) |
| `GET /api/buses.csv?from=&to=&id=` | Bus line records every 5 simulated minutes for the tracked lines (`id` = line id, e.g. `L1`): `buses` in service, `passengers`, `capacity`, `occupancy_pct`, `full_buses`, `waiting`, `left_behind`, `fleet`, `unserved` (people left without a bus) |
| `GET /api/bikes` | Bike stations at the simulated time: `available` bikes, `capacity`, `tracked`, and `inUse` bikes ridden by pedestrians (simulated estimates); `vans` (redistribution vans with their current `job`) and `moved` |
| `GET /api/bikes.csv?from=&to=&id=` | Records every 15 simulated minutes for the tracked stations (`id` = station id): `bikes`, `free_docks`, `takes`, `returns`, `occupancy_pct` |
| `POST /api/pedestrian-sensors` `{x, z, name}` | Create a pedestrian sensor (ids `P1`, `P2`…) |
| `PATCH /api/pedestrian-sensors/:id` `{name}` / `DELETE /api/pedestrian-sensors/:id` | Rename / remove (history is kept) |
| `POST /api/sensors` `{x, z, name}` | Create a sensor |
| `PATCH /api/sensors/:id` `{name}` / `DELETE /api/sensors/:id` | Rename / remove (history is kept) |
| `PUT /api/parking/tracked` `{ids: [...]}` | Parkings to record |
| `PATCH /api/parking/:id` `{price, schedule}` | Tomorrow's tariff of a parking (€/h, 0.5–6, default 2; up to 4 time bands `{from, to, price}`; `price: null` = default). It applies at 0:00 and stays until changed |
| `PUT /api/buses/tracked` `{ids: [...]}` | Bus lines to record (none by default) |
| `PUT /api/bikes/capacity` `{changes: {"<station id>": docks, "<id>": null}}` | Change the docks (1-60) of stations; it takes effect after 30 simulated days (`pending` in `GET /api/bikes`), `null` cancels a pending change. Requires the token; all-or-nothing |
| `POST /api/bikes/moves` `{from, to, bikes}` | Send a van to move bikes between two stations (3 vans of 20 bikes; about 15 min to load, 15 to unload, plus the trip). `201` with `loadAt`/`unloadAt`, `409` if no van is free |
| `PUT /api/bikes/tracked` `{ids: [...]}` | Bike stations to record (none by default) |
| `PUT /api/params` | Always `403`: the demand is set by the server (`MAX_CARS`, `MAX_PEDESTRIANS`) and varies a little at random each day and hour |
| `PUT /api/signals/plan` `{plan}` | Signal timing plan (replaces the whole plan) |
| `GET /api/signals?all=&x=&z=&radius=` / `GET /api/signals/:id` | Traffic signals with current `state` (`ew`/`ns`: green, yellow, red), `mode`, effective `timing` and own `override` |
| `PATCH /api/signals/:id` `{mode, green, greenA, greenB, yellow, schedule}` | Change one signal: `mode` is `normal`, `off`, `flashing` or `all_red`; `null` removes a field, `{reset: true}` clears the overrides |
| `GET /api/point?x=&z=&radius=` (or `lat`, `lon`) | Cars (`count`, `stopped`, `avgKmh`), pedestrians, buses and signals within `radius` metres right now |
| `GET /api/roads?x=&z=&radius=&limit=` / `GET /api/roads/:way` | Streets near a point with their `way` id, class, length, ends and cars |
| `GET /api/restrictions` / `GET /api/restrictions/:id` | Street closures and restricted-access zones |
| `POST /api/restrictions` `{mode, x, z, radius \| ways, limit, name}` | Close streets (`pedestrians_only`, `buses_and_pedestrians`) or limit the entry of new cars into a zone (`entry_limit`) |
| `PATCH /api/restrictions/:id` `{mode, limit, name}` / `DELETE /api/restrictions/:id` | Change / lift a restriction |
| `PATCH /api/buses/:line` `{fleet}` | Number of buses of a line (`minFleet`–`maxFleet`). Removing is immediate; added buses come from the reserve and enter service after `deployMinutes` (40 simulated min). `409` if the reserve is not enough |

How to manage the city from an external program (reading, history and every change) is described in
[docs/API.md](docs/API.md), with a working example in [examples/gestor.py](examples/gestor.py).

```sh
curl -o trafico.csv "https://<app>.fly.dev/api/traffic.csv?from=2026-01-05T00:00&to=2026-02-01T00:00"
```

## Viewer panel

The viewer keeps no simulation of its own: the clock, traffic parameters, signal
plan, sensors, tracked parkings and cars all come from the server, so reloading
the page changes nothing. The clock is extrapolated between `GET /api/state`
polls (every 5 s); the cars are the snapshot from `GET /api/cars` (every 1 s,
rejected if its `graphKey` differs from the viewer's map). Changes made in the
HUD are sent to the server and need the token. Set `CORS_ORIGIN` to the
viewer's origin.

## Deploying on Fly.io

Files are already prepared: `Dockerfile` and `fly.toml` (persistent volume on
`/data`, machine never auto-stopped).

```sh
npm run fetch-osm                      # the image needs public/data/city.json
fly auth login
fly launch --no-deploy --copy-config   # pick a unique app name
fly volumes create smartcity_data --size 1 --region mad
# opcional: fly secrets set SMARTCITY_TOKEN=$(openssl rand -hex 24)
fly deploy
```

Run a single machine only: SQLite and the simulation clock live in one process.
Back up the volume with `fly volumes snapshots`.

## Docker Compose (VPS propio)

Tres servicios: `sim` (simulación + API + SQLite en el volumen `sim-data`),
`web` (nginx con el visor) y `proxy` (Caddy, único punto de entrada: `/api` → `sim`, `/` → `web`, HTTPS automático).

```sh
```sh
npm run fetch-osm              # opcional: actualiza public/data/city.json (necesario si aún no existe)
```

```sh
cp .env.example .env           # editar DOMAIN (y SMARTCITY_TOKEN si quieres proteger las escrituras) (p. ej. smartcity.midominio.com)
docker compose up -d --build
```

- Con `DOMAIN=:80` solo se sirve HTTP (pruebas); con un dominio real Caddy obtiene el certificado.
- Backup: copiar el volumen `sim-data`. No escales `sim` a más de una réplica.
- Parada limpia: `docker compose stop` (deja un checkpoint final); `down -v` borra los datos.
- Nota: en Codespaces el tráfico entre contenedores está bloqueado (`iptables-legacy` tiene `FORWARD` en `DROP`) y el proxy devuelve 502; en un VPS normal funciona. Solución, que no persiste al reiniciar el Codespace:

  ```sh
  sudo iptables-legacy -I DOCKER-USER 1 -s 172.16.0.0/12 -d 172.16.0.0/12 -j ACCEPT
  ```

## Ciudad en el ordenador de cada alumno (sin el código fuente)

Si el servidor no está disponible, cada alumno puede lanzar su ciudad en su ordenador con Docker, sin recibir el código:

- `Dockerfile.alumnos` construye una **imagen cerrada**: el visor compilado y minificado por Vite y el servidor
  empaquetado y minificado en un solo archivo (`npm run bundle-server`, esbuild). No lleva `src/`, `server/`, los tests
  ni los scripts; solo el mapa, la guía de la API y sus ejemplos. Un solo contenedor y un solo puerto: con `STATIC_DIR`
  el propio simulador sirve el visor (`/`) y la API (`/api`), sin nginx ni Caddy.
- `.github/workflows/alumnos.yml` (en cada push a `main` o a mano desde *Actions*) la construye para amd64 y arm64
  (PC y Mac con chip Apple), la publica en `ghcr.io/<propietario>/smartcity-alumno:latest` y deja como artefactos el
  kit (`kit-alumnos`) y la imagen en `.tar` (`imagen-amd64`, `imagen-arm64`) para repartirla sin Internet.
- **Una vez**: en GitHub, *Packages → smartcity-alumno → Package settings → Change visibility → Public*, para que los
  alumnos la descarguen sin cuenta.
- A los alumnos solo se les da la carpeta `alumnos/` (el artefacto `kit-alumnos`, o un zip de esa carpeta): ejecutan
  `iniciar.bat` (Windows) o `./iniciar.sh` (Mac / Linux) y se abre http://localhost:8080. Instrucciones en
  `alumnos/LEEME.md`. Para dar a cada grupo una ciudad distinta, pon su `SCENARIO_SEED` en `alumnos/.env`.

Limitaciones: el código queda muy difícil de leer, pero no es imposible sacar el JS minificado de la imagen. En su
ordenador el alumno controla las variables (puede quitar el token o los fallos de los sensores, o fijar `RAW_DATA_KEY`),
y la ciudad solo avanza mientras el ordenador está encendido (al volver, se pone al día a unas 7 veces el tiempo real).
