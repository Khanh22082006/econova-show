#!/usr/bin/env bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/../src"

echo "====================================================================="
echo "  ECONOVA SHOW — CHE DO DESKTOP LAN TREN macOS / Linux"
echo "  (Chay bang Node.js & Trinh duyet chinh hang, KHONG bi Gatekeeper chan)"
echo "====================================================================="

if ! command -v node >/dev/null 2>&1; then
    echo "[!] Chua cai Node.js. Vui long cai Node.js LTS tai https://nodejs.org"
    exit 1
fi

export IS_DESKTOP_APP=true
export PORT=39281

echo "[1/2] Dang khoi chay may chu Econova Desktop LAN tren cong 39281..."
node server.js &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT

sleep 2

URL="http://localhost:39281/index.html"
echo "[2/2] Dang mo giao dien Econova Show..."
if [ "$(uname -s)" = "Darwin" ]; then
    if [ -d "/Applications/Google Chrome.app" ]; then
        open -na "Google Chrome" --args --app="$URL"
    elif [ -d "/Applications/Microsoft Edge.app" ]; then
        open -na "Microsoft Edge" --args --app="$URL"
    else
        open "$URL"
    fi
else
    xdg-open "$URL" >/dev/null 2>&1 || true
fi

echo "[OK] May chu dang chay (PID $SERVER_PID). Nhan Ctrl+C de tat khi ket thuc chuong trinh."
wait $SERVER_PID
