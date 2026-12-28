/**
 * match_report.js — Hệ thống Biên bản & Báo cáo Trận đấu Econova Show (v2)
 * Hỗ trợ:
 *  - Xem trước trực quan 4 tab ngay trong Admin (Bảng xếp hạng, Chi tiết câu hỏi, Nhật ký điểm, Hậu kiểm)
 *  - Xuất Excel (.xlsx) nhiều sheet chuẩn chỉnh (auto-width) qua SheetJS
 *  - Xuất Biên bản A4 In / Lưu PDF (HTML chuẩn công văn có phần ký BTC / BGK / Thư ký)
 *  - Xuất JSON v2 đầy đủ cấu trúc (lưu kèm localStorage & Electron Desktop)
 */
(function (global) {
    'use strict';

    let _activeTab = 'standings';
    let _includeAudit = true;
    let _cachedState = null;

    function resolveLiveState(overrideState) {
        if (overrideState && typeof overrideState === 'object') {
            _cachedState = overrideState;
            return overrideState;
        }
        if (global.currentState && typeof global.currentState === 'object') {
            _cachedState = global.currentState;
            return global.currentState;
        }
        return _cachedState;
    }

    function setMatchReportState(state) {
        if (!state || typeof state !== 'object') return;
        _cachedState = state;
        const modal = document.getElementById('matchReportModal');
        if (modal && modal.style.display && modal.style.display !== 'none') {
            renderMatchReportModal();
        }
    }

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function fmtTime(ts) {
        if (!ts) return '—';
        try {
            return new Date(ts).toLocaleTimeString('vi-VN', {
                hour12: false,
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });
        } catch (_) {
            const d = new Date(ts);
            return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
        }
    }

    function fmtDateTime(ts) {
        try {
            return new Date(ts || Date.now()).toLocaleString('vi-VN', { hour12: false });
        } catch (_) {
            return new Date(ts || Date.now()).toISOString();
        }
    }

    function modeLabel(m) {
        const n = Number(m) || 1;
        if (n === 1) return 'Chế độ 1 (Chọn lẻ từng câu)';
        if (n === 2) return 'Chế độ 2 (Chốt gói có hiện mã câu)';
        if (n === 3) return 'Chế độ 3 (Chốt gói ẩn mã câu)';
        return `Chế độ ${n}`;
    }

    function buildMatchReportData(state, options = {}) {
        const includeAudit = options.includeAudit !== false;
        const teams = Array.isArray(state?.teams) ? state.teams : [];
        const settings = state?.settings || {};
        const r1Scores = (state?.round1 && state.round1.scores) ? state.round1.scores : {};
        const tb = state?.tieBreak || {};
        const rawScoreLog = Array.isArray(state?.scoreLog) ? state.scoreLog : [];
        // Sắp xếp theo thời gian tăng dần (từ đầu trận -> cuối trận) để đọc như biên bản
        const chronologicalScoreLog = [...rawScoreLog].sort((a, b) => (a.time || 0) - (b.time || 0));
        const rawLedger = Array.isArray(state?.matchLedger) ? state.matchLedger : [];
        const hopeUsedSet = new Set((state?.hopeStarUsedTeams || []).map(Number));

        const teamNameMap = {};
        teams.forEach(t => { teamNameMap[Number(t.id)] = t.name || `Đội ${t.id}`; });

        // Tổng hợp thống kê theo từng đội
        const statsByTeam = {};
        teams.forEach(t => {
            const tid = Number(t.id);
            const r1 = r1Scores[tid] || r1Scores[String(tid)] || {};
            statsByTeam[tid] = {
                mainCorrect: 0,
                mainWrong: 0,
                stealCorrect: 0,
                stealWrong: 0,
                hopeStarUsed: hopeUsedSet.has(tid),
                hopeStarOutcome: hopeUsedSet.has(tid) ? 'Đã dùng' : 'Chưa dùng',
                totalPlus: 0,
                totalMinus: 0,
                r1Pitch: Number(r1.pitch) || 0,
                r1Qa: Number(r1.qa) || 0,
                r1Total: Number(r1.total) || 0,
                r1Applied: Math.round(Number(r1.appliedDelta) || 0),
                tbAwarded: 0
            };
        });

        const formattedScoreLog = chronologicalScoreLog.map((l, i) => {
            const tid = Number(l.teamId);
            const delta = Number(l.delta) || 0;
            const st = statsByTeam[tid];
            const cat = l.category || inferCategory(l.reason, delta);
            if (st) {
                if (delta > 0) st.totalPlus += delta;
                if (delta < 0) st.totalMinus += Math.abs(delta);
                if (cat === 'tiebreak_win') st.tbAwarded += delta;
                if (rawLedger.length === 0) {
                    if (cat === 'main_correct') st.mainCorrect++;
                    else if (cat === 'main_wrong') st.mainWrong++;
                    else if (cat === 'steal_correct') st.stealCorrect++;
                    else if (cat === 'steal_wrong') st.stealWrong++;
                }
            }
            const qm = l.questionMeta || null;
            const qSummary = qm
                ? (qm.isTieBreak
                    ? `Câu hỏi phụ #${qm.tieBreakNumber || 1}`
                    : `${qm.points || 0}đ${qm.displayIdx ? ' · Câu #' + qm.displayIdx : ''}${qm.isHopeStar ? ' · ⭐ NSHV' : ''}${qm.isVideo ? ' · 🎬 Video' : ''}`)
                : '';
            return {
                seq: i + 1,
                id: l.id || `log_${i + 1}`,
                time: l.time || 0,
                timeStr: l.timeStr || fmtTime(l.time),
                round: l.round || (cat === 'round1' ? 'Vòng 1' : (cat.startsWith('tiebreak') ? 'Câu hỏi phụ' : 'Vòng 2')),
                teamId: tid,
                teamName: l.teamName || teamNameMap[tid] || `Đội ${tid}`,
                delta,
                scoreAfter: l.scoreAfter != null ? Number(l.scoreAfter) : null,
                reason: l.reason || '',
                category: cat,
                buzzTimeMs: l.buzzTimeMs != null ? Number(l.buzzTimeMs) : null,
                questionSummary: qSummary,
                questionText: qm?.text || '',
                questionAnswer: qm?.answer || ''
            };
        });

        const questionLedger = rawLedger.map((r, i) => {
            const mainId = r.mainTeamId != null ? Number(r.mainTeamId) : null;
            const stealId = r.stealTeamId != null ? Number(r.stealTeamId) : null;
            if (!r.isTieBreak && mainId != null && statsByTeam[mainId]) {
                if (r.mainResult === 'correct') {
                    statsByTeam[mainId].mainCorrect++;
                    if (r.isHopeStar) {
                        statsByTeam[mainId].hopeStarUsed = true;
                        statsByTeam[mainId].hopeStarOutcome = 'Đúng (×2)';
                    }
                } else if (r.mainResult === 'wrong') {
                    statsByTeam[mainId].mainWrong++;
                    if (r.isHopeStar) {
                        statsByTeam[mainId].hopeStarUsed = true;
                        statsByTeam[mainId].hopeStarOutcome = 'Sai (-điểm)';
                    }
                }
            }
            if (!r.isTieBreak && stealId != null && statsByTeam[stealId]) {
                if (r.stealResult === 'correct') statsByTeam[stealId].stealCorrect++;
                else if (r.stealResult === 'wrong') statsByTeam[stealId].stealWrong++;
            }
            return {
                seq: i + 1,
                timeStr: r.timeStr || fmtTime(r.time),
                round: r.round || (r.isTieBreak ? 'Câu hỏi phụ' : 'Vòng 2'),
                isTieBreak: Boolean(r.isTieBreak),
                tieBreakNumber: r.tieBreakNumber || null,
                mainTeamId: mainId,
                mainTeamName: r.mainTeamName || (mainId != null ? (teamNameMap[mainId] || `Đội ${mainId}`) : (r.isTieBreak ? 'Các đội Tie-Break' : '—')),
                points: Number(r.points) || 0,
                displayIdx: r.displayIdx != null ? r.displayIdx : (r.idx != null ? Number(r.idx) + 1 : null),
                isVideo: Boolean(r.isVideo),
                isHopeStar: Boolean(r.isHopeStar),
                text: r.text || '',
                answer: r.answer || '',
                mainResult: r.mainResult || 'unanswered',
                mainDelta: Number(r.mainDelta) || 0,
                stealTeamId: stealId,
                stealTeamName: r.stealTeamName || (stealId != null ? (teamNameMap[stealId] || `Đội ${stealId}`) : ''),
                stealResult: r.stealResult || null,
                stealDelta: Number(r.stealDelta) || 0,
                buzzTimeMs: r.buzzTimeMs != null ? Number(r.buzzTimeMs) : null,
                tieBreakWrongTeams: Array.isArray(r.tieBreakWrongTeams) ? r.tieBreakWrongTeams : []
            };
        });

        const tbWinnerId = tb.winnerTeamId != null ? Number(tb.winnerTeamId) : null;
        const tbEligibleSet = new Set((tb.eligibleTeamIds || []).map(Number));

        const teamsSorted = [...teams].sort((a, b) => {
            if (tbWinnerId != null) {
                if (Number(a.id) === tbWinnerId && Number(b.id) !== tbWinnerId && (a.score || 0) === (b.score || 0)) return -1;
                if (Number(b.id) === tbWinnerId && Number(a.id) !== tbWinnerId && (a.score || 0) === (b.score || 0)) return 1;
            }
            return (Number(b.score) || 0) - (Number(a.score) || 0);
        });

        const standings = teamsSorted.map((t, idx) => {
            const tid = Number(t.id);
            const st = statsByTeam[tid] || {};
            const totalScore = Number(t.score) || 0;
            const round1Score = st.r1Applied || 0;
            const round2Score = totalScore - round1Score - (st.tbAwarded || 0);
            let tieBreakNote = '—';
            if (tbWinnerId === tid) tieBreakNote = 'Thắng Câu hỏi phụ';
            else if (tbEligibleSet.has(tid)) tieBreakNote = 'Tham gia Câu hỏi phụ';

            return {
                rank: idx + 1,
                id: tid,
                name: t.name || `Đội ${tid}`,
                school: t.school || '',
                round1Pitch: st.r1Pitch || 0,
                round1Qa: st.r1Qa || 0,
                round1Total: st.r1Total || 0,
                round1Applied: round1Score,
                round2Score,
                tieBreakScore: st.tbAwarded || 0,
                score: totalScore,
                tieBreakNote,
                mainCorrect: st.mainCorrect || 0,
                mainWrong: st.mainWrong || 0,
                stealCorrect: st.stealCorrect || 0,
                stealWrong: st.stealWrong || 0,
                hopeStarOutcome: st.hopeStarOutcome || 'Chưa dùng',
                totalPlus: st.totalPlus || 0,
                totalMinus: st.totalMinus || 0
            };
        });

        const round1Details = teams.map(t => {
            const tid = Number(t.id);
            const st = statsByTeam[tid] || {};
            const finished = Array.isArray(state?.round1?.finishedTeams) && state.round1.finishedTeams.map(Number).includes(tid);
            return {
                teamId: tid,
                teamName: t.name || `Đội ${tid}`,
                school: t.school || '',
                pitch: st.r1Pitch || 0,
                qa: st.r1Qa || 0,
                total: st.r1Total || 0,
                appliedToScore: st.r1Applied || 0,
                status: finished ? 'Đã hoàn thành' : (st.r1Total > 0 ? 'Đã chấm điểm' : 'Chưa chấm')
            };
        });

        // Audit data (Swap Video + Anti-Cheat + Manual/Undo)
        const swapLog = Array.isArray(state?.swapLog) ? state.swapLog.map((s, idx) => ({
            seq: idx + 1,
            timeStr: fmtTime(s.time || s.at),
            turnKey: s.turnKey || s.turnId || '',
            teamId: s.teamId != null ? Number(s.teamId) : null,
            teamName: s.teamId != null ? (teamNameMap[Number(s.teamId)] || `Đội ${s.teamId}`) : '',
            points: s.points || '',
            fromSlot: s.slotA || s.fromSlot || '',
            toSlot: s.slotB || s.toSlot || '',
            reason: s.reason === 'exceed_K' ? 'Vượt giới hạn K câu video' : (s.reason === 'look_ahead' ? 'Dự phòng Look-ahead cho đội sau' : (s.reason || ''))
        })) : [];

        const antiCheatRows = [];
        const acObj = state?.antiCheatViolations || {};
        const bannedSet = new Set((state?.bannedTeams || []).map(Number));
        Object.keys(acObj).forEach(k => {
            const tid = Number(k);
            const val = acObj[k];
            const count = typeof val === 'number' ? val : (Array.isArray(val) ? val.length : (val && val.count ? Number(val.count) : 0));
            if (count > 0 || bannedSet.has(tid)) {
                antiCheatRows.push({
                    teamId: tid,
                    teamName: teamNameMap[tid] || `Đội ${tid}`,
                    violations: count,
                    banned: bannedSet.has(tid) ? 'ĐÃ KHÓA CHUÔNG' : 'Cảnh báo'
                });
            }
        });

        const manualAndUndoLogs = [
            ...formattedScoreLog
                .filter(l => l.category === 'manual')
                .map(l => ({
                    timeStr: l.timeStr,
                    type: 'Chỉnh điểm thủ công',
                    teamName: l.teamName,
                    delta: l.delta,
                    detail: l.reason
                })),
            ...(Array.isArray(state?.auditLog) ? state.auditLog.map(a => ({
                timeStr: a.timeStr || fmtTime(a.time),
                type: a.action === 'undo_score' ? 'Hoàn tác (Undo)' : (a.action || 'Audit'),
                teamName: a.teamName || '',
                delta: a.originalDelta != null ? -Number(a.originalDelta) : 0,
                detail: a.detail || ''
            })) : [])
        ];

        const stealCount = questionLedger.filter(q => !q.isTieBreak && q.stealTeamId != null).length
            || formattedScoreLog.filter(l => l.category === 'steal_correct' || l.category === 'steal_wrong').length;
        const hopeStarCount = Math.max(
            questionLedger.filter(q => q.isHopeStar).length,
            hopeUsedSet.size
        );
        const totalQuestionsPlayed = questionLedger.length || countPlayedQuestionsFallback(state?.playedQuestions);

        const now = Date.now();
        const report = {
            reportVersion: 2,
            title: settings.matchName || 'Trận Đấu Econova Show',
            pin: state?.roomPIN || global.currentRoomPin || 'DEFAULT',
            exportedAt: fmtDateTime(now),
            timestamp: now,
            summary: {
                leaderName: standings[0]?.name || '—',
                leaderScore: standings[0]?.score ?? 0,
                teamCount: teams.length,
                totalQuestionsPlayed,
                round2QuestionsPlayed: questionLedger.filter(q => !q.isTieBreak).length || countPlayedQuestionsFallback(state?.playedQuestions),
                tieBreakQuestionsPlayed: questionLedger.filter(q => q.isTieBreak).length,
                stealCount,
                hopeStarCount,
                totalScoreEvents: formattedScoreLog.length,
                selectionModeText: modeLabel(settings.questionSelectionMode),
                questionsPerTeam: Number(settings.questionsPerTeam) || 3,
                maxVideoPerTeam: settings.maxVideoPerTeam == null ? 'Không giới hạn' : `${settings.maxVideoPerTeam} câu/đội`,
                buzzerDelayMs: Number(settings.buzzerDelayMs) || 0
            },
            settings,
            standings,
            round1: round1Details,
            questionLedger,
            tieBreak: {
                played: questionLedger.some(q => q.isTieBreak) || tbWinnerId != null,
                winnerTeamId: tbWinnerId,
                winnerTeamName: tbWinnerId != null ? (teamNameMap[tbWinnerId] || `Đội ${tbWinnerId}`) : '',
                eligibleTeams: (tb.eligibleTeamIds || []).map(id => teamNameMap[Number(id)] || `Đội ${id}`),
                awardPoints: Number(tb.awardPoints) || 0
            },
            scoreLog: formattedScoreLog,
            teamQuestionHistory: state?.teamQuestionHistory || {},
            playedQuestions: state?.playedQuestions || {}
        };

        if (includeAudit) {
            report.audit = {
                swapLog,
                antiCheat: antiCheatRows,
                manualAndUndo: manualAndUndoLogs
            };
        }

        return report;
    }

    function inferCategory(reason, delta) {
        const r = String(reason || '').toLowerCase();
        if (r.includes('vòng 1') || r.includes('pitch')) return 'round1';
        if (r.includes('câu hỏi phụ')) return delta > 0 ? 'tiebreak_win' : 'tiebreak_wrong';
        if (r.includes('đội chính') && r.includes('đúng')) return 'main_correct';
        if (r.includes('đội chính') && r.includes('sai')) return 'main_wrong';
        if (r.includes('giành quyền') && r.includes('đúng')) return 'steal_correct';
        if (r.includes('bị trừ vì đội khác')) return 'steal_deduct';
        if (r.includes('bấm chuông') && r.includes('sai')) return 'steal_wrong';
        return 'manual';
    }

    function countPlayedQuestionsFallback(pq) {
        if (!pq || typeof pq !== 'object') return 0;
        return ['10', '20', '40'].reduce((acc, k) => acc + (Array.isArray(pq[k]) ? pq[k].length : 0), 0);
    }

    function persistLocalHistory(report) {
        try {
            const historyKey = 'econova_history_' + report.pin;
            localStorage.setItem(historyKey, JSON.stringify(report));
            let allHistory = JSON.parse(localStorage.getItem('econova_all_matches') || '[]');
            allHistory = allHistory.filter(m => m.pin !== report.pin);
            allHistory.unshift({
                pin: report.pin,
                title: report.title,
                time: report.exportedAt,
                topScore: report.standings[0]?.score || 0
            });
            if (allHistory.length > 50) allHistory.pop();
            localStorage.setItem('econova_all_matches', JSON.stringify(allHistory));
        } catch (_) {}

        if (global.electronAPI && global.electronAPI.saveMatchHistory) {
            global.electronAPI.saveMatchHistory(report).catch(() => {});
        }
    }

    function autoFitCols(ws, rows) {
        if (!Array.isArray(rows) || rows.length === 0) return;
        const colWidths = [];
        rows.forEach(row => {
            (row || []).forEach((cell, idx) => {
                const s = String(cell == null ? '' : cell);
                const len = Math.min(58, Math.max(8, s.length + 3));
                if (!colWidths[idx] || len > colWidths[idx]) colWidths[idx] = len;
            });
        });
        ws['!cols'] = colWidths.map(wch => ({ wch }));
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function makeFileBase(report) {
        const dateTag = new Date(report.timestamp || Date.now()).toISOString().slice(0, 10);
        return `Econova_BaoCao_TranDau_${report.pin}_${dateTag}`;
    }

    // =========================================================================
    // 1. XUẤT EXCEL (.XLSX) NHIỀU SHEET CHUYÊN NGHIỆP
    // =========================================================================
    function buildExcelWorkbook(report) {
        if (typeof global.XLSX === 'undefined') {
            throw new Error('Thư viện Excel (SheetJS) chưa sẵn sàng. Vui lòng thử lại sau giây lát hoặc xuất Biên bản In/PDF.');
        }
        const XLSX = global.XLSX;
        const wb = XLSX.utils.book_new();

        // Sheet 1: Bảng Xếp Hạng & Thông Tin Trận Đấu
        const s1Rows = [
            ['BIÊN BẢN TỔNG HỢP KẾT QUẢ TRẬN ĐẤU — ECONOVA SHOW'],
            ['Tên trận đấu', report.title, '', 'Mã phòng PIN', report.pin],
            ['Thời điểm xuất', report.exportedAt, '', 'Chế độ chọn gói', report.summary.selectionModeText],
            ['Số câu/đội', report.summary.questionsPerTeam, '', 'Hạn mức câu Video/đội', report.summary.maxVideoPerTeam],
            ['Tổng câu đã thi', `${report.summary.totalQuestionsPlayed} (V2: ${report.summary.round2QuestionsPlayed}, CHP: ${report.summary.tieBreakQuestionsPlayed})`, '', 'Số lượt giành quyền / NSHV', `${report.summary.stealCount} giành quyền / ${report.summary.hopeStarCount} NSHV`],
            [],
            ['Hạng', 'Đội thi', 'Trường / Đơn vị', 'Điểm Vòng 1 (BGK)', 'Điểm Vòng 2 (Đấu trí)', 'Điểm CHP', 'TỔNG ĐIỂM', 'Câu hỏi phụ', 'Đúng lượt chính', 'Sai lượt chính', 'Giành quyền Đúng', 'Giành quyền Sai', 'Ngôi sao hy vọng']
        ];
        report.standings.forEach(t => {
            s1Rows.push([
                t.rank, t.name, t.school, t.round1Applied, t.round2Score, t.tieBreakScore, t.score,
                t.tieBreakNote, t.mainCorrect, t.mainWrong, t.stealCorrect, t.stealWrong, t.hopeStarOutcome
            ]);
        });
        const ws1 = XLSX.utils.aoa_to_sheet(s1Rows);
        autoFitCols(ws1, s1Rows);
        XLSX.utils.book_append_sheet(wb, ws1, 'Bang_Xep_Hang');

        // Sheet 2: Chi Tiết Từng Câu Hỏi
        const s2Rows = [[
            'STT', 'Thời gian', 'Vòng', 'Đội chính', 'Mức điểm', 'Mã câu (#)', 'Loại câu',
            'Ngôi sao hy vọng', 'Nội dung câu hỏi', 'Đáp án', 'Kết quả đội chính',
            'Điểm đội chính', 'Đội giành quyền / Thắng CHP', 'KQ giành quyền', 'Tốc độ bấm (ms)', 'Điểm giành quyền', 'Ghi chú CHP sai'
        ]];
        report.questionLedger.forEach(q => {
            const mainResLabel = q.mainResult === 'correct' ? 'ĐÚNG' : (q.mainResult === 'wrong' ? 'SAI' : (q.isTieBreak ? 'Câu hỏi phụ' : 'Chưa chấm'));
            const stealResLabel = q.stealResult === 'correct' ? 'ĐÚNG' : (q.stealResult === 'wrong' ? 'SAI' : '');
            const wrongTbStr = (q.tieBreakWrongTeams || []).map(w => `${w.teamName}${w.buzzTimeMs != null ? ` (${w.buzzTimeMs}ms)` : ''}`).join(', ');
            s2Rows.push([
                q.seq, q.timeStr, q.round, q.mainTeamName, q.isTieBreak ? `CHP #${q.tieBreakNumber || 1}` : q.points,
                q.displayIdx != null ? `#${q.displayIdx}` : '', q.isVideo ? 'Video' : 'Chữ',
                q.isHopeStar ? 'CÓ (×2)' : 'Không', q.text, q.answer, mainResLabel,
                q.mainDelta, q.stealTeamName || '', stealResLabel, q.buzzTimeMs != null ? q.buzzTimeMs : '',
                q.stealDelta || '', wrongTbStr
            ]);
        });
        if (s2Rows.length === 1) {
            s2Rows.push(['—', '', '', 'Chưa có câu hỏi Vòng 2 / Câu hỏi phụ được ghi nhận', '', '', '', '', '', '', '', '', '', '', '', '', '']);
        }
        const ws2 = XLSX.utils.aoa_to_sheet(s2Rows);
        autoFitCols(ws2, s2Rows);
        XLSX.utils.book_append_sheet(wb, ws2, 'Chi_Tiet_Cau_Hoi');

        // Sheet 3: Nhật Ký Biến Động Điểm (Full)
        const s3Rows = [['STT', 'Thời gian', 'Vòng', 'Đội thi', 'Thay đổi (+/-)', 'Điểm sau', 'Lý do', 'Tốc độ bấm (ms)', 'Thông tin câu hỏi']];
        report.scoreLog.forEach(l => {
            s3Rows.push([
                l.seq, l.timeStr, l.round, l.teamName, l.delta, l.scoreAfter != null ? l.scoreAfter : '',
                l.reason, l.buzzTimeMs != null ? l.buzzTimeMs : '', l.questionSummary
            ]);
        });
        const ws3 = XLSX.utils.aoa_to_sheet(s3Rows);
        autoFitCols(ws3, s3Rows);
        XLSX.utils.book_append_sheet(wb, ws3, 'Nhat_Ky_Diem');

        // Sheet 4: Vòng 1 (BGK & Thuyết trình)
        const s4Rows = [['Đội thi', 'Trường / Đơn vị', 'Điểm Thuyết trình (Pitch)', 'Điểm Phản biện (Q&A)', 'Tổng điểm BGK', 'Đã cộng vào bảng điểm', 'Trạng thái']];
        report.round1.forEach(r => {
            s4Rows.push([r.teamName, r.school, r.pitch, r.qa, r.total, r.appliedToScore, r.status]);
        });
        const ws4 = XLSX.utils.aoa_to_sheet(s4Rows);
        autoFitCols(ws4, s4Rows);
        XLSX.utils.book_append_sheet(wb, ws4, 'Vong_1_BGK');

        // Sheet 5: Hậu Kiểm Nội Bộ (nếu bật)
        if (report.audit) {
            const s5Rows = [
                ['MỤC 1: NHẬT KÝ HOÁN ĐỔI VIDEO TỰ ĐỘNG (SILENT SWAP)'],
                ['STT', 'Thời gian', 'Đội', 'Mức điểm', 'Ô gốc', 'Ô hoán đổi', 'Lý do']
            ];
            if (report.audit.swapLog.length === 0) {
                s5Rows.push(['—', '', 'Không phát sinh hoán đổi video', '', '', '', '']);
            } else {
                report.audit.swapLog.forEach(s => s5Rows.push([s.seq, s.timeStr, s.teamName, s.points, s.fromSlot, s.toSlot, s.reason]));
            }
            s5Rows.push([]);
            s5Rows.push(['MỤC 2: CẢNH BÁO CHỐNG GIAN LẬN (CHUYỂN TAB / MẤT FOCUS)']);
            s5Rows.push(['Đội thi', 'Số lần cảnh báo', 'Trạng thái']);
            if (report.audit.antiCheat.length === 0) {
                s5Rows.push(['Không ghi nhận vi phạm', 0, 'An toàn']);
            } else {
                report.audit.antiCheat.forEach(a => s5Rows.push([a.teamName, a.violations, a.banned]));
            }
            s5Rows.push([]);
            s5Rows.push(['MỤC 3: CHỈNH ĐIỂM THỦ CÔNG & HOÀN TÁC (UNDO)']);
            s5Rows.push(['Thời gian', 'Loại thao tác', 'Đội thi', 'Thay đổi (+/-)', 'Chi tiết']);
            if (report.audit.manualAndUndo.length === 0) {
                s5Rows.push(['—', 'Không có chỉnh sửa thủ công / Undo', '', '', '']);
            } else {
                report.audit.manualAndUndo.forEach(m => s5Rows.push([m.timeStr, m.type, m.teamName, m.delta, m.detail]));
            }
            const ws5 = XLSX.utils.aoa_to_sheet(s5Rows);
            autoFitCols(ws5, s5Rows);
            XLSX.utils.book_append_sheet(wb, ws5, 'Hau_Kiem_Noi_Bo');
        }

        return wb;
    }

    function exportMatchExcel() {
        const state = resolveLiveState();
        if (!state) { alert('Chưa có dữ liệu trận đấu!'); return; }
        const report = buildMatchReportData(state, { includeAudit: _includeAudit });
        persistLocalHistory(report);
        try {
            const wb = buildExcelWorkbook(report);
            global.XLSX.writeFile(wb, `${makeFileBase(report)}.xlsx`);
        } catch (err) {
            alert('Không thể xuất Excel: ' + (err && err.message ? err.message : err));
        }
    }

    // =========================================================================
    // 2. XUẤT BIÊN BẢN IN / PDF (A4 CHUẨN CÔNG VĂN TRUYỀN HÌNH)
    // =========================================================================
    function buildPrintableReportHtml(report) {
        const standingsRows = report.standings.map(t => `
            <tr>
                <td class="c bold">#${t.rank}</td>
                <td class="bold">${esc(t.name)}</td>
                <td>${esc(t.school || '—')}</td>
                <td class="c">${t.round1Applied}</td>
                <td class="c">${t.round2Score}</td>
                <td class="c score-big">${t.score}</td>
                <td class="c">${t.mainCorrect}/${t.mainCorrect + t.mainWrong}</td>
                <td class="c">${t.stealCorrect} Đúng · ${t.stealWrong} Sai</td>
                <td class="c">${esc(t.hopeStarOutcome)}</td>
                <td class="c">${esc(t.tieBreakNote)}</td>
            </tr>
        `).join('');

        const questionRows = report.questionLedger.length
            ? report.questionLedger.map(q => {
                const mainBadge = q.mainResult === 'correct'
                    ? '<span class="bdg ok">ĐÚNG</span>'
                    : (q.mainResult === 'wrong' ? '<span class="bdg err">SAI</span>' : '<span class="bdg neu">CHP</span>');
                const stealInfo = q.stealTeamName
                    ? `<strong>${esc(q.stealTeamName)}</strong> (${q.stealResult === 'correct' ? 'ĐÚNG' : 'SAI'}${q.buzzTimeMs != null ? `, ${q.buzzTimeMs}ms` : ''})`
                    : '—';
                const wrongTb = (q.tieBreakWrongTeams || []).length
                    ? `<div class="sub">Trả lời sai: ${q.tieBreakWrongTeams.map(w => esc(w.teamName)).join(', ')}</div>`
                    : '';
                return `
                    <tr>
                        <td class="c">${q.seq}</td>
                        <td class="c">${esc(q.round)}<div class="sub">${esc(q.timeStr)}</div></td>
                        <td class="bold">${esc(q.mainTeamName)}</td>
                        <td class="c">${q.isTieBreak ? `CHP #${q.tieBreakNumber || 1}` : `${q.points}đ`}${q.displayIdx != null ? `<div class="sub">Câu #${q.displayIdx}</div>` : ''}</td>
                        <td class="c">${q.isVideo ? '🎬 Video' : 'Chữ'}${q.isHopeStar ? '<div class="sub star">⭐ NSHV</div>' : ''}</td>
                        <td>
                            <div>${esc(q.text || '—')}</div>
                            ${q.answer ? `<div class="ans">Đáp án: ${esc(q.answer)}</div>` : ''}
                        </td>
                        <td class="c">${mainBadge}${q.mainDelta ? `<div class="sub">${q.mainDelta > 0 ? '+' : ''}${q.mainDelta}đ</div>` : ''}</td>
                        <td>${stealInfo}${q.stealDelta ? `<div class="sub">${q.stealDelta > 0 ? '+' : ''}${q.stealDelta}đ</div>` : ''}${wrongTb}</td>
                    </tr>
                `;
            }).join('')
            : '<tr><td colspan="8" class="c muted">Chưa có lượt câu hỏi Vòng 2 / Câu hỏi phụ nào được ghi nhận.</td></tr>';

        const logRows = report.scoreLog.length
            ? report.scoreLog.map(l => `
                <tr>
                    <td class="c">${l.seq}</td>
                    <td class="c">${esc(l.timeStr)}</td>
                    <td class="c">${esc(l.round)}</td>
                    <td class="bold">${esc(l.teamName)}</td>
                    <td class="c ${l.delta > 0 ? 'pos' : (l.delta < 0 ? 'neg' : '')}">${l.delta > 0 ? '+' : ''}${l.delta}</td>
                    <td class="c bold">${l.scoreAfter != null ? l.scoreAfter : '—'}</td>
                    <td>${esc(l.reason)}${l.questionSummary ? `<div class="sub">${esc(l.questionSummary)}</div>` : ''}</td>
                </tr>
            `).join('')
            : '<tr><td colspan="7" class="c muted">Chưa có biến động điểm.</td></tr>';

        const auditSection = report.audit ? `
            <section class="sec page-break">
                <h2>IV. PHỤ LỤC HẬU KIỂM & MINH BẠCH (NỘI BỘ BTC)</h2>
                <div class="audit-grid">
                    <div>
                        <h3>1. Hoán đổi Video tự động (Silent Swap)</h3>
                        ${report.audit.swapLog.length ? `
                            <table><thead><tr><th>Thời gian</th><th>Đội</th><th>Mức</th><th>Hoán đổi</th><th>Lý do</th></tr></thead>
                            <tbody>${report.audit.swapLog.map(s => `<tr><td>${esc(s.timeStr)}</td><td>${esc(s.teamName)}</td><td class="c">${esc(s.points)}</td><td>${esc(s.fromSlot)} → ${esc(s.toSlot)}</td><td>${esc(s.reason)}</td></tr>`).join('')}</tbody></table>
                        ` : '<p class="muted">Không phát sinh hoán đổi video trong trận đấu.</p>'}
                    </div>
                    <div>
                        <h3>2. Cảnh báo chống gian lận</h3>
                        ${report.audit.antiCheat.length ? `
                            <table><thead><tr><th>Đội thi</th><th>Số lần cảnh báo</th><th>Trạng thái</th></tr></thead>
                            <tbody>${report.audit.antiCheat.map(a => `<tr><td>${esc(a.teamName)}</td><td class="c bold">${a.violations}</td><td class="c">${esc(a.banned)}</td></tr>`).join('')}</tbody></table>
                        ` : '<p class="muted">Không ghi nhận vi phạm chuyển tab / mất kết nối bất thường.</p>'}
                    </div>
                </div>
                <h3 style="margin-top:14px;">3. Chỉnh điểm thủ công & Hoàn tác (Undo)</h3>
                ${report.audit.manualAndUndo.length ? `
                    <table><thead><tr><th>Thời gian</th><th>Loại</th><th>Đội thi</th><th>Thay đổi</th><th>Chi tiết</th></tr></thead>
                    <tbody>${report.audit.manualAndUndo.map(m => `<tr><td class="c">${esc(m.timeStr)}</td><td>${esc(m.type)}</td><td>${esc(m.teamName)}</td><td class="c">${m.delta > 0 ? '+' : ''}${m.delta}</td><td>${esc(m.detail)}</td></tr>`).join('')}</tbody></table>
                ` : '<p class="muted">Không có thao tác chỉnh điểm thủ công hoặc hoàn tác.</p>'}
            </section>
        ` : '';

        return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<title>Biên Bản Trận Đấu — ${esc(report.title)} (PIN ${esc(report.pin)})</title>
<style>
    @page { size: A4 portrait; margin: 14mm 12mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Segoe UI', 'Roboto', Arial, sans-serif; color: #0f172a; background: #f1f5f9; margin: 0; padding: 20px; font-size: 12.5px; line-height: 1.45; }
    .toolbar { max-width: 960px; margin: 0 auto 14px; display: flex; justify-content: space-between; align-items: center; background: #0f172a; color: #fff; padding: 10px 16px; border-radius: 10px; }
    .toolbar button { background: #0284c7; color: #fff; border: none; padding: 8px 14px; border-radius: 7px; font-weight: 700; cursor: pointer; margin-left: 8px; font-size: 13px; }
    .toolbar button.sec-btn { background: #334155; }
    .sheet { max-width: 960px; margin: 0 auto; background: #fff; padding: 28px 32px; border-radius: 10px; box-shadow: 0 12px 32px rgba(15,23,42,0.12); }
    .hdr { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #0c4a6e; padding-bottom: 14px; margin-bottom: 16px; }
    .hdr-title h1 { margin: 0; font-size: 21px; color: #0c4a6e; letter-spacing: 0.5px; text-transform: uppercase; }
    .hdr-title .sub-h { color: #475569; font-size: 12.5px; margin-top: 3px; }
    .meta-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 14px; margin-bottom: 18px; }
    .meta-item span { display: block; font-size: 10.5px; color: #64748b; text-transform: uppercase; font-weight: 700; }
    .meta-item strong { font-size: 13px; color: #0f172a; }
    .sec { margin-bottom: 20px; }
    h2 { font-size: 14.5px; color: #0c4a6e; border-left: 4px solid #0284c7; padding-left: 10px; margin: 0 0 10px; text-transform: uppercase; }
    h3 { font-size: 13px; color: #1e293b; margin: 6px 0 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; }
    th { background: #e2e8f0; color: #0f172a; font-weight: 700; text-align: center; }
    tr:nth-child(even) td { background: #f8fafc; }
    .c { text-align: center; }
    .bold { font-weight: 700; }
    .score-big { font-size: 15px; font-weight: 900; color: #0c4a6e; }
    .pos { color: #047857; font-weight: 700; }
    .neg { color: #b91c1c; font-weight: 700; }
    .sub { font-size: 10.5px; color: #64748b; margin-top: 2px; }
    .star { color: #b45309; font-weight: 700; }
    .ans { font-size: 11.5px; color: #0369a1; font-weight: 600; margin-top: 3px; }
    .muted { color: #64748b; font-style: italic; }
    .bdg { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 10.5px; font-weight: 800; }
    .bdg.ok { background: #dcfce7; color: #166534; }
    .bdg.err { background: #fee2e2; color: #991b1b; }
    .bdg.neu { background: #e0f2fe; color: #075985; }
    .audit-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 28px; text-align: center; page-break-inside: avoid; }
    .sig-box strong { display: block; font-size: 12.5px; text-transform: uppercase; }
    .sig-box span { display: block; font-size: 11px; color: #64748b; font-style: italic; margin-top: 2px; }
    .sig-space { height: 64px; }
    @media print {
        body { background: #fff; padding: 0; }
        .toolbar { display: none !important; }
        .sheet { box-shadow: none; padding: 0; max-width: none; }
        .page-break { page-break-before: always; }
    }
</style>
</head>
<body>
    <div class="toolbar">
        <div><strong>BIÊN BẢN TRẬN ĐẤU ECONOVA SHOW</strong> · PIN ${esc(report.pin)}</div>
        <div>
            <button onclick="window.print()">🖨️ In / Lưu PDF</button>
            <button class="sec-btn" onclick="downloadSelf()">💾 Tải file HTML</button>
        </div>
    </div>
    <div class="sheet">
        <div class="hdr">
            <div class="hdr-title">
                <h1>BIÊN BẢN TỔNG HỢP KẾT QUẢ TRẬN ĐẤU</h1>
                <div class="sub-h">Chương trình: <strong>${esc(report.title)}</strong> · Xuất lúc ${esc(report.exportedAt)}</div>
            </div>
            <div style="text-align:right; font-size:12px;">
                <div>Mã phòng: <strong>${esc(report.pin)}</strong></div>
                <div>Tổng số câu đã thi: <strong>${report.summary.totalQuestionsPlayed}</strong></div>
            </div>
        </div>

        <div class="meta-grid">
            <div class="meta-item"><span>Đội dẫn đầu</span><strong>${esc(report.summary.leaderName)} (${report.summary.leaderScore}đ)</strong></div>
            <div class="meta-item"><span>Chế độ chọn gói</span><strong>${esc(report.summary.selectionModeText)}</strong></div>
            <div class="meta-item"><span>Cấu hình gói câu</span><strong>${report.summary.questionsPerTeam} câu/đội · Video: ${esc(report.summary.maxVideoPerTeam)}</strong></div>
            <div class="meta-item"><span>Thống kê nhanh</span><strong>${report.summary.stealCount} giành quyền · ${report.summary.hopeStarCount} NSHV</strong></div>
        </div>

        <section class="sec">
            <h2>I. BẢNG XẾP HẠNG & THỐNG KÊ TỔNG HỢP</h2>
            <table>
                <thead>
                    <tr>
                        <th>Hạng</th><th>Đội thi</th><th>Trường / Đơn vị</th><th>Vòng 1</th><th>Vòng 2</th>
                        <th>Tổng điểm</th><th>Lượt chính</th><th>Giành quyền</th><th>Ngôi sao HV</th><th>Câu hỏi phụ</th>
                    </tr>
                </thead>
                <tbody>${standingsRows}</tbody>
            </table>
        </section>

        <section class="sec">
            <h2>II. DIỄN BIẾN CHI TIẾT TỪNG CÂU HỎI (VÒNG 2 & CÂU HỎI PHỤ)</h2>
            <table>
                <thead>
                    <tr>
                        <th>STT</th><th>Vòng / Giờ</th><th>Đội chính</th><th>Mức / Mã</th><th>Loại / NSHV</th>
                        <th>Nội dung câu hỏi & Đáp án</th><th>Đội chính</th><th>Giành quyền / CHP</th>
                    </tr>
                </thead>
                <tbody>${questionRows}</tbody>
            </table>
        </section>

        <section class="sec">
            <h2>III. NHẬT KÝ BIẾN ĐỘNG ĐIỂM ĐẦY ĐỦ (${report.scoreLog.length} SỰ KIỆN)</h2>
            <table>
                <thead>
                    <tr><th>STT</th><th>Giờ</th><th>Vòng</th><th>Đội thi</th><th>+/-</th><th>Điểm sau</th><th>Lý do & Chi tiết</th></tr>
                </thead>
                <tbody>${logRows}</tbody>
            </table>
        </section>

        ${auditSection}

        <div class="sigs">
            <div class="sig-box"><strong>Thư ký kỹ thuật</strong><span>(Ký và ghi rõ họ tên)</span><div class="sig-space"></div></div>
            <div class="sig-box"><strong>Đại diện Ban Giám Khảo</strong><span>(Ký và ghi rõ họ tên)</span><div class="sig-space"></div></div>
            <div class="sig-box"><strong>Trưởng Ban Tổ Chức</strong><span>(Ký và ghi rõ họ tên)</span><div class="sig-space"></div></div>
        </div>
    </div>
    <script>
        function downloadSelf() {
            var html = '<!DOCTYPE html>\\n' + document.documentElement.outerHTML;
            var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
            var u = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = u;
            a.download = '${esc(makeFileBase(report))}.html';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(function(){ URL.revokeObjectURL(u); }, 1000);
        }
    </script>
</body>
</html>`;
    }

    function exportMatchPrintable() {
        const state = resolveLiveState();
        if (!state) { alert('Chưa có dữ liệu trận đấu!'); return; }
        const report = buildMatchReportData(state, { includeAudit: _includeAudit });
        persistLocalHistory(report);
        const html = buildPrintableReportHtml(report);
        const win = global.open('', '_blank', 'width=1080,height=840');
        if (win) {
            win.document.open();
            win.document.write(html);
            win.document.close();
        } else {
            // Popup bị chặn -> tải trực tiếp file HTML mở bằng trình duyệt là in PDF được ngay
            downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8' }), `${makeFileBase(report)}.html`);
        }
    }

    // =========================================================================
    // 3. XUẤT JSON V2 KỸ THUẬT
    // =========================================================================
    function exportMatchJson() {
        const state = resolveLiveState();
        if (!state) { alert('Chưa có dữ liệu trận đấu!'); return; }
        const report = buildMatchReportData(state, { includeAudit: _includeAudit });
        persistLocalHistory(report);
        downloadBlob(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' }), `${makeFileBase(report)}.json`);
    }

    // =========================================================================
    // 4. MODAL XEM TRƯỚC TRỰC QUAN TRONG ADMIN
    // =========================================================================
    function renderMatchReportModal() {
        const state = resolveLiveState();
        const bodyEl = document.getElementById('matchReportBody');
        const kpiEl = document.getElementById('matchReportKpis');
        const subEl = document.getElementById('matchReportSubtitle');
        if (!bodyEl || !state) return;

        const report = buildMatchReportData(state, { includeAudit: true });
        if (subEl) {
            const totalTeams = (state.teams || []).length;
            const playedTurns = (state.turnOrder || []).filter(t => t && t.played).length;
            const isFinished = totalTeams > 0 && playedTurns >= totalTeams && !(state.currentQuestion && state.currentQuestion.active);
            const liveBadge = isFinished ? '🏁 Đã xong lượt thi' : '🟢 Đang diễn ra (Cập nhật trực tiếp)';
            subEl.textContent = `${liveBadge} · ${report.title} · PIN ${report.pin} · ${report.summary.selectionModeText} · ${report.exportedAt}`;
        }
        if (kpiEl) {
            kpiEl.innerHTML = `
                <div class="mr-kpi"><span>Đội dẫn đầu</span><strong style="color:#fcd34d;">${esc(report.summary.leaderName)} (${report.summary.leaderScore}đ)</strong></div>
                <div class="mr-kpi"><span>Câu hỏi đã thi</span><strong style="color:#38bdf8;">${report.summary.totalQuestionsPlayed} câu</strong></div>
                <div class="mr-kpi"><span>Lượt giành quyền</span><strong style="color:#a78bfa;">${report.summary.stealCount} lượt</strong></div>
                <div class="mr-kpi"><span>Ngôi sao hy vọng</span><strong style="color:#fbbf24;">${report.summary.hopeStarCount} đội</strong></div>
                <div class="mr-kpi"><span>Sự kiện điểm</span><strong style="color:#34d399;">${report.summary.totalScoreEvents} dòng</strong></div>
            `;
        }

        document.querySelectorAll('#matchReportTabs .mr-tab').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === _activeTab);
        });

        if (_activeTab === 'standings') {
            bodyEl.innerHTML = `
                <table class="mr-table">
                    <thead>
                        <tr>
                            <th>Hạng</th><th>Đội thi</th><th>Trường</th><th>Vòng 1 (BGK)</th><th>Vòng 2</th>
                            <th>Tổng điểm</th><th>Lượt chính</th><th>Giành quyền</th><th>NSHV</th><th>Câu hỏi phụ</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${report.standings.map(t => `
                            <tr>
                                <td class="c bold">#${t.rank}</td>
                                <td class="bold">${esc(t.name)}</td>
                                <td class="muted">${esc(t.school || '—')}</td>
                                <td class="c">${t.round1Applied}</td>
                                <td class="c">${t.round2Score}</td>
                                <td class="c mr-score-cell">${t.score}</td>
                                <td class="c"><span class="mr-pos">${t.mainCorrect} Đúng</span> / <span class="mr-neg">${t.mainWrong} Sai</span></td>
                                <td class="c"><span class="mr-pos">${t.stealCorrect} Đúng</span> / <span class="mr-neg">${t.stealWrong} Sai</span></td>
                                <td class="c">${esc(t.hopeStarOutcome)}</td>
                                <td class="c">${esc(t.tieBreakNote)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            `;
        } else if (_activeTab === 'questions') {
            bodyEl.innerHTML = report.questionLedger.length ? `
                <table class="mr-table">
                    <thead>
                        <tr>
                            <th>#</th><th>Vòng / Giờ</th><th>Đội chính</th><th>Mức / Mã</th><th>Loại</th>
                            <th>Câu hỏi & Đáp án</th><th>KQ chính</th><th>Giành quyền / CHP</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${report.questionLedger.map(q => `
                            <tr>
                                <td class="c">${q.seq}</td>
                                <td class="c">${esc(q.round)}<div class="mr-sub">${esc(q.timeStr)}</div></td>
                                <td class="bold">${esc(q.mainTeamName)}</td>
                                <td class="c">${q.isTieBreak ? `CHP #${q.tieBreakNumber || 1}` : `${q.points}đ`}${q.displayIdx != null ? `<div class="mr-sub">Câu #${q.displayIdx}</div>` : ''}</td>
                                <td class="c">${q.isVideo ? '<span class="mr-pill vid">🎬 Video</span>' : '<span class="mr-pill">Chữ</span>'}${q.isHopeStar ? '<div class="mr-sub" style="color:#fbbf24;font-weight:700;">⭐ NSHV</div>' : ''}</td>
                                <td>
                                    <div>${esc(q.text || '—')}</div>
                                    ${q.answer ? `<div class="mr-ans">Đáp án: ${esc(q.answer)}</div>` : ''}
                                </td>
                                <td class="c">
                                    ${q.mainResult === 'correct' ? '<span class="mr-pill ok">ĐÚNG</span>' : (q.mainResult === 'wrong' ? '<span class="mr-pill err">SAI</span>' : '<span class="mr-pill">CHP</span>')}
                                    ${q.mainDelta ? `<div class="mr-sub ${q.mainDelta > 0 ? 'mr-pos' : 'mr-neg'}">${q.mainDelta > 0 ? '+' : ''}${q.mainDelta}đ</div>` : ''}
                                </td>
                                <td>
                                    ${q.stealTeamName ? `<strong>${esc(q.stealTeamName)}</strong> (${q.stealResult === 'correct' ? 'ĐÚNG' : 'SAI'}${q.buzzTimeMs != null ? `, ${q.buzzTimeMs}ms` : ''})` : '<span class="muted">—</span>'}
                                    ${q.stealDelta ? `<div class="mr-sub ${q.stealDelta > 0 ? 'mr-pos' : 'mr-neg'}">${q.stealDelta > 0 ? '+' : ''}${q.stealDelta}đ</div>` : ''}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<div class="mr-empty">Chưa có lượt câu hỏi Vòng 2 hoặc Câu hỏi phụ nào được chấm trong trận đấu này.</div>';
        } else if (_activeTab === 'scorelog') {
            bodyEl.innerHTML = report.scoreLog.length ? `
                <table class="mr-table">
                    <thead>
                        <tr><th>#</th><th>Giờ</th><th>Vòng</th><th>Đội thi</th><th>Thay đổi</th><th>Điểm sau</th><th>Lý do & Chi tiết câu hỏi</th></tr>
                    </thead>
                    <tbody>
                        ${report.scoreLog.map(l => `
                            <tr>
                                <td class="c">${l.seq}</td>
                                <td class="c">${esc(l.timeStr)}</td>
                                <td class="c">${esc(l.round)}</td>
                                <td class="bold">${esc(l.teamName)}</td>
                                <td class="c bold ${l.delta > 0 ? 'mr-pos' : (l.delta < 0 ? 'mr-neg' : '')}">${l.delta > 0 ? '+' : ''}${l.delta}</td>
                                <td class="c bold">${l.scoreAfter != null ? l.scoreAfter : '—'}</td>
                                <td>${esc(l.reason)}${l.buzzTimeMs != null ? ` <span class="mr-pill">${l.buzzTimeMs}ms</span>` : ''}${l.questionSummary ? `<div class="mr-sub">${esc(l.questionSummary)}</div>` : ''}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            ` : '<div class="mr-empty">Chưa có biến động điểm nào được ghi nhận.</div>';
        } else if (_activeTab === 'audit') {
            const au = report.audit || { swapLog: [], antiCheat: [], manualAndUndo: [] };
            bodyEl.innerHTML = `
                <div class="mr-audit-block">
                    <h4>1. Điểm chi tiết Vòng 1 (Thuyết trình & Phản biện BGK)</h4>
                    <table class="mr-table">
                        <thead><tr><th>Đội thi</th><th>Thuyết trình (Pitch)</th><th>Phản biện (Q&A)</th><th>Tổng BGK</th><th>Đã cộng</th><th>Trạng thái</th></tr></thead>
                        <tbody>${report.round1.map(r => `<tr><td class="bold">${esc(r.teamName)}</td><td class="c">${r.pitch}</td><td class="c">${r.qa}</td><td class="c bold">${r.total}</td><td class="c">${r.appliedToScore}</td><td class="c">${esc(r.status)}</td></tr>`).join('')}</tbody>
                    </table>
                </div>
                <div class="mr-audit-block">
                    <h4>2. Hoán đổi Video tự động — Silent Swap (${au.swapLog.length})</h4>
                    ${au.swapLog.length ? `<table class="mr-table"><thead><tr><th>Giờ</th><th>Đội</th><th>Mức</th><th>Ô gốc → Ô đổi</th><th>Lý do</th></tr></thead><tbody>${au.swapLog.map(s => `<tr><td class="c">${esc(s.timeStr)}</td><td>${esc(s.teamName)}</td><td class="c">${esc(s.points)}</td><td class="c">${esc(s.fromSlot)} → ${esc(s.toSlot)}</td><td>${esc(s.reason)}</td></tr>`).join('')}</tbody></table>` : '<div class="mr-empty-sm">Không phát sinh hoán đổi video.</div>'}
                </div>
                <div class="mr-audit-block">
                    <h4>3. Chống gian lận (${au.antiCheat.length}) & Chỉnh tay / Undo (${au.manualAndUndo.length})</h4>
                    ${au.antiCheat.length ? `<table class="mr-table" style="margin-bottom:10px;"><thead><tr><th>Đội thi</th><th>Số lần cảnh báo</th><th>Trạng thái</th></tr></thead><tbody>${au.antiCheat.map(a => `<tr><td class="bold">${esc(a.teamName)}</td><td class="c mr-neg bold">${a.violations}</td><td class="c">${esc(a.banned)}</td></tr>`).join('')}</tbody></table>` : '<div class="mr-empty-sm">Không ghi nhận vi phạm chống gian lận.</div>'}
                    ${au.manualAndUndo.length ? `<table class="mr-table"><thead><tr><th>Giờ</th><th>Loại</th><th>Đội</th><th>+/-</th><th>Chi tiết</th></tr></thead><tbody>${au.manualAndUndo.map(m => `<tr><td class="c">${esc(m.timeStr)}</td><td>${esc(m.type)}</td><td>${esc(m.teamName)}</td><td class="c">${m.delta > 0 ? '+' : ''}${m.delta}</td><td>${esc(m.detail)}</td></tr>`).join('')}</tbody></table>` : '<div class="mr-empty-sm">Không có chỉnh điểm thủ công hoặc Undo.</div>'}
                </div>
            `;
        }
    }

    function openMatchReportModal(initialTab, stateOverride) {
        const state = resolveLiveState(stateOverride);
        if (!state) {
            alert('Chưa có dữ liệu trận đấu!');
            return;
        }
        if (initialTab) _activeTab = initialTab;
        const modal = document.getElementById('matchReportModal');
        if (!modal) return;
        const chk = document.getElementById('mrIncludeAuditChk');
        if (chk) chk.checked = _includeAudit;
        modal.style.display = 'flex';
        renderMatchReportModal();
    }

    function closeMatchReportModal() {
        const modal = document.getElementById('matchReportModal');
        if (modal) modal.style.display = 'none';
    }

    function switchMatchReportTab(tab) {
        _activeTab = tab || 'standings';
        renderMatchReportModal();
    }

    function toggleMatchReportAudit(checked) {
        _includeAudit = Boolean(checked);
    }

    global.EconovaMatchReport = {
        buildMatchReportData,
        buildExcelWorkbook,
        buildPrintableReportHtml,
        setState: setMatchReportState,
        openModal: openMatchReportModal,
        closeModal: closeMatchReportModal,
        switchTab: switchMatchReportTab,
        toggleAudit: toggleMatchReportAudit,
        exportExcel: exportMatchExcel,
        exportPrintable: exportMatchPrintable,
        exportJson: exportMatchJson
    };

    // Tương thích ngược với nút / lời gọi cũ
    global.openMatchReportModal = openMatchReportModal;
    global.closeMatchReportModal = closeMatchReportModal;
    global.exportMatchHistory = openMatchReportModal;
})(window);
