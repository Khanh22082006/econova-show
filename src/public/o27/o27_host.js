/**
 * Host loader in screen.html / overlay.html for the 2 authentic 3D Broadcast themes:
 *   - o27_sapphire ("Khối 3D Titan Xanh")
 *   - o27_crimson  ("Khối 3D Thép Đỏ")
 * Mounted in an isolated fullscreen iframe for 100% CSS/DOM isolation from Classic, Ascend, and V3.
 */
(function () {
    'use strict';

    const isOverlay = document.body.classList.contains('overlay-mode') || window.location.pathname.includes('overlay');
    const mode = isOverlay ? 'overlay' : 'display';
    let frame = document.getElementById('o27StageFrame') || null;
    let frameReady = Boolean(frame && frame.contentWindow && frame.contentWindow.O27Stage);
    let latestState = window.currentState || window.__INITIAL_ROOM_STATE__ || null;

    function isO27Theme(theme) {
        return theme === 'o27_sapphire' || theme === 'o27_crimson' || theme === 'v4_crystal';
    }

    function toStageThemeParam(theme) {
        return theme === 'o27_crimson' ? 'crimson3d' : 'sapphire3d';
    }

    function markFrameReady() {
        if (!frame) frame = document.getElementById('o27StageFrame') || null;
        if (!frame) return false;
        const canAccessStage = Boolean(frame.contentWindow && frame.contentWindow.O27Stage);
        if (canAccessStage) frameReady = true;
        if (frameReady) {
            frame.classList.add('ready');
            const stToSend = latestState || window.currentState || window.__INITIAL_ROOM_STATE__;
            if (stToSend) {
                try {
                    if (canAccessStage && typeof frame.contentWindow.O27Stage.applyState === 'function') {
                        frame.contentWindow.O27Stage.applyState(stToSend);
                    } else {
                        frame.contentWindow.postMessage({ type: 'o27:state', state: stToSend }, '*');
                    }
                } catch (_) {
                    try { frame.contentWindow.postMessage({ type: 'o27:state', state: stToSend }, '*'); } catch (__) {}
                }
            }
        }
        return frameReady;
    }

    function ensureFrame(preferredTheme) {
        if (!frame) {
            frame = document.getElementById('o27StageFrame') || null;
        }
        if (frame) {
            if (!frame._o27LoadBound) {
                frame._o27LoadBound = true;
                frame.addEventListener('load', () => { markFrameReady(); });
            }
            if (frameReady || (frame.contentWindow && frame.contentWindow.O27Stage)) {
                frameReady = true;
                frame.classList.add('ready');
            }
            return frame;
        }
        const tParam = toStageThemeParam(preferredTheme);
        frame = document.createElement('iframe');
        frame.id = 'o27StageFrame';
        frame.src = `/o27/stage.html?mode=${mode}&theme=${tParam}&v=13`;
        frame.setAttribute('allow', 'autoplay');
        frame.setAttribute('allowtransparency', 'true');
        frame._o27LoadBound = true;
        frame.addEventListener('load', () => { markFrameReady(); });
        document.body.appendChild(frame);
        return frame;
    }

    function postToFrame(msg) {
        if (!frame) frame = document.getElementById('o27StageFrame') || null;
        if (!frame || !frame.contentWindow) return;
        if (!frameReady && frame.contentWindow.O27Stage) {
            frameReady = true;
            frame.classList.add('ready');
        }
        if (frameReady) {
            frame.classList.add('ready');
            frame.contentWindow.postMessage(msg, '*');
        }
    }

    window.addEventListener('message', (ev) => {
        if (ev && ev.data && ev.data.type === 'o27:ready') {
            frameReady = true;
            markFrameReady();
        }
    });

    // Zero-flash pre-mount: reuse SSR iframe if already mounted, or create immediately for O27
    const initTheme = window.__INITIAL_ROOM_THEME__ || (document.body.classList.contains('o27_crimson') ? 'o27_crimson' : (document.body.classList.contains('o27_sapphire') ? 'o27_sapphire' : ''));
    if (isO27Theme(initTheme)) {
        const f0 = ensureFrame(initTheme);
        const hideInit = Boolean(latestState && (latestState.showOverallScoreboard || latestState.showQRCode || latestState.isVideoPlaying || latestState.activeRound === 1));
        f0.classList.toggle('active', !hideInit);
        f0.style.display = hideInit ? 'none' : '';
        markFrameReady();
        // Safety handshake checks in case SW-cached iframe posted o27:ready before defer o27_host.js bound its listener
        setTimeout(() => { if (!frameReady || (frame && !frame.classList.contains('ready'))) markFrameReady(); }, 120);
        setTimeout(() => { if (!frameReady || (frame && !frame.classList.contains('ready'))) markFrameReady(); }, 600);
    }

    window.EconovaO27 = {
        handleState(state) {
            if (!state) return;
            latestState = state;
            const rawTheme = state.settings && state.settings.theme;
            const active = isO27Theme(rawTheme);

            if (!active) {
                if (frame) frame.classList.remove('active');
                return;
            }

            const normalizedTheme = rawTheme === 'v4_crystal' ? 'o27_sapphire' : rawTheme;
            if (normalizedTheme !== rawTheme && state.settings) {
                state.settings.theme = normalizedTheme;
            }

            if (isOverlay) {
                document.body.classList.add('overlay-mode');
            }
            const shouldHideForOther = Boolean(
                state.showOverallScoreboard ||
                state.showQRCode ||
                state.isVideoPlaying ||
                state.activeRound === 1
            );

            const f = ensureFrame(normalizedTheme);
            f.classList.toggle('active', !shouldHideForOther);
            f.style.display = shouldHideForOther ? 'none' : '';
            postToFrame({ type: 'o27:state', state });
        },

        onStartCountdown(seconds, isBuzzer = false, startProgress = 0) {
            if (!latestState || !isO27Theme(latestState.settings?.theme)) return;
            postToFrame({ type: 'o27:countdown', seconds, isBuzzer: Boolean(isBuzzer), startProgress: Number(startProgress) || 0 });
        },

        onStopCountdown() {
            if (!latestState || !isO27Theme(latestState.settings?.theme)) return;
            postToFrame({ type: 'o27:stopCountdown' });
        },

        onPauseCountdown(overrideProgress) {
            if (!latestState || !isO27Theme(latestState.settings?.theme)) return;
            const prog = (typeof overrideProgress === 'number' && Number.isFinite(overrideProgress)) ? overrideProgress : null;
            postToFrame({ type: 'o27:pauseCountdown', progress: prog });
        },

        onResumeVisible() {
            if (!latestState || !isO27Theme(latestState.settings?.theme)) return;
            postToFrame({ type: 'o27:resumeVisible' });
        },

        setPaused(paused) {
            const p = Boolean(paused);
            if (frame) {
                frame.style.display = p ? 'none' : '';
                frame.style.visibility = p ? 'hidden' : '';
            }
            postToFrame({ type: 'o27:setPaused', paused: p });
        },

        onPlaySound() {
            // Sound playback handled natively by parent screen/overlay audio engine
        }
    };

    if (window.currentState) {
        window.EconovaO27.handleState(window.currentState);
    }

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && window.EconovaO27) window.EconovaO27.onResumeVisible();
    });
    window.addEventListener('pageshow', () => {
        if (window.EconovaO27) window.EconovaO27.onResumeVisible();
    });
    window.addEventListener('focus', () => {
        if (window.EconovaO27) window.EconovaO27.onResumeVisible();
    });
})();
