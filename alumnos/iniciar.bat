@echo off
rem Arranca SmartCity en este ordenador (Windows). Necesita Docker Desktop en marcha.
setlocal
cd /d "%~dp0"

where docker >nul 2>nul
if errorlevel 1 (
  echo No se encuentra Docker. Instala Docker Desktop: https://www.docker.com/products/docker-desktop/
  pause
  exit /b 1
)
docker info >nul 2>nul
if errorlevel 1 (
  echo Docker esta instalado pero no esta en marcha. Abre Docker Desktop, espera a que arranque y vuelve a intentarlo.
  pause
  exit /b 1
)

set "TAR="
for %%f in (smartcity-alumno*.tar) do if not defined TAR set "TAR=%%f"
if defined TAR (
  echo Cargando la imagen desde %TAR%...
  docker load -i "%TAR%"
) else (
  echo Descargando la ultima version de la ciudad...
  docker compose pull || echo No se ha podido descargar: se usa la version que ya tenias, si la hay.
)

docker compose up -d
if errorlevel 1 (
  pause
  exit /b 1
)

set "PORT=8080"
for /f "tokens=1,* delims==" %%a in ('findstr /b "PORT=" .env 2^>nul') do if not "%%b"=="" set "PORT=%%b"
set "URL=http://localhost:%PORT%"
echo Esperando a que arranque la ciudad...
for /l %%i in (1,1,60) do (
  curl -fs "%URL%/api/health" >nul 2>nul && goto listo
  timeout /t 2 /nobreak >nul
)
echo La ciudad tarda en arrancar. Mira que pasa con: docker compose logs
pause
exit /b 0

:listo
echo SmartCity en marcha: %URL%   (API: %URL%/api, guia: %URL%/api/docs)
start "" "%URL%"
pause
