#!/bin/bash

# App root: APP_DIR env, else the parent of this script's folder
# (/home/mercaprice in production).
APP_DIR="${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$APP_DIR" || exit 1
LOG_DIR="${SCRAPER_LOG_DIR:-$APP_DIR/logs}"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/load-data-$(date +\%Y\%m\%d-\%H\%M).log"

echo "[$(date)] Iniciando carga de productos..." | tee -a "$LOG_FILE"

NODE_ENV=production HEADLESS=true SCRAPER_LOG_DIR="$LOG_DIR" node src/scripts/loadDataFromSitemap.js >> "$LOG_FILE" 2>&1

EXIT_CODE=$?

if [ $EXIT_CODE -eq 0 ]; then
  echo "[$(date)] Carga completada" | tee -a "$LOG_FILE"
else
  echo "[$(date)] Error (exit code: $EXIT_CODE)" | tee -a "$LOG_FILE"
fi

find "$LOG_DIR" -name "load-data-*.log" -mtime +30 -delete

exit $EXIT_CODE
