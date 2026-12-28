/**
 * public/shared/olympia3d-engine.js
 * Olympia 3D Engine — nền studio TĨNH + HUD vật thể 3D thật (Three.js v0.149 & WebGL1 fallback).
 * - Display (mode 'display'): nền gradient studio tĩnh + các khối 3D hiển thị chữ + sàn phản chiếu tĩnh.
 * - Overlay (mode 'overlay'): canvas alpha=0 (OBS), CHỈ vẽ các khối 3D hiển thị chữ, không có nền.
 * - Theo dõi timer đồng bộ cả 5 vòng thi (Khởi Động, VCNV, Tăng Tốc, Về Đích, Câu Hỏi Phụ) ở 60fps khi đang chạy.
 * - Render-on-Demand: 60fps khi lắp ráp / timer chạy / mở bi, 0% GPU khi tĩnh.
 * - Tự giải phóng tài nguyên & phục hồi khi mất WebGL context; 2D Canvas fallback vẽ nền tĩnh.
 */
(function (global) {
    'use strict';

    const THEMES = {
        sapphire3d: {
            bgTop: [0.012, 0.035, 0.102],
            bgBottom: [0.043, 0.133, 0.310],
            bgCssTop: '#03091a',
            bgCssMid: '#07163b',
            bgCssBottom: '#0b224f',
            glow: [0.0, 0.831, 1.0],
            trim: [0.984, 0.749, 0.141],
            glowHex: '#00d4ff',
            trimHex: '#fbbf24'
        },
        crimson3d: {
            bgTop: [0.086, 0.016, 0.035],
            bgBottom: [0.231, 0.039, 0.094],
            bgCssTop: '#160409',
            bgCssMid: '#260610',
            bgCssBottom: '#3b0a18',
            glow: [0.957, 0.247, 0.369],
            trim: [0.973, 0.980, 0.988],
            glowHex: '#f43f5e',
            trimHex: '#fb923c'
        }
    };

    const PROP_ROUNDS = { khoidong: 1, cauphu: 1, tangtoc: 1, vcnv: 1, vedich: 1 };

    const BG_VS = `
        attribute vec2 aPos;
        varying vec2 vUv;
        void main() {
            vUv = aPos * 0.5 + 0.5;
            gl_Position = vec4(aPos, 0.999, 1.0);
        }
    `;

    // Nền studio TĨNH: không có uTime, không tia quét, không lưới trượt
    const BG_FS = `
        precision mediump float;
        varying vec2 vUv;
        uniform vec3 uBgTop;
        uniform vec3 uBgBottom;
        uniform vec3 uGlow;
        uniform vec3 uTrim;
        void main() {
            float y = clamp(vUv.y, 0.0, 1.0);
            float x = vUv.x - 0.5;
            vec3 col = mix(uBgBottom, uBgTop, smoothstep(0.06, 0.94, y));
            float stageRadial = exp(-pow(x * 1.55, 2.0) - pow((y - 0.50) * 1.85, 2.0));
            col += uGlow * stageRadial * 0.14;

            float horizonBloom = exp(-pow((y - 0.21) * 7.5, 2.0)) * (1.0 - abs(x) * 0.95);
            col += mix(uGlow, uTrim, 0.35) * max(horizonBloom, 0.0) * 0.18;

            if (y < 0.215) {
                float dy = max(0.218 - y, 0.004);
                float pz = 0.24 / dy;
                float px = x * pz * 1.85;
                float floorFade = smoothstep(0.215, 0.16, y) * exp(-dy * 4.2) * smoothstep(0.62, 0.08, abs(x));
                float gx = abs(fract(px * 0.85) - 0.5);
                float gz = abs(fract(pz * 0.45) - 0.5);
                float grid = max(smoothstep(0.045, 0.008, gx) * 0.6, smoothstep(0.055, 0.010, gz) * 0.7);
                col += mix(uGlow, uTrim, 0.28) * grid * floorFade * 0.22;
            }

            float spread = 1.25 - y * 0.72;
            float b1 = exp(-pow((x + 0.26 * spread) / (0.07 + (1.0 - y) * 0.09), 2.0)) * smoothstep(0.08, 0.95, y);
            float b2 = exp(-pow((x - 0.26 * spread) / (0.07 + (1.0 - y) * 0.09), 2.0)) * smoothstep(0.08, 0.95, y);
            col += uGlow * (b1 + b2) * 0.10;

            float vig = smoothstep(1.18, 0.24, length(vUv - 0.5));
            col *= (0.78 + 0.22 * vig);
            gl_FragColor = vec4(col, 1.0);
        }
    `;

    function parseDomScaleX(el) {
        if (!el) return null;
        const raw = el.style && el.style.transform ? el.style.transform : '';
        if (raw) {
            const m = raw.match(/scaleX\(([^)]+)\)/i);
            if (m) {
                const v = parseFloat(m[1]);
                if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
            }
        }
        try {
            const tr = getComputedStyle(el).transform;
            if (tr && tr !== 'none') {
                const m = tr.match(/matrix\(([^,]+),/);
                if (m) {
                    const v = parseFloat(m[1]);
                    if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
                }
            }
        } catch (_) {}
        return null;
    }

    class Olympia3DEngine {
        constructor(canvas, options = {}) {
            this.canvas = canvas;
            this.mode = options.mode === 'overlay' || options.transparent ? 'overlay' : 'display';
            this.transparent = this.mode === 'overlay';
            this.themeName = 'sapphire3d';
            this.quality = 'ultra';
            this.currentRound = 'setup';
            this.pulseState = 'none';
            this.enterStartMs = performance.now();
            this._animUntil = this.enterStartMs + 950;
            this._timerRunning = false;
            this._timerTotal = 0;
            this._timerRemainAtSync = 0;
            this._timerSyncAt = performance.now();
            this._lastDomFill = -1;
            this._lastContentKey = '';
            this._lastKey = '';
            this._propsRound = null;
            this._progress = 0;
            this.rafId = null;
            this.startTime = performance.now();
            this.gl = null;
            this.threeScene = null;
            this.hud = null;
            this.ctx2d = null;
            this.fallbackCanvas = null;
            this.contextLost = false;

            this._bindContextEvents();
            this._initRenderer();
            this.setTheme(this.themeName);
            this.renderNow();
        }

        _bindContextEvents() {
            if (!this.canvas || this._eventsBound) return;
            this._eventsBound = true;
            this._onContextLost = (e) => {
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                this.contextLost = true;
                this.stop();
                if (this.threeScene && typeof this.threeScene.dispose === 'function') {
                    try { this.threeScene.dispose(); } catch (_) {}
                }
                this.gl = null;
                this.threeScene = null;
                this.hud = null;
                this._applyHudDom();
                this._ensure2DFallbackCanvas();
                this.renderNow();
            };
            this._onContextRestored = () => {
                this.contextLost = false;
                this._initGL();
                if (this.gl && this.fallbackCanvas && this.fallbackCanvas !== this.canvas) {
                    this.fallbackCanvas.style.display = 'none';
                }
                this.renderNow(true);
            };
            this.canvas.addEventListener('webglcontextlost', this._onContextLost);
            this.canvas.addEventListener('webglcontextrestored', this._onContextRestored);
        }

        _initRenderer() {
            if (!this.canvas) return;
            if (this.quality !== 'lite') this._initGL();
            if (!this.gl) this._ensure2DFallbackCanvas();
        }

        _ensure2DFallbackCanvas() {
            if (!this.canvas) return null;
            if (!this.gl && !this.fallbackCanvas) {
                try {
                    const c2d = this.canvas.getContext('2d', { alpha: this.transparent });
                    if (c2d) {
                        this.ctx2d = c2d;
                        this.fallbackCanvas = this.canvas;
                        return this.fallbackCanvas;
                    }
                } catch (_) {}
            }
            if (!this.fallbackCanvas || this.fallbackCanvas === this.canvas) {
                let sibling = document.getElementById('olympia3dCanvas2d');
                if (!sibling && this.canvas.parentElement) {
                    sibling = document.createElement('canvas');
                    sibling.id = 'olympia3dCanvas2d';
                    sibling.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;';
                    this.canvas.parentElement.insertBefore(sibling, this.canvas.nextSibling);
                }
                this.fallbackCanvas = sibling || this.canvas;
                try {
                    this.ctx2d = this.fallbackCanvas.getContext('2d', { alpha: this.transparent });
                } catch (_) {
                    this.ctx2d = null;
                }
            }
            if (this.fallbackCanvas && this.fallbackCanvas !== this.canvas) {
                this.fallbackCanvas.style.display = 'block';
            }
            return this.fallbackCanvas;
        }

        _initGL() {
            if (!this.canvas) return;
            if (typeof global.THREE !== 'undefined' && typeof global.Olympia3DScene === 'function') {
                const sc = new global.Olympia3DScene(this.canvas, { mode: this.mode });
                if (sc && sc.available && sc.gl) {
                    sc._onBackdropReady = () => this.renderNow(true);
                    this.threeScene = sc;
                    this.gl = sc.gl;
                    this.hud = sc;
                    this._lastKey = '';
                    this._applyHudDom();
                    return;
                }
            }
            let gl = null;
            try {
                gl = this.canvas.getContext('webgl', {
                    alpha: this.transparent,
                    antialias: true,
                    premultipliedAlpha: true,
                    preserveDrawingBuffer: true,
                    powerPreference: 'high-performance'
                });
            } catch (_) {
                gl = null;
            }
            if (!gl) {
                this.gl = null;
                this.hud = null;
                this._applyHudDom();
                return;
            }
            this.gl = gl;

            const compile = (type, src) => {
                const s = gl.createShader(type);
                gl.shaderSource(s, src);
                gl.compileShader(s);
                return s;
            };
            const bgProg = gl.createProgram();
            gl.attachShader(bgProg, compile(gl.VERTEX_SHADER, BG_VS));
            gl.attachShader(bgProg, compile(gl.FRAGMENT_SHADER, BG_FS));
            gl.linkProgram(bgProg);
            this.bgProg = bgProg;
            this.bgLoc = {
                aPos: gl.getAttribLocation(bgProg, 'aPos'),
                uBgTop: gl.getUniformLocation(bgProg, 'uBgTop'),
                uBgBottom: gl.getUniformLocation(bgProg, 'uBgBottom'),
                uGlow: gl.getUniformLocation(bgProg, 'uGlow'),
                uTrim: gl.getUniformLocation(bgProg, 'uTrim')
            };
            const quadBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
            this.quadBuf = quadBuf;

            this.hud = (typeof global.Olympia3DHud === 'function') ? new global.Olympia3DHud(gl, { mode: this.mode }) : null;
            this._lastKey = '';
            this._applyHudDom();
        }

        _hudActive() {
            return !!(this.hud && this.hud.available && this.gl && !this.contextLost && this.quality !== 'lite');
        }

        _applyHudDom() {
            if (typeof document === 'undefined') return;
            const on = this._hudActive();
            if (this.hud && this.hud.enableDomReplacement) this.hud.enableDomReplacement(on);
            else document.documentElement.classList.toggle('o3d-hud-on', false);
            if (!on) document.documentElement.classList.remove('o3d-hud-on');
        }

        setTheme(themeName) {
            const nextTheme = THEMES[themeName] ? themeName : 'sapphire3d';
            this.themeName = nextTheme;
            if (typeof document !== 'undefined') {
                document.documentElement.setAttribute('data-theme', nextTheme);
                if (document.body) {
                    document.body.classList.remove('theme-sapphire3d', 'theme-crimson3d');
                    document.body.classList.add(`theme-${nextTheme}`);
                }
            }
            this.renderNow(true);
        }

        setConfig(themeName, quality) {
            const nextTheme = THEMES[themeName] ? themeName : 'sapphire3d';
            const nextQuality = ['ultra', 'balanced', 'lite'].includes(quality) ? quality : 'ultra';
            this.quality = nextQuality;
            if (typeof document !== 'undefined') {
                document.documentElement.setAttribute('data-quality', nextQuality);
            }
            this.setTheme(nextTheme);

            if (nextQuality === 'lite') {
                this._ensure2DFallbackCanvas();
                if (this.canvas && this.fallbackCanvas && this.fallbackCanvas !== this.canvas) {
                    this.canvas.style.display = 'none';
                    this.fallbackCanvas.style.display = 'block';
                }
            } else {
                if (this.canvas) this.canvas.style.display = 'block';
                if (!this.gl && !this.contextLost) this._initGL();
                if (this.gl && this.fallbackCanvas && this.fallbackCanvas !== this.canvas) {
                    this.fallbackCanvas.style.display = 'none';
                } else if (!this.gl) {
                    this._ensure2DFallbackCanvas();
                }
            }
            this._applyHudDom();
            this._lastKey = '';
            if (this.transparent && this.quality === 'lite') {
                this.stop();
                this.renderNow(true);
            } else {
                this.start();
                this.renderNow(true);
            }
        }

        getStats() {
            const usingWebGL = !!(this.gl && !this.contextLost && this.quality !== 'lite');
            return {
                renderer: usingWebGL ? 'webgl' : 'canvas2d',
                theme: this.themeName,
                mode: this.mode,
                contextLost: !!this.contextLost,
                hud: this._hudActive(),
                hudItems: this.hud ? (this.hud.items || []).length : 0
            };
        }

        triggerEntrance() {
            this._vdPkgOutroAt = 0;
            this.enterStartMs = performance.now();
            this._animUntil = this.enterStartMs + 1850;
            if (this.threeScene && this.threeScene.bump) this.threeScene.bump();
            if (this.hud && this.hud.bump) this.hud.bump();
            this.start();
        }

        triggerVdPkgOutro(durationMs = 650) {
            this._vdPkgOutroAt = performance.now();
            this._vdPkgOutroDur = Math.max(250, Number(durationMs) || 650);
            this._animUntil = Math.max(this._animUntil || 0, this._vdPkgOutroAt + this._vdPkgOutroDur + 120);
            this.start();
        }

        triggerEntranceOnce(memKey) {
            if (!this._playedEntrances) this._playedEntrances = new Set();
            if (memKey && this._playedEntrances.has(memKey)) {
                const isAlreadyAnimatingThis = (this._activeEntranceMemKey === memKey) && ((performance.now() - (this.enterStartMs || 0)) < 1700);
                if (!isAlreadyAnimatingThis) this.skipEntranceSettled();
                return false;
            }
            if (memKey) {
                this._playedEntrances.add(memKey);
                this._activeEntranceMemKey = memKey;
            }
            this.triggerEntrance();
            return true;
        }

        clearEntranceMemory(prefix) {
            if (!this._playedEntrances) return;
            if (!prefix) {
                this._playedEntrances.clear();
                this._activeEntranceMemKey = null;
                return;
            }
            for (const k of Array.from(this._playedEntrances)) {
                if (String(k).startsWith(prefix)) this._playedEntrances.delete(k);
            }
            if (this._activeEntranceMemKey && String(this._activeEntranceMemKey).startsWith(prefix)) {
                this._activeEntranceMemKey = null;
            }
        }

        skipEntranceSettled() {
            this._vdPkgOutroAt = 0;
            const settledAt = performance.now() - 2500;
            this.enterStartMs = settledAt;
            if (this.threeScene) {
                this.threeScene.tokenAt = settledAt;
                this.threeScene._lastLayoutSig = '';
            }
            if (this.hud) this.hud.tokenAt = settledAt;
            this._animUntil = Math.max(this._animUntil || 0, performance.now() + 120);
            this.start();
        }

        triggerLocalPulse() {
            this.localPulseMs = performance.now();
            this._animUntil = Math.max(this._animUntil || 0, this.localPulseMs + 420);
            if (this.hud && this.hud.bumpLocal) this.hud.bumpLocal();
            this.start();
        }

        _extractActiveTimer(state, roundKey) {
            const season = Number(state.settings?.season || 26);
            if (roundKey === 'khoidong') {
                return (season <= 22 && !state.khoiDong?.perQuestionMode && state.khoiDong?.globalTimer) ? state.khoiDong.globalTimer : state.khoiDong?.timer;
            }
            if (roundKey === 'vcnv') {
                return state.vcnv?.timer;
            }
            if (roundKey === 'tangtoc') {
                return state.tangToc?.timer;
            }
            if (roundKey === 'vedich') {
                const vd = state.veDich;
                if (vd?.practiceTimerActive && vd?.practiceTimer && vd.practiceTimer.total > 0) {
                    return vd.practiceTimer;
                }
                const freezeStealBar = !!state.settings?.vdStealFreezeTimerBar;
                if (vd?.phase === 'stealing' && !freezeStealBar && (vd?.stealState?.timer || vd?.stealTimer)) {
                    return vd.stealState?.timer || vd.stealTimer;
                }
                return vd?.thinkTimer;
            }
            if (roundKey === 'cauphu') {
                return state.cauHoiPhu?.timer;
            }
            return null;
        }

        _readLiveDomTimerProgress() {
            if (typeof document === 'undefined') return null;
            const byRound = {
                khoidong: this.transparent ? ['ovGlobalTimerFill', 'ovKdTimerFill'] : ['lsTimerFill'],
                cauphu: this.transparent ? ['ovKdTimerFill'] : ['lsTimerFill'],
                vcnv: this.transparent ? ['ovVcnvTimerFill'] : ['lgTimerFill'],
                tangtoc: ['lmTimerFill'],
                vedich: this.transparent ? ['ovVdThinkFill'] : ['lfThinkFill']
            };
            const ids = byRound[this.currentRound] || [];
            for (const id of ids) {
                const el = document.getElementById(id);
                if (!el) continue;
                const parent = el.parentElement;
                if (parent && getComputedStyle(parent).display === 'none') continue;
                const sx = parseDomScaleX(el);
                if (sx !== null) return sx;
            }
            const generic = document.querySelectorAll('.timer-fill');
            for (const el of generic) {
                if (el.offsetWidth > 0 && el.offsetHeight > 0) {
                    const sx = parseDomScaleX(el);
                    if (sx !== null) return sx;
                }
            }
            return null;
        }

        updateFromState(state) {
            if (!state) return;
            const vt = state.settings?.visualTheme || 'sapphire3d';
            const gq = state.settings?.graphicsQuality || 'ultra';
            let stageChanged = false;
            let themeChanged = false;
            if (vt !== this.themeName || gq !== this.quality) {
                themeChanged = vt !== this.themeName;
                this.setConfig(vt, gq);
                if (themeChanged) stageChanged = true;
            }

            const summaryGraphicOn = !!(state.globalScoreboardVisible || (state.summaryState?.active && (!state.summaryState?.isPostMatch || state.summaryState?.showGraphic)));
            const roundKey = summaryGraphicOn ? 'summary' : (state.currentRound || 'setup');
            if (roundKey !== this.currentRound) {
                this.currentRound = roundKey;
                stageChanged = true;
            }

            if (!this._playedEntrances) this._playedEntrances = new Set();
            if (!this._playedVcnvQ) this._playedVcnvQ = new Set();
            if (roundKey === 'setup' || roundKey === 'idle') {
                this._playedEntrances.clear();
                this._playedVcnvQ.clear();
            }

            const banner = !!(state.sectionTitleScreen || state.sectionBanner?.active);
            const waiting = !!state.globalWaitingScreen;
            const summaryOn = summaryGraphicOn;

            // Stage-Level Key: ONLY structural layout/round/visibility transitions trigger full 3D chassis entrance!
            let roundStage = '';
            if (roundKey === 'khoidong') {
                roundStage = state.khoiDong?.questionVisible ? 'play' : 'standby';
            } else if (roundKey === 'vcnv') {
                const vcnv = state.vcnv || {};
                const vp = String(vcnv.uiPhase || '');
                if (vcnv.gridOpened === false || vp === 'setup' || vp === 'intro' || !vp) {
                    roundStage = 'wait';
                    this._vcnvQVisible = false;
                    this._vcnvQEnterAt = 0;
                    // Khi đóng/reset lưới VCNV, cho phép mở lại animation cho ván mới
                    for (const k of Array.from(this._playedEntrances)) {
                        if (k.startsWith('vcnv|')) this._playedEntrances.delete(k);
                    }
                    this._playedVcnvQ.clear();
                } else if (vp === 'waitAnswer' || vp === 'revealing') {
                    roundStage = vp;
                    this._vcnvQVisible = false;
                    this._vcnvQEnterAt = 0;
                } else {
                    // Gộp toàn bộ trạng thái đang hiện lưới + câu hỏi hàng ngang vào 'grid' để KHÔNG restart khung ảnh CNV khi mở câu hỏi!
                    roundStage = 'grid';
                    const qNowVisible = !!(vcnv.currentQuestionText && ['rowQuestion', 'centerQuestion', 'answering', 'rowAnswer'].includes(vp));
                    if (qNowVisible && !this._vcnvQVisible) {
                        const qMemKey = `${vcnv.currentTurn}|${vcnv.currentQuestionText}`;
                        if (this._playedVcnvQ.has(qMemKey)) {
                            // Đã chạy animation câu hỏi này rồi (ví dụ bấm nhầm Bảng điểm rồi tắt) -> hiện thẳng settled!
                            this._vcnvQEnterAt = 0;
                        } else {
                            this._playedVcnvQ.add(qMemKey);
                            this._vcnvQEnterAt = performance.now();
                            this._animUntil = Math.max(this._animUntil || 0, this._vcnvQEnterAt + 1150);
                        }
                    } else if (!qNowVisible) {
                        this._vcnvQEnterAt = 0;
                    }
                    this._vcnvQVisible = qNowVisible;
                }
            } else if (roundKey === 'tangtoc') {
                const ttP = state.tangToc?.uiPhase || 'wait';
                roundStage = (ttP === 'question' || ttP === 'media') ? 'play' : ttP;
            } else if (roundKey === 'vedich') {
                const vd = state.veDich || {};
                const vdRevealedLocally = (typeof window !== 'undefined' && (window.vdLayoutRevealed === true || window._ovVdLayoutRevealed === true));
                const _pkgEl = (typeof document !== 'undefined')
                    ? (this.transparent
                        ? (document.getElementById('ovVdPackage') || document.getElementById('vdPackageOverlay'))
                        : (document.getElementById('vdPackageOverlay') || document.getElementById('ovVdPackage')))
                    : null;
                const _pkgDomOpen = !!(_pkgEl && _pkgEl.style.display && _pkgEl.style.display !== 'none');
                // Giữ nguyên stage 'pkg' suốt khi bảng chọn gói còn đang mở (kể cả 2s chờ outro sau khi Xác nhận gói!)
                // để KHÔNG restart animation bảng chọn gói và KHÔNG đốt sớm memKey 'play' của khung câu hỏi!
                const isPkg = _pkgDomOpen || vd.phase === 'idle' || (vd.phase === 'choosing' && vd.currentQIndex === -1 && !vdRevealedLocally);
                roundStage = isPkg ? 'pkg' : 'play';
            } else if (roundKey === 'cauphu') {
                const cp = state.cauHoiPhu || {};
                roundStage = cp.drawLots?.active ? 'draw' : (cp.questionVisible ? 'play' : 'wait');
            }

            // Phạm vi ghi nhớ animation theo từng lượt thi (KĐ/VĐ) hoặc từng câu hỏi (VCNV/TT/CHP):
            // Mọi hành động phụ (chọn câu, đếm giờ, đúng/sai, ngôi sao, cướp, ảnh đáp án, quay lại câu hỏi, bấm nhầm bảng điểm...) TUYỆT ĐỐI KHÔNG chạy lại animation!
            let entranceMemKey = null;
            if (!banner && !waiting && !summaryOn) {
                if (roundKey === 'khoidong' && roundStage === 'play') {
                    const kd = state.khoiDong || {};
                    entranceMemKey = `kd|${vt}|${kd.phase || 'solo'}|${kd.currentPlayer || 1}|${kd.turn || 1}`;
                } else if (roundKey === 'vedich') {
                    const vd = state.veDich || {};
                    if (vd.phase !== 'idle') {
                        entranceMemKey = `vd|${vt}|${vd.currentPlayer || 0}|${vd.currentPlayerIndex || 0}|${roundStage}`;
                    }
                } else if (roundKey === 'vcnv' && (roundStage === 'grid' || roundStage === 'revealing')) {
                    const vcnv = state.vcnv || {};
                    entranceMemKey = roundStage === 'grid'
                        ? `vcnv|${vt}|grid`
                        : `vcnv|${vt}|revealing|${vcnv.currentTurn ?? 0}`;
                } else if (roundKey === 'tangtoc' && (roundStage === 'play' || roundStage === 'ranking')) {
                    const tt = state.tangToc || {};
                    entranceMemKey = `tt|${vt}|${tt.currentQ}|${roundStage}`;
                } else if (roundKey === 'cauphu' && (roundStage === 'play' || roundStage === 'draw')) {
                    const cp = state.cauHoiPhu || {};
                    entranceMemKey = `cp|${vt}|${cp.currentQ || 0}|${roundStage}`;
                }
            }

            const stageKey = [vt, roundKey, banner ? 1 : 0, waiting ? 1 : 0, summaryOn ? 1 : 0, roundStage].join('|');

            // Local-Level Key: question changes, score updates, buzzer, hopeStar, VCNV opens -> NEVER restart chassis entrance!
            const vcnvOpened = (state.vcnv?.pieces || []).filter(Boolean).length
                + (state.vcnv?.rows || []).filter(r => r && r.opened).length;
            const teamScoreSig = (state.matchConfig?.teams || []).map(t => `${t.id}:${t.score}`).join(',');
            const localKey = [
                state.khoiDong?.currentQ,
                state.khoiDong?.phase,
                state.khoiDong?.currentPlayer,
                state.vcnv?.currentTurn,
                vcnvOpened,
                state.tangToc?.currentQ,
                state.veDich?.phase,
                state.veDich?.currentPlayer,
                state.veDich?.currentQIndex,
                state.veDich?.hopeStar?.active ? 1 : 0,
                state.cauHoiPhu?.currentQ,
                state.cauHoiPhu?.phase,
                state.buzzer?.buzzedTeam || '',
                (state.vcnv?.buzzedList || []).length,
                state.summaryState?.currentRankIndex,
                teamScoreSig
            ].join(':');

            if (stageChanged || stageKey !== this._lastStageKey) {
                this._lastStageKey = stageKey;
                this._lastLocalKey = localKey;
                const isCurrentlyAnimatingSame = !!(entranceMemKey && this._activeEntranceMemKey === entranceMemKey && (performance.now() - (this.enterStartMs || 0)) < 1700);
                if (isCurrentlyAnimatingSame) {
                    // Không cắt ngang animation mở đầu vừa được triggerEntranceOnce() kích hoạt (ví dụ sau outro bảng chọn gói Về Đích!)
                } else if (entranceMemKey && this._playedEntrances.has(entranceMemKey)) {
                    this.skipEntranceSettled();
                } else {
                    if (entranceMemKey) {
                        this._playedEntrances.add(entranceMemKey);
                        this._activeEntranceMemKey = entranceMemKey;
                    }
                    this.triggerEntrance();
                }
            } else if (localKey !== this._lastLocalKey) {
                this._lastLocalKey = localKey;
                this.triggerLocalPulse();
            }

            if (state.veDich?.hopeStar?.active) this.pulseState = 'hopeStar';
            else if (state.buzzer?.buzzedTeam) this.pulseState = 'buzz';
            else this.pulseState = 'none';

            const introVideoActive = !!(state.videoPlayback && state.videoPlayback.active);
            if (banner || introVideoActive) {
                if (this.threeScene && this.threeScene._clearGroup) {
                    this.threeScene._clearGroup();
                    this.threeScene._lastLayoutSig = '';
                }
            }
            this._propsRound = (!banner && !introVideoActive && !waiting && PROP_ROUNDS[roundKey]) ? roundKey : null;

            const seasonNum = Number(state.settings?.season || 26);
            // If externally driven by Econova bridge (running OR held/frozen at progress > 0), never overwrite timer state!
            if (!this._externalTimer) {
            if (roundKey === 'tangtoc') {
                this._timerSegments = 10;
            } else if (roundKey === 'vcnv' || roundKey === 'vedich' || roundKey === 'cauphu') {
                this._timerSegments = 5;
            } else if (roundKey === 'khoidong') {
                if (seasonNum >= 23) {
                    const kd = state.khoiDong || {};
                    this._timerSegments = Math.max(1, Math.min(36, Number(kd.totalQ || (kd.phase === 'shared' ? 12 : 6))));
                } else {
                    const useGlobalMs = !state.khoiDong?.perQuestionMode && state.khoiDong?.globalTimer?.total;
                    const totMs = Number(useGlobalMs || state.khoiDong?.timer?.total || 60000);
                    const totSec = Math.max(5, Math.round(totMs / 1000));
                    this._timerSegments = totSec <= 5 ? 5 : (totSec <= 30 ? 6 : (totSec <= 60 ? 12 : Math.min(18, Math.max(12, Math.round(totSec / 10)))));
                }
            } else {
                this._timerSegments = 10;
            }

            if (roundKey === 'khoidong' && seasonNum >= 23) {
                const kd = state.khoiDong || {};
                const qNum = Number(kd.currentQ || 0);
                const totalQ = Math.max(1, Number(kd.totalQ || (kd.phase === 'shared' ? 12 : 6)));
                this._timerTotal = 0;
                this._timerRemainAtSync = 0;
                this._timerRunning = false;
                const targetP = (kd.questionVisible && qNum > 0) ? Math.max(0, Math.min(1, qNum / totalQ)) : 0;
                const prevTarget = (typeof this._progressTarget === 'number') ? this._progressTarget : this._progress;
                if (Math.abs(targetP - prevTarget) > 0.001) {
                    this._progressTarget = targetP;
                    if (targetP <= 0.001) {
                        this._progressTween = null;
                        this._progress = 0;
                    } else {
                        const nowMs = performance.now();
                        this._progressTween = {
                            from: Math.max(0, Math.min(1, this._progress || 0)),
                            to: targetP,
                            startAt: nowMs,
                            duration: 320
                        };
                        this._animUntil = Math.max(this._animUntil || 0, nowMs + 720);
                    }
                } else if (!this._progressTween) {
                    this._progress = targetP;
                    this._progressTarget = targetP;
                }
                this._lastDomFill = -1;
            } else {
                this._progressTween = null;
                this._progressTarget = null;
                const tm = this._extractActiveTimer(state, roundKey);
                if (tm && tm.total > 0) {
                    const total = Number(tm.total) || 1;
                    const rem = Math.max(0, Number(tm.remaining || 0));
                    this._timerTotal = total;
                    this._timerRemainAtSync = rem;
                    this._timerSyncAt = performance.now();
                    this._timerRunning = !!tm.running && rem > 0;
                    this._progress = Math.max(0, Math.min(1, (total - rem) / total));
                    this._lastDomFill = -1;
                } else {
                    this._timerTotal = 0;
                    this._timerRemainAtSync = 0;
                    this._timerRunning = false;
                    this._progress = 0;
                    this._lastDomFill = -1;
                }
            }
            }

            this._animUntil = Math.max(this._animUntil || 0, performance.now() + 360);
            const forceResetRender = (typeof document !== 'undefined' && document.hidden) || (!this._timerRunning && this._progress <= 0.002);
            this.renderNow(forceResetRender);
            this.start();
            clearTimeout(this._postTimer1); clearTimeout(this._postTimer2);
            this._postTimer1 = setTimeout(() => this.renderNow(themeChanged), 50);
            this._postTimer2 = setTimeout(() => this.renderNow(themeChanged), 260);
        }

        _syncCanvasSize(targetCanvas, maxDpr) {
            if (!targetCanvas) return { w: 1920, h: 1080 };
            const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
            const cw = targetCanvas.clientWidth || window.innerWidth || 1920;
            const ch = targetCanvas.clientHeight || window.innerHeight || 1080;
            const targetW = Math.max(1, Math.floor(cw * dpr));
            const targetH = Math.max(1, Math.floor(ch * dpr));
            if (Math.abs(targetCanvas.width - targetW) >= 4 || Math.abs(targetCanvas.height - targetH) >= 4) {
                targetCanvas.width = targetW;
                targetCanvas.height = targetH;
            }
            return { w: targetCanvas.width || 1, h: targetCanvas.height || 1 };
        }

        _getFallbackBgImage(themeName) {
            if (!this._fallbackBgImages) this._fallbackBgImages = {};
            const key = themeName === 'crimson3d' ? 'crimson3d' : 'sapphire3d';
            if (!this._fallbackBgImages[key]) {
                const img = new Image();
                img.onload = () => { if (!this.gl || this.contextLost || this.quality === 'lite') this.renderNow(true); };
                img.src = key === 'crimson3d' ? '/o27/media/bg_crimson3d.webp?v=5' : '/o27/media/bg_sapphire3d.webp?v=5';
                this._fallbackBgImages[key] = img;
            }
            return this._fallbackBgImages[key];
        }

        _render2DFallback() {
            const c = this._ensure2DFallbackCanvas();
            if (!c || !this.ctx2d) return;
            const ctx = this.ctx2d;
            const { w, h } = this._syncCanvasSize(c, 1.0);
            const th = THEMES[this.themeName] || THEMES.sapphire3d;
            ctx.clearRect(0, 0, w, h);
            if (this.transparent) return;

            const bgImg = this._getFallbackBgImage(this.themeName);
            if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
                ctx.drawImage(bgImg, 0, 0, w, h);
                return;
            }

            const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
            bgGrad.addColorStop(0, th.bgCssTop);
            bgGrad.addColorStop(0.55, th.bgCssMid);
            bgGrad.addColorStop(1, th.bgCssBottom);
            ctx.fillStyle = bgGrad;
            ctx.fillRect(0, 0, w, h);

            const halo = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.04, w * 0.5, h * 0.5, w * 0.55);
            halo.addColorStop(0, this.themeName === 'crimson3d' ? 'rgba(244, 63, 94, 0.20)' : 'rgba(0, 212, 255, 0.20)');
            halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, w, h);
        }

        _renderFrame(now, force) {
            if (!this.gl || this.contextLost || this.quality === 'lite') {
                this._render2DFallback();
                return;
            }
            const vw = this.canvas.clientWidth || window.innerWidth || 1920;
            const vh = this.canvas.clientHeight || window.innerHeight || 1080;

            if (this._progressTween) {
                const tw = this._progressTween;
                const t = Math.max(0, Math.min(1, (now - tw.startAt) / tw.duration));
                const eased = 1 - Math.pow(1 - t, 3);
                this._progress = tw.from + (tw.to - tw.from) * eased;
                if (t >= 1) {
                    this._progress = tw.to;
                    this._progressTween = null;
                    this._animUntil = Math.max(this._animUntil || 0, now + 360);
                }
            } else if (!this._externalTimer && this._timerRunning && this._timerTotal > 0) {
                const domFill = this._readLiveDomTimerProgress();
                const elapsedMs = Math.max(0, now - this._timerSyncAt);
                const remMs = Math.max(0, this._timerRemainAtSync - elapsedMs);
                const interp = Math.max(0, Math.min(1, (this._timerTotal - remMs) / this._timerTotal));
                if (domFill !== null && Math.abs(domFill - this._lastDomFill) > 0.0005 && domFill > 0) {
                    this._progress = domFill;
                    this._lastDomFill = domFill;
                } else {
                    this._progress = interp;
                }
                if (remMs <= 0 && this._progress >= 0.999) {
                    this._progress = 1;
                    this._timerRunning = false;
                }
            }

            if (this.threeScene && this.threeScene.available) {
                this.threeScene.render({
                    theme: this.themeName,
                    vw, vh, now, force: !!force,
                    propsRound: this._propsRound,
                    progress: this._progress,
                    timerActive: this._timerRunning || !!this._progressTween,
                    timerSegments: this._timerSegments || 10,
                    timerIsBuzzer: !!this._timerIsBuzzer,
                    vcnvQEnterAt: this._vcnvQEnterAt || 0,
                    vdPkgOutroAt: this._vdPkgOutroAt || 0,
                    vdPkgOutroDur: this._vdPkgOutroDur || 650,
                    pulse: this.pulseState
                });
                return;
            }

            const gl = this.gl;
            const { w, h } = this._syncCanvasSize(this.canvas, this.quality === 'ultra' ? 1.5 : 1.0);
            const th = THEMES[this.themeName] || THEMES.sapphire3d;

            let sig = '';
            const hudOn = this._hudActive();
            if (hudOn) {
                sig = this.hud.collect({
                    theme: this.themeName,
                    vw, vh, now,
                    propsRound: this._propsRound,
                    progress: this._progress,
                    timerActive: this._timerRunning || !!this._progressTween,
                    pulse: this.pulseState
                });
            }
            const key = `${sig}|${this.themeName}|${this.pulseState}|${w}x${h}`;
            if (!force && key === this._lastKey) return;
            this._lastKey = key;

            gl.viewport(0, 0, w, h);
            if (this.transparent) {
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            } else {
                gl.clearColor(th.bgTop[0], th.bgTop[1], th.bgTop[2], 1.0);
                gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
                gl.disable(gl.DEPTH_TEST);
                gl.disable(gl.BLEND);
                gl.useProgram(this.bgProg);
                gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
                gl.enableVertexAttribArray(this.bgLoc.aPos);
                gl.vertexAttribPointer(this.bgLoc.aPos, 2, gl.FLOAT, false, 0, 0);
                gl.uniform3fv(this.bgLoc.uBgTop, th.bgTop);
                gl.uniform3fv(this.bgLoc.uBgBottom, th.bgBottom);
                gl.uniform3fv(this.bgLoc.uGlow, this.pulseState === 'hopeStar' ? [0.98, 0.75, 0.14] : th.glow);
                gl.uniform3fv(this.bgLoc.uTrim, th.trim);
                gl.drawArrays(gl.TRIANGLES, 0, 6);
            }
            if (hudOn) this.hud.draw({ vw, vh });
        }

        setExternalTimer({ running = false, progress = 0, segments = 10, isBuzzer = false, active } = {}) {
            const p = Math.max(0, Math.min(1, Number(progress) || 0));
            this._externalTimer = (active !== undefined) ? !!active : (!!running || p > 0.001);
            this._timerRunning = !!running;
            this._progress = p;
            this._timerSegments = Math.max(1, Math.min(36, Math.round(segments || 10)));
            this._timerIsBuzzer = !!isBuzzer;
            if (running) {
                this._animUntil = Math.max(this._animUntil || 0, performance.now() + 250);
                this.start();
            }
            this.renderNow(!running);
        }

        renderNow(force) {
            this._renderFrame(performance.now(), force !== false);
            if (this.threeScene && this.threeScene.hasActiveStackAnim && this.threeScene.hasActiveStackAnim(performance.now())) {
                this.start();
            }
        }

        start() {
            if (this.rafId) return;
            const loop = (now) => {
                this._renderFrame(now, false);
                const flashActive = !!(this.threeScene && this.threeScene.hasActiveTickFlash && this.threeScene.hasActiveTickFlash(now));
                const vcnvFlipActive = !!(this.threeScene && this.threeScene.hasActiveVcnvFlip && this.threeScene.hasActiveVcnvFlip(now));
                const stackAnimActive = !!(this.threeScene && this.threeScene.hasActiveStackAnim && this.threeScene.hasActiveStackAnim(now));
                if (now < (this._animUntil || 0) || this._timerRunning || !!this._progressTween || flashActive || vcnvFlipActive || stackAnimActive) {
                    this.rafId = requestAnimationFrame(loop);
                } else {
                    this.rafId = null;
                }
            };
            this.rafId = requestAnimationFrame(loop);
        }

        stop() {
            if (this.rafId) {
                cancelAnimationFrame(this.rafId);
                this.rafId = null;
            }
        }

        dispose() {
            this.stop();
            clearTimeout(this._postTimer1);
            clearTimeout(this._postTimer2);
            if (this.canvas && this._eventsBound) {
                try {
                    this.canvas.removeEventListener('webglcontextlost', this._onContextLost);
                    this.canvas.removeEventListener('webglcontextrestored', this._onContextRestored);
                } catch (_) {}
                this._eventsBound = false;
            }
            if (this.threeScene && typeof this.threeScene.dispose === 'function') {
                try { this.threeScene.dispose(); } catch (_) {}
                this.threeScene = null;
            }
            this.hud = null;
            this.gl = null;
        }
    }

    global.Olympia3DEngine = Olympia3DEngine;
})(window);
