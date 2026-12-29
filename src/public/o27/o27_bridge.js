/**
 * ECONOVA ↔ AUTHENTIC 3D BROADCAST ENGINE BRIDGE (Sapphire3D & Crimson3D)
 * - Default (`auto`) on BOTH Web & Desktop App: runs authentic 60fps Three.js Olympia3DScene when WebGL is available.
 * - Automatic Fallback (no-WebGL / weak GPU or `webm_alpha` setting): plays REAL multi-frame animated VP9/Alpha WebM
 *   clips via an anti-IDM offscreen-video -> Canvas 2D blitter, paired with 160 pixel-exact pure-3D WebP sprites
 *   and pixel-exact recessed 3D bottom timer beam.
 * - 0ms Tab-Switch recovery, rolling score counter + flash glow, strict 0/3 unhighlighted rule, 5s amber-gold buzzer bar.
 */
(function () {
    'use strict';

    const MODE = window.__O27_MODE === 'overlay' ? 'overlay' : 'display';
    const IS_OVERLAY = MODE === 'overlay';
    const IS_BAKE = Boolean(window.__O27_BAKE);

    document.documentElement.classList.add(`mode-${MODE}`);
    document.body.classList.add(`mode-${MODE}`);

    const mainContainer = document.getElementById('mainContainer');
    const layoutScore = document.getElementById('layoutScore');
    const layoutFocus = document.getElementById('layoutFocus');
    const vdPkgOverlay = document.getElementById('vdPackageOverlay');
    const ovKD = document.getElementById('ovKD');
    const ovVD = document.getElementById('ovVD');
    const ovVdPackage = document.getElementById('ovVdPackage');
    const idleLogo = document.getElementById('o27IdleLogo');
    const canvas3D = document.getElementById('olympia3dCanvas');
    const mediaStage = document.getElementById('o27MediaStage');
    const webmCanvas = document.getElementById('o27WebmCanvas');
    const webmCtx = webmCanvas ? webmCanvas.getContext('2d') : null;
    const activeSprite = document.getElementById('o27ActiveSprite');
    const buzzedSprite = document.getElementById('o27BuzzedSprite');
    const timerBeamWrap = document.getElementById('o27TimerBeamWrap');
    const timerBeamFill = document.getElementById('o27TimerBeamFill');
    const timerBeamTicks = document.getElementById('o27TimerBeamTicks');
    const timerBeamFlare = document.getElementById('o27TimerBeamFlare');

    // Offscreen <video> NEVER mounted in DOM -> prevents IDM ("Download this video") overlay on LED browsers!
    const webmVideo = document.createElement('video');
    webmVideo.muted = true;
    webmVideo.playsInline = true;
    webmVideo.preload = 'auto';
    webmVideo.crossOrigin = 'anonymous';

    let webglSupported = null;
    function hasHardwareWebGL() {
        if (webglSupported !== null) return webglSupported;
        try {
            const c = document.createElement('canvas');
            const gl = c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl');
            webglSupported = Boolean(gl && !gl.isContextLost());
        } catch (_) {
            webglSupported = false;
        }
        return webglSupported;
    }

    let activeEngine = null; // 'realtime3d' | 'webm_alpha'
    let activeO27Theme = (window.__O27_INIT_THEME === 'crimson3d') ? 'crimson3d' : 'sapphire3d';
    document.documentElement.setAttribute('data-theme', activeO27Theme);
    document.body.classList.remove('theme-sapphire3d', 'theme-crimson3d');
    document.body.classList.add(`theme-${activeO27Theme}`);
    let olympia3D = null;
    let currentState = null;
    let currentStageKind = 'hidden';
    let suspendedStageKind = null;
    let hasHydratedInitialState = false;
    let spriteManifest = null;

    // Anti-IDM canvas blit loop
    let blitRaf = null;
    let currentWebmSrc = '';
    let pendingLoopSrc = '';

    // Lifecycle tracking (AGENTS.md: 1s hold after lockPackage before transitioning to question)
    let lastLockedAt = null;
    let lockHoldTimer = null;
    let outroTimer = null;
    let inLockHold = false;
    let inLockHoldAt = 0;
    let inOutro = false;
    let inOutroAt = 0;
    let outroCompletedForStage = false;

    // Timer tracking (LEFT -> RIGHT 0% -> 100%, holds frozen at 100% or buzz point until next question/close)
    let timerRaf = null;
    let timerStartMs = 0;
    let timerDurationMs = 0;
    let timerInitProgress = 0;
    let timerSegments = 5;
    let timerIsBuzzer = false;
    let timerRunning = false;
    let timerProgress = 0;
    let timerRunId = 0;
    let lastQuestionSig = '';
    let serverClockOffsetMs = 0;

    // Rolling score memory { [teamId]: displayedValue }
    const displayedScores = {};
    const scoreAnimRafs = {};
    let _fitNamesRaf = null;

    function updateViewportScale() {
        const vw = window.innerWidth || 1920;
        const vh = window.innerHeight || 1080;
        const scale = Math.min(vw / 1920, vh / 1080);
        const leftPx = `${(vw - 1920 * scale) / 2}px`;
        const topPx = `${(vh - 1080 * scale) / 2}px`;
        document.documentElement.style.setProperty('--stage-scale', String(scale));
        [mainContainer, mediaStage, vdPkgOverlay].forEach(el => {
            if (!el) return;
            el.style.transformOrigin = 'top left';
            el.style.width = '1920px';
            el.style.height = '1080px';
            el.style.setProperty('position', 'fixed', 'important');
            el.style.setProperty('left', leftPx, 'important');
            el.style.setProperty('top', topPx, 'important');
            el.style.setProperty('transform', `scale(${scale})`, 'important');
        });
        if (olympia3D && typeof olympia3D.renderNow === 'function') {
            olympia3D.renderNow(true);
        }
        if (typeof scheduleFitNameSlots === 'function') {
            scheduleFitNameSlots();
        }
    }
    window.addEventListener('resize', updateViewportScale);
    updateViewportScale();

    let manifestLoading = false;
    function ensureSpriteManifest() {
        if (IS_BAKE || spriteManifest || manifestLoading) return;
        manifestLoading = true;
        fetch('/o27/media/sprites/manifest.json?v=5')
            .then(r => r.ok ? r.json() : null)
            .then(m => {
                if (m && typeof m === 'object') {
                    spriteManifest = m;
                    if (currentState) applyEconovaState(currentState);
                }
            })
            .catch(() => { manifestLoading = false; });
    }

    function mapThemeName(econovaTheme) {
        if (econovaTheme === 'o27_crimson') return 'crimson3d';
        return 'sapphire3d';
    }

    function resolveEngineMode(state) {
        if (IS_BAKE) return 'realtime3d';
        const urlEngine = new URLSearchParams(window.location.search).get('engine');
        if (urlEngine === '3d' || urlEngine === 'realtime3d') return 'realtime3d';
        if (urlEngine === 'webm' || urlEngine === 'webm_alpha') return 'webm_alpha';
        const pref = (state && state.settings && state.settings.v4EngineMode) || 'auto';
        if (pref === 'realtime3d') return hasHardwareWebGL() ? 'realtime3d' : 'webm_alpha';
        if (pref === 'webm_alpha') return 'webm_alpha';
        // Auto default on BOTH Web & Desktop: real-time 60fps Three.js 3D whenever WebGL is supported; WebM fallback otherwise!
        return hasHardwareWebGL() ? 'realtime3d' : 'webm_alpha';
    }

    // Anti-IDM Detached Hope Star Video -> Canvas Blitter (LAZY-LOADED only when Hope Star activates — 0B on reload!)
    const _hopeStarVideo = document.createElement('video');
    let _hopeStarSrcLoaded = false;
    _hopeStarVideo.loop = true;
    _hopeStarVideo.muted = true;
    _hopeStarVideo.playsInline = true;
    _hopeStarVideo.preload = 'none';
    let _hopeStarRaf = null;
    let _hopeStarActiveCanvas = null;
    function syncHopeStarCanvas(containerEl, active) {
        const cvs = containerEl && containerEl.querySelector('canvas.o3d-hope-star-canvas');
        if (!active || !cvs) {
            if (_hopeStarActiveCanvas === cvs) {
                _hopeStarActiveCanvas = null;
                if (_hopeStarRaf) { cancelAnimationFrame(_hopeStarRaf); _hopeStarRaf = null; }
                try { _hopeStarVideo.pause(); } catch (_) {}
            }
            return;
        }
        if (!_hopeStarSrcLoaded) {
            _hopeStarSrcLoaded = true;
            _hopeStarVideo.preload = 'auto';
            _hopeStarVideo.src = '/o27/shared/assets/hope_star.webm';
        }
        _hopeStarActiveCanvas = cvs;
        if (_hopeStarVideo.paused) _hopeStarVideo.play().catch(() => {});
        if (!_hopeStarRaf) {
            const ctx = cvs.getContext('2d');
            const tick = () => {
                if (!_hopeStarActiveCanvas) { _hopeStarRaf = null; return; }
                if (ctx && _hopeStarVideo.readyState >= 2 && _hopeStarVideo.videoWidth > 0) {
                    ctx.clearRect(0, 0, cvs.width, cvs.height);
                    ctx.drawImage(_hopeStarVideo, 0, 0, cvs.width, cvs.height);
                }
                _hopeStarRaf = requestAnimationFrame(tick);
            };
            _hopeStarRaf = requestAnimationFrame(tick);
        }
    }

    function applyThemeClasses(o27Theme) {
        activeO27Theme = o27Theme;
        document.documentElement.setAttribute('data-theme', o27Theme);
        document.body.classList.remove('theme-sapphire3d', 'theme-crimson3d');
        document.body.classList.add(`theme-${o27Theme}`);
        document.documentElement.classList.add('o3d-active');
        // Sync Econova brand owl & wordmark to Crimson Ruby-Gold on Crimson3D, Ice-Sapphire on Sapphire3D
        const isCrimson = o27Theme === 'crimson3d';
        const owlEl = document.getElementById('o27IdleOwl');
        const wmEl = document.getElementById('o27IdleWordmark');
        const targetOwl = isCrimson ? '/assets/logo-owl-crimson.png?v=2' : '/assets/logo-owl.png';
        const targetWm = isCrimson ? '/assets/logo-text-crimson.png?v=2' : '/assets/logo-text.png';
        if (owlEl && owlEl.getAttribute('src') !== targetOwl) owlEl.setAttribute('src', targetOwl);
        if (wmEl && wmEl.getAttribute('src') !== targetWm) wmEl.setAttribute('src', targetWm);
    }

    function startWebmBlitLoop() {
        if (blitRaf) return;
        const step = () => {
            if (activeEngine !== 'webm_alpha' || !webmCtx || !webmCanvas) {
                blitRaf = null;
                return;
            }
            if (webmVideo.readyState >= 2 && webmVideo.videoWidth > 0) {
                webmCtx.clearRect(0, 0, webmCanvas.width, webmCanvas.height);
                webmCtx.drawImage(webmVideo, 0, 0, webmCanvas.width, webmCanvas.height);
            }
            blitRaf = requestAnimationFrame(step);
        };
        blitRaf = requestAnimationFrame(step);
    }

    function stopWebmBlitLoop() {
        if (blitRaf) {
            cancelAnimationFrame(blitRaf);
            blitRaf = null;
        }
    }

    // Seamless Intro -> Loop chaining with zero black flash (canvas keeps last drawn frame!)
    webmVideo.addEventListener('ended', () => {
        if (pendingLoopSrc && currentWebmSrc !== pendingLoopSrc) {
            currentWebmSrc = pendingLoopSrc;
            pendingLoopSrc = '';
            webmVideo.loop = true;
            webmVideo.src = currentWebmSrc;
            webmVideo.load();
            webmVideo.play().catch(() => {});
        }
    });

    function ensureEngine(engineType, o27Theme) {
        applyThemeClasses(o27Theme);
        if (engineType === 'realtime3d') {
            document.documentElement.classList.remove('o27-webm-on');
            stopWebmBlitLoop();
            if (mediaStage) mediaStage.style.display = 'none';
            if (webmCanvas) webmCanvas.style.display = 'none';
            if (activeSprite) { activeSprite.classList.remove('visible'); activeSprite.style.display = 'none'; }
            if (buzzedSprite) { buzzedSprite.classList.remove('visible'); buzzedSprite.style.display = 'none'; }
            if (timerBeamWrap) timerBeamWrap.style.display = 'none';
            try { webmVideo.pause(); } catch (e) {}
            canvas3D.style.display = 'block';
            if (!olympia3D && typeof window.Olympia3DEngine !== 'undefined') {
                olympia3D = new window.Olympia3DEngine(canvas3D, { mode: MODE, transparent: IS_OVERLAY });
            }
            if (olympia3D) {
                olympia3D.setConfig(o27Theme, 'ultra');
            }
            activeEngine = 'realtime3d';
        } else {
            if (olympia3D) {
                try { olympia3D.dispose(); } catch (e) {}
                olympia3D = null;
            }
            document.documentElement.classList.add('o27-webm-on');
            // Clear any inline opacity / cap-hidden class left behind by realtime3d entrance animations!
            if (mainContainer) {
                mainContainer.querySelectorAll('.ls-q-text, .lf-q-text, .ov-q-text, .o3d-main-score-val, .ls-card .name-slot, .ls-card .card-score, .lf-bb-card .name-slot, .lf-bb-card .lf-bb-score, .ov-score-chip .name-slot, .ov-score-chip .ov-chip-score').forEach(el => {
                    if (el.style.opacity) el.style.opacity = '';
                });
                mainContainer.querySelectorAll('.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap').forEach(el => {
                    el.classList.remove('o3d-cap-text-hidden');
                });
            }
            canvas3D.style.display = 'none';
            if (mediaStage) mediaStage.style.display = 'block';
            if (webmCanvas) webmCanvas.style.display = 'block';
            activeEngine = 'webm_alpha';
            ensureSpriteManifest();
            startWebmBlitLoop();
        }
    }

    function applyPlateSprite(imgEl, o27Theme, tc, slotIdx, stateName, isTB = false) {
        if (!imgEl) return;
        const map = (spriteManifest && spriteManifest.sprites) ? spriteManifest.sprites : spriteManifest;
        if (slotIdx < 0 || !map) {
            imgEl.classList.remove('visible');
            imgEl.style.display = 'none';
            return;
        }
        const tbKey = `${o27Theme}_${MODE}_tb_${tc}t_s${slotIdx}_${stateName}`;
        const vdKey = `${o27Theme}_${MODE}_${tc}t_s${slotIdx}_${stateName}`;
        const key = (isTB && map[tbKey]) ? tbKey : vdKey;
        const rect = map[key];
        if (!rect) {
            imgEl.classList.remove('visible');
            imgEl.style.display = 'none';
            return;
        }
        imgEl.style.left = (rect.x * 100) + '%';
        imgEl.style.top = (rect.y * 100) + '%';
        imgEl.style.width = (rect.w * 100) + '%';
        imgEl.style.height = (rect.h * 100) + '%';
        const url = `/o27/media/sprites/${key}.webp?v=5`;
        if (imgEl.dataset.src !== url) {
            imgEl.dataset.src = url;
            imgEl.src = url;
        }
        imgEl.style.display = 'block';
        requestAnimationFrame(() => imgEl.classList.add('visible'));
    }

    function getEffectiveTeams(state) {
        const allTeams = (state && Array.isArray(state.teams)) ? state.teams : [];
        const tb = state && state.tieBreak;
        const q = state && state.currentQuestion;
        if (tb && tb.active && q && q.isTieBreak) {
            const elig = Array.isArray(tb.eligibleTeamIds) ? tb.eligibleTeamIds.map(Number) : [];
            if (elig.length > 0) {
                const filtered = allTeams.filter(t => elig.includes(Number(t.id)));
                if (filtered.length > 0) return filtered;
            }
        }
        return allTeams;
    }

    function updatePlateSprites(o27Theme, stageKind, state) {
        if (activeEngine !== 'webm_alpha' || (stageKind !== 'question' && stageKind !== 'tiebreak')) {
            if (activeSprite) { activeSprite.classList.remove('visible'); activeSprite.style.display = 'none'; }
            if (buzzedSprite) { buzzedSprite.classList.remove('visible'); buzzedSprite.style.display = 'none'; }
            return;
        }
        const teams = getEffectiveTeams(state);
        const tc = Math.max(2, Math.min(6, teams.length || 4));
        const pkg = state && state.lockedPackage;
        const q = (state && state.currentQuestion) || {};
        const tb = (state && state.tieBreak) || {};
        const isTB = stageKind === 'tiebreak' || Boolean(tb.active && q.isTieBreak);
        const mainTeamId = state.bakeNeutral
            ? null
            : (isTB ? null : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0])));
        const activeIdx = mainTeamId != null
            ? teams.findIndex(t => Number(t.id) === Number(mainTeamId))
            : -1;
        const effBuzzTeam = state && state.buzzedTeam != null
            ? Number(state.buzzedTeam)
            : (isTB && tb.winnerTeamId != null ? Number(tb.winnerTeamId) : null);
        const buzzedIdx = effBuzzTeam != null
            ? teams.findIndex(t => Number(t.id) === effBuzzTeam)
            : -1;

        applyPlateSprite(activeSprite, o27Theme, tc, (activeIdx === buzzedIdx ? -1 : activeIdx), 'active', isTB);
        applyPlateSprite(buzzedSprite, o27Theme, tc, buzzedIdx, 'buzzed', isTB);
    }

    function setWebmClip(o27Theme, stageKind, customMedia, teamCount, stageChanged) {
        if (activeEngine !== 'webm_alpha') return;
        if ((IS_OVERLAY && stageKind === 'idle') || stageKind === 'hidden') {
            if (mediaStage) mediaStage.style.display = 'none';
            if (webmCanvas) webmCanvas.style.display = 'none';
            try { webmVideo.pause(); } catch (e) {}
            currentWebmSrc = '';
            pendingLoopSrc = '';
            return;
        }

        const customKeyMap = { idle: 'stage_idle', package: 'grid_loop', question: 'question_loop', tiebreak: 'question_loop' };
        const cKey = customKeyMap[stageKind];
        const customUrl = (customMedia && cKey && customMedia[cKey]) ? customMedia[cKey] : '';
        const tc = Math.max(2, Math.min(6, Number(teamCount) || 4));

        let loopUrl = '';
        let introUrl = '';
        let introKey = '';
        if (customUrl) {
            loopUrl = customUrl;
        } else if (stageKind === 'tiebreak') {
            loopUrl = `/o27/media/${o27Theme}_${MODE}_tiebreak_${tc}t.webm?v=5`;
            introUrl = `/o27/media/${o27Theme}_${MODE}_tiebreak_${tc}t_intro.webm?v=5`;
            introKey = `${o27Theme}_${MODE}_tiebreak_${tc}t`;
        } else if (stageKind === 'question') {
            loopUrl = `/o27/media/${o27Theme}_${MODE}_question_${tc}t.webm?v=3`;
            introUrl = `/o27/media/${o27Theme}_${MODE}_question_${tc}t_intro.webm?v=3`;
            introKey = `${o27Theme}_${MODE}_question_${tc}t`;
        } else if (stageKind === 'package') {
            loopUrl = `/o27/media/${o27Theme}_${MODE}_package.webm?v=3`;
            introUrl = `/o27/media/${o27Theme}_${MODE}_package_intro.webm?v=3`;
            introKey = `${o27Theme}_${MODE}_package`;
        } else {
            loopUrl = `/o27/media/${o27Theme}_${MODE}_idle.webm?v=3`;
        }

        if (mediaStage) mediaStage.style.display = 'block';
        if (webmCanvas) webmCanvas.style.display = 'block';
        startWebmBlitLoop();

        const hasIntro = Boolean(introUrl && introKey && spriteManifest && spriteManifest.intros && spriteManifest.intros[introKey]);

        if (stageChanged && hasIntro) {
            currentWebmSrc = introUrl;
            pendingLoopSrc = loopUrl;
            webmVideo.loop = false;
            webmVideo.src = introUrl;
            webmVideo.load();
            webmVideo.play().catch(() => {});
            return;
        }

        if (currentWebmSrc !== loopUrl && currentWebmSrc !== introUrl) {
            currentWebmSrc = loopUrl;
            pendingLoopSrc = '';
            webmVideo.loop = true;
            webmVideo.src = loopUrl;
            webmVideo.load();
        }
        if (webmVideo.paused) webmVideo.play().catch(() => {});
    }

    function buildPackageStageHtml(state) {
        const mode = parseInt(state.settings?.questionSelectionMode, 10) || 1;
        const qPerTeam = Math.max(1, Math.min(12, parseInt(state.settings?.questionsPerTeam, 10) || 3));
        const pkgSource = state.lockedPackage || state.pendingPackage;
        const levels = [10, 20, 40];

        if (mode === 1 || mode === 2) {
            const rawList = (pkgSource && Array.isArray(pkgSource.questions))
                ? pkgSource.questions
                : (pkgSource && Array.isArray(pkgSource.package) ? pkgSource.package : []);
            const list = mode === 2 ? rawList.slice(0, qPerTeam) : [];
            const pendingPt = mode === 1 && state.pendingPackage ? Number(state.pendingPackage.points) : null;
            const pendingIdx = mode === 1 && state.pendingPackage ? Number(state.pendingPackage.idx) : null;

            const colsHtml = levels.map(pt => {
                const total = Math.max(1, (state.questionCount && state.questionCount[pt]) || 12);
                const played = (state.playedQuestions && state.playedQuestions[pt]) || [];
                const isColActive = mode === 1
                    ? (pendingPt === pt)
                    : list.some(q => q && Number(q.points) === pt && Number(q.idx) >= 0);
                const cells = Array.from({ length: total }, (_, i) => {
                    let isSel = false;
                    let slotOrder = -1;
                    if (mode === 1) {
                        isSel = (pendingPt === pt && pendingIdx === i);
                    } else {
                        slotOrder = list.findIndex(q => q && Number(q.points) === pt && Number(q.idx) === i);
                        isSel = slotOrder >= 0;
                    }
                    const isUsed = played.includes(i);
                    const cls = 'vd-pkg-dot' + (isSel ? ' filled' : '') + (isUsed && !isSel ? ' used' : '');
                    const orderBadge = (mode === 2 && isSel)
                        ? `<span class="o27-slot-order">${slotOrder + 1}</span>`
                        : '';
                    return `<div class="${cls}" data-dot-idx="${i}">${i + 1}${orderBadge}</div>`;
                }).join('');
                const denseGridCls = total > 12 ? ' o27-bank-4col' : '';
                return `<div class="vd-pkg-col${isColActive ? ' selected' : ''}" data-pkg-pt="${pt}">
                    <div class="vd-pkg-card${isColActive ? ' active' : ''}">
                        <div class="vd-pkg-num">${pt}</div>
                        <div class="vd-pkg-unit">ĐIỂM</div>
                    </div>
                    <div class="o27-mode1-cells${mode === 2 ? ' o27-mode2-cells' : ''}${denseGridCls}">${cells}</div>
                </div>`;
            }).join('');
            return `<div class="vd-pkg-row" data-pkg-mode="dots">${colsHtml}</div>`;
        }

        // Mode 3: strictly EXACTLY qPerTeam dots per column (picks point tiers, not question numbers)
        const rawList = (pkgSource && Array.isArray(pkgSource.questions))
            ? pkgSource.questions
            : (pkgSource && Array.isArray(pkgSource.package) ? pkgSource.package : []);
        const list = rawList.slice(0, qPerTeam);

        const colsHtml = levels.map(pt => {
            const hasAnyAtPt = list.some(q => q && Number(q.points) === pt);
            const dots = Array.from({ length: qPerTeam }, (_, i) => {
                const slot = list[i];
                const filled = Boolean(slot && Number(slot.points) === pt);
                const label = filled ? '✓' : '';
                return `<div class="vd-pkg-dot${filled ? ' filled' : ''}" data-dot-idx="${i}">${label}</div>`;
            }).join('');
            const dotDensity = qPerTeam >= 7 ? ' pkg-wrap-2' : (qPerTeam >= 5 ? ' pkg-dense-1' : '');
            return `<div class="vd-pkg-col${hasAnyAtPt ? ' selected' : ''}" data-pkg-pt="${pt}">
                <div class="vd-pkg-card${hasAnyAtPt ? ' active' : ''}">
                    <div class="vd-pkg-num">${pt}</div>
                    <div class="vd-pkg-unit">ĐIỂM</div>
                </div>
                <div class="vd-pkg-dots${dotDensity}">${dots}</div>
            </div>`;
        }).join('');
        return `<div class="vd-pkg-row" data-pkg-mode="dots">${colsHtml}</div>`;
    }

    function buildMappedO27State(state, stageKind) {
        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const tb = state.tieBreak || {};
        const isTB = Boolean(tb.active && q.isTieBreak);
        const teams = getEffectiveTeams(state);
        const mainTeamId = state.bakeNeutral
            ? null
            : (isTB ? null : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]) || 1));
        const effBuzz = state.buzzedTeam != null
            ? String(state.buzzedTeam)
            : (isTB && tb.winnerTeamId != null ? String(tb.winnerTeamId) : '');
        const isRevealed = Boolean(q.active && !q.isHidden);
        const pkgList = (pkg && Array.isArray(pkg.questions))
            ? pkg.questions.map(x => ({ points: x.points || 10, result: x.result || null }))
            : (q.active ? [{ points: q.points || 10 }] : []);

        const o27Theme = mapThemeName(state.settings?.theme);
        if (stageKind === 'tiebreak') {
            const elimIds = Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
            return {
                currentRound: 'cauphu',
                settings: {
                    visualTheme: o27Theme,
                    displayTheme: o27Theme,
                    graphicsQuality: 'ultra',
                    season: 27,
                    quality: 'ultra'
                },
                matchConfig: {
                    teams: teams.map(t => ({ id: t.id, name: t.name, score: t.score }))
                },
                buzzer: { buzzedTeam: effBuzz },
                players: teams.map(t => ({ id: t.id, name: t.name, score: t.score })),
                cauHoiPhu: {
                    phase: 'question',
                    limitMode: 'unlimited',
                    currentQ: Math.max(0, (Number(q.tieBreakNumber) || 1) - 1),
                    currentQuestionText: isRevealed ? (q.text || '') : '',
                    questionVisible: isRevealed,
                    tiedTeams: teams.map(t => t.id),
                    eliminated: elimIds,
                    winner: tb.winnerTeamId ?? null
                }
            };
        }
        return {
            currentRound: stageKind === 'idle' || stageKind === 'hidden' ? 'setup' : 'vedich',
            settings: {
                visualTheme: o27Theme,
                displayTheme: o27Theme,
                graphicsQuality: 'ultra',
                season: 27,
                quality: 'ultra'
            },
            matchConfig: {
                teams: teams.map(t => ({
                    id: t.id,
                    name: t.name,
                    score: t.score
                }))
            },
            buzzer: {
                buzzedTeam: effBuzz
            },
            players: teams.map(t => ({
                id: t.id,
                name: t.name,
                score: t.score
            })),
            veDich: {
                phase: stageKind === 'package' ? 'choosing' : (effBuzz ? 'stealing' : 'question'),
                currentPlayer: state.bakeNeutral ? null : mainTeamId,
                currentQIndex: isRevealed ? (pkg ? pkg.currentIndex : 0) : -1,
                layoutRevealed: stageKind === 'question',
                packages: { [mainTeamId || (teams[0] && teams[0].id) || 1]: pkgList },
                hopeStar: { active: Boolean(q.isHopeStar) }
            }
        };
    }

    let o27FontsLoaded = Boolean(document.fonts && document.fonts.status === 'loaded');
    function fitNameSlots(scopeEl) {
        const root = scopeEl || mainContainer || document;
        if (!root) return;
        const slots = root.querySelectorAll('.name-slot');
        for (let i = 0; i < slots.length; i++) {
            const slot = slots[i];
            const txt = slot.querySelector('.name-text');
            if (!txt) continue;
            const availW = slot.clientWidth;
            if (availW <= 4) continue;
            txt.style.transform = '';
            txt.style.display = 'inline-block';
            const naturalW = txt.scrollWidth;
            const safeAvail = Math.max(10, availW - 10);
            if (naturalW > safeAvail) {
                const ratio = Math.max(0.42, safeAvail / naturalW);
                const isCentered = getComputedStyle(slot).justifyContent === 'center';
                txt.style.transformOrigin = isCentered ? 'center center' : 'left center';
                txt.style.transform = `scaleX(${ratio.toFixed(4)})`;
            } else {
                txt.style.transformOrigin = '';
                txt.style.transform = '';
            }
        }
        // Auto-fit score digits inside 3D sockets & main score box so 3-4+ digit scores NEVER touch metallic bevels!
        const scoreEls = root.querySelectorAll('.lf-bb-score, .card-score, .ov-chip-score');
        for (let i = 0; i < scoreEls.length; i++) {
            const sc = scoreEls[i];
            const availW = sc.clientWidth;
            if (availW <= 4) continue;
            sc.style.letterSpacing = '';
            const safeW = Math.max(10, availW - 14);
            const natW = sc.scrollWidth;
            if (natW > safeW) {
                sc.style.letterSpacing = '-0.06em';
            }
        }
    }
    function scheduleFitNameSlots(scopeEl) {
        fitNameSlots(scopeEl);
        if (_fitNamesRaf) cancelAnimationFrame(_fitNamesRaf);
        _fitNamesRaf = requestAnimationFrame(() => {
            _fitNamesRaf = null;
            fitNameSlots(scopeEl);
        });
    }
    if (document.fonts && document.fonts.ready && !o27FontsLoaded) {
        document.fonts.ready.then(() => {
            o27FontsLoaded = true;
            if (currentState) applyEconovaState(currentState);
            scheduleFitNameSlots();
        });
    }

    function setQuestionAutoFit(el, text, maxHeightPx, startSize = 42, minSize = 24) {
        if (!el) return;
        const cleanText = text || '';
        let inner = el.querySelector('.o27-q-inner');
        if (!inner) {
            el.innerHTML = '';
            inner = document.createElement('span');
            inner.className = 'o27-q-inner';
            el.appendChild(inner);
        }
        if (!cleanText) {
            if (inner.textContent !== '') inner.textContent = '';
            el._o27FitKey = '';
            return;
        }
        const availW = Math.round(el.clientWidth || 0);
        const availH = Math.round(el.clientHeight > 40 ? el.clientHeight : maxHeightPx);
        const fitKey = `${cleanText}|${availW}x${availH}|${startSize}|${minSize}|${o27FontsLoaded ? 1 : 0}`;
        // Lock computed font-size per (question text + container dimensions) -> ZERO jump on grading/buzzing/score updates!
        if (el._o27FitKey === fitKey) return;
        el._o27FitKey = fitKey;

        if (inner.textContent !== cleanText) inner.textContent = cleanText;
        let sz = startSize;
        el.style.fontSize = sz + 'px';
        while ((inner.offsetHeight > availH + 2 || el.scrollHeight > availH + 2) && sz > minSize) {
            sz -= 2;
            el.style.fontSize = sz + 'px';
        }
    }

    function applyRollingScore(el, key, targetVal) {
        if (!el) return;
        const num = Number(targetVal);
        if (!Number.isFinite(num)) {
            el.textContent = String(targetVal ?? '—');
            return;
        }
        const prev = displayedScores[key];
        const updateDigits = (v) => {
            const s = String(Math.round(v));
            el.textContent = s;
            el.classList.toggle('score-4digit', s.length >= 4);
        };
        if (IS_BAKE || prev === undefined || prev === num) {
            displayedScores[key] = num;
            updateDigits(num);
            return;
        }
        if (scoreAnimRafs[key]) cancelAnimationFrame(scoreAnimRafs[key]);
        const from = prev;
        const t0 = performance.now();
        const dur = 380;
        el.classList.remove('o27-score-flash');
        void el.offsetWidth;
        el.classList.add('o27-score-flash');

        const step = (now) => {
            const k = Math.min(1, (now - t0) / dur);
            const eased = 1 - Math.pow(1 - k, 3);
            const cur = from + (num - from) * eased;
            updateDigits(cur);
            if (k < 1) {
                scoreAnimRafs[key] = requestAnimationFrame(step);
            } else {
                displayedScores[key] = num;
                updateDigits(num);
                delete scoreAnimRafs[key];
            }
        };
        scoreAnimRafs[key] = requestAnimationFrame(step);
    }

    function pkgClassSuffix(pkg, p, i, isRevealed) {
        // Strict AGENTS.md + Q6/Q10: At 0/3 (currentIndex < 0 or !isRevealed), ZERO pills highlighted!
        if (!pkg) return isRevealed ? ' active' : '';
        const ci = typeof pkg.currentIndex === 'number' ? pkg.currentIndex : -1;
        if (isRevealed && ci === i) return ' active';
        if (p && p.result === 'correct') return ' vd-res-correct';
        if (p && p.result === 'wrong') return ' vd-res-wrong';
        if (ci > i) return ' done';
        return '';
    }

    function renderDisplayMode(state, stageKind) {
        if (idleLogo) idleLogo.style.display = (stageKind === 'idle') ? 'flex' : 'none';

        if (stageKind === 'hidden' || stageKind === 'idle') {
            mainContainer.style.display = 'none';
            layoutFocus.classList.remove('visible');
            if (layoutScore) {
                layoutScore.classList.remove('visible', 'kd-active', 'o3d-kd-shared');
                layoutScore.style.display = 'none';
            }
            vdPkgOverlay.style.display = 'none';
            return;
        }

        if (stageKind === 'package') {
            mainContainer.style.display = 'none';
            layoutFocus.classList.remove('visible');
            if (layoutScore) {
                layoutScore.classList.remove('visible', 'kd-active', 'o3d-kd-shared');
                layoutScore.style.display = 'none';
            }
            const wasHidden = vdPkgOverlay.style.display !== 'flex';
            const pkgTitle = '<div id="vdPkgTitle" style="font-size:52px; font-weight:800; height:64px; line-height:64px; letter-spacing:5px; color:var(--o3d-gold, #fbbf24); text-transform:uppercase; text-shadow:0 4px 20px rgba(0,0,0,0.6);">CHỌN GÓI CÂU HỎI</div>';
            const nextHtml = pkgTitle + buildPackageStageHtml(state);
            if (vdPkgOverlay.dataset.lastHtml !== nextHtml) {
                vdPkgOverlay.dataset.lastHtml = nextHtml;
                vdPkgOverlay.innerHTML = nextHtml;
            }
            if (wasHidden && !IS_BAKE && !window.__o27SkipNextEntrance) {
                vdPkgOverlay.classList.remove('o27-pkg-outro');
                vdPkgOverlay.classList.add('o27-pkg-intro');
                if (document.documentElement.classList.contains('o3d-hud-on')) {
                    vdPkgOverlay.querySelectorAll('.vd-pkg-num, .vd-pkg-unit, #vdPkgTitle, .vd-pkg-dots, .o27-mode1-cells').forEach(n => {
                        n.style.opacity = '0';
                    });
                }
            } else if (window.__o27SkipNextEntrance) {
                vdPkgOverlay.classList.remove('o27-pkg-intro', 'o27-pkg-outro');
                vdPkgOverlay.querySelectorAll('.vd-pkg-num, .vd-pkg-unit, #vdPkgTitle, .vd-pkg-dots, .o27-mode1-cells').forEach(n => {
                    n.style.opacity = '';
                });
            }
            vdPkgOverlay.style.display = 'flex';
            return;
        }

        if (stageKind === 'tiebreak' && layoutScore) {
            vdPkgOverlay.style.display = 'none';
            layoutFocus.classList.remove('visible');
            layoutFocus.style.display = 'none';
            mainContainer.style.display = 'block';
            layoutScore.style.display = '';
            layoutScore.classList.add('kd-active', 'visible', 'o3d-kd-shared');
            const lsShell = layoutScore.querySelector('.o3d-stage-shell');
            if (lsShell) {
                lsShell.classList.remove('o3d-has-active');
                lsShell.classList.add('o3d-kd-shared');
            }

            const q = state.currentQuestion || {};
            const tb = state.tieBreak || {};
            const teams = getEffectiveTeams(state);
            const elimIds = Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
            const isRevealed = Boolean(q.active && !q.isHidden);
            const tbNum = Number(q.tieBreakNumber) || 1;

            const lsCenterCap = document.getElementById('lsCenterCap');
            if (lsCenterCap) lsCenterCap.textContent = `CÂU HỎI PHỤ • CÂU ${tbNum}`;
            const lsSharedCap = document.getElementById('lsSharedCap');
            if (lsSharedCap) lsSharedCap.textContent = `CÂU HỎI PHỤ #${tbNum}`;
            const lsScoreCap = document.getElementById('lsScoreCap');
            if (lsScoreCap) lsScoreCap.textContent = `CÂU ${tbNum}`;

            const lsTeams = document.getElementById('lsTeams');
            if (lsTeams && teams.length > 0) {
                const cols = teams.length <= 4 ? teams.length : Math.ceil(teams.length / 2);
                lsTeams.style.display = 'grid';
                lsTeams.style.setProperty('--team-cols', String(cols));
                lsTeams.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
                lsTeams.classList.toggle('multi-row', teams.length >= 5);

                const existing = lsTeams.querySelectorAll('.ls-card');
                if (existing.length !== teams.length) {
                    lsTeams.innerHTML = teams.map(t => `<div class="ls-card" data-t="${t.id}">
                        <div class="name-slot card-name-wrap"><span class="name-text card-name"></span></div>
                        <div class="card-school"></div>
                        <div class="card-score score-slot"></div>
                    </div>`).join('');
                }
                const cards = lsTeams.querySelectorAll('.ls-card');
                teams.forEach((t, idx) => {
                    const card = cards[idx];
                    if (!card) return;
                    card.dataset.t = String(t.id);
                    const isWinner = tb.winnerTeamId != null && Number(t.id) === Number(tb.winnerTeamId);
                    const isBuz = (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) || isWinner;
                    const isElim = elimIds.includes(Number(t.id));
                    card.className = 'ls-card' + (isBuz ? ' buzzed' : '') + (isElim ? ' tb-eliminated' : '') + (isWinner ? ' winner' : '');
                    const nameEl = card.querySelector('.card-name');
                    if (nameEl) nameEl.textContent = t.name;
                    const scoreEl = card.querySelector('.card-score');
                    applyRollingScore(scoreEl, `tb_d_${t.id}`, t.score ?? 0);
                });
            }

            const lsQArea = document.getElementById('lsQuestionArea');
            const lsQText = document.getElementById('lsQText');
            if (lsQArea) {
                lsQArea.classList.remove('o3d-q-hidden', 'kd-standby');
                lsQArea.style.display = 'flex';
                lsQArea.classList.add('kd-active', 'visible');
            }
            if (lsQText) {
                setQuestionAutoFit(lsQText, isRevealed ? (q.text || '') : '', 390, 42, 24);
            }
            scheduleFitNameSlots(layoutScore);
            return;
        }

        if (layoutScore) {
            layoutScore.classList.remove('visible', 'kd-active', 'o3d-kd-shared');
            layoutScore.style.display = 'none';
        }
        vdPkgOverlay.style.display = 'none';
        mainContainer.style.display = 'block';
        layoutFocus.style.display = '';
        layoutFocus.classList.add('visible');

        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const tb = state.tieBreak || {};
        const isTB = Boolean(tb.active && q.isTieBreak);
        const teams = getEffectiveTeams(state);
        const elimIds = isTB && Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
        const isRevealed = Boolean(q.active && !q.isHidden);
        const mainTeamId = state.bakeNeutral
            ? null
            : (isTB ? null : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0])));
        const activeTeam = teams.find(t => Number(t.id) === Number(mainTeamId));
        const tiedLeaderScore = teams.length > 0 ? Math.max(...teams.map(t => Number(t.score) || 0)) : 0;
        const pkgs = (pkg && Array.isArray(pkg.questions)) ? pkg.questions : (q.active ? [{ points: q.points || 10 }] : []);

        const isSinglePkg = pkgs.length === 1;
        for (let i = 0; i < 5; i++) {
            const p = pkgs[i];
            const el = document.getElementById('lfPkg' + i);
            if (el) {
                el.style.display = p ? '' : 'none';
                if (p) {
                    el.textContent = isSinglePkg ? `${p.points} ĐIỂM` : p.points;
                    el.className = 'lf-pkg' + (isSinglePkg ? ' single-pts' : '') + pkgClassSuffix(pkg, p, i, isRevealed);
                }
            }
        }

        function applyCapDensity(el, count) {
            if (!el) return;
            el.classList.remove('pkg-dense-1', 'pkg-dense-2', 'pkg-wrap-2', 'pkg-single');
            if (count === 1) {
                el.classList.add('pkg-single');
            } else if (count >= 8) {
                el.classList.add('pkg-wrap-2');
                el.style.setProperty('--pkg-cols', String(Math.ceil(count / 2)));
            } else if (count >= 6) {
                el.classList.add('pkg-dense-2');
            } else if (count >= 4) {
                el.classList.add('pkg-dense-1');
            }
        }

        const capPillsHtml = (q && q.isTieBreak)
            ? `<span class="o3d-cap-tiebreak">CÂU HỎI PHỤ #${q.tieBreakNumber || 1}</span>`
            : pkgs.map((p, i) => `<span class="o3d-cap-pkg${isSinglePkg ? ' single-pts' : ''}${pkgClassSuffix(pkg, p, i, isRevealed)}">${isSinglePkg ? `${p.points} ĐIỂM` : p.points}</span>`).join('');
        const lfCenterCap = document.getElementById('lfCenterCap');
        if (lfCenterCap) {
            if (lfCenterCap.dataset.lastHtml !== capPillsHtml) {
                lfCenterCap.dataset.lastHtml = capPillsHtml;
                lfCenterCap.innerHTML = capPillsHtml;
            }
            applyCapDensity(lfCenterCap, pkgs.length);
        }
        const lfScoreCap = document.getElementById('lfScoreCap');
        if (lfScoreCap) {
            if (lfScoreCap.dataset.lastHtml !== capPillsHtml) {
                lfScoreCap.dataset.lastHtml = capPillsHtml;
                lfScoreCap.innerHTML = capPillsHtml;
            }
            applyCapDensity(lfScoreCap, pkgs.length);
        }

        const lfBottomBar = document.getElementById('lfBottomBar');
        const lfTopbar = document.getElementById('lfTopbar');
        if (lfBottomBar && teams.length > 0) {
            const cols = teams.length <= 4 ? teams.length : Math.ceil(teams.length / 2);
            lfBottomBar.style.setProperty('--team-cols', String(cols));
            lfBottomBar.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
            if (lfTopbar) lfTopbar.classList.toggle('multi-row', teams.length >= 5);

            // Reuse existing card DOM nodes when team count matches so rolling score animations run smoothly!
            const existingCards = lfBottomBar.querySelectorAll('.lf-bb-card');
            if (existingCards.length !== teams.length) {
                lfBottomBar.innerHTML = teams.map(t => `<div class="lf-bb-card" data-t="${t.id}">
                    <div class="name-slot"><span class="name-text lf-bb-name"></span></div>
                    <div class="lf-bb-score score-slot"></div>
                </div>`).join('');
            }
            const cards = lfBottomBar.querySelectorAll('.lf-bb-card');
            teams.forEach((t, idx) => {
                const card = cards[idx];
                if (!card) return;
                card.dataset.t = String(t.id);
                const isAct = mainTeamId != null && Number(t.id) === Number(mainTeamId);
                const isWinner = isTB && tb.winnerTeamId != null && Number(t.id) === Number(tb.winnerTeamId);
                const isBuz = (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) || isWinner;
                const isElim = isTB && elimIds.includes(Number(t.id));
                card.className = 'lf-bb-card' + (isAct ? ' active' : '') + (isBuz ? ' buzzed' : '') + (isElim ? ' tb-eliminated' : '');
                const nameEl = card.querySelector('.lf-bb-name');
                if (nameEl) nameEl.textContent = t.name;
                const scoreEl = card.querySelector('.lf-bb-score');
                applyRollingScore(scoreEl, `d_${t.id}`, t.score ?? 0);
            });
        }

        const lfShell = document.querySelector('#layoutFocus .o3d-stage-shell');
        if (lfShell) lfShell.classList.toggle('o3d-has-active', Boolean(activeTeam));

        const curPts = isRevealed && q.points ? q.points : (pkgs[0]?.points || 10);
        const lfMainPill = document.getElementById('lfMainScorePill');
        const lfMainVal = document.getElementById('lfMainScoreVal');
        if (lfMainPill) lfMainPill.textContent = isTB ? `CÂU PHỤ #${q.tieBreakNumber || 1}` : (isRevealed ? `${curPts} ĐIỂM` : '');
        if (lfMainVal) applyRollingScore(lfMainVal, 'd_main', isTB ? tiedLeaderScore : (activeTeam ? (activeTeam.score ?? 0) : '—'));

        const hopeActive = Boolean(q.isHopeStar);
        const lfStar = document.getElementById('lfHopeStar');
        if (lfStar) {
            lfStar.style.display = hopeActive ? 'flex' : 'none';
            syncHopeStarCanvas(lfStar, hopeActive);
        }

        const qArea = document.getElementById('lfQArea');
        const qEl = document.getElementById('lfQText');
        if (qArea) {
            qArea.style.display = 'flex';
            qArea.classList.toggle('has-hope-star', hopeActive);
        }
        if (qEl) {
            setQuestionAutoFit(qEl, isRevealed ? (q.text || '') : '', 390, 42, 24);
        }
        scheduleFitNameSlots(layoutFocus);
    }

    function renderOverlayMode(state, stageKind) {
        if (idleLogo) idleLogo.style.display = 'none';

        if (stageKind === 'hidden' || stageKind === 'idle') {
            mainContainer.style.display = 'none';
            ovVD.style.display = 'none';
            ovVD.classList.remove('ov-visible');
            if (ovKD) {
                ovKD.style.display = 'none';
                ovKD.classList.remove('ov-visible');
            }
            ovVdPackage.style.display = 'none';
            return;
        }

        mainContainer.style.display = 'block';

        if (stageKind === 'package') {
            ovVD.style.display = 'none';
            ovVD.classList.remove('ov-visible');
            if (ovKD) {
                ovKD.style.display = 'none';
                ovKD.classList.remove('ov-visible');
            }
            const wasHidden = ovVdPackage.style.display !== 'flex';
            const nextHtml = buildPackageStageHtml(state);
            if (ovVdPackage.dataset.lastHtml !== nextHtml) {
                ovVdPackage.dataset.lastHtml = nextHtml;
                ovVdPackage.innerHTML = nextHtml;
            }
            if (wasHidden && !IS_BAKE && !window.__o27SkipNextEntrance) {
                ovVdPackage.classList.remove('o27-pkg-outro');
                ovVdPackage.classList.add('o27-pkg-intro');
                if (document.documentElement.classList.contains('o3d-hud-on')) {
                    ovVdPackage.querySelectorAll('.vd-pkg-num, .vd-pkg-unit, #vdPkgTitle, .vd-pkg-dots, .o27-mode1-cells').forEach(n => {
                        n.style.opacity = '0';
                    });
                }
            } else if (window.__o27SkipNextEntrance) {
                ovVdPackage.classList.remove('o27-pkg-intro', 'o27-pkg-outro');
                ovVdPackage.querySelectorAll('.vd-pkg-num, .vd-pkg-unit, #vdPkgTitle, .vd-pkg-dots, .o27-mode1-cells').forEach(n => {
                    n.style.opacity = '';
                });
            }
            ovVdPackage.style.display = 'flex';
            return;
        }

        if (stageKind === 'tiebreak' && ovKD) {
            ovVdPackage.style.display = 'none';
            ovVD.style.display = 'none';
            ovVD.classList.remove('ov-visible');
            ovKD.style.display = 'block';
            ovKD.classList.add('ov-visible');

            const q = state.currentQuestion || {};
            const tb = state.tieBreak || {};
            const teams = getEffectiveTeams(state);
            const elimIds = Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
            const isRevealed = Boolean(q.active && !q.isHidden);
            const tbNum = Number(q.tieBreakNumber) || 1;

            const kdRailWrap = document.getElementById('ovKdRailWrap');
            const kdQBox = document.getElementById('ovKdQBox');
            if (kdRailWrap) {
                kdRailWrap.classList.add('visible', 'o3d-kd-shared');
                kdRailWrap.classList.remove('o3d-has-active');
                kdRailWrap.classList.toggle('ov-multi-team', teams.length >= 5);
            }
            if (kdQBox) kdQBox.classList.add('visible');

            const ovKdCenterCap = document.getElementById('ovKdCenterCap');
            if (ovKdCenterCap) ovKdCenterCap.textContent = `CÂU HỎI PHỤ • CÂU ${tbNum}`;
            const ovKdSharedCap = document.getElementById('ovKdSharedCap');
            if (ovKdSharedCap) ovKdSharedCap.textContent = `CÂU HỎI PHỤ #${tbNum}`;
            const ovKdScoreCap = document.getElementById('ovKdScoreCap');
            if (ovKdScoreCap) ovKdScoreCap.textContent = `CÂU ${tbNum}`;

            const chipsGrid = document.getElementById('ovKdChipsGrid');
            const scoresRow = document.getElementById('ovKdScores');
            if (chipsGrid && teams.length > 0) {
                const cols = teams.length <= 4 ? teams.length : Math.ceil(teams.length / 2);
                chipsGrid.style.setProperty('--team-count', String(teams.length));
                chipsGrid.style.setProperty('--team-cols', String(cols));
                if (scoresRow) scoresRow.classList.toggle('multi-row', teams.length >= 5);

                const existingChips = chipsGrid.querySelectorAll('.ov-score-chip');
                if (existingChips.length !== teams.length) {
                    chipsGrid.innerHTML = teams.map(t => `<div class="ov-score-chip" data-t="${t.id}">
                        <div class="name-slot card-name-wrap"><span class="name-text ov-chip-name"></span></div>
                        <span class="ov-chip-score score-slot"></span>
                    </div>`).join('');
                }
                const chips = chipsGrid.querySelectorAll('.ov-score-chip');
                teams.forEach((t, idx) => {
                    const chip = chips[idx];
                    if (!chip) return;
                    chip.dataset.t = String(t.id);
                    const isWinner = tb.winnerTeamId != null && Number(t.id) === Number(tb.winnerTeamId);
                    const isBuz = (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) || isWinner;
                    const isElim = elimIds.includes(Number(t.id));
                    chip.className = 'ov-score-chip' + (isBuz ? ' buzzed' : '') + (isElim ? ' tb-eliminated' : '') + (isWinner ? ' winner' : '');
                    const nameEl = chip.querySelector('.ov-chip-name');
                    if (nameEl) nameEl.textContent = t.name;
                    const scoreEl = chip.querySelector('.ov-chip-score');
                    applyRollingScore(scoreEl, `tb_o_${t.id}`, t.score ?? 0);
                });
            }

            const ovKdQText = document.getElementById('ovKdQText');
            if (ovKdQText) {
                setQuestionAutoFit(ovKdQText, isRevealed ? (q.text || '') : '', 148, 28, 18);
            }
            scheduleFitNameSlots(ovKD);
            return;
        }

        if (ovKD) {
            ovKD.style.display = 'none';
            ovKD.classList.remove('ov-visible');
        }
        ovVdPackage.style.display = 'none';
        ovVD.style.display = 'block';
        ovVD.classList.add('ov-visible');

        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const tb = state.tieBreak || {};
        const isTB = Boolean(tb.active && q.isTieBreak);
        const teams = getEffectiveTeams(state);
        const elimIds = isTB && Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
        const isRevealed = Boolean(q.active && !q.isHidden);
        const mainTeamId = state.bakeNeutral
            ? null
            : (isTB ? null : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0])));
        const activeTeam = teams.find(t => Number(t.id) === Number(mainTeamId));
        const tiedLeaderScore = teams.length > 0 ? Math.max(...teams.map(t => Number(t.score) || 0)) : 0;
        const pkgs = (pkg && Array.isArray(pkg.questions)) ? pkg.questions : (q.active ? [{ points: q.points || 10 }] : []);

        const railWrap = document.getElementById('ovVdRailWrap');
        const qBox = document.getElementById('ovVdQBox');
        if (railWrap) {
            railWrap.classList.add('visible');
            railWrap.classList.toggle('o3d-has-active', Boolean(activeTeam));
            railWrap.classList.toggle('ov-multi-team', teams.length >= 5);
        }
        if (qBox) qBox.classList.add('visible');

        const chipsGrid = document.getElementById('ovVdChipsGrid');
        const scoresRow = document.getElementById('ovVdScores');
        if (chipsGrid && teams.length > 0) {
            const cols = teams.length <= 4 ? teams.length : Math.ceil(teams.length / 2);
            chipsGrid.style.setProperty('--team-count', String(teams.length));
            chipsGrid.style.setProperty('--team-cols', String(cols));
            if (scoresRow) scoresRow.classList.toggle('multi-row', teams.length >= 5);

            const existingChips = chipsGrid.querySelectorAll('.ov-score-chip');
            if (existingChips.length !== teams.length) {
                chipsGrid.innerHTML = teams.map(t => `<div class="ov-score-chip" data-t="${t.id}">
                    <div class="name-slot card-name-wrap"><span class="name-text ov-chip-name"></span></div>
                    <span class="ov-chip-score score-slot"></span>
                </div>`).join('');
            }
            const chips = chipsGrid.querySelectorAll('.ov-score-chip');
            teams.forEach((t, idx) => {
                const chip = chips[idx];
                if (!chip) return;
                chip.dataset.t = String(t.id);
                const isAct = mainTeamId != null && Number(t.id) === Number(mainTeamId);
                const isWinner = isTB && tb.winnerTeamId != null && Number(t.id) === Number(tb.winnerTeamId);
                const isBuz = (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) || isWinner;
                const isElim = isTB && elimIds.includes(Number(t.id));
                chip.className = 'ov-score-chip' + (isAct ? ' active' : '') + (isBuz ? ' buzzed' : '') + (isElim ? ' tb-eliminated' : '');
                const nameEl = chip.querySelector('.ov-chip-name');
                if (nameEl) nameEl.textContent = t.name;
                const scoreEl = chip.querySelector('.ov-chip-score');
                applyRollingScore(scoreEl, `o_${t.id}`, t.score ?? 0);
            });
        }

        const isSingleOvPkg = pkgs.length === 1;
        const ovCapHtml = (q && q.isTieBreak)
            ? `<span class="o3d-cap-tiebreak">CÂU HỎI PHỤ #${q.tieBreakNumber || 1}</span>`
            : pkgs.map((p, i) => `<span class="o3d-cap-pkg${isSingleOvPkg ? ' single-pts' : ''}${pkgClassSuffix(pkg, p, i, isRevealed)}">${isSingleOvPkg ? `${p.points} ĐIỂM` : p.points}</span>`).join('');
        function applyOvCapDensity(el) {
            if (!el) return;
            el.classList.remove('pkg-dense-1', 'pkg-dense-2', 'pkg-wrap-2', 'pkg-single');
            if (!(q && q.isTieBreak)) {
                if (pkgs.length === 1) {
                    el.classList.add('pkg-single');
                } else if (pkgs.length >= 8) {
                    el.classList.add('pkg-wrap-2');
                    el.style.setProperty('--pkg-cols', String(Math.ceil(pkgs.length / 2)));
                } else if (pkgs.length >= 6) {
                    el.classList.add('pkg-dense-2');
                } else if (pkgs.length >= 4) {
                    el.classList.add('pkg-dense-1');
                }
            }
        }
        const ovPkgRow = document.getElementById('ovVdPkgs') || document.getElementById('ovVdPkgRow') || document.querySelector('#ovVD .ov-vd-pkgs, #ovVD .ov-vd-pkg-row');
        if (ovPkgRow) {
            const ovPkgRowHtml = (q && q.isTieBreak)
                ? `<div class="ov-vd-tiebreak">CÂU HỎI PHỤ #${q.tieBreakNumber || 1}</div>`
                : pkgs.map((p, i) => `<div class="ov-vd-pkg${isSingleOvPkg ? ' single-pts' : ''}${pkgClassSuffix(pkg, p, i, isRevealed)}">${isSingleOvPkg ? `${p.points} ĐIỂM` : p.points}</div>`).join('');
            if (ovPkgRow.dataset.lastHtml !== ovPkgRowHtml) {
                ovPkgRow.dataset.lastHtml = ovPkgRowHtml;
                ovPkgRow.innerHTML = ovPkgRowHtml;
            }
            applyOvCapDensity(ovPkgRow);
        }
        const ovVdCenterCap = document.getElementById('ovVdCenterCap');
        if (ovVdCenterCap) {
            if (ovVdCenterCap.dataset.lastHtml !== ovCapHtml) {
                ovVdCenterCap.dataset.lastHtml = ovCapHtml;
                ovVdCenterCap.innerHTML = ovCapHtml;
            }
            applyOvCapDensity(ovVdCenterCap);
        }
        const ovVdCap = document.getElementById('ovVdScoreCap');
        if (ovVdCap) {
            if (ovVdCap.dataset.lastHtml !== ovCapHtml) {
                ovVdCap.dataset.lastHtml = ovCapHtml;
                ovVdCap.innerHTML = ovCapHtml;
            }
            applyOvCapDensity(ovVdCap);
        }

        const ovVal = document.getElementById('ovVdMainScoreVal');
        if (ovVal) applyRollingScore(ovVal, 'o_main', isTB ? tiedLeaderScore : (activeTeam ? (activeTeam.score ?? 0) : '—'));

        const hopeActive = Boolean(q.isHopeStar);
        const ovStar = document.getElementById('ovVdHopeStar');
        if (ovStar) {
            ovStar.style.display = hopeActive ? 'flex' : 'none';
            syncHopeStarCanvas(ovStar, hopeActive);
        }

        const ovQText = document.getElementById('ovVdQText');
        if (ovQText) {
            setQuestionAutoFit(ovQText, isRevealed ? (q.text || '') : '', 148, 28, 18);
        }
        scheduleFitNameSlots(ovVD);
    }

    function renderStage(state, stageKind, opts = {}) {
        const prevKind = currentStageKind;
        const preserveForOverlay = Boolean(opts && opts.preserveForOverlay);
        const returningFromSuspension = Boolean(
            prevKind === 'hidden' &&
            suspendedStageKind &&
            stageKind === suspendedStageKind &&
            (stageKind === 'package' || stageKind === 'question' || stageKind === 'tiebreak')
        );
        const skipEntrance = Boolean((opts && opts.skipEntrance) || returningFromSuspension);
        if (stageKind !== 'hidden') {
            suspendedStageKind = null;
        }
        const stageChanged = prevKind !== stageKind;
        currentStageKind = stageKind;
        if (stageChanged && stageKind === 'package') {
            outroCompletedForStage = false;
        }

        const o27Theme = mapThemeName(state.settings?.theme);
        const engineType = resolveEngineMode(state);
        ensureEngine(engineType, o27Theme);

        // Pre-hide point badge caps BEFORE revealing question/tiebreak DOM so badges NEVER flash at t=0ms!
        // Tuyệt đối KHÔNG ẩn cap hay replay animation khi vừa đóng Video / Bảng điểm tổng / QR!
        if (stageChanged && !skipEntrance && engineType === 'realtime3d' && !IS_BAKE && (stageKind === 'question' || stageKind === 'tiebreak')) {
            document.querySelectorAll('.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap, .ov-vd-pkgs').forEach(el => {
                el.classList.add('o3d-cap-text-hidden');
            });
        }

        window.__o27SkipNextEntrance = skipEntrance;
        if (IS_OVERLAY) renderOverlayMode(state, stageKind);
        else renderDisplayMode(state, stageKind);
        window.__o27SkipNextEntrance = false;

        if (!preserveForOverlay && stageKind !== 'question' && stageKind !== 'tiebreak' && (timerRunning || timerProgress > 0)) {
            stopCountdown();
        }

        if (engineType === 'realtime3d' && olympia3D) {
            if (preserveForOverlay && stageKind === 'hidden') {
                // Đang mở Video / Bảng điểm / QR: tạm dừng render 3D mà KHÔNG reset round về 'setup' (giữ nguyên bộ nhớ entrance!)
                if (typeof olympia3D.stop === 'function') olympia3D.stop();
                return;
            }
            const mapped = buildMappedO27State(state, stageKind);
            if (skipEntrance) {
                olympia3D.updateFromState(mapped);
                if (typeof olympia3D.skipEntranceSettled === 'function') {
                    olympia3D.skipEntranceSettled();
                }
                document.querySelectorAll('.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap, .ov-vd-pkgs').forEach(el => {
                    el.classList.remove('o3d-cap-text-hidden');
                });
            } else if (stageChanged && !IS_BAKE && (stageKind === 'package' || stageKind === 'question' || stageKind === 'tiebreak')) {
                if (typeof olympia3D.clearEntranceMemory === 'function') {
                    olympia3D.clearEntranceMemory(stageKind === 'tiebreak' ? 'cauphu|' : 'vd|');
                }
                const beforeEnterMs = olympia3D.enterStartMs || 0;
                olympia3D.updateFromState(mapped);
                if (typeof olympia3D.triggerEntrance === 'function' && (olympia3D.enterStartMs || 0) === beforeEnterMs) {
                    olympia3D.triggerEntrance();
                }
            } else {
                olympia3D.updateFromState(mapped);
            }
            olympia3D.renderNow(true);
            if (timerProgress > 0.001 && !timerRunning && (stageKind === 'question' || stageKind === 'tiebreak')) {
                renderTimerProgress(timerProgress, false);
            }
        } else {
            const effTeams = getEffectiveTeams(state);
            const tc = Math.max(2, Math.min(6, effTeams.length || 4));
            setWebmClip(o27Theme, stageKind, state.settings?.v4CustomMedia, tc, stageChanged && !skipEntrance);
            updatePlateSprites(o27Theme, stageKind, state);
            if ((stageKind === 'question' || stageKind === 'tiebreak') && (timerRunning || timerProgress > 0)) {
                positionWebmTimerBeam();
            }
        }
    }

    function applyEconovaState(state) {
        if (!state) return;
        currentState = state;

        const qObj = state.currentQuestion || {};
        const qSig = qObj.active ? `${qObj.isTieBreak ? ('TB' + (qObj.tieBreakNumber || 1)) : (qObj.points || 0)}|${qObj.idx ?? ''}|${qObj.text || ''}` : '';
        if (qSig !== lastQuestionSig) {
            if (lastQuestionSig !== '' || !qObj.active) {
                stopCountdown();
            }
            lastQuestionSig = qSig;
        }

        // Only pause when question is resolved/graded; during 5s buzzer window keep running to 100% even after someone buzzes!
        if (typeof state.serverNow === 'number') {
            serverClockOffsetMs = state.serverNow - Date.now();
        }
        if (timerRunning && state.currentQuestion && state.currentQuestion.resolved) {
            pauseCountdown();
        }
        // TM1.A: Server-Authoritative Tie-Break timer reconciliation (handles tab switch / F5 / pause sync with ZERO backward jump!)
        if (state.tieBreak && state.tieBreak.active && qObj.active && qObj.isTieBreak) {
            const tb = state.tieBreak;
            const totalMs = Number(tb.durationMs) || 15000;
            if (!tb.timerRunning) {
                const remMs = (typeof tb.remainingMs === 'number') ? Math.max(0, Math.min(totalMs, tb.remainingMs)) : totalMs;
                const srvP = Math.max(0, Math.min(1, (totalMs - remMs) / totalMs));
                if (remMs >= totalMs - 10) {
                    if (timerRunning || timerProgress > 0.001) stopCountdown();
                } else if (timerRunning) {
                    timerIsBuzzer = true;
                    pauseCountdown(srvP);
                } else if (srvP > timerProgress + 0.005 || (timerProgress - srvP) >= 0.20) {
                    // Chỉ đồng bộ tiến lên (hoặc reset mạnh), TUYỆT ĐỐI không kéo lùi vài ms sau khi đã pause!
                    timerIsBuzzer = true;
                    pauseCountdown(srvP);
                }
            } else if (tb.timerEndTime && !timerRunning) {
                const estServerNow = Date.now() + serverClockOffsetMs;
                const remMs = Math.max(0, Math.min(totalMs, tb.timerEndTime - estServerNow));
                const startP = Math.max(0, Math.min(0.999, (totalMs - remMs) / totalMs));
                if (remMs > 10) {
                    startCountdown(remMs / 1000, true, startP);
                } else {
                    timerIsBuzzer = true;
                    pauseCountdown(1);
                }
            }
        }

        if (state.showOverallScoreboard || state.showQRCode || state.isVideoPlaying || state.activeRound === 1) {
            if (inOutro) {
                clearTimeout(outroTimer);
                inOutro = false;
                outroCompletedForStage = true;
            }
            if (currentStageKind === 'package' || currentStageKind === 'question' || currentStageKind === 'tiebreak') {
                suspendedStageKind = currentStageKind;
            }
            renderStage(state, 'hidden', { preserveForOverlay: true });
            return;
        }

        const pkg = state.lockedPackage;
        const q = state.currentQuestion || {};

        // AGENTS.md rule: hold selection grid for 1s after lockPackage, then 3D outro -> reveal Question Monolith
        if (pkg && pkg.lockedAt && pkg.lockedAt !== lastLockedAt) {
            lastLockedAt = pkg.lockedAt;
            const isFresh = !q.active && (Date.now() - Number(pkg.lockedAt) < 4000);
            if (isFresh && !IS_BAKE) {
                hasHydratedInitialState = true;
                clearTimeout(lockHoldTimer);
                clearTimeout(outroTimer);
                inLockHold = true;
                inLockHoldAt = Date.now();
                inOutro = false;
                inOutroAt = 0;
                outroCompletedForStage = false;
                renderStage(state, 'package');

                lockHoldTimer = setTimeout(() => {
                    inLockHold = false;
                    inLockHoldAt = 0;
                    inOutro = true;
                    inOutroAt = Date.now();
                    const pkgHost = IS_OVERLAY ? ovVdPackage : vdPkgOverlay;
                    if (pkgHost) { pkgHost.classList.remove('o27-pkg-intro'); pkgHost.classList.add('o27-pkg-outro'); }
                    if (olympia3D && typeof olympia3D.triggerVdPkgOutro === 'function') {
                        olympia3D.triggerVdPkgOutro(600);
                    }
                    outroTimer = setTimeout(() => {
                        inOutro = false;
                        inOutroAt = 0;
                        outroCompletedForStage = true;
                        if (pkgHost) {
                            pkgHost.style.display = 'none';
                            pkgHost.classList.remove('o27-pkg-outro');
                        }
                        if (currentState) applyEconovaState(currentState);
                    }, 620);
                }, 1000);
                return;
            }
        }

        if (!pkg) {
            lastLockedAt = null;
            if (inLockHold) {
                clearTimeout(lockHoldTimer);
                inLockHold = false;
                inLockHoldAt = 0;
            }
        }

        // Anti-freeze watchdog: never let background-tab timer throttling wedge inOutro/inLockHold > 2.6s!
        const nowGuard = Date.now();
        if (inOutro && inOutroAt > 0 && (nowGuard - inOutroAt) > 2600) {
            clearTimeout(outroTimer);
            inOutro = false;
            inOutroAt = 0;
            outroCompletedForStage = true;
            const pkgHostGuard = IS_OVERLAY ? ovVdPackage : vdPkgOverlay;
            if (pkgHostGuard) { pkgHostGuard.style.display = 'none'; pkgHostGuard.classList.remove('o27-pkg-outro'); }
        }
        if (inLockHold && inLockHoldAt > 0 && (nowGuard - inLockHoldAt) > 2600) {
            clearTimeout(lockHoldTimer);
            inLockHold = false;
            inLockHoldAt = 0;
        }

        if (inOutro) {
            // Outro animation is already running — do not re-render package DOM mid-close!
            return;
        }

        if (inLockHold) {
            renderStage(state, 'package');
            return;
        }

        const shouldShowPkg = Boolean(state.isGridVisibleOnOverlay && !pkg && !q.active);
        // Mode 1 / hideOverlayGrid smooth synchronized package Outro (cards + question grid fold together!)
        if (!shouldShowPkg && currentStageKind === 'package' && !outroCompletedForStage && !IS_BAKE) {
            clearTimeout(outroTimer);
            inOutro = true;
            inOutroAt = Date.now();
            const pkgHost = IS_OVERLAY ? ovVdPackage : vdPkgOverlay;
            if (pkgHost) { pkgHost.classList.remove('o27-pkg-intro'); pkgHost.classList.add('o27-pkg-outro'); }
            if (olympia3D && typeof olympia3D.triggerVdPkgOutro === 'function') {
                olympia3D.triggerVdPkgOutro(520);
            }
            outroTimer = setTimeout(() => {
                inOutro = false;
                inOutroAt = 0;
                outroCompletedForStage = true;
                if (pkgHost) {
                    pkgHost.style.display = 'none';
                    pkgHost.classList.remove('o27-pkg-outro');
                }
                if (currentState) applyEconovaState(currentState);
            }, 540);
            return;
        }

        if (shouldShowPkg) {
            outroCompletedForStage = false;
            const snapInit = !hasHydratedInitialState;
            hasHydratedInitialState = true;
            renderStage(state, 'package', snapInit ? { skipEntrance: true } : {});
            return;
        }

        if (q.active && q.isTieBreak) {
            const snapInit = !hasHydratedInitialState;
            hasHydratedInitialState = true;
            renderStage(state, 'tiebreak', snapInit ? { skipEntrance: true } : {});
            return;
        }

        if (pkg || q.active) {
            const snapInit = !hasHydratedInitialState;
            hasHydratedInitialState = true;
            renderStage(state, 'question', snapInit ? { skipEntrance: true } : {});
            return;
        }

        hasHydratedInitialState = true;
        renderStage(state, 'idle');
    }

    function positionWebmTimerBeam() {
        if (!timerBeamWrap) return false;
        const timers = spriteManifest && spriteManifest.timers;
        const isTB = currentStageKind === 'tiebreak';
        const tbKey = `${activeO27Theme}_${MODE}_tb`;
        const vdKey = `${activeO27Theme}_${MODE}`;
        const rect = timers && ((isTB && timers[tbKey]) || timers[vdKey]);
        if (rect) {
            timerBeamWrap.style.left = (rect.x * 100) + '%';
            timerBeamWrap.style.top = (rect.y * 100) + '%';
            timerBeamWrap.style.width = (rect.w * 100) + '%';
            timerBeamWrap.style.height = (rect.h * 100) + '%';
            return true;
        }
        // Fallback exact math matching olympia3d-scene.js pedestal trough
        const qBox = document.getElementById(IS_OVERLAY ? (isTB ? 'ovKdQBox' : 'ovVdQBox') : (isTB ? 'lsQuestionArea' : 'lfQArea'));
        if (!qBox || !mediaStage) return false;
        const sr = mediaStage.getBoundingClientRect();
        const qr = qBox.getBoundingClientRect();
        if (sr.width <= 0 || qr.width <= 0) return false;
        const ratioW = IS_OVERLAY ? 0.78 : 0.72;
        const wFrac = (qr.width * ratioW) / sr.width;
        const cxFrac = ((qr.left + qr.width * 0.5) - sr.left) / sr.width;
        const hFrac = (IS_OVERLAY ? 10 : 12) / 1080;
        const bottomFrac = (qr.bottom - sr.top) / sr.height;
        const yFrac = bottomFrac - (IS_OVERLAY ? 0.011 : 0.014);
        timerBeamWrap.style.left = ((cxFrac - wFrac * 0.5) * 100) + '%';
        timerBeamWrap.style.top = (yFrac * 100) + '%';
        timerBeamWrap.style.width = (wFrac * 100) + '%';
        timerBeamWrap.style.height = (hFrac * 100) + '%';
        return true;
    }

    function buildCrimsonTicksBg(segCount) {
        if (!timerBeamTicks) return;
        const n = Math.max(2, Math.min(36, segCount));
        const pct = (100 / n).toFixed(4);
        timerBeamTicks.style.backgroundImage = `repeating-linear-gradient(90deg, transparent 0, transparent calc(${pct}% - 2px), rgba(38, 2, 10, 0.72) calc(${pct}% - 2px), rgba(38, 2, 10, 0.72) ${pct}%)`;
    }

    function renderTimerProgress(p, running) {
        const clamped = Math.max(0, Math.min(1, Number(p) || 0));
        timerProgress = clamped;
        const hasBar = clamped > 0.001;

        if (activeEngine === 'realtime3d' && olympia3D && typeof olympia3D.setExternalTimer === 'function') {
            olympia3D.setExternalTimer({
                active: running || hasBar,
                running: Boolean(running),
                progress: clamped,
                segments: timerSegments,
                isBuzzer: timerIsBuzzer
            });
        } else if (timerBeamWrap && timerBeamFill && timerBeamFlare) {
            if (running || hasBar) {
                positionWebmTimerBeam();
                buildCrimsonTicksBg(timerSegments);
                timerBeamWrap.classList.toggle('buzzer-mode', timerIsBuzzer);
                timerBeamWrap.style.display = 'block';
                const pct = (clamped * 100).toFixed(3) + '%';
                timerBeamFill.style.width = pct;
                timerBeamFlare.style.left = pct;
                // TM2.A: Keep head flare lit while paused mid-bar (0.001 < p < 0.999); hide only at 0% or finished 100%!
                const showFlare = clamped > 0.001 && (running || clamped < 0.999);
                timerBeamFlare.style.opacity = showFlare ? '1' : '0';
            } else {
                timerBeamWrap.style.display = 'none';
                timerBeamWrap.classList.remove('buzzer-mode');
                timerBeamFill.style.width = '0%';
                timerBeamFlare.style.left = '0%';
                timerBeamFlare.style.opacity = '0';
            }
        }
    }

    function startCountdown(seconds, isBuzzer = false, startProgress = 0) {
        const secs = Math.max(0.01, parseFloat(seconds) || 15);
        const rawInitP = Math.max(0, Math.min(0.999, Number(startProgress) || 0));
        // TM1.A: Never jump visibly backward on tie-break resume due to minor network/tab jitter!
        const initP = (rawInitP > 0 && Boolean(isBuzzer) && timerIsBuzzer && timerProgress > rawInitP && (timerProgress - rawInitP) < 0.20)
            ? timerProgress
            : rawInitP;
        timerInitProgress = initP;
        timerDurationMs = secs * 1000;
        timerStartMs = performance.now();
        // Authentic Crimson3D bar always has 5 equal segments (4 inner dividing ticks: 2s/10s, 3s/15s, 4s/20s, 6s/30s, 1s/5s)
        timerSegments = 5;
        timerIsBuzzer = Boolean(isBuzzer);
        timerRunning = true;
        timerProgress = initP;
        const myRunId = ++timerRunId;
        if (timerRaf) cancelAnimationFrame(timerRaf);

        const tick = (now) => {
            if (!timerRunning || myRunId !== timerRunId) return;
            const elapsed = Math.max(0, now - timerStartMs);
            const frac = timerDurationMs > 0 ? Math.min(1, elapsed / timerDurationMs) : 1;
            const p = Math.min(1, timerInitProgress + (1 - timerInitProgress) * frac);
            if (p < 1) {
                renderTimerProgress(p, true);
                timerRaf = requestAnimationFrame(tick);
            } else {
                // Keep flare lit right up to the exact 100% end wall, then settle cleanly at 100%!
                renderTimerProgress(1, true);
                setTimeout(() => {
                    if (timerRunning && myRunId === timerRunId) {
                        pauseCountdown(1);
                    }
                }, 90);
            }
        };
        renderTimerProgress(initP, true);
        timerRaf = requestAnimationFrame(tick);
    }

    function pauseCountdown(overrideProgress) {
        timerRunId++;
        let liveP = timerProgress;
        if (timerRunning && timerDurationMs > 0) {
            const elapsed = Math.max(0, performance.now() - timerStartMs);
            const frac = Math.min(1, elapsed / timerDurationMs);
            liveP = Math.min(1, timerInitProgress + (1 - timerInitProgress) * frac);
        }
        if (typeof overrideProgress === 'number' && Number.isFinite(overrideProgress)) {
            const srvP = Math.max(0, Math.min(1, overrideProgress));
            // CẤM GIẬT LÙI VÀI MS khi pause ở câu hỏi phụ: nếu thanh đã chạy vượt srvP do trễ mạng RTT (< 20%), đóng băng đúng tại liveP!
            if (liveP > 0.001 && srvP < liveP && (liveP - srvP) < 0.20) {
                timerProgress = liveP;
            } else {
                timerProgress = srvP;
            }
        } else {
            timerProgress = liveP;
        }
        timerRunning = false;
        if (timerRaf) {
            cancelAnimationFrame(timerRaf);
            timerRaf = null;
        }
        renderTimerProgress(timerProgress, false);
    }

    function stopCountdown() {
        timerRunId++;
        timerRunning = false;
        timerIsBuzzer = false;
        timerProgress = 0;
        if (timerRaf) {
            cancelAnimationFrame(timerRaf);
            timerRaf = null;
        }
        renderTimerProgress(0, false);
    }

    // Q15: 0ms Tab-Switch / OBS Hide-Show Recovery WITHOUT replaying intro!
    function recoverOnVisible() {
        updateViewportScale();
        if (inOutro && inOutroAt > 0 && (Date.now() - inOutroAt) > 1500) {
            clearTimeout(outroTimer);
            inOutro = false;
            inOutroAt = 0;
            outroCompletedForStage = true;
        }
        if (inLockHold && inLockHoldAt > 0 && (Date.now() - inLockHoldAt) > 1800) {
            clearTimeout(lockHoldTimer);
            inLockHold = false;
            inLockHoldAt = 0;
        }
        if (activeEngine === 'realtime3d' && olympia3D) {
            if (olympia3D.contextLost && typeof olympia3D._initGL === 'function') {
                olympia3D.contextLost = false;
                olympia3D._initGL();
            }
            if (currentState) applyEconovaState(currentState);
            olympia3D.renderNow(true);
            setTimeout(() => { if (olympia3D) olympia3D.renderNow(true); }, 80);
        } else if (activeEngine === 'webm_alpha') {
            if (currentState) applyEconovaState(currentState);
            startWebmBlitLoop();
            if (currentWebmSrc && webmVideo.paused) {
                webmVideo.play().catch(() => {});
            }
            if (webmCtx && webmCanvas && webmVideo.readyState >= 2 && webmVideo.videoWidth > 0) {
                webmCtx.clearRect(0, 0, webmCanvas.width, webmCanvas.height);
                webmCtx.drawImage(webmVideo, 0, 0, webmCanvas.width, webmCanvas.height);
            }
        }
        if (timerProgress > 0.001 && !timerRunning) {
            renderTimerProgress(timerProgress, false);
        }
    }
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) recoverOnVisible();
    });
    window.addEventListener('pageshow', recoverOnVisible);
    window.addEventListener('focus', recoverOnVisible);

    // Listen to parent window (screen.html / overlay.html) messages
    window.addEventListener('message', (ev) => {
        const d = ev && ev.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'o27:state') applyEconovaState(d.state);
        else if (d.type === 'o27:countdown') startCountdown(d.seconds, Boolean(d.isBuzzer), Number(d.startProgress) || 0);
        else if (d.type === 'o27:pauseCountdown') pauseCountdown(typeof d.progress === 'number' ? d.progress : undefined);
        else if (d.type === 'o27:stopCountdown') stopCountdown();
        else if (d.type === 'o27:resumeVisible') recoverOnVisible();
        else if (d.type === 'o27:setPaused') {
            if (d.paused) {
                if (olympia3D && typeof olympia3D.stop === 'function') olympia3D.stop();
                stopWebmBlitLoop();
                try { webmVideo.pause(); } catch (e) {}
            } else {
                recoverOnVisible();
            }
        }
    });

    // Direct API for automated baker & tests
    window.O27Stage = {
        applyState: applyEconovaState,
        startCountdown,
        pauseCountdown,
        stopCountdown,
        recoverOnVisible,
        setBakeCanvasOnly: (flag) => {
            document.documentElement.classList.toggle('o27-bake-canvas-only', Boolean(flag));
        },
        forceRenderNow: () => {
            if (olympia3D) olympia3D.renderNow(true);
        },
        triggerEntrance: () => {
            if (olympia3D) olympia3D.triggerEntrance();
        },
        skipEntranceSettled: () => {
            if (olympia3D) olympia3D.skipEntranceSettled();
        },
        setBakeTimerProgress: (p) => {
            if (olympia3D && typeof olympia3D.setExternalTimer === 'function') {
                olympia3D.setExternalTimer({ running: p > 0, progress: p, segments: 10, isBuzzer: false });
                olympia3D.renderNow(true);
            }
        },
        getPlateRects: () => {
            const isTB = currentStageKind === 'tiebreak';
            const sel = IS_OVERLAY
                ? (isTB ? '#ovKdChipsGrid .ov-score-chip' : '#ovVdChipsGrid .ov-score-chip')
                : (isTB ? '#lsTeams .ls-card' : '#lfBottomBar .lf-bb-card');
            return Array.from(document.querySelectorAll(sel)).map(el => {
                const r = el.getBoundingClientRect();
                return { x: r.left, y: r.top, w: r.width, h: r.height };
            });
        },
        getTimerRect: () => {
            const isTB = currentStageKind === 'tiebreak';
            const qBox = document.getElementById(IS_OVERLAY ? (isTB ? 'ovKdQBox' : 'ovVdQBox') : (isTB ? 'lsQuestionArea' : 'lfQArea'));
            if (!qBox) return null;
            const qr = qBox.getBoundingClientRect();
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 720;
            const scale = Math.min(vw / 1920, vh / 1080);
            const wall = (IS_OVERLAY ? 20 : 28) * scale;
            const ratioW = IS_OVERLAY ? 0.78 : 0.72;
            const cw = Math.max(96, qr.width * ratioW);
            const ch = (IS_OVERLAY ? 11 : 14) * scale;
            const cx = qr.left + qr.width * 0.5;
            // Pedestal center in olympia3d-scene.js: tb.bottom - wall * 0.62 (note WebGL Y is bottom-up, screen Y is top-down!)
            const cy = qr.bottom + wall * 0.62 - (IS_OVERLAY ? 2 : 3) * scale;
            const bh = Math.max(4, ch - 3 * scale);
            return {
                x: Number(((cx - cw * 0.5) / vw).toFixed(6)),
                y: Number(((cy - bh * 0.5) / vh).toFixed(6)),
                w: Number((cw / vw).toFixed(6)),
                h: Number((bh / vh).toFixed(6))
            };
        }
    };

    // Zero-waterfall bootstrap: hydrate synchronously from parent's SSR state before waiting for postMessage!
    try {
        if (window.parent && window.parent !== window) {
            const parentBootState = window.parent.currentState || window.parent.__INITIAL_ROOM_STATE__;
            if (parentBootState) {
                const rawTh = parentBootState.settings && parentBootState.settings.theme;
                if (rawTh === 'o27_sapphire' || rawTh === 'o27_crimson' || rawTh === 'v4_crystal') {
                    applyEconovaState(parentBootState);
                }
            }
            if (window.frameElement) {
                window.frameElement.classList.add('ready');
            }
            window.parent.postMessage({ type: 'o27:ready', mode: MODE }, '*');
        }
    } catch (_) {
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'o27:ready', mode: MODE }, '*');
        }
    }
})();
