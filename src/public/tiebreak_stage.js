/**
 * Econova Season 2 — Bespoke Tie-Breaker Broadcast Stage Controller
 * Mounted automatically in both screen.html (LED Display) and overlay.html (OBS Transparent).
 * Zero emoji clutter — uses crisp inline monochrome SVG icons and tabular broadcast typography.
 */
(function () {
    'use strict';

    const isOverlay = document.body.classList.contains('overlay-mode') ||
        window.location.pathname.toLowerCase().includes('overlay');

    let rootEl = null;
    let latestState = null;
    let timerState = {
        totalMs: 15000,
        remainingMs: 15000,
        running: false,
        startedAtPerf: 0,
        startRemainingMs: 15000,
        rafId: null
    };

    const SVG = {
        clock: '<svg class="tb-q-clock-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
        bell: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
        check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
        ban: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        crown: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18h18l-2-10-4.5 4L12 5l-2.5 7L5 8z"/></svg>'
    };

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function ensureOverlayDOM() {
        if (rootEl) return rootEl;
        rootEl = document.createElement('div');
        rootEl.id = 'tieBreakStageOverlay';
        if (isOverlay) rootEl.classList.add('tb-overlay-mode');
        rootEl.innerHTML = `
            <div class="tb-stage-shell">
                <div class="tb-masthead">
                    <div class="tb-brand-lockup">
                        <img class="tb-brand-logo" src="/assets/logo-owl.png" alt="" onerror="this.style.display='none'">
                        <img class="tb-brand-logo" src="/assets/logo-text.png" alt="ECONOVA" onerror="this.style.display='none'">
                    </div>
                    <div class="tb-round-tag" id="tbMastheadTag">
                        <span class="tb-round-dot"></span>
                        <span id="tbMastheadTagText">CÂU HỎI PHỤ</span>
                    </div>
                </div>
                <div class="tb-faceoff-view" id="tbFaceoffView" style="display:none;"></div>
                <div class="tb-live-view" id="tbLiveView" style="display:none;">
                    <div class="tb-teams-strip" id="tbTeamsStrip"></div>
                    <div class="tb-question-frame" id="tbQuestionFrame">
                        <div class="tb-q-header">
                            <div class="tb-q-meta-left">
                                <span class="tb-q-badge" id="tbQBadge">CÂU HỎI PHỤ #1</span>
                                <span class="tb-q-status-pill" id="tbQStatusPill">CHỜ BẮT ĐẦU</span>
                            </div>
                            <div class="tb-q-clock-wrap">
                                ${SVG.clock}
                                <span class="tb-q-clock" id="tbQClock">15.0s</span>
                            </div>
                        </div>
                        <div class="tb-q-body" id="tbQBody">
                            <div class="tb-q-text" id="tbQText"></div>
                        </div>
                        <div class="tb-timer-track">
                            <div class="tb-timer-fill" id="tbTimerFill" style="width:100%;">
                                <span class="tb-timer-spark" id="tbTimerSpark"></span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(rootEl);
        return rootEl;
    }

    function fitQuestionText() {
        const bodyEl = document.getElementById('tbQBody');
        const textEl = document.getElementById('tbQText');
        if (!bodyEl || !textEl) return;

        const maxW = bodyEl.clientWidth - 8;
        const maxH = bodyEl.clientHeight - 28;
        if (maxW <= 0 || maxH <= 0) return;

        let lo = isOverlay ? 18 : 22;
        let hi = isOverlay ? 36 : 44;
        let best = lo;

        while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            textEl.style.fontSize = mid + 'px';
            if (textEl.scrollHeight <= maxH && textEl.scrollWidth <= maxW + 2) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        textEl.style.fontSize = best + 'px';
    }

    function paintTimerUI(remainingMs, totalMs, isRunning) {
        const clockEl = document.getElementById('tbQClock');
        const fillEl = document.getElementById('tbTimerFill');
        const sparkEl = document.getElementById('tbTimerSpark');
        const safeTotal = Math.max(1000, Number(totalMs) || 15000);
        const clampedRem = Math.max(0, Math.min(safeTotal, Number(remainingMs) || 0));
        const ratio = Math.max(0, Math.min(1, clampedRem / safeTotal));

        if (clockEl) {
            clockEl.textContent = (clampedRem / 1000).toFixed(1) + 's';
            clockEl.classList.toggle('is-low', clampedRem > 0 && clampedRem <= 3500);
            clockEl.classList.toggle('is-paused', !isRunning && clampedRem > 0 && clampedRem < safeTotal);
        }
        if (fillEl) {
            fillEl.style.width = (ratio * 100).toFixed(3) + '%';
            fillEl.classList.toggle('is-paused', !isRunning && clampedRem > 0 && clampedRem < safeTotal);
        }
        if (sparkEl) {
            sparkEl.style.opacity = ratio > 0.01 ? '1' : '0';
        }
    }

    function stopTimerLoop() {
        if (timerState.rafId) {
            cancelAnimationFrame(timerState.rafId);
            timerState.rafId = null;
        }
        timerState.running = false;
    }

    function tickTimer() {
        if (!timerState.running) return;
        const elapsed = performance.now() - timerState.startedAtPerf;
        const rem = Math.max(0, timerState.startRemainingMs - elapsed);
        timerState.remainingMs = rem;
        paintTimerUI(rem, timerState.totalMs, true);
        if (rem <= 0) {
            timerState.running = false;
            timerState.rafId = null;
            return;
        }
        timerState.rafId = requestAnimationFrame(tickTimer);
    }

    function getCompetingTeams(state) {
        const tb = state.tieBreak || {};
        const teams = Array.isArray(state.teams) ? state.teams : [];
        const eligIds = Array.isArray(tb.eligibleTeamIds) ? tb.eligibleTeamIds.map(Number) : [];
        if (eligIds.length > 0) {
            const matched = teams.filter(tm => eligIds.includes(Number(tm.id)));
            if (matched.length > 0) return matched;
        }
        return teams;
    }

    function renderStage(state) {
        latestState = state;
        const tb = state && state.tieBreak;
        const isActive = Boolean(tb && tb.active);
        const shouldHideForOther = Boolean(
            state && (state.showOverallScoreboard || state.showQRCode || state.isVideoPlaying || state.activeRound === 1)
        );

        if (!isActive || shouldHideForOther) {
            stopTimerLoop();
            document.body.classList.remove('tb-stage-active');
            if (rootEl) rootEl.classList.remove('tb-visible');
            return;
        }

        ensureOverlayDOM();
        document.body.classList.add('tb-stage-active');
        rootEl.classList.add('tb-visible');

        const q = state.currentQuestion || {};
        const isLiveQ = Boolean(q.active && q.isTieBreak);
        const teams = getCompetingTeams(state);
        const elimIds = Array.isArray(tb.eliminatedTeamIds) ? tb.eliminatedTeamIds.map(Number) : [];
        const buzzedId = state.buzzedTeam != null ? Number(state.buzzedTeam) : null;
        const winnerId = tb.winnerTeamId != null ? Number(tb.winnerTeamId) : null;
        const buzzTimes = state.buzzTimes || {};
        const totalMs = Number(tb.durationMs) || 15000;
        const stateRemMs = typeof tb.remainingMs === 'number' ? tb.remainingMs : totalMs;

        // Sync timer when server says paused or idle (avoid clobbering active 60fps loop unless reset/stopped)
        if (!tb.timerRunning) {
            stopTimerLoop();
            timerState.totalMs = totalMs;
            timerState.remainingMs = stateRemMs;
            timerState.startRemainingMs = stateRemMs;
            paintTimerUI(stateRemMs, totalMs, false);
        } else if (!timerState.running) {
            // Re-join mid-countdown (e.g., page refresh)
            timerState.totalMs = totalMs;
            timerState.startRemainingMs = stateRemMs;
            timerState.remainingMs = stateRemMs;
            timerState.startedAtPerf = performance.now();
            timerState.running = true;
            timerState.rafId = requestAnimationFrame(tickTimer);
        }

        // Update Masthead Tag
        const tagEl = document.getElementById('tbMastheadTag');
        const tagTextEl = document.getElementById('tbMastheadTagText');
        if (tagEl && tagTextEl) {
            tagEl.classList.remove('is-live', 'is-buzzed', 'is-winner');
            if (winnerId != null) {
                tagEl.classList.add('is-winner');
                tagTextEl.textContent = 'CÂU HỎI PHỤ · ĐÃ PHÂN ĐỊNH';
            } else if (buzzedId != null) {
                tagEl.classList.add('is-buzzed');
                tagTextEl.textContent = 'CÂU HỎI PHỤ · GIÀNH QUYỀN';
            } else if (isLiveQ && state.isBuzzerLocked === false) {
                tagEl.classList.add('is-live');
                tagTextEl.textContent = 'CÂU HỎI PHỤ · ĐANG MỞ CHUÔNG';
            } else {
                tagTextEl.textContent = 'CÂU HỎI PHỤ';
            }
        }

        const faceoffView = document.getElementById('tbFaceoffView');
        const liveView = document.getElementById('tbLiveView');

        if (!isLiveQ) {
            if (liveView) liveView.style.display = 'none';
            if (faceoffView) {
                faceoffView.style.display = 'flex';
                const topScore = teams.length ? teams[0].score : 0;
                const allSameScore = teams.length >= 2 && teams.every(tm => Number(tm.score) === Number(topScore));
                const subText = winnerId != null
                    ? 'Kết quả vòng Câu hỏi phụ'
                    : (allSameScore
                        ? `${teams.length} đội đồng ${topScore} điểm — Bấm chuông giành quyền trả lời nhanh`
                        : `${teams.length} đội thi đấu — Bấm chuông giành quyền trả lời nhanh`);

                const cardsHtml = teams.map((tm, idx) => {
                    const isWin = winnerId != null && Number(tm.id) === winnerId;
                    const vsHtml = (teams.length === 2 && idx === 0)
                        ? '<div class="tb-faceoff-vs">VS</div>'
                        : '';
                    return `
                        <div class="tb-faceoff-card ${isWin ? 'is-winner' : ''}">
                            <div class="tb-faceoff-name">${escapeHtml(tm.name)}</div>
                            ${tm.school ? `<div class="tb-faceoff-school">${escapeHtml(tm.school)}</div>` : ''}
                            <div class="tb-faceoff-score">${Number(tm.score) || 0} ĐIỂM</div>
                            ${isWin ? `<div class="tb-winner-pill">${SVG.crown} CHIẾN THẮNG</div>` : ''}
                        </div>
                        ${vsHtml}
                    `;
                }).join('');

                faceoffView.innerHTML = `
                    <div class="tb-faceoff-header">
                        <div class="tb-faceoff-eyebrow">PHÂN ĐỊNH NGÔI VỊ</div>
                        <h1 class="tb-faceoff-title">CÂU HỎI PHỤ</h1>
                        <div class="tb-faceoff-sub">${escapeHtml(subText)}</div>
                    </div>
                    <div class="tb-faceoff-grid">${cardsHtml}</div>
                `;
            }
            return;
        }

        // STATE B: LIVE TIE-BREAK QUESTION
        if (faceoffView) faceoffView.style.display = 'none';
        if (liveView) liveView.style.display = 'flex';

        const stripEl = document.getElementById('tbTeamsStrip');
        if (stripEl) {
            stripEl.innerHTML = teams.map(tm => {
                const tid = Number(tm.id);
                const isWinner = winnerId != null && tid === winnerId;
                const isBuzzed = buzzedId != null && tid === buzzedId;
                const isElim = elimIds.includes(tid);
                const isOpen = !isWinner && !isBuzzed && !isElim && state.isBuzzerLocked === false;

                let cls = 'tb-team-slot';
                let stateHtml = 'Sẵn sàng';
                if (isWinner) {
                    cls += ' is-winner';
                    stateHtml = `${SVG.crown} Chiến thắng`;
                } else if (isBuzzed) {
                    cls += ' is-buzzed';
                    const ms = buzzTimes[tid] != null ? buzzTimes[tid] : buzzTimes[String(tid)];
                    const msLabel = typeof ms === 'number' ? ` · ${(ms / 1000).toFixed(3)}s` : '';
                    stateHtml = `${SVG.bell} Giành quyền${msLabel}`;
                } else if (isElim) {
                    cls += ' is-eliminated';
                    stateHtml = `${SVG.ban} Hết quyền câu này`;
                } else if (isOpen) {
                    cls += ' is-open';
                    stateHtml = 'Đang mở chuông';
                }

                return `
                    <div class="${cls}">
                        <div class="tb-team-slot-info">
                            <div class="tb-team-slot-name">${escapeHtml(tm.name)}</div>
                            <div class="tb-team-slot-state">${stateHtml}</div>
                        </div>
                        <div class="tb-team-slot-score">${Number(tm.score) || 0}</div>
                    </div>
                `;
            }).join('');
        }

        // Question Frame classes & header
        const frameEl = document.getElementById('tbQuestionFrame');
        if (frameEl) {
            frameEl.classList.remove('state-open', 'state-buzzed', 'state-winner');
            if (winnerId != null) frameEl.classList.add('state-winner');
            else if (buzzedId != null) frameEl.classList.add('state-buzzed');
            else if (state.isBuzzerLocked === false) frameEl.classList.add('state-open');
        }

        const badgeEl = document.getElementById('tbQBadge');
        if (badgeEl) {
            badgeEl.textContent = `CÂU HỎI PHỤ #${q.tieBreakNumber || tb.questionNumber || 1}`;
        }

        const statusEl = document.getElementById('tbQStatusPill');
        if (statusEl) {
            statusEl.className = 'tb-q-status-pill';
            if (winnerId != null) {
                const winTm = teams.find(t => Number(t.id) === winnerId);
                statusEl.classList.add('is-winner');
                statusEl.innerHTML = `${SVG.check} ${escapeHtml(winTm ? winTm.name : ('Đội ' + winnerId))} CHIẾN THẮNG`;
            } else if (buzzedId != null) {
                const buzzTm = teams.find(t => Number(t.id) === buzzedId);
                statusEl.classList.add('is-buzzed');
                statusEl.innerHTML = `${SVG.bell} ${escapeHtml(buzzTm ? buzzTm.name : ('Đội ' + buzzedId))} ĐÃ BẤM CHUÔNG`;
            } else if (state.isBuzzerLocked === false) {
                statusEl.classList.add('is-open');
                statusEl.textContent = 'ĐANG MỞ CHUÔNG';
            } else if (stateRemMs <= 0) {
                statusEl.classList.add('is-timeout');
                statusEl.textContent = 'HẾT THỜI GIAN';
            } else if (stateRemMs < totalMs) {
                statusEl.classList.add('is-buzzed');
                statusEl.textContent = 'ĐANG TẠM DỪNG';
            } else {
                statusEl.textContent = 'CHỜ BẮT ĐẦU';
            }
        }

        const textEl = document.getElementById('tbQText');
        if (textEl) {
            const content = q.isHidden ? 'Sẵn sàng mở câu hỏi phụ...' : (q.text || '');
            if (textEl.textContent !== content) {
                textEl.textContent = content;
            }
            requestAnimationFrame(fitQuestionText);
        }
    }

    window.EconovaTieBreakStage = {
        handleState(state) {
            renderStage(state);
        },
        onStartCountdown(data) {
            if (!data) return;
            const totalMs = Math.max(1000, Number(data.totalMs) || 15000);
            const remMs = Math.max(0, Math.min(totalMs, Number(data.remainingMs) || totalMs));
            stopTimerLoop();
            timerState.totalMs = totalMs;
            timerState.startRemainingMs = remMs;
            timerState.remainingMs = remMs;
            timerState.startedAtPerf = performance.now();
            timerState.running = true;
            paintTimerUI(remMs, totalMs, true);
            timerState.rafId = requestAnimationFrame(tickTimer);
        },
        onPauseCountdown() {
            if (timerState.running) {
                const elapsed = performance.now() - timerState.startedAtPerf;
                timerState.remainingMs = Math.max(0, timerState.startRemainingMs - elapsed);
            }
            stopTimerLoop();
            paintTimerUI(timerState.remainingMs, timerState.totalMs, false);
        },
        onStopCountdown() {
            stopTimerLoop();
            const tb = latestState && latestState.tieBreak;
            const totalMs = (tb && Number(tb.durationMs)) || timerState.totalMs || 15000;
            const remMs = (tb && typeof tb.remainingMs === 'number') ? tb.remainingMs : 0;
            timerState.totalMs = totalMs;
            timerState.remainingMs = remMs;
            paintTimerUI(remMs, totalMs, false);
        }
    };

    window.addEventListener('resize', () => {
        if (rootEl && rootEl.classList.contains('tb-visible')) {
            fitQuestionText();
        }
    });

    if (window.currentState) {
        renderStage(window.currentState);
    }
})();
