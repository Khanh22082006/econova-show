import { EconovaV4Realtime3D } from './v4_realtime_3d.js';
import { EconovaV4WebMPlayout } from './v4_webm_playout.js';

/**
 * ECONOVA THEME V4 — Unified Dual-Engine Broadcast Orchestrator
 * - Desktop Electron App (`auto`) -> Real-time 3D PBR Engine (Three.js)
 * - Web (`auto`)                  -> WebM VP9 Alpha Broadcast Playout Engine
 * - Supports explicit Admin override: 'auto' | 'realtime3d' | 'webm_alpha'
 * - Strictly enforces AGENTS.md lifecycle rules:
 *     1) Grid shown ONLY between "Mở gói điểm" and 1s after "Chốt gói điểm"
 *     2) 1s after locking: 3D Crystal Wings close grid -> flash -> open 3D Question Monolith
 *     3) Point chips NEVER highlighted while question isHidden === true
 *     4) 100% isolated from Classic, Ascend, and V3 themes
 */

class EconovaV4Controller {
    constructor() {
        this.initialized = false;
        this.active = false;
        this.isOverlay = document.body.classList.contains('overlay-mode') || window.location.pathname.includes('overlay');
        this.isDesktopApp = /Electron/i.test(navigator.userAgent || '');
        this.activeEngineType = null; // 'realtime3d' | 'webm_alpha'
        this.realtime3D = null;
        this.webmPlayout = null;

        this.currentState = null;
        this.displayedScores = {};
        this.scoreRafId = null;

        // Lifecycle tracking
        this.lastLockedAt = null;
        this.transitionDelayTimer = null;
        this.transitionFinishTimer = null;
        this.inLockDelay = false;     // 1-second hold after lockPackage
        this.inTransition = false;    // 1.45s wing stinger
        this.questionMonolithReady = false;

        // Countdown tracking
        this.timerRaf = null;
        this.timerStartMs = 0;
        this.timerDurationMs = 0;

        this._detectCapabilities();
    }

    async _detectCapabilities() {
        try {
            const res = await fetch('/api/capabilities');
            if (res.ok) {
                const cap = await res.json();
                if (typeof cap.isDesktopApp === 'boolean') {
                    this.isDesktopApp = cap.isDesktopApp;
                }
            }
        } catch (e) {}
    }

    _resolveEngineType(state) {
        const setting = (state && state.settings && state.settings.v4EngineMode) || 'auto';
        if (setting === 'realtime3d') return 'realtime3d';
        if (setting === 'webm_alpha') return 'webm_alpha';
        return this.isDesktopApp ? 'realtime3d' : 'webm_alpha';
    }

    _ensureDOM() {
        if (this.initialized) return;
        this.initialized = true;

        if (this.isOverlay) {
            document.body.classList.add('overlay-mode');
        }

        let master = document.getElementById('v4MasterContainer');
        if (!master) {
            master = document.createElement('div');
            master.id = 'v4MasterContainer';
            document.body.appendChild(master);
        }

        master.innerHTML = `
            <div id="v4StageViewport">
                <canvas id="v4WebGLCanvas" width="1920" height="1080"></canvas>
                <div id="v4WebMRoot"></div>
                <div id="v4HudLayer">
                    <div id="v4GridHud">
                        <div class="v4-grid-header">
                            <div class="v4-grid-title">CHỌN GÓI CÂU HỎI</div>
                            <div class="v4-grid-team-badge" id="v4GridTeamBadge"></div>
                        </div>
                        <div class="v4-grid-cols" id="v4GridCols"></div>
                    </div>
                    <div id="v4QuestionHud">
                        <div id="v4TeamStrip"></div>
                        <div id="v4QuestionTextBox">
                            <div id="v4QuestionText"></div>
                        </div>
                        <div id="v4PointsMonolithHud">
                            <div id="v4HopeStarLabel">★ NGÔI SAO HY VỌNG ★</div>
                            <div id="v4PointsBigValue"></div>
                            <div id="v4PackageChips"></div>
                        </div>
                        <div id="v4TimerTrack"><div id="v4TimerFill"></div></div>
                    </div>
                </div>
            </div>
        `;

        this.master = master;
        this.viewport = document.getElementById('v4StageViewport');
        this.canvas = document.getElementById('v4WebGLCanvas');
        this.webmRoot = document.getElementById('v4WebMRoot');
        this.gridHud = document.getElementById('v4GridHud');
        this.gridCols = document.getElementById('v4GridCols');
        this.gridTeamBadge = document.getElementById('v4GridTeamBadge');
        this.questionHud = document.getElementById('v4QuestionHud');
        this.teamStrip = document.getElementById('v4TeamStrip');
        this.qTextEl = document.getElementById('v4QuestionText');
        this.hopeStarLabel = document.getElementById('v4HopeStarLabel');
        this.pointsBigEl = document.getElementById('v4PointsBigValue');
        this.pkgChipsEl = document.getElementById('v4PackageChips');
        this.timerTrack = document.getElementById('v4TimerTrack');
        this.timerFill = document.getElementById('v4TimerFill');

        this._updateScale();
        window.addEventListener('resize', () => this._updateScale());
    }

