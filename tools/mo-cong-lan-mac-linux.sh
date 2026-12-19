#!/usr/bin/env bash
set -e
echo "================================================================="
echo "  KIEM TRA & MO CONG MANG LAN - ECONOVA SHOW (macOS / Linux)"
echo "================================================================="

OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Darwin" ]; then
    echo "-> He dieu hanh: macOS"
    LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || ifconfig | awk '/inet / && $2 != "127.0.0.1" {print $2; exit}')
    echo "-> IP LAN may chu: http://${LAN_IP:-<CHUA_CO_IP>}:39281"
    echo "-> Luu y macOS: Khi mo App Econova Show lan dau, bam 'Allow' neu macOS hoi quyen ket noi mang noi bo (Local Network / Firewall)."
    echo "-> De dieu khien PowerPoint / Keynote truc tiep tren Mac: Vao System Settings -> Privacy & Security -> Automation -> cho phep Econova Show."
else
    echo "-> He dieu hanh: Linux"
    LAN_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
    echo "-> IP LAN may chu: http://${LAN_IP:-<CHUA_CO_IP>}:39281"
    if command -v ufw >/dev/null 2>&1; then
        echo "-> Dang mo cong TCP 39281 & UDP 39282 tren UFW..."
        sudo ufw allow 39281/tcp
        sudo ufw allow 39282/udp
        echo "[OK] Da mo cong thanh cong!"
    else
        echo "-> Khong thay UFW; neu dung firewalld, hay chay: sudo firewall-cmd --add-port=39281/tcp --add-port=39282/udp --permanent && sudo firewall-cmd --reload"
    fi
fi
