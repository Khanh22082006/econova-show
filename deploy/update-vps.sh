#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/econova-show"
cd "$APP_DIR"

echo "==> Pulling latest code & LFS assets..."
git pull origin main
if command -v git-lfs >/dev/null 2>&1 || git lfs version >/dev/null 2>&1; then
    git lfs pull
fi

echo "==> Installing production dependencies..."
npm install --omit=dev

echo "==> Reloading PM2 process (econova-show)..."
pm2 startOrReload ecosystem.config.js --update-env
pm2 save

echo "==> Done! Health check:"
curl -s http://127.0.0.1:39281/api/capabilities || true
echo ""