    _updateScale() {
        if (!this.viewport) return;
        const scaleSetting = (this.currentState && this.currentState.settings && this.currentState.settings.scale) ? (this.currentState.settings.scale / 100) : 1;
        const fitScale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
        this.viewport.style.setProperty('--v4-scale', String(fitScale * scaleSetting));
    }

    _activateEngine(engineType) {
        if (this.activeEngineType === engineType) return;
        this.activeEngineType = engineType;

        if (engineType === 'realtime3d') {
            if (this.webmPlayout) this.webmPlayout.stopAll();
            this.webmRoot.style.display = 'none';
            this.canvas.style.display = 'block';
            if (!this.realtime3D) {
                try {
                    this.realtime3D = new EconovaV4Realtime3D(this.canvas, { isOverlay: this.isOverlay });
                } catch (err) {
                    console.warn('[V4] WebGL unavailable, falling back to WebM Alpha Playout:', err);
                    this.activeEngineType = 'webm_alpha';
                    this._activateEngine('webm_alpha');
                    return;
                }
            }
            this.realtime3D.start();
        } else {
            if (this.realtime3D) this.realtime3D.stop();
            this.canvas.style.display = 'none';
            this.webmRoot.style.display = 'block';
            if (!this.webmPlayout) {
                this.webmPlayout = new EconovaV4WebMPlayout(this.webmRoot, { isOverlay: this.isOverlay });
            }
        }
    }

    _setVisualMode(mode) {
        if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
            this.realtime3D.setMode(mode);
        } else if (this.webmPlayout) {
            this.webmPlayout.setMode(mode);
        }

        this.gridHud.style.display = (mode === 'grid') ? 'flex' : 'none';
        if (mode === 'grid') this.gridHud.classList.remove('closing');

