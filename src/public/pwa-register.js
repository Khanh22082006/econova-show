(function () {
    'use strict';
    if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        });
    }

    let deferredPrompt = null;
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    function syncInstallBtn() {
        const btn = document.getElementById('pwaInstallBtn');
        if (!btn) return;
        if (isStandalone) {
            btn.style.display = 'none';
            return;
        }
        if (deferredPrompt || isIOS) {
            btn.style.display = 'inline-flex';
        }
    }
    window.syncEconovaPwaBtn = syncInstallBtn;

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        syncInstallBtn();
    });

    window.addEventListener('appinstalled', () => {
        deferredPrompt = null;
        const btn = document.getElementById('pwaInstallBtn');
        if (btn) btn.style.display = 'none';
    });

    window.installEconovaPWA = async function () {
        if (deferredPrompt) {
            deferredPrompt.prompt();
            try { await deferredPrompt.userChoice; } catch (_) {}
            deferredPrompt = null;
            syncInstallBtn();
            return;
        }
        if (isIOS) {
            alert('Trên iPad / iPhone (Safari):\n1. Bấm nút Chia sẻ (biểu tượng mũi tên đi lên ⬆️).\n2. Chọn "Thêm vào Màn hình chính" (Add to Home Screen).\n3. Mở biểu tượng Econova Show để chạy toàn màn hình như App thật!\n\nMẹo chống gian lận iPad: Bật "Truy cập được hướng dẫn" (Guided Access) trong Cài đặt → Trợ năng.');
        } else {
            alert('Trên Chrome / Edge: Bấm biểu tượng "Cài đặt ứng dụng" ở góc phải thanh địa chỉ để cài Econova Show như ứng dụng trên máy!');
        }
    };

    document.addEventListener('DOMContentLoaded', syncInstallBtn);
})();
