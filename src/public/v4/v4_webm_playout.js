/**
 * ECONOVA V4 — WebM VP9 Alpha Broadcast Playout Engine
 * Default engine for Web (`econova.sytes.net`) & lightweight OBS Browser Sources.
 * Supports pre-baked 3D VP9 Alpha clips AND custom After Effects `.webm` uploads per slot.
 */

export const V4_MEDIA_SLOTS = {
    stage_idle: '/v4/media/v4_stage_idle.webm',
    grid_loop: '/v4/media/v4_grid_loop.webm',
    transition_lock: '/v4/media/v4_transition_lock.webm',
    question_loop: '/v4/media/v4_question_loop.webm',
    fx_correct: '/v4/media/v4_fx_correct.webm',
    fx_wrong: '/v4/media/v4_fx_wrong.webm',
    fx_hopestar: '/v4/media/v4_fx_hopestar.webm'
};

export class EconovaV4WebMPlayout {
    constructor(layerRoot, options = {}) {
        this.root = layerRoot;
        this.isOverlay = Boolean(options.isOverlay);
        this.customMedia = {};
        this.videos = {};
        this.mode = 'idle';
        this._buildVideoLayers();
    }

    _createVideo(slotKey, { loop = true, zIndex = 1 } = {}) {
        const v = document.createElement('video');
        v.className = 'v4-webm-layer';
        v.dataset.slot = slotKey;
        v.muted = true;
        v.playsInline = true;
        v.loop = loop;
        v.preload = 'auto';
        v.style.zIndex = String(zIndex);
        v.style.display = 'none';
        v.src = V4_MEDIA_SLOTS[slotKey] + '?v=1';
        this.root.appendChild(v);
        this.videos[slotKey] = v;
        return v;
    }

    _buildVideoLayers() {
        this.root.innerHTML = '';
        if (!this.isOverlay) {
            this._createVideo('stage_idle', { loop: true, zIndex: 1 });
        }
        this._createVideo('grid_loop', { loop: true, zIndex: 2 });
        this._createVideo('question_loop', { loop: true, zIndex: 3 });
        this._createVideo('fx_hopestar', { loop: true, zIndex: 6 });
        this._createVideo('transition_lock', { loop: false, zIndex: 8 });
        this._createVideo('fx_correct', { loop: false, zIndex: 9 });
        this._createVideo('fx_wrong', { loop: false, zIndex: 9 });

        // Auto-hide one-shot stingers/FX when finished
        ['transition_lock', 'fx_correct', 'fx_wrong'].forEach(key => {
            const v = this.videos[key];
            if (v) {
                v.addEventListener('ended', () => {
                    v.style.display = 'none';
                });
            }
        });
    }

    updateCustomMedia(customMap) {
        const next = (customMap && typeof customMap === 'object') ? customMap : {};
        Object.keys(V4_MEDIA_SLOTS).forEach(slot => {
            const v = this.videos[slot];
            if (!v) return;
            const targetUrl = (next[slot] && typeof next[slot] === 'string' && next[slot].trim())
                ? next[slot].trim()
                : (V4_MEDIA_SLOTS[slot] + '?v=1');
            if (this.customMedia[slot] !== targetUrl) {
                this.customMedia[slot] = targetUrl;
                const wasVisible = v.style.display !== 'none';
                v.src = targetUrl;
                v.load();
                if (wasVisible) {
                    v.play().catch(() => {});
                }
            }
        });
    }

    _showLoop(slotKey, show) {
        const v = this.videos[slotKey];
        if (!v) return;
        if (show) {
            if (v.style.display === 'none') {
                v.style.display = 'block';
                v.play().catch(() => {});
            } else if (v.paused) {
                v.play().catch(() => {});
            }
        } else {
            if (v.style.display !== 'none') {
                v.style.display = 'none';
                try { v.pause(); } catch (e) {}
            }
        }
    }

    _playOneShot(slotKey) {
        const v = this.videos[slotKey];
        if (!v) return;
        v.style.display = 'block';
        try { v.currentTime = 0; } catch (e) {}
        v.play().catch(() => {});
    }

    setMode(mode) {
        this.mode = mode;
        if (!this.isOverlay) {
            this._showLoop('stage_idle', mode !== 'hidden');
            const bg = this.videos['stage_idle'];
            if (bg) bg.style.opacity = (mode === 'idle') ? '1' : '0.45';
        }
        this._showLoop('grid_loop', mode === 'grid');
        this._showLoop('question_loop', mode === 'question');
        if (mode === 'hidden') {
            this._showLoop('fx_hopestar', false);
        }
    }

    triggerTransition(onMidpoint, onComplete) {
        this._playOneShot('transition_lock');
        setTimeout(() => {
            this._showLoop('grid_loop', false);
            this._showLoop('question_loop', true);
            if (typeof onMidpoint === 'function') onMidpoint();
        }, 680);
        setTimeout(() => {
            if (typeof onComplete === 'function') onComplete();
        }, 1450);
    }

    setHopeStar(active) {
        this._showLoop('fx_hopestar', Boolean(active) && this.mode !== 'hidden');
    }

    triggerFX(type) {
        if (type === 'correct') this._playOneShot('fx_correct');
        else if (type === 'wrong') this._playOneShot('fx_wrong');
    }

    stopAll() {
        Object.values(this.videos).forEach(v => {
            v.style.display = 'none';
            try { v.pause(); } catch (e) {}
        });
    }
}
