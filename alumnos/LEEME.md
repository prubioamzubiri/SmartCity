# SmartCity en tu ordenador

Esta carpeta arranca la ciudad en tu propio ordenador. No contiene el código: descarga una imagen ya preparada.

## Requisitos

- **Docker Desktop** (Windows y Mac) o Docker Engine (Linux): https://www.docker.com/products/docker-desktop/
- Unos 600 MB de disco para la imagen, más lo que ocupen los históricos (unos 3 MB por día simulado).

## Arrancar

1. Abre Docker Desktop y espera a que diga que está en marcha.
2. Si el profesor te ha dado una semilla, ponla en `SCENARIO_SEED` del archivo `.env` **antes de arrancar la primera vez**.
3. Ejecuta:
   - **Windows**: doble clic en `iniciar.bat`.
   - **Mac / Linux**: en una terminal, dentro de esta carpeta, `./iniciar.sh`.
4. Se abre el navegador en http://localhost:8080. La API está en `http://localhost:8080/api` y su guía en
   http://localhost:8080/api/docs. En tus programas, usa `http://localhost:8080` como dirección del servidor.

## Parar

`parar.bat` (Windows) o `./parar.sh` (Mac / Linux). La ciudad y sus históricos se guardan: al volver a arrancar sigue
donde se quedó y simula el tiempo que ha estado parada (si han sido muchas horas, tarda en ponerse al día).

**Mientras el ordenador está apagado la ciudad no avanza** y, al encenderlo, tiene que recuperar ese tiempo. Si puedes,
déjala en marcha.

## Problemas frecuentes

- *El puerto 8080 está ocupado*: cambia `PORT` en `.env` y vuelve a arrancar.
- *Sin Internet*: si el profesor te da un archivo `smartcity-alumno-....tar`, ponlo en esta carpeta y arranca: se carga
  desde el archivo. Usa el de tu ordenador: `amd64` para Windows y la mayoría de PC, `arm64` para Mac con chip Apple (M1…).
- *Empezar una ciudad nueva desde cero* (se pierde todo lo grabado): `docker compose down -v` y arrancar otra vez.
- *El archivo `.env` no aparece (Mac)*: en el Finder, Cmd + Mayús + . muestra los archivos ocultos.
- *Ver qué hace*: `docker compose logs -f`.