        this.questionHud.style.display = (mode === 'question') ? 'block' : 'none';
        if (mode === 'question') this.questionHud.classList.remove('emerging');
    }

    _startLockTransitionSequence() {
        clearTimeout(this.transitionDelayTimer);
        clearTimeout(this.transitionFinishTimer);
        this.inLockDelay = true;
        this.inTransition = false;
        this.questionMonolithReady = false;

        // Rule: Keep selection grid visible for EXACTLY 1 second after locking package
        this._setVisualMode('grid');

        this.transitionDelayTimer = setTimeout(() => {
            if (!this.active) return;
            this.inLockDelay = false;
            this.inTransition = true;
            this.gridHud.classList.add('closing');

            if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
                this.realtime3D.triggerTransition(1.45);
                setTimeout(() => {
                    if (!this.active) return;
                    this.gridHud.style.display = 'none';
                    this.questionHud.style.display = 'block';
                    this.questionHud.classList.add('emerging');
                    requestAnimationFrame(() => this.questionHud.classList.remove('emerging'));
                }, 700);
                this.transitionFinishTimer = setTimeout(() => {
                    this.inTransition = false;
                    this.questionMonolithReady = true;
                    if (this.currentState) this.handleState(this.currentState);
                }, 1480);
            } else if (this.webmPlayout) {
                this.webmPlayout.triggerTransition(
                    () => {
                        if (!this.active) return;
                        this.gridHud.style.display = 'none';
                        this.questionHud.style.display = 'block';
                        this.questionHud.classList.add('emerging');
                        requestAnimationFrame(() => this.questionHud.classList.remove('emerging'));
                    },
                    () => {
                        this.inTransition = false;
                        this.questionMonolithReady = true;
                        if (this.currentState) this.handleState(this.currentState);
                    }
                );
            }
        }, 1000);
    }

    _shouldYieldToOtherScreens(state) {
        if (!state) return false;
        if (state.showOverallScoreboard) return true;
        if (state.showQRCode) return true;
        if (state.isVideoPlaying) return true;
        if (state.activeRound === 1) return true;
        return false;
    }

    _renderGridHUD(state) {
        const mode = parseInt(state.settings?.questionSelectionMode, 10) || 1;
        const qPerTeam = parseInt(state.settings?.questionsPerTeam, 10) || 3;
        const pkgSource = state.lockedPackage || state.pendingPackage;
        const activeTeamId = (pkgSource && pkgSource.mainTeamId)
            || (state.turnOrder && state.turnOrder[0])
            || null;
        const teamObj = activeTeamId && state.teams ? state.teams.find(t => t.id === activeTeamId) : null;
        this.gridTeamBadge.textContent = teamObj ? `LƯỢT THI: ${teamObj.name.toUpperCase()}` : '';

        const pointLevels = [10, 20, 40];
        let html = '';

        if (mode === 2 || mode === 3) {
            const list = (pkgSource && Array.isArray(pkgSource.questions))
                ? pkgSource.questions
                : (pkgSource && Array.isArray(pkgSource.package) ? pkgSource.package : []);

            pointLevels.forEach(pts => {
                let cellsHtml = '';
                for (let i = 0; i < qPerTeam; i++) {
                    const slot = list[i];
                    const isSelectedHere = slot && Number(slot.points) === pts;
                    if (isSelectedHere) {
                        const label = (mode === 2 && slot.idx !== undefined && slot.idx >= 0) ? String(slot.idx + 1) : '';
                        cellsHtml += `<div class="v4-q-cell selected">${label}</div>`;
                    } else {
                        cellsHtml += `<div class="v4-q-cell empty-slot"></div>`;
                    }
                }
                html += `<div class="v4-grid-col"><div class="v4-grid-col-head">${pts} ĐIỂM</div><div class="v4-grid-cells package-row">${cellsHtml}</div></div>`;
            });
        } else {
            // Mode 1: show full question bank cells per point tier
            const pendingPt = state.pendingPackage && state.pendingPackage.points;
            const pendingIdx = state.pendingPackage && state.pendingPackage.idx;
            pointLevels.forEach(pts => {
                const total = (state.questionCount && state.questionCount[pts]) || 12;
                const played = (state.playedQuestions && state.playedQuestions[pts]) || [];
                let cellsHtml = '';
                for (let i = 0; i < total; i++) {
                    const isUsed = played.includes(i);
                    const isSel = Number(pendingPt) === pts && Number(pendingIdx) === i;
                    const cls = isSel ? 'v4-q-cell selected' : (isUsed ? 'v4-q-cell played-used' : 'v4-q-cell');
                    cellsHtml += `<div class="${cls}">${i + 1}</div>`;
                }
                html += `<div class="v4-grid-col"><div class="v4-grid-col-head">${pts} ĐIỂM</div><div class="v4-grid-cells">${cellsHtml}</div></div>`;
            });
        }
        this.gridCols.innerHTML = html;
    }

    _animateScores(teams) {
        let needsAnim = false;
        teams.forEach(t => {
            if (this.displayedScores[t.id] === undefined) {
                this.displayedScores[t.id] = t.score;
            } else if (this.displayedScores[t.id] !== t.score) {
                needsAnim = true;
            }
        });
        if (!needsAnim) return;
        if (this.scoreRafId) cancelAnimationFrame(this.scoreRafId);

        const step = () => {
            let stillMoving = false;
            teams.forEach(t => {
                const cur = this.displayedScores[t.id] ?? t.score;
                const diff = t.score - cur;
                if (Math.abs(diff) <= 0.5) {
                    this.displayedScores[t.id] = t.score;
                } else {
                    this.displayedScores[t.id] = cur + diff * 0.22;
                    stillMoving = true;
                }
                const el = document.getElementById('v4-score-' + t.id);
                if (el) el.textContent = Math.round(this.displayedScores[t.id]);
            });
            if (stillMoving) this.scoreRafId = requestAnimationFrame(step);
        };
        this.scoreRafId = requestAnimationFrame(step);
    }

    _autoFitQuestionText(text) {
        const el = this.qTextEl;
        if (!el) return;
        el.textContent = text || '';
        const len = (text || '').length;
        let size = len > 240 ? 28 : (len > 170 ? 32 : (len > 110 ? 36 : 42));
        el.style.fontSize = size + 'px';
        while (el.scrollHeight > 256 && size > 20) {
            size -= 2;
            el.style.fontSize = size + 'px';
        }
    }

    _renderQuestionHUD(state) {
        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const teams = state.teams || [];
        const mainTeamId = (pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]);
        const buzzedId = state.buzzedTeam;

        // Render top team strip
        this.teamStrip.innerHTML = teams.map(t => {
            const isBuzzed = buzzedId != null && Number(buzzedId) === Number(t.id);
            const isMain = mainTeamId != null && Number(mainTeamId) === Number(t.id);
            const cls = isBuzzed ? 'v4-team-pod is-buzzed' : (isMain ? 'v4-team-pod is-main' : 'v4-team-pod');
            const val = Math.round(this.displayedScores[t.id] ?? t.score);
            return `<div class="${cls}"><span class="v4-team-name">${t.name}</span><span class="v4-team-score" id="v4-score-${t.id}">${val}</span></div>`;
        }).join('');
        this._animateScores(teams);

        // Question text & points — strictly hidden while isHidden === true!
        const isRevealed = Boolean(q.active && !q.isHidden);
        this._autoFitQuestionText(isRevealed ? (q.text || '') : '');

        const hopeOn = Boolean(q.isHopeStar);
        this.hopeStarLabel.classList.toggle('active', hopeOn);
        this.pointsBigEl.classList.toggle('hope-star-gold', hopeOn);

        if (isRevealed && q.points) {
            this.pointsBigEl.textContent = String(q.points);
        } else {
            this.pointsBigEl.textContent = '';
        }

        // Package chips — AGENTS.md rule: NEVER highlight while isHidden === true!
        if (pkg && Array.isArray(pkg.questions) && pkg.questions.length > 0) {
            this.pkgChipsEl.innerHTML = pkg.questions.map((item, idx) => {
                let cls = 'v4-pkg-chip';
                if (isRevealed && idx === pkg.currentIndex) cls += ' active-q';
                else if (idx < pkg.currentIndex) cls += ' done-q';
                return `<div class="${cls}">${item.points}</div>`;
            }).join('');
        } else {
            this.pkgChipsEl.innerHTML = '';
        }

        // Sync Hope Star 3D / WebM FX
        if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
            this.realtime3D.setHopeStar(hopeOn);
        } else if (this.webmPlayout) {
            this.webmPlayout.setHopeStar(hopeOn);
        }
    }

    handleState(state) {
        this.currentState = state;
        const isV4 = Boolean(state && state.settings && state.settings.theme === 'v4_crystal');

        if (!isV4) {
            if (this.active) {
                this.active = false;
                if (this.realtime3D) this.realtime3D.stop();
                if (this.webmPlayout) this.webmPlayout.stopAll();
            }
            return;
        }

        this._ensureDOM();
        this.active = true;
        this._updateScale();

        const targetEngine = this._resolveEngineType(state);
        this._activateEngine(targetEngine);

        if (this.webmPlayout && state.settings && state.settings.v4CustomMedia) {
            this.webmPlayout.updateCustomMedia(state.settings.v4CustomMedia);
        }

        // Yield cleanly to Overall Scoreboard, Video, QR Code, or Round 1
        if (this._shouldYieldToOtherScreens(state)) {
            this._setVisualMode('hidden');
            return;
        }

        const pkg = state.lockedPackage;
        const q = state.currentQuestion || {};

        // Detect newly locked package -> trigger 1s hold + 3D Crystal Wing Stinger
        // (Skip stinger if late-joining/refreshing a screen when a question is already active)
        if (pkg && pkg.lockedAt && pkg.lockedAt !== this.lastLockedAt) {
            this.lastLockedAt = pkg.lockedAt;
            const isFreshLock = !q.active && (Date.now() - Number(pkg.lockedAt) < 4000);
            if (isFreshLock) {
                this._renderGridHUD(state);
                this._renderQuestionHUD(state);
                this._startLockTransitionSequence();
                return;
            }
        }

        if (!pkg) {
            this.lastLockedAt = null;
            this.questionMonolithReady = false;
            if (this.inLockDelay || this.inTransition) {
                clearTimeout(this.transitionDelayTimer);
                clearTimeout(this.transitionFinishTimer);
                this.inLockDelay = false;
                this.inTransition = false;
            }
        }

        // Keep rendering HUD during lock delay or stinger without overriding transition mode
        if (this.inLockDelay || this.inTransition) {
            this._renderGridHUD(state);
            this._renderQuestionHUD(state);
            return;
        }

        // Lifecycle determination:
        // 1. Grid visible ONLY when Admin explicitly opened it (`isGridVisibleOnOverlay === true`) and no active question/locked package
        if (state.isGridVisibleOnOverlay && !pkg && !q.active) {
            this._renderGridHUD(state);
            this._setVisualMode('grid');
            return;
        }

        // 2. Question Monolith visible for Mode 2/3 locked package (after transition) OR Mode 1 active question
        if (pkg || q.active) {
            this._renderQuestionHUD(state);
            this._setVisualMode('question');
            return;
        }

        // 3. Idle Stage (LED shows 3D studio + Owl/ECONOVA emblem; OBS overlay stays clean transparent)
        if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
            this.realtime3D.setHopeStar(false);
        } else if (this.webmPlayout) {
            this.webmPlayout.setHopeStar(false);
        }
        this._setVisualMode('idle');
    }

    onStartCountdown(seconds) {
        if (!this.active) return;
        const secs = parseInt(seconds, 10) || 15;
        this.timerStartMs = performance.now();
        this.timerDurationMs = secs * 1000;
        if (this.timerRaf) cancelAnimationFrame(this.timerRaf);

        // Show crisp HUD timer bar when using WebM Playout (3D engine renders its own 3D tube)
        if (this.timerTrack) {
            this.timerTrack.style.display = (this.activeEngineType === 'webm_alpha') ? 'block' : 'none';
        }

        const tick = (now) => {
            if (!this.active) return;
            const elapsed = now - this.timerStartMs;
            const p = Math.min(1, elapsed / this.timerDurationMs);
            const remainingSec = Math.max(0, (this.timerDurationMs - elapsed) / 1000);

            if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
                this.realtime3D.setTimerState(p, remainingSec);
            }
            if (this.timerFill) {
                this.timerFill.style.width = (p * 100).toFixed(2) + '%';
                this.timerFill.classList.toggle('ruby', remainingSec <= 5 && remainingSec > 0);
                this.timerFill.classList.toggle('amber', remainingSec > 5 && p >= 0.65);
            }
            if (p < 1) {
                this.timerRaf = requestAnimationFrame(tick);
            }
        };
        this.timerRaf = requestAnimationFrame(tick);
    }

    onStopCountdown() {
        if (this.timerRaf) {
            cancelAnimationFrame(this.timerRaf);
            this.timerRaf = null;
        }
        if (this.realtime3D) this.realtime3D.setTimerState(0, 0);
        if (this.timerFill) {
            this.timerFill.style.width = '0%';
            this.timerFill.classList.remove('amber', 'ruby');
        }
        if (this.timerTrack) this.timerTrack.style.display = 'none';
    }

    onPlaySound(soundId) {
        if (!this.active) return;
        if (soundId === 'correct' || soundId === 'wrong' || soundId === 'buzzed') {
            if (this.activeEngineType === 'realtime3d' && this.realtime3D) {
                this.realtime3D.triggerFX(soundId);
            } else if (this.webmPlayout) {
                this.webmPlayout.triggerFX(soundId);
            }
        }
    }
}

window.EconovaV4 = new EconovaV4Controller();
if (window.currentState) {
    window.EconovaV4.handleState(window.currentState);
}
