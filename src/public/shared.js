// Shared theme management functions - independent theme handling

function setThemeClass(theme) {
    document.body.className = theme;
}

function hideAllThemeElements() {
    // Hide all theme-specific elements
    document.querySelectorAll('[id$="QBox"], [id$="QArea"], [id$="Scoreboard"], .default-only, .ascend-only').forEach(el => {
        el.style.display = 'none';
    });
    document.querySelectorAll('[id*="Timer"]').forEach(el => {
        if (el.id.includes('Container')) el.style.display = 'none';
    });
}

function hideThemeElements(theme) {
    if (theme === 'default') {
        const els = ['defaultQBox', 'defaultQArea', 'defaultScoreboard', 'timerContainerDefault'];
        els.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
    } else if (theme === 'ascend_2026') {
        const els = ['ascendQBox', 'ascendQArea', 'ascendFrame', 'timerContainerAscend'];
        els.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
    }
}

function clearThemeQuestionText(theme) {
    const textIds = [];
    if (theme === 'default') {
        textIds.push('defaultQText');
    } else if (theme === 'ascend_2026') {
        textIds.push('ascendQText');
    }
    textIds.push('qText', 'qTextV3');
    
    textIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.textContent = '';
    });
}

function startThemeTimer(theme, seconds) {
    const ids = {
        default: { container: 'timerContainerDefault', bar: 'timerBarDefault' },
        ascend_2026: { container: 'timerContainerAscend', bar: 'timerBarAscend' },
        v3: { container: 'timerContainerV3', bar: 'timerBarV3' }
    };
    
    const themeTiming = ids[theme];
    if (!themeTiming) return;
    
    const container = document.getElementById(themeTiming.container);
    const bar = document.getElementById(themeTiming.bar);
    if (!container || !bar) return;

    if (theme === 'v3') {
        container.style.display = 'block';
        var handle = document.getElementById('timerHandleV3');
        if (handle) {
            handle.style.display = 'block';
            handle.style.animation = 'pulse-timer 0.6s infinite alternate';
        }
    } else {
        container.style.display = 'block';
    }
    bar.style.width = '0%';

    clearInterval(window.themeTimerInterval);
    const start = Date.now();
    window.themeTimerInterval = setInterval(() => {
        const elapsed = Date.now() - start;
        let percent = (elapsed / (seconds * 1000)) * 100;
        if (percent >= 100) {
            percent = 100;
            clearInterval(window.themeTimerInterval);
            
            // Instead of hiding, we just stop the pulse
            if (theme === 'v3') {
                var handle = document.getElementById('timerHandleV3');
                if (handle) {
                    handle.style.animation = 'none';
                    handle.style.display = 'block';
                }
            } else {
                container.style.display = 'none';
            }
        }
        bar.style.width = percent + '%';
    }, 50);
}

function stopThemeTimer() {
    clearInterval(window.themeTimerInterval);
    ['timerContainerDefault', 'timerContainerAscend', 'timerContainerV3'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            
            if (id === 'timerContainerV3') {
                el.style.display = 'block'; // Keep container visible, but bar at 0 and handle hidden
                const bar = document.getElementById('timerBarV3');
                if (bar) bar.style.width = '0%';
                const handle = document.getElementById('timerHandleV3');
                if (handle) {
                    handle.style.display = 'none';
                    handle.style.animation = 'pulse-timer 0.6s infinite alternate';
                }
            } else {
                el.style.display = 'none';
                const bar = el.querySelector('[id*="Bar"]');
                if (bar) bar.style.width = '0%';
            }
        }
    });
}
