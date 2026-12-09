#!/usr/bin/env bash
# Arranca SmartCity en este ordenador (Linux y Mac). Necesita Docker Desktop o Docker Engine.
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "No se encuentra Docker. Instala Docker Desktop: https://www.docker.com/products/docker-desktop/"
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker está instalado pero no está en marcha. Abre Docker Desktop, espera a que arranque y vuelve a intentarlo."
  exit 1
fi

# Sin Internet (o si el profesor la ha repartido): la imagen en un archivo .tar junto a este script.
shopt -s nullglob
tars=(smartcity-alumno*.tar)
if [ ${#tars[@]} -gt 0 ]; then
  echo "Cargando la imagen desde ${tars[0]}..."
  docker load -i "${tars[0]}"
else
  echo "Descargando la última versión de la ciudad..."
  docker compose pull || echo "No se ha podido descargar: se usa la versión que ya tenías (si la hay)."
fi

docker compose up -d

port=$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2)
url="http://localhost:${port:-8080}"
echo -n "Esperando a que arranque la ciudad"
for _ in $(seq 1 60); do
  if curl -fs "$url/api/health" >/dev/null 2>&1; then
    echo
    echo "SmartCity en marcha: $url   (API: $url/api, guía: $url/api/docs)"
    if command -v open >/dev/null 2>&1; then open "$url"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 || true; fi
    exit 0
  fi
  echo -n "."
  sleep 2
done
echo
echo "La ciudad tarda en arrancar. Mira qué pasa con: docker compose logs"
