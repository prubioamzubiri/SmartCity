#!/usr/bin/env bash
# Para la ciudad. Los datos se conservan: con iniciar.sh sigue donde se quedó (y se pone al día).
cd "$(dirname "$0")" && docker compose stop
