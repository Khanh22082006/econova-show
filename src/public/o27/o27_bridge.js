/**
 * ECONOVA ↔ OLYMPIA 27 AUTHENTIC 3D / WEBM ALPHA BRIDGE
 * - Desktop Electron App (`auto` or `realtime3d`): runs authentic Olympia3DEngine + Olympia3DScene (Three.js v0.149).
 * - Web (`auto` or `webm_alpha`): plays exact VP9 Alpha WebM clips baked directly from Olympia3DScene (0% WebGL cost!),
 *   keeping the identical DOM + olympia3d-themes.css typography, packages, scores, timer & hope_star.webm on top!
 */
(function () {
    'use strict';

    const MODE = window.__O27_MODE === 'overlay' ? 'overlay' : 'display';
    const IS_OVERLAY = MODE === 'overlay';
    const IS_BAKE = Boolean(window.__O27_BAKE);

    document.documentElement.classList.add(`mode-${MODE}`);
    document.body.classList.add(`mode-${MODE}`);

    const mainContainer = document.getElementById('mainContainer');
    const layoutFocus = document.getElementById('layoutFocus');
    const vdPkgOverlay = document.getElementById('vdPackageOverlay');
    const ovVD = document.getElementById('ovVD');
    const ovVdPackage = document.getElementById('ovVdPackage');
    const idleLogo = document.getElementById('o27IdleLogo');
    const canvas3D = document.getElementById('olympia3dCanvas');
    const mediaStage = document.getElementById('o27MediaStage');
    const webmVideo = document.getElementById('o27WebmLayer');
    const activeSprite = document.getElementById('o27ActiveSprite');
    const buzzedSprite = document.getElementById('o27BuzzedSprite');

    let isDesktopApp = /Electron/i.test(navigator.userAgent || '');
    let activeEngine = null; // 'realtime3d' | 'webm_alpha'
    let activeO27Theme = 'sapphire3d'; // 'sapphire3d' | 'crimson3d'
    let olympia3D = null;
    let currentState = null;
    let spriteManifest = null;

    // Lifecycle tracking (AGENTS.md: 1s hold after lockPackage before transitioning to question)
    let lastLockedAt = null;
    let lockHoldTimer = null;
    let outroTimer = null;
    let inLockHold = false;
    let inOutro = false;

    // Timer tracking
    let timerRaf = null;
    let timerStartMs = 0;
    let timerDurationMs = 0;
    let currentWebmSrc = '';

    // Scale 1920x1080 containers cleanly to viewport
    function updateViewportScale() {
        const vw = window.innerWidth || 1920;
        const vh = window.innerHeight || 1080;
        const scale = Math.min(vw / 1920, vh / 1080);
        document.documentElement.style.setProperty('--stage-scale', String(scale));
        if (mainContainer) {
            mainContainer.style.transformOrigin = 'top left';
            mainContainer.style.width = '1920px';
            mainContainer.style.height = '1080px';
            mainContainer.style.position = 'fixed';
            mainContainer.style.left = `${(vw - 1920 * scale) / 2}px`;
            mainContainer.style.top = `${(vh - 1080 * scale) / 2}px`;
            mainContainer.style.transform = `scale(${scale})`;
        }
        if (mediaStage) {
            mediaStage.style.transformOrigin = 'top left';
            mediaStage.style.width = '1920px';
            mediaStage.style.height = '1080px';
            mediaStage.style.left = `${(vw - 1920 * scale) / 2}px`;
            mediaStage.style.top = `${(vh - 1080 * scale) / 2}px`;
            mediaStage.style.transform = `scale(${scale})`;
        }
        if (vdPkgOverlay) {
            vdPkgOverlay.style.transformOrigin = 'top left';
            vdPkgOverlay.style.left = `${(vw - 1920 * scale) / 2}px`;
            vdPkgOverlay.style.top = `${(vh - 1080 * scale) / 2}px`;
            vdPkgOverlay.style.transform = `scale(${scale})`;
        }
        if (olympia3D && typeof olympia3D.renderNow === 'function') {
            olympia3D.renderNow(true);
        }
    }
    window.addEventListener('resize', updateViewportScale);
    updateViewportScale();

    if (!IS_BAKE) {
        fetch('/api/capabilities')
            .then(r => r.ok ? r.json() : null)
            .then(cap => {
                if (cap && typeof cap.isDesktopApp === 'boolean') {
                    isDesktopApp = cap.isDesktopApp;
                    if (currentState) applyEconovaState(currentState);
                }
            })
            .catch(() => {});

        fetch('/o27/media/sprites/manifest.json?v=2')
            .then(r => r.ok ? r.json() : null)
            .then(m => {
                if (m && typeof m === 'object') {
                    spriteManifest = m;
                    if (currentState) applyEconovaState(currentState);
                }
            })
            .catch(() => {});
    }

    function mapThemeName(econovaTheme) {
        if (econovaTheme === 'o27_crimson') return 'crimson3d';
        return 'sapphire3d';
    }

    function resolveEngineMode(state) {
        if (IS_BAKE) return 'realtime3d';
        const pref = (state && state.settings && state.settings.v4EngineMode) || 'auto';
        if (pref === 'realtime3d') return 'realtime3d';
        if (pref === 'webm_alpha') return 'webm_alpha';
        return isDesktopApp ? 'realtime3d' : 'webm_alpha';
    }

    function applyThemeClasses(o27Theme) {
        activeO27Theme = o27Theme;
        document.documentElement.setAttribute('data-theme', o27Theme);
        document.body.classList.remove('theme-sapphire3d', 'theme-crimson3d');
        document.body.classList.add(`theme-${o27Theme}`);
        document.documentElement.classList.add('o3d-active');
    }

    function ensureEngine(engineType, o27Theme) {
        applyThemeClasses(o27Theme);
        if (engineType === 'realtime3d') {
            document.documentElement.classList.remove('o27-webm-on');
            if (mediaStage) mediaStage.style.display = 'none';
            webmVideo.style.display = 'none';
            if (activeSprite) activeSprite.style.display = 'none';
            if (buzzedSprite) buzzedSprite.style.display = 'none';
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
            canvas3D.style.display = 'none';
            if (mediaStage) mediaStage.style.display = 'block';
            activeEngine = 'webm_alpha';
        }
    }

    function applyPlateSprite(imgEl, o27Theme, tc, slotIdx, stateName) {
        if (!imgEl) return;
        if (slotIdx < 0 || !spriteManifest) {
            imgEl.style.display = 'none';
            return;
        }
        const key = `${o27Theme}_${MODE}_${tc}t_s${slotIdx}_${stateName}`;
        const rect = spriteManifest[key];
        if (!rect) {
            imgEl.style.display = 'none';
            return;
        }
        imgEl.style.left = (rect.x * 100) + '%';
        imgEl.style.top = (rect.y * 100) + '%';
        imgEl.style.width = (rect.w * 100) + '%';
        imgEl.style.height = (rect.h * 100) + '%';
        const url = `/o27/media/sprites/${key}.webp?v=2`;
        if (imgEl.dataset.src !== url) {
            imgEl.dataset.src = url;
            imgEl.src = url;
        }
        imgEl.style.display = 'block';
    }

    function updatePlateSprites(o27Theme, stageKind, state) {
        if (activeEngine !== 'webm_alpha' || stageKind !== 'question') {
            if (activeSprite) activeSprite.style.display = 'none';
            if (buzzedSprite) buzzedSprite.style.display = 'none';
            return;
        }
        const teams = (state && state.teams) || [];
        const tc = Math.max(2, Math.min(6, teams.length || 4));
        const pkg = state && state.lockedPackage;
        const q = (state && state.currentQuestion) || {};
        const mainTeamId = state.bakeNeutral
            ? null
            : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]));
        const activeIdx = mainTeamId != null
            ? teams.findIndex(t => Number(t.id) === Number(mainTeamId))
            : -1;
        const buzzedIdx = (state && state.buzzedTeam != null)
            ? teams.findIndex(t => Number(t.id) === Number(state.buzzedTeam))
            : -1;

        // If the same team is both active and buzzed, buzzed gold takes visual priority cleanly
        applyPlateSprite(activeSprite, o27Theme, tc, (activeIdx === buzzedIdx ? -1 : activeIdx), 'active');
        applyPlateSprite(buzzedSprite, o27Theme, tc, buzzedIdx, 'buzzed');
    }

    function setWebmClip(o27Theme, stageKind, customMedia, teamCount) {
        if (activeEngine !== 'webm_alpha') return;
        // On OBS Overlay, Idle has NO video (100% transparent!)
        if (IS_OVERLAY && (stageKind === 'idle' || stageKind === 'hidden')) {
            if (mediaStage) mediaStage.style.display = 'none';
            webmVideo.style.display = 'none';
            try { webmVideo.pause(); } catch (e) {}
            currentWebmSrc = '';
            return;
        }
        if (stageKind === 'hidden') {
            if (mediaStage) mediaStage.style.display = 'none';
            webmVideo.style.display = 'none';
            try { webmVideo.pause(); } catch (e) {}
            currentWebmSrc = '';
            return;
        }

        const customKeyMap = {
            idle: 'stage_idle',
            package: 'grid_loop',
            question: 'question_loop'
        };
        const cKey = customKeyMap[stageKind];
        const customUrl = (customMedia && cKey && customMedia[cKey]) ? customMedia[cKey] : '';
        const tc = Math.max(2, Math.min(6, Number(teamCount) || 4));
        const defaultUrl = stageKind === 'question'
            ? `/o27/media/${o27Theme}_${MODE}_question_${tc}t.webm?v=2`
            : `/o27/media/${o27Theme}_${MODE}_${stageKind}.webm?v=2`;
        const targetUrl = customUrl || defaultUrl;

        if (mediaStage) mediaStage.style.display = 'block';
        webmVideo.style.display = 'block';
        if (currentWebmSrc !== targetUrl) {
            currentWebmSrc = targetUrl;
            webmVideo.src = targetUrl;
            webmVideo.load();
        }
        webmVideo.play().catch(() => {});
    }

    function buildPackageStageHtml(state) {
        const mode = parseInt(state.settings?.questionSelectionMode, 10) || 1;
        const qPerTeam = Math.max(1, Math.min(9, parseInt(state.settings?.questionsPerTeam, 10) || 3));
        const pkgSource = state.lockedPackage || state.pendingPackage;
        const levels = [10, 20, 40];

        if (mode === 1) {
            const pendingPt = state.pendingPackage && Number(state.pendingPackage.points);
            const pendingIdx = state.pendingPackage && Number(state.pendingPackage.idx);
            const colsHtml = levels.map(pt => {
                const total = (state.questionCount && state.questionCount[pt]) || 12;
                const played = (state.playedQuestions && state.playedQuestions[pt]) || [];
                const isColActive = pendingPt === pt;
                const cells = Array.from({ length: total }, (_, i) => {
                    const isSel = pendingPt === pt && pendingIdx === i;
                    const isUsed = played.includes(i);
                    const cls = 'vd-pkg-dot' + (isSel ? ' filled' : '') + (isUsed && !isSel ? ' used' : '');
                    return `<div class="${cls}" data-dot-idx="${i}">${i + 1}</div>`;
                }).join('');
                return `<div class="vd-pkg-col${isColActive ? ' selected' : ''}" data-pkg-pt="${pt}">
                    <div class="vd-pkg-card${isColActive ? ' active' : ''}">
                        <div class="vd-pkg-num">${pt}</div>
                        <div class="vd-pkg-unit">ĐIỂM</div>
                    </div>
                    <div class="o27-mode1-cells">${cells}</div>
                </div>`;
            }).join('');
            return `<div class="vd-pkg-row" data-pkg-mode="dots">${colsHtml}</div>`;
        }

        // Mode 2 & Mode 3: 3 columns (10 / 20 / 40 ĐIỂM) with qPerTeam dots
        const list = (pkgSource && Array.isArray(pkgSource.questions))
            ? pkgSource.questions
            : (pkgSource && Array.isArray(pkgSource.package) ? pkgSource.package : []);

        const colsHtml = levels.map(pt => {
            const hasAnyAtPt = list.some(q => q && Number(q.points) === pt);
            const dots = Array.from({ length: qPerTeam }, (_, i) => {
                const slot = list[i];
                const filled = Boolean(slot && Number(slot.points) === pt);
                let label = '';
                if (filled) {
                    label = (mode === 2 && slot.idx !== undefined && slot.idx >= 0) ? String(slot.idx + 1) : '✓';
                }
                return `<div class="vd-pkg-dot${filled ? ' filled' : ''}" data-dot-idx="${i}">${label}</div>`;
            }).join('');
            return `<div class="vd-pkg-col${hasAnyAtPt ? ' selected' : ''}" data-pkg-pt="${pt}">
                <div class="vd-pkg-card${hasAnyAtPt ? ' active' : ''}">
                    <div class="vd-pkg-num">${pt}</div>
                    <div class="vd-pkg-unit">ĐIỂM</div>
                </div>
                <div class="vd-pkg-dots">${dots}</div>
            </div>`;
        }).join('');
        return `<div class="vd-pkg-row" data-pkg-mode="dots">${colsHtml}</div>`;
    }

    function buildMappedO27State(state, stageKind) {
        const pkg = state.lockedPackage;
        const q = state.currentQuestion || {};
        const mainTeamId = (pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]) || 1;
        const pkgList = (pkg && Array.isArray(pkg.questions))
            ? pkg.questions.map(x => ({ points: x.points }))
            : (q.active ? [{ points: q.points || 10 }] : []);
        const isRevealed = Boolean(q.active && !q.isHidden);
        const phase = stageKind === 'package' ? 'choosing' : (stageKind === 'question' ? 'question' : 'idle');

        return {
            currentRound: stageKind === 'idle' ? 'waiting' : 'vedich',
            settings: {
                visualTheme: activeO27Theme,
                graphicsQuality: 'ultra',
                season: 26
            },
            teams: (state.teams || []).map(t => ({ id: t.id, name: t.name, score: t.score })),
            buzzer: { buzzedTeam: state.buzzedTeam != null ? state.buzzedTeam : null },
            veDich: {
                phase,
                currentPlayer: state.bakeNeutral ? null : mainTeamId,
                currentQIndex: isRevealed ? (pkg ? pkg.currentIndex : 0) : -1,
                layoutRevealed: stageKind === 'question',
                packages: { [mainTeamId]: pkgList },
                hopeStar: { active: Boolean(q.isHopeStar) }
            }
        };
    }

    function setQuestionAutoFit(el, text, maxHeightPx, startSize = 50, minSize = 20) {
        if (!el) return;
        let inner = el.querySelector('.o27-q-inner');
        if (!inner) {
            el.innerHTML = '';
            inner = document.createElement('span');
            inner.className = 'o27-q-inner';
            el.appendChild(inner);
        }
        inner.textContent = text || '';
        let sz = startSize;
        const len = (text || '').length;
        // Gentle proportional scaling from each view's native broadcast size
        if (len > 340) sz = Math.round(startSize * 0.72);
        else if (len > 240) sz = Math.round(startSize * 0.82);
        else if (len > 170) sz = Math.round(startSize * 0.90);
        el.style.fontSize = sz + 'px';
        // Measure natural wrapped height of inner <span> (100% immune to parent height: 100%!)
        while (inner.offsetHeight > maxHeightPx && sz > minSize) {
            sz -= 2;
            el.style.fontSize = sz + 'px';
        }
    }

    function renderDisplayMode(state, stageKind) {
        if (idleLogo) idleLogo.style.display = (stageKind === 'idle') ? 'flex' : 'none';

        if (stageKind === 'hidden' || stageKind === 'idle') {
            mainContainer.style.display = 'none';
            layoutFocus.classList.remove('visible');
            vdPkgOverlay.style.display = 'none';
            return;
        }

        if (stageKind === 'package') {
            mainContainer.style.display = 'none';
            layoutFocus.classList.remove('visible');
            const pkgTitle = '<div id="vdPkgTitle" style="font-size:52px; font-weight:800; letter-spacing:5px; color:var(--o3d-gold, #fbbf24); text-transform:uppercase; text-shadow:0 4px 20px rgba(0,0,0,0.6);">CHỌN GÓI CÂU HỎI</div>';
            vdPkgOverlay.innerHTML = pkgTitle + buildPackageStageHtml(state);
            vdPkgOverlay.style.display = 'flex';
            return;
        }

        // stageKind === 'question'
        vdPkgOverlay.style.display = 'none';
        mainContainer.style.display = 'block';
        layoutFocus.classList.add('visible');

        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const teams = state.teams || [];
        const isRevealed = Boolean(q.active && !q.isHidden);
        const mainTeamId = state.bakeNeutral
            ? null
            : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]));
        const activeTeam = teams.find(t => Number(t.id) === Number(mainTeamId));
        const pkgs = (pkg && Array.isArray(pkg.questions)) ? pkg.questions : (q.active ? [{ points: q.points || 10 }] : []);

        // Strictly obey AGENTS.md: NEVER highlight package pills while isHidden === true!
        const pkgClassSuffix = (i) => {
            if (!pkg) return isRevealed ? ' active' : '';
            if (isRevealed && pkg.currentIndex === i) return ' active';
            if (typeof pkg.currentIndex === 'number' && pkg.currentIndex > i) return ' done';
            return '';
        };

        for (let i = 0; i < 5; i++) {
            const p = pkgs[i];
            const el = document.getElementById('lfPkg' + i);
            if (el) {
                el.style.display = p ? '' : 'none';
                if (p) {
                    el.textContent = p.points;
                    el.className = 'lf-pkg' + pkgClassSuffix(i);
                }
            }
        }

        const capPillsHtml = pkgs.map((p, i) => `<span class="o3d-cap-pkg${pkgClassSuffix(i)}">${p.points}</span>`).join('');
        const lfCenterCap = document.getElementById('lfCenterCap');
        if (lfCenterCap) lfCenterCap.innerHTML = capPillsHtml;
        const lfScoreCap = document.getElementById('lfScoreCap');
        if (lfScoreCap) lfScoreCap.innerHTML = capPillsHtml;

        const lfBottomBar = document.getElementById('lfBottomBar');
        const lfTopbar = document.getElementById('lfTopbar');
        if (lfBottomBar && teams.length > 0) {
            const cols = teams.length <= 4 ? teams.length : Math.ceil(teams.length / 2);
            lfBottomBar.style.setProperty('--team-cols', String(cols));
            lfBottomBar.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
            if (lfTopbar) lfTopbar.classList.toggle('multi-row', teams.length >= 5);
            lfBottomBar.innerHTML = teams.map(t => {
                let cls = 'lf-bb-card';
                if (mainTeamId != null && Number(t.id) === Number(mainTeamId)) cls += ' active';
                if (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) cls += ' buzzed';
                return `<div class="${cls}" data-t="${t.id}">
                    <div class="name-slot"><span class="name-text lf-bb-name">${t.name}</span></div>
                    <div class="lf-bb-score score-slot">${t.score}</div>
                </div>`;
            }).join('');
        }

        const lfShell = document.querySelector('#layoutFocus .o3d-stage-shell');
        if (lfShell) lfShell.classList.toggle('o3d-has-active', Boolean(activeTeam));

        const curPts = isRevealed && q.points ? q.points : (pkgs[0]?.points || 10);
        const lfMainPill = document.getElementById('lfMainScorePill');
        const lfMainVal = document.getElementById('lfMainScoreVal');
        if (lfMainPill) lfMainPill.textContent = isRevealed ? `${curPts} ĐIỂM` : '';
        if (lfMainVal) lfMainVal.textContent = activeTeam ? String(activeTeam.score ?? 0) : '—';

        const hopeActive = Boolean(q.isHopeStar);
        const lfStar = document.getElementById('lfHopeStar');
        if (lfStar) {
            lfStar.style.display = hopeActive ? 'flex' : 'none';
            const vid = lfStar.querySelector('video');
            if (vid) {
                if (hopeActive) { if (vid.paused) vid.play().catch(() => {}); }
                else if (!vid.paused) vid.pause();
            }
        }

        const qArea = document.getElementById('lfQArea');
        const qEl = document.getElementById('lfQText');
        if (qArea) {
            qArea.style.display = 'flex';
            qArea.classList.toggle('has-hope-star', hopeActive);
        }
        if (qEl) {
            setQuestionAutoFit(qEl, isRevealed ? (q.text || '') : '', 390, 50, 26);
        }
    }

    function renderOverlayMode(state, stageKind) {
        if (idleLogo) idleLogo.style.display = 'none';

        if (stageKind === 'hidden' || stageKind === 'idle') {
            mainContainer.style.display = 'none';
            ovVD.style.display = 'none';
            ovVD.classList.remove('ov-visible');
            ovVdPackage.style.display = 'none';
            return;
        }

        mainContainer.style.display = 'block';

        if (stageKind === 'package') {
            ovVD.style.display = 'none';
            ovVD.classList.remove('ov-visible');
            ovVdPackage.innerHTML = buildPackageStageHtml(state);
            ovVdPackage.style.display = 'flex';
            return;
        }

        // stageKind === 'question'
        ovVdPackage.style.display = 'none';
        ovVD.style.display = 'block';
        ovVD.classList.add('ov-visible');

        const q = state.currentQuestion || {};
        const pkg = state.lockedPackage;
        const teams = state.teams || [];
        const isRevealed = Boolean(q.active && !q.isHidden);
        const mainTeamId = state.bakeNeutral
            ? null
            : ((pkg && pkg.mainTeamId) || q.mainTeamId || (state.turnOrder && state.turnOrder[0]));
        const activeTeam = teams.find(t => Number(t.id) === Number(mainTeamId));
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
            chipsGrid.innerHTML = teams.map(t => {
                let cls = 'ov-score-chip';
                if (mainTeamId != null && Number(t.id) === Number(mainTeamId)) cls += ' active';
                if (state.buzzedTeam != null && Number(state.buzzedTeam) === Number(t.id)) cls += ' buzzed';
                return `<div class="${cls}" data-t="${t.id}">
                    <div class="name-slot card-name-wrap"><span class="name-text ov-chip-name">${t.name}</span></div>
                    <span class="ov-chip-score score-slot">${t.score}</span>
                </div>`;
            }).join('');
        }

        const pkgClassSuffix = (i) => {
            if (!pkg) return isRevealed ? ' active' : '';
            if (isRevealed && pkg.currentIndex === i) return ' active';
            if (typeof pkg.currentIndex === 'number' && pkg.currentIndex > i) return ' done';
            return '';
        };

        for (let i = 0; i < 5; i++) {
            const p = pkgs[i];
            const el = document.getElementById('ovVdPkg' + i);
            if (el) {
                el.style.display = p ? '' : 'none';
                if (p) {
                    el.textContent = p.points;
                    el.className = 'ov-vd-pkg' + pkgClassSuffix(i);
                }
            }
        }
        const ovVdCap = document.getElementById('ovVdScoreCap');
        if (ovVdCap) {
            ovVdCap.innerHTML = pkgs.map((p, i) => `<span class="o3d-cap-pkg${pkgClassSuffix(i)}">${p.points}</span>`).join('');
        }

        const ovVal = document.getElementById('ovVdMainScoreVal');
        if (ovVal) ovVal.textContent = activeTeam ? String(activeTeam.score ?? 0) : '—';

        const hopeActive = Boolean(q.isHopeStar);
        const ovStar = document.getElementById('ovVdHopeStar');
        if (ovStar) {
            ovStar.style.display = hopeActive ? 'flex' : 'none';
            const vid = ovStar.querySelector('video');
            if (vid) {
                if (hopeActive) { if (vid.paused) vid.play().catch(() => {}); }
                else if (!vid.paused) vid.pause();
            }
        }

        const ovQText = document.getElementById('ovVdQText');
        if (ovQText) {
            setQuestionAutoFit(ovQText, isRevealed ? (q.text || '') : '', 148, 29, 18);
        }
    }

    function renderStage(state, stageKind) {
        const o27Theme = mapThemeName(state.settings?.theme);
        const engineType = resolveEngineMode(state);
        ensureEngine(engineType, o27Theme);

        if (IS_OVERLAY) renderOverlayMode(state, stageKind);
        else renderDisplayMode(state, stageKind);

        if (engineType === 'realtime3d' && olympia3D) {
            const mapped = buildMappedO27State(state, stageKind);
            olympia3D.updateFromState(mapped);
            olympia3D.renderNow(true);
            setTimeout(() => { if (olympia3D) olympia3D.renderNow(true); }, 60);
        } else {
            const tc = (state.teams && state.teams.length) || 4;
            setWebmClip(o27Theme, stageKind, state.settings?.v4CustomMedia, tc);
            updatePlateSprites(o27Theme, stageKind, state);
        }
    }

    function applyEconovaState(state) {
        if (!state) return;
        currentState = state;

        // Yield cleanly to Overall Scoreboard, Video, QR Code, or Round 1
        if (state.showOverallScoreboard || state.showQRCode || state.isVideoPlaying || state.activeRound === 1) {
            renderStage(state, 'hidden');
            return;
        }

        const pkg = state.lockedPackage;
        const q = state.currentQuestion || {};

        // AGENTS.md rule: hold selection grid for 1s after lockPackage, then outro -> reveal Question Monolith
        if (pkg && pkg.lockedAt && pkg.lockedAt !== lastLockedAt) {
            lastLockedAt = pkg.lockedAt;
            const isFresh = !q.active && (Date.now() - Number(pkg.lockedAt) < 4000);
            if (isFresh) {
                clearTimeout(lockHoldTimer);
                clearTimeout(outroTimer);
                inLockHold = true;
                inOutro = false;
                renderStage(state, 'package');

                lockHoldTimer = setTimeout(() => {
                    inLockHold = false;
                    inOutro = true;
                    if (olympia3D && typeof olympia3D.triggerVdPkgOutro === 'function') {
                        olympia3D.triggerVdPkgOutro(600);
                    }
                    outroTimer = setTimeout(() => {
                        inOutro = false;
                        if (currentState) applyEconovaState(currentState);
                    }, 620);
                }, 1000);
                return;
            }
        }

        if (!pkg) {
            lastLockedAt = null;
            if (inLockHold || inOutro) {
                clearTimeout(lockHoldTimer);
                clearTimeout(outroTimer);
                inLockHold = false;
                inOutro = false;
            }
        }

        if (inLockHold || inOutro) {
            renderStage(state, 'package');
            return;
        }

        if (state.isGridVisibleOnOverlay && !pkg && !q.active) {
            renderStage(state, 'package');
            return;
        }

        if (pkg || q.active) {
            renderStage(state, 'question');
            return;
        }

        renderStage(state, 'idle');
    }

    function startCountdown(seconds) {
        const secs = parseInt(seconds, 10) || 15;
        timerStartMs = performance.now();
        timerDurationMs = secs * 1000;
        if (timerRaf) cancelAnimationFrame(timerRaf);

        const rowEl = IS_OVERLAY ? document.getElementById('ovVdThinkRow') : document.getElementById('lfTimers');
        const fillEl = IS_OVERLAY ? document.getElementById('ovVdThinkFill') : document.getElementById('lfThinkFill');
        const valEl = IS_OVERLAY ? document.getElementById('ovVdThinkVal') : document.getElementById('lfThinkValue');
        if (rowEl) rowEl.style.display = 'flex';

        const tick = (now) => {
            const elapsed = now - timerStartMs;
            const p = Math.min(1, elapsed / timerDurationMs);
            const rem = Math.max(0, Math.ceil((timerDurationMs - elapsed) / 1000));
            if (fillEl) {
                fillEl.style.transformOrigin = 'left center';
                fillEl.style.transform = `scaleX(${1 - p})`;
                fillEl.style.width = '100%';
            }
            if (valEl) valEl.textContent = `${rem}s`;
            if (olympia3D && typeof olympia3D.renderNow === 'function') {
                olympia3D.renderNow(false);
            }
            if (p < 1) timerRaf = requestAnimationFrame(tick);
        };
        timerRaf = requestAnimationFrame(tick);
    }

    function stopCountdown() {
        if (timerRaf) {
            cancelAnimationFrame(timerRaf);
            timerRaf = null;
        }
        const rowEl = IS_OVERLAY ? document.getElementById('ovVdThinkRow') : document.getElementById('lfTimers');
        const fillEl = IS_OVERLAY ? document.getElementById('ovVdThinkFill') : document.getElementById('lfThinkFill');
        if (fillEl) fillEl.style.transform = 'scaleX(1)';
        if (rowEl) rowEl.style.display = 'none';
        if (olympia3D && typeof olympia3D.renderNow === 'function') olympia3D.renderNow(true);
    }

    // Listen to parent window (screen.html / overlay.html) messages
    window.addEventListener('message', (ev) => {
        const d = ev && ev.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'o27:state') applyEconovaState(d.state);
        else if (d.type === 'o27:countdown') startCountdown(d.seconds);
        else if (d.type === 'o27:stopCountdown') stopCountdown();
    });

    // Expose direct API for automated baker & parent same-origin fast calls
    window.O27Stage = {
        applyState: applyEconovaState,
        startCountdown,
        stopCountdown,
        setBakeCanvasOnly: (flag) => {
            document.documentElement.classList.toggle('o27-bake-canvas-only', Boolean(flag));
        },
        forceRenderNow: () => {
            if (olympia3D) olympia3D.renderNow(true);
        },
        getPlateRects: () => {
            const sel = IS_OVERLAY ? '#ovVdChipsGrid .ov-score-chip' : '#lfBottomBar .lf-bb-card';
            return Array.from(document.querySelectorAll(sel)).map(el => {
                const r = el.getBoundingClientRect();
                return { x: r.left, y: r.top, w: r.width, h: r.height };
            });
        }
    };

    // Signal ready to parent
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'o27:ready', mode: MODE }, '*');
    }
})();
