# API de SmartCity para gestionar la ciudad desde un programa externo

La simulación corre en un servidor (`npm run serve` o `docker compose up -d --build`) y la API REST permite a un
programa externo (el vuestro, en el lenguaje que queráis) **leer** el estado de la ciudad, **descargar históricos** y
**cambiar** cosas: cortar calles, tocar semáforos, mover autobuses, limitar el acceso de coches, etc.

Todo lo que aparece aquí existe y está probado (`test/management.test.js`, `test/server.test.js`). Un gestor de
ejemplo funcional está en [`examples/gestor.py`](https://github.com/prubioamzubiri/SmartCity/blob/main/examples/gestor.py).

## Conexión

| | |
| --- | --- |
| URL | `http://localhost:8080` (`npm run serve`) · `http://localhost` / `https://<dominio>` (Docker, el proxy reenvía `/api`) |
| Lecturas (`GET`) | Públicas |
| Escrituras (`POST`, `PUT`, `PATCH`, `DELETE`) | Cabecera `Authorization: Bearer <SMARTCITY_TOKEN>` si el servidor tiene token (en `.env`). Sin token configurado, cualquiera puede escribir |
| Formato | JSON (`Content-Type: application/json`). Errores: `{"error": "mensaje"}` con 400 (datos no válidos), 401 (token), 403 (acción bloqueada), 404, 413 o 422 |
| Esta guía | En el visor: pestaña **Conexión** o **Datos → Abrir la guía de la API**. En el servidor: `GET /api/docs` (página web) y `GET /api/docs.md` (Markdown) |
| Explorador | `GET /api/explorer`: todas las funciones con sus parámetros, un ejemplo, el código para llamarlas (curl, Python, JavaScript) y un botón para probarlas. `GET /api/openapi.json`: la especificación OpenAPI (Swagger UI, Postman…) |

### Tiempo simulado

La ciudad tiene su propio reloj: **1 segundo real = 52,1 segundos simulados** (una semana real = un año simulado) y
sigue corriendo aunque nadie esté conectado. `GET /api/state` da `simTime` (hora simulada ISO), `simSeconds` y `scale`.
Las fechas de los históricos (`from`, `to`) son horas simuladas (`2026-01-05T00:00`, `from` incluida y `to` excluida).
Entre decisiones de vuestro programa pasan, por ejemplo, 5 s reales ≈ 4,3 min simulados.

### Coordenadas

Los puntos se dan en **metros desde el origen del mapa** (`x` hacia el este, `z` hacia el sur) o en **`lat` y `lon`**
(equivalentes; el origen es 43.3183, −1.9812). Los endpoints que piden un punto aceptan cualquiera de las dos formas.

---

## 1. Leer el estado ahora

### `GET /api/state` — resumen de toda la ciudad

Campos principales: `simTime`, `scale`, `caughtUp`, `cars` (coches circulando), `params` (`maxCars`, `maxPedestrians`,
`scenario`), `traffic` (`stopped` coches parados, `avgKmh` velocidad media), `signalPlan`, `sensors` y
`pedestrianSensors` (con `total` acumulado y `current`), `parkings` (`id`, `name`, `capacity`, `occupancy` de 0 a 1,
`tracked`), `pedestrians.expected` (peatones en la calle), `pedestrians.meanWaitSeconds` (espera media de quien llega a cruzar en un cruce con semáforo: con un ciclo más largo o un reparto muy desigual, más) y `pedestrians.waitingAtSignals` (gente esperando ahora en esos cruces), `buses.lines` (`id`, `fleet`, `suspended`, `tracked`),
`bikes` (`inUse` y `stations` con `available`, `capacity`, `pending`), `weather`, `holiday`, `events`, `restrictions`
(las activas, como en `GET /api/restrictions`), `seed` (semilla de esta ciudad), `startSeconds` (cuándo empezó),
`lang` (idioma del servicio), `writeProtected` (los cambios necesitan token) y `records` (filas guardadas por tipo).

### `GET /api/point?x=&z=&radius=` — qué hay cerca de un punto, ahora mismo

`radius` en metros (1–2000, por defecto 50). Devuelve `cars` (`count`, `stopped`, `avgKmh`), `pedestrians.count`,
`buses` (`count`, `passengers`) y `signals`: los semáforos con ciclo del entorno con su estado. Es la forma rápida de
saber «cuántos coches / peatones hay en X» sin crear sensores.

```sh
curl "http://localhost:8080/api/point?lat=43.3166&lon=-1.9800&radius=200"
```

### Autobuses — `GET /api/buses`

Por línea (`id` = `L1`…): `fleet` (autobuses asignados que ya circulan), `target` (los asignados contando los que van
de camino desde la cochera), `pending` (los que van de camino: `[{count, readyAt}]`, ver §3.3), `minFleet`/`maxFleet`,
`capacity` (plazas por autobús), `active` (en servicio ahora), `passengers` (a bordo), `full` (autobuses llenos),
`waiting` (gente esperando en las paradas), `leftBehind` (gente que quería subir a los autobuses que están ahora en
una parada y no ha cabido), `suspended` (recorrido cortado, ver §3) y `tracked`. Además, para toda la ciudad:
`fleetTotal` (autobuses que tiene la ciudad), `reserve` (los que no están asignados a ninguna línea),
`deployMinutes` (lo que tarda en entrar en servicio un autobús que se añade) y `today` (horas de autobús en servicio del
día simulado: `busHours`, `includedHours` —las que haría la flota inicial— y `overtimeHours`, las de más).
Ocupación de una línea = `passengers / (active × capacity)`. `GET /api/buses/<línea>` da lo mismo de una línea y además
su recorrido: `stops`, las paradas en orden con sus coordenadas `x`, `z` (para saber, por ejemplo, qué líneas pasan
cerca de la sede de un evento).

Cuánta gente quiere ir en autobús depende de la hora, del día, de la **lluvia** (bastante más gente), de los
**eventos** (antes de que empiecen, las líneas que pasan cerca de la sede se llenan; al acabar, sale todo el mundo a la
vez de las paradas cercanas) y de las **calles cortadas** (menos coches y más gente en autobús). Con más autobuses en
una línea pasan más a menudo: se espera menos y sube menos gente a cada uno. Quien no cabe o se cansa de esperar
**coge el coche**: un mal servicio de autobús llena las calles.

### Bicicletas — `GET /api/bikes`

`inUse` y, por puesto: `id`, `name`, `x`, `z`, `capacity` (anclajes), `available` (bicis libres), `pending` (cambio de
capacidad en curso). Anclajes libres = `capacity − available`. Son estimaciones del simulador, no sensores reales.
Además, `vans` (las furgonetas de redistribución: `id`, posición `x`/`z`, `busy` y el trabajo en curso, `job`, con
`from`, `to`, `bikes`, `loaded` y las horas `loadAt`/`unloadAt`) y `moved` (bicis movidas en furgoneta).

Los laborables hay **marea**: por la mañana (7–10 h) se cogen bicis en los barrios y se dejan en el centro, y por la tarde
(17–20 h), al revés. Los puestos de los barrios se vacían y los del centro se llenan cada día a horas parecidas.

### Parkings

`parkings` dentro de `GET /api/state`: ocupación actual (`occupancy`) y precio (`price`, €/h) de cada parking
subterráneo. Llegan coches según la demanda de la ciudad y los **eventos cercanos**, se quedan unas 2 h y se van. Quien va
a aparcar elige entre los parkings a menos de 1 km **según el precio**: uno más caro que sus vecinos les manda coches y
uno más barato se los quita. Si el elegido está lleno, prueba en los de alrededor, y si no encuentra sitio **da vueltas
buscando** (`parking_search` en `city.csv`): más coches en la calle.

### Semáforos — `GET /api/signals`

Lista los semáforos que regulan tráfico (`?all=1` incluye también los pasos de peatones; `?x=&z=&radius=` filtra por
zona). Cada uno: `id`, `x`, `z`, `mode`, `state` (`ew` = eje este-oeste, `ns` = norte-sur: `green`/`yellow`/`red`),
`timing` (`greenEw`, `greenNs`, `yellow`, `cycle` en segundos), `override` (ajustes propios, o `null`) y, como las espiras
de un cruce real, el **detector** de cada eje: `approaching` (coches a menos de 100 m de la línea de parada) y `queue`
(cuántos de ellos están parados).
`GET /api/signals/<id>` devuelve uno solo.

### Calles — `GET /api/roads?x=&z=&radius=&limit=`

Calles que pasan a menos de `radius` m (1–1000, por defecto 100) del punto, de la más cercana a la más lejana (`limit`
1–100, por defecto 20). Cada una: `way` (**identificador de calle**, se usa para cortarla), `class` (`motorway`,
`primary`, `secondary`, `tertiary`, `residential`), `oneway`, `length` (m), `from`/`to` (extremos), `cars` (coches
ahora mismo) y `distance` al punto. `GET /api/roads/<way>` devuelve una.

### Otros

`GET /api/weather` (tiempo y previsión 48 h), `GET /api/events` (eventos), `GET /api/holidays` (festivos),
`GET /api/cars` y `GET /api/pedestrians` (posiciones, para dibujar). Son útiles como variables de entrada de un modelo.
`GET /api/health` responde `{"ok": true}` si el servidor está en marcha (para comprobar la conexión).

---

## 2. Históricos

Los históricos son CSV. Para tráfico, parkings, peatones, autobuses y bicicletas **solo se graban los puntos que
hayáis activado**, y **desde que los activáis** (no hay pasado anterior): activadlos al empezar.

| Qué | Cómo activarlo | Descargar |
| --- | --- | --- |
| Coches por punto | `POST /api/sensors` `{x, z, name}` → `id` (`S1`…). También `PATCH`/`DELETE /api/sensors/<id>` | `GET /api/traffic.csv?from=&to=&id=` (cada 5 min: `count`, `count_fwd`, `count_bwd`, `avg_speed_kmh`) |
| Peatones por punto | `POST /api/pedestrian-sensors` `{x, z, name}` → `id` (`P1`…). También `PATCH`/`DELETE /api/pedestrian-sensors/<id>` | `GET /api/pedestrians.csv?from=&to=&id=` (`count`, `count_walk`, `count_cross`, `present`) |
| Ocupación de parkings | `PUT /api/parking/tracked` `{"ids": ["U-125_53", …]}` | `GET /api/parking.csv?from=&to=&id=` |
| Autobuses por línea | `PUT /api/buses/tracked` `{"ids": ["L1", …]}` | `GET /api/buses.csv?from=&to=&id=` (cada 5 min: `buses`, `passengers`, `capacity`, `occupancy_pct`, `full_buses`, `waiting`, `left_behind`, `fleet` —autobuses asignados que ya circulan— y `unserved` —gente que se ha quedado sin autobús porque no cabía o se ha cansado de esperar; más estable que `left_behind`, que solo mira los autobuses que están en una parada—) |
| Bicis por puesto | `PUT /api/bikes/tracked` `{"ids": ["municipal/0", …]}` | `GET /api/bikes.csv?from=&to=&id=` (cada 15 min: `bikes`, `free_docks`, `takes`, `returns`, `occupancy_pct`) |
| Toda la ciudad | — (siempre activo, desde que arranca el servidor) | `GET /api/city.csv?from=&to=` (cada 5 min: `cars`, `stopped`, `avg_speed_kmh`, `buses`, `bus_passengers`, `full_buses`, `bus_waiting`, `suspended_lines`, `bikes_in_use`, `stations_empty`, `stations_full`, `parkings_full` (parkings llenos), metros de calle `closed_m` / `bus_only_m` / `limited_m`, `signals_all_red` y los viajes del intervalo: `trips_done`, `trip_min` (duración media), `delay_min` (retraso medio frente a ir sin tráfico ni cortes) y `trips_lost`; `bus_unserved`, la gente que quería ir en autobús y no ha podido; `bus_demand`, la gente que quiere ir en autobús (por hora); `ped_wait_s` y `ped_waiting`, la espera media y la gente esperando en los cruces con semáforo —cruzar una calle cortada a los coches no tiene espera—; y `ped_space`, el espacio ganado por los peatones: km de calle cortada a los coches × lo concurrida que es × la gente que hay en la calle; solo bus cuenta el 70 %; `parking_search`, coches dando vueltas porque no encuentran sitio en un parking; y `parking_premium`, cuánto más caros que el precio base están los parkings, de media) |
| Tiempo, eventos | — (siempre disponibles, también del pasado) | `GET /api/weather.csv`, `GET /api/events.csv` |

Los nombres de las columnas y los códigos son los mismos en todos los idiomas; la columna `weekday` sale en el idioma del
servicio. Cada `PUT …/tracked` **sustituye** la lista anterior: enviad todos los ids que queráis grabar.

**Solo se descarga el último año.** Los históricos de la tabla (no el tiempo ni los eventos) solo se pueden descargar de
los **últimos 365 días simulados** (una semana real): sin `from` empieza ahí, y un `from` anterior responde `400` con la
fecha desde la que hay datos. `limits.downloadFrom` de `GET /api/state` (y la cabecera `X-Data-From` de cada descarga)
dice desde cuándo. Lo anterior **deja de estar disponible**: guardadlo en vuestro sistema con descargas periódicas
(incrementales, desde la última fila que tengáis). Cada ciudad admite como mucho **100 sensores de cada tipo**
(`limits.maxSensors`; con más, `POST` responde `409`).

```sh
curl -o trafico.csv "http://localhost:8080/api/traffic.csv?from=2026-01-05T00:00&to=2026-02-01T00:00"
```

---

## 3. Cambiar la ciudad (necesita token)

### 3.1 Cortar calles y restringir el acceso — `/api/restrictions`

Una **restricción** se define por una **zona circular** (`x`, `z` o `lat`, `lon`, y `radius` de 1 a 1000 m; afecta a
todos los tramos que pasan dentro del círculo) o por **calles concretas** (`ways`: lista de ids de `GET /api/roads`,
hasta 200). Hay tres modos:

| `mode` | Efecto |
| --- | --- |
| `pedestrians_only` | Calle cortada, **solo peatones**: no pasan coches **ni autobuses** |
| `buses_and_pedestrians` | **Solo autobuses y peatones**: los coches no pasan; los autobuses sí |
| `entry_limit` | **Acceso restringido a vehículos nuevos**: los coches de fuera solo entran en la zona si hay menos de `limit` dentro (`limit: 0` = no entra ninguno; los de dentro pueden salir) |

| Petición | Descripción |
| --- | --- |
| `POST /api/restrictions` `{mode, x, z, radius \| ways, limit?, name?}` | Crea una (hasta 100 a la vez). Devuelve `201` y la restricción con su `id` (`R1`…) |
| `GET /api/restrictions` | Lista las activas: `id`, `mode`, `area`/`ways`, `limit`, `edges`, `length` (metros de calle afectados), `cars` (coches dentro ahora) y `suspendedLines` |
| `GET /api/restrictions/<id>` | Una restricción |
| `PATCH /api/restrictions/<id>` `{mode?, limit?, name?}` | Cambia el modo, el límite o el nombre (la zona no se cambia: se borra y se crea otra) |
| `DELETE /api/restrictions/<id>` | La quita: la calle se reabre |

```sh
# 1. Buscar calles cerca de un punto
curl "http://localhost:8080/api/roads?lat=43.3166&lon=-1.9800&radius=60&limit=3"
# 2. Cortar la calle `way` 2325 a todo salvo autobuses y peatones
curl -X POST http://localhost:8080/api/restrictions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"mode":"buses_and_pedestrians","ways":[2325],"name":"Calle peatonal con bus"}'
# 3. Zona donde solo pueden entrar coches mientras haya menos de 10 dentro
curl -X POST http://localhost:8080/api/restrictions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"mode":"entry_limit","lat":43.3166,"lon":-1.98,"radius":300,"limit":10}'
```

Cómo se comporta el simulador:

- Al crear una restricción, los coches que estaban en un tramo cortado **reaparecen en otro punto** de la ciudad y todos
  recalculan su ruta. Los coches nuevos no aparecen en tramos cortados ni en zonas
  `entry_limit`.
- Los **autobuses siguen un recorrido fijo**: si una calle de su ruta se corta con `pedestrians_only`, esa **línea
  queda suspendida** (`suspended: true`, sin autobuses, y la gente se acumula en las paradas). Con
  `buses_and_pedestrians` la línea sigue funcionando. Los autobuses no se desvían.
- `entry_limit` con `limit` mayor que 0 es aproximado: los coches eligen su ruta con unas calles de antelación, así que
  puede haber unos pocos más del límite.
- **Los coches hacen viajes**: cada uno va de su origen a una zona de destino por el camino más rápido y, al llegar,
  empieza otro viaje. Cortar calles alarga los viajes (sube el retraso) y, si el destino queda sin camino, el viaje no
  se puede hacer (`trips_lost` en `GET /api/city.csv`). Los coches que estaban en un tramo que se corta pierden su viaje.
- **Los peatones no se ven afectados por los cortes**: caminan siempre por las aceras. La diferencia entre
  `pedestrians_only` y `buses_and_pedestrians` está en los autobuses.
- Las restricciones se guardan y **sobreviven a reinicios** del servidor.

### 3.2 Semáforos — `PATCH /api/signals/<id>`

El `id` sale de `GET /api/signals`. Campos (todos opcionales; los que no enviéis se conservan, `null` quita un ajuste
propio, `{"reset": true}` borra todos los ajustes del semáforo):

| Campo | Valores |
| --- | --- |
| `mode` | `normal` (ciclo) · `off` (apagado) o `flashing` (ámbar intermitente): cruce sin regular (ver abajo) · `all_red`: todos se detienen |
| `green` | Segundos de verde de ambos ejes (5–180) |
| `greenA` / `greenB` | Verde del eje este-oeste / norte-sur por separado (5–180) |
| `yellow` | Segundos de ámbar (3–6: por seguridad, no se puede bajar de 3) |
| `schedule` | Lista (hasta 20) de reglas con horario: `[{"when": {"start": "07:00", "end": "09:00", "weekdays": [1,2,3,4,5]}, "greenA": 40}]`. `when` admite `start`/`end` (HH:MM, juntos), `weekdays` (0 = domingo), `months`, `daysOfMonth`, `years` y `dates` (AAAA-MM-DD) |

```sh
curl -X PATCH http://localhost:8080/api/signals/13965274528 -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"mode":"normal","greenA":45,"greenB":15}'
```

Cada cambio de fase **pierde tiempo**: al empezar el verde de un eje, los primeros 2 segundos siguen en rojo para todos
(despeje del cruce y arranque). Por eso un ciclo muy corto deja pasar menos coches y en hora punta forma colas; uno muy
largo hace esperar más a todos. El mejor verde depende de cuánto tráfico hay.

`PUT /api/signals/plan` `{"plan": {"default": {...}, "signals": {"<id>": {...}}}}` sustituye **todo** el plan de golpe
(mismos campos; `default` se aplica a todos los semáforos sin ajustes propios). Los ajustes se guardan y sobreviven a
reinicios.

Un semáforo **apagado** (`off`) o en **ámbar intermitente** (`flashing`) deja el cruce **sin regular** (los dos modos
su estado en `GET /api/signals` es `uncontrolled`):

- Todos los coches llegan despacio (~15 km/h) y **ceden el paso** si viene un coche por la calle con prioridad (la de
  más categoría; a igual categoría, el eje este-oeste).
- Los **peatones** cruzan en grupos y los coches esperan; cuanta más gente hay en la calle, más rato está ocupado el
  paso. En **ámbar intermitente el peatón tiene prioridad** (cruza en cuanto llega: el paso está ocupado bastante
  más); **apagado**, cruza cuando hay hueco (ocupa menos el paso, los coches paran menos).

Con poco tráfico (de noche) puede ahorrar esperas; en hora punta forma colas. Apagar todos los semáforos en hora punta
colapsa la ciudad.

En los **pasos de cebra sin semáforo** pasa lo mismo que con los peatones de un cruce sin regular: cruzan en grupos y
los coches paran mientras cruzan (salvo que ya no les dé para frenar). Cruzan más a menudo cuanta más gente hay en la
calle y cuanto más concurrida es la calle del paso (comercios, paradas…); de madrugada apenas frenan el tráfico. En un
paso a menos de 40 m de un semáforo cruzan con el rojo de los coches.

### 3.3 Autobuses de una línea — `PATCH /api/buses/<línea>`

`{"fleet": 12}` fija el número de autobuses de la línea (`L1`…) entre `minFleet` y `maxFleet` (1–30) y se conserva tras
un reinicio. **Quitar es inmediato** (vuelven a la cochera), pero **los que se añaden tardan `deployMinutes` (40 min
simulados) en entrar en servicio**: salen de la cochera y van en `pending` con la hora a la que llegan (`readyAt`).
Para tenerlos a tiempo en la hora punta o en un evento hay que pedirlos **antes**. Si se piden menos mientras hay
autobuses de camino, se cancelan primero esos. Cuántos circulan a la vez depende además de la demanda de la hora
(`active` en `GET /api/buses`): con poca demanda solo sale una parte de la flota.

Las horas de autobús en servicio cuestan: las de la flota inicial están incluidas, pero **las de más son sobrecoste**
(`today.overtimeHours`) y salen cada vez más caras cuantas más se acumulan en el día. Conviene reforzar cuando y donde
hace falta, no todo el día.

La **flota total es fija**: la ciudad tiene los autobuses iniciales de todas las líneas más un 10 % de reserva
(`fleetTotal`). Se pueden repartir como se quiera entre las líneas, pero no añadir más: para dar autobuses a una línea
hay que tomarlos de la reserva (`reserve`) o quitárselos antes a otra. Si no hay bastantes, responde `409`.

```sh
curl -X PATCH http://localhost:8080/api/buses/L1 -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"fleet":12}'
```

### 3.4 Bicicletas — `PUT /api/bikes/capacity`

`{"changes": {"municipal/0": 20, "municipal/5": null}}` cambia los anclajes (1–60) de varios puestos
(todo o nada); `null` cancela un cambio pendiente. **Tarda 30 días simulados** (unas 14 h reales) en aplicarse; mientras
tanto sale en `pending`.

### 3.5 Bicicletas — `POST /api/bikes/moves`

`{"from": "municipal/3", "to": "municipal/17", "bikes": 15}` encarga a una **furgoneta** (hay 3, de 20 bicis) mover bicis
de un puesto a otro. La libre más cercana va al origen, carga las que haya (como mucho `bikes`), va al destino y descarga
las que quepan. **Cada viaje tarda**: unos 15 min en cargar, otros 15 en descargar y el trayecto (≈15 km/h). Responde `201`
con la furgoneta y las horas de carga y descarga (`loadAt`, `unloadAt`), o `409` si no hay ninguna libre. Para tener las
bicis donde hagan falta en la hora punta hay que moverlas **antes**: cuando el puesto ya está vacío, se llega tarde.
Las furgonetas circulan en línea recta (sin seguir las calles ni el tráfico). En el visor: pestaña **Bicis → Furgonetas** (y en el mapa,
las furgonetas F1–F3 en naranja).

### 3.6 Tarifa de un parking — `PATCH /api/parking/<id>`

`{"price": 3}` programa la **tarifa de mañana** de un parking (€/h, entre 0,5 y 6; por defecto 2; `null` vuelve a la de
por defecto). Puede llevar **franjas horarias** con otro precio (como mucho 4):
`{"price": 2, "schedule": [{"from": "17:00", "to": "22:00", "price": 4}]}`. Como en una ciudad real, **la tarifa solo
cambia a las 0:00** y sigue igual los días siguientes hasta que se cambie: hay que decidir hoy la de mañana, sabiendo qué
día será (laborable o festivo, eventos, previsión del tiempo). En `parkings` de `GET /api/state` salen el precio de ahora
(`price`), la tarifa de hoy (`today`) y la programada para mañana (`tomorrow`). En el visor, pestaña **Parkings →
Cambiar la tarifa de mañana** (y sobre cada P del mapa, el precio de ahora).

Quien va a aparcar elige entre los parkings de su zona según el precio: uno más caro que sus vecinos les manda coches y uno
más barato se los quita. Subir todos a la vez no cambia a qué parking va la gente, pero **sí cuántos van en coche**: con
los parkings caros (de media), parte de la gente deja el coche y va en autobús, en bici o andando (con todos al doble, un
7,5 % menos de coches; como mucho, un 15 %). Los autobuses se llenan más y hay más gente en las calles y en los
semáforos; y unos precios altos cuentan como **coste de la intervención** para los ciudadanos. Los que van a un
**evento** miran los parkings de alrededor de la sede (a menos de 800 m): con el doble de precio, un 30 % de ellos deja el
coche (como mucho la mitad) y va en las líneas de autobús del evento. `parking_premium` en
`city.csv`: cuánto más caros que el precio base están, de media (0 = al precio base; 1 = el doble).

```sh
curl -X PATCH http://localhost:8080/api/parking/U-125_53 -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"price": 2, "schedule": [{"from": "17:00", "to": "22:00", "price": 4}]}'
```

### 3.7 La demanda no se controla

Cuántos coches y peatones hay en la ciudad **no se puede cambiar**: lo fija el servidor (`params` en `GET /api/state`:
`maxCars` y `maxPedestrians` en hora punta) y **varía un poco al azar** cada día (±10 %) y de hora en hora (±5 %), como
en una ciudad real. `PUT /api/params` responde `403`. Hay que predecirla con los históricos, no fijarla. Lo que hagáis
sí la cambia **de forma indirecta**: con calles cortadas hay menos coches y más gente en autobús, y si los autobuses no
dan abasto (gente en tierra o esperas muy largas) parte de esa gente coge el coche.

---

### 3.8 Chatbot de la ciudad — `/api/chat`

La ciudad tiene un chatbot que aparece en el visor (abajo a la derecha) **cuando lo activáis**. Al principio está
escondido y, sin motor, responde siempre «No sé»: el «cerebro» lo ponéis vosotros. Se configura con el token, desde la
página de configuración (`chatadmin/` del repositorio: un contenedor aparte, en el puerto 8095) o desde vuestro programa:

```sh
curl -X PUT http://localhost:8080/api/chat/config -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"enabled": true, "title": "Txiki", "provider": "custom", "url": "http://nuestro-servidor:5000/chat", "includeState": true}'
```

| Campo | Qué es |
| --- | --- |
| `enabled` | `true` = aparece en el visor |
| `title` | nombre en el visor |
| `provider` | `none` («No sé»), `ollama`, `openai` (cualquier API compatible: OpenAI, LM Studio, vLLM...) o `custom` (vuestro servicio) |
| `url` | dirección del motor **vista desde la ciudad** (la ciudad es quien lo llama). `custom`: la URL completa |
| `model`, `apiKey` | modelo y clave (la clave no se devuelve nunca; `null` conserva la guardada) |
| `systemPrompt` | instrucciones del asistente |
| `includeState` | añadir el estado actual de la ciudad (hora, tráfico, tiempo, eventos) |
| `temperature`, `maxTokens`, `timeoutSeconds` | ajustes de la respuesta |

El nombre y las instrucciones por defecto están en el idioma del servicio (`SMARTCITY_LANG`): el asistente responde
en ese idioma si no cambiáis las instrucciones. Con `custom`, la ciudad envía a vuestra URL `POST {"messages": [...], "instructions": "...", "city": "..." | null}` y
espera `{"reply": "texto"}` (con `apiKey`, llega como `Authorization: Bearer`). `GET /api/chat/config` da la
configuración; `POST /api/chat/test` `{"messages": [...], "config": {...}}` prueba una configuración sin guardarla;
`POST /api/chat/models` lista los modelos del motor y `POST /api/chat/pull` `{"model": "llama3.2"}` descarga uno en
Ollama. Cualquiera (el visor) pregunta con `POST /api/chat` `{"messages": [{"role": "user", "content": "..."}]}`
→ `{"reply": "..."}` (10 preguntas por minuto; `chat.enabled` en `GET /api/state` dice si está activo).

**Vuestro propio programa como cerebro** (`custom`). Quien llama a vuestro programa es **la ciudad**, no el navegador:
la dirección tiene que ser una a la que llegue la ciudad. Un ejemplo que funciona y que podéis ampliar:
[`examples/chatbot_service.py`](https://github.com/prubioamzubiri/SmartCity/blob/main/examples/chatbot_service.py) (`python3 examples/chatbot_service.py`: escucha en `0.0.0.0:5000`, ruta
`/chat`). Probadlo con **Probar** en la página de configuración (o `POST /api/chat/test`) antes de activarlo.

| Dónde corre vuestro programa | Dirección en la configuración | Qué necesita |
| --- | --- | --- |
| En el servidor de la ciudad, fuera de Docker | `http://host.docker.internal:5000/chat` | Escuchar en `0.0.0.0`, no en `127.0.0.1` |
| En Docker, en el servidor de la ciudad | `http://host.docker.internal:5000/chat` | Publicar el puerto (`-p 5000:5000`) |
| En otro equipo de la misma red | `http://<su IP>:5000/chat` | Escuchar en `0.0.0.0` y abrir el puerto en su cortafuegos |
| En un portátil en casa o detrás de un router | — | La ciudad no llega: ejecutadlo en la red del centro o en un servidor |

`localhost` es el propio contenedor de la ciudad, nunca vuestro equipo. Si sale `No se puede conectar con el modelo
(ECONNREFUSED)`, no hay nada escuchando en esa dirección (programa parado, dirección o puerto mal, `localhost`, o el
programa escucha en `127.0.0.1`); si sale `El modelo tarda demasiado en responder`, un cortafuegos corta la conexión o
el programa tarda más que `timeoutSeconds`; `El modelo respondió 401` o `404` es que vuestro programa respondió con
error (la clave no coincide o la ruta no es `/chat`).

## Lo que NO se puede hacer (todavía)

El simulador no modela: tarificación por congestión, calidad del aire ni emisiones, ni se pueden
cambiar plazas de parking, ni el trazado o las frecuencias de las líneas (solo su número de autobuses). Tampoco hay
histórico de las acciones ya aplicadas: guardadlas vosotros si queréis evaluarlas.

## Hacer un gestor autónomo

El ciclo típico es: **leer** (`/api/state`, `/api/point`, `/api/buses`, `/api/bikes`…) → **decidir** (reglas, un
modelo entrenado con los CSV, aprendizaje por refuerzo…) → **actuar** (`/api/restrictions`, `/api/signals/<id>`,
`/api/buses/<línea>`…) → esperar y medir el efecto. Empezad por `examples/gestor.py`:

```sh
SMARTCITY_URL=http://localhost SMARTCITY_TOKEN=... python3 examples/gestor.py
```

Consejos: el estado cambia solo (hay más tráfico en hora punta, llueve, hay eventos), así que comparad contra lo que
pasaría sin actuar y no solo «antes/después»; haced un cambio cada vez para saber qué lo causó; y evitad oscilaciones
(cortar y reabrir cada pocos segundos).
