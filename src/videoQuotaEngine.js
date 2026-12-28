/**
 * Econova Show — Video Question Quota Engine (maxVideoPerTeam) [Hardened v2]
 *
 * Implements:
 * 1. Exact cross-tier safe minimum quota (K_min):
 *      - If tier p has V_p > 0: K_min_p = ceil(max(0, N*Q - T_p) / N), else 0
 *      - K_min = min(Q, sum(V_p), max_p K_min_p)
 *    Prevents cross-tier text exhaustion traps while never over-blocking banks with spare questions or <= K total videos.
 * 2. Immutable originalQuestionBank vs working questionBank + full audit swapLog + LIFO undo on cancel.
 * 3. Silent Swap (random in-place swap within working questionBank[pts]) + Look-ahead Reservation for Mode 1 & Mode 2:
 *      - Mode 1: needText = R * (Q - K) + max(0, (picksLeft - 1) - (K - vidUsed)) when V_rem > 0
 *      - Mode 2: random slot selection inside package (never deterministically swaps the 3rd question)
 * 4. Joint combinatorial Quota-Aware + Look-ahead Reservation draw for Mode 3 (Random) with uniform slot shuffling.
 * 5. Tie-Break questions are strictly excluded from the quota.
 */
'use strict';

const TIERS = ['10', '20', '40'];

function isVideoQuestion(qObj) {
    if (!qObj || typeof qObj !== 'object') return false;
    return typeof qObj.vid === 'string' && qObj.vid.trim().length > 0;
}

function normalizeMaxVideoSetting(rawVal, questionsPerTeam) {
    if (rawVal === null || rawVal === undefined || rawVal === '' || rawVal === 'unlimited' || rawVal === false) {
        return null;
    }
    const n = parseInt(rawVal, 10);
    if (isNaN(n) || n < 0) return null;
    const x = Math.max(1, parseInt(questionsPerTeam, 10) || 3);
    return Math.min(x, n);
}

function getTierBank(bank, pts) {
    if (!bank || typeof bank !== 'object') return [];
    const arr = bank[String(pts)] || bank[Number(pts)];
    return Array.isArray(arr) ? arr : [];
}

/**
 * Clone and stamp every question in a bank with its immutable 0-based _origIdx (for BGK audit trail).
 */
function cloneAndTagBank(bank) {
    const out = { '10': [], '20': [], '40': [] };
    for (const p of TIERS) {
        const arr = getTierBank(bank, p);
        out[p] = arr.map((item, idx) => {
            const copy = (item && typeof item === 'object') ? { ...item } : { q: '', a: '', vid: '' };
            if (typeof copy._origIdx !== 'number') copy._origIdx = idx;
            return copy;
        });
    }
    return out;
}

/**
 * Exact cross-tier safe minimum quota K_min:
 *   For each tier p in {10, 20, 40}:
 *     If V_p === 0 -> tierKMin = 0
 *     If V_p > 0   -> tierKMin = ceil(max(0, N * Q - T_p) / N)
 *   K_min = min(Q, totalVideo, max_p tierKMin)
 */
function computeVideoQuotaStats(bank, teamCount, questionsPerTeam) {
    const N = Math.max(1, parseInt(teamCount, 10) || 4);
    const Q = Math.max(1, parseInt(questionsPerTeam, 10) || 3);
    const totalNeeded = N * Q;
    const tiers = {};
    let rawMaxTierKMin = 0;
    let totalQuestions = 0;
    let totalVideo = 0;
    let totalText = 0;

    for (const p of TIERS) {
        const arr = getTierBank(bank, p);
        const total = arr.length;
        let video = 0;
        for (let i = 0; i < total; i++) {
            if (isVideoQuestion(arr[i])) video++;
        }
        const text = total - video;
        const tierKMin = video === 0 ? 0 : Math.ceil(Math.max(0, totalNeeded - text) / N);
        if (tierKMin > rawMaxTierKMin) rawMaxTierKMin = tierKMin;

        tiers[p] = {
            total,
            video,
            text,
            tierKMin: Math.min(Q, tierKMin)
        };
        totalQuestions += total;
        totalVideo += video;
        totalText += text;
    }

    // If the entire bank has <= totalVideo total videos, no team can ever exceed totalVideo even if T_p < N*Q
    const kMin = Math.min(Q, totalVideo, Math.max(0, rawMaxTierKMin));
    return {
        teamCount: N,
        questionsPerTeam: Q,
        kMin,
        kMax: Q,
        tiers,
        totalQuestions,
        totalVideo,
        totalText
    };
}

/**
 * Auto-clamp active maxVideoPerTeam so it is never below K_min or above Q.
 * If disabled (null), stays null.
 */
function clampMaxVideoPerTeam(rawLimit, bank, teamCount, questionsPerTeam) {
    const normalized = normalizeMaxVideoSetting(rawLimit, questionsPerTeam);
    const stats = computeVideoQuotaStats(bank, teamCount, questionsPerTeam);
    if (normalized === null) {
        return { value: null, previousValue: null, clamped: false, stats };
    }
    const clampedVal = Math.max(stats.kMin, Math.min(stats.kMax, normalized));
    return {
        value: clampedVal,
        previousValue: normalized,
        clamped: clampedVal !== normalized,
        stats
    };
}

/**
 * Count how many video questions a team has already received in the main round
 * (strictly from teamQuestionHistory; Tie-Break questions are never included).
 */
function countTeamVideoQuestions(state, teamId) {
    if (!state || !state.teamQuestionHistory) return 0;
    const hist = state.teamQuestionHistory[teamId] || state.teamQuestionHistory[String(teamId)] || [];
    if (!Array.isArray(hist)) return 0;
    const bank = state.questionBank;
    let count = 0;
    for (const item of hist) {
        if (!item) continue;
        if (item.isVideo === true) {
            count++;
            continue;
        }
        if (item.isVideo === false) continue;
        const arr = getTierBank(bank, item.points);
        if (item.idx !== undefined && item.idx >= 0 && arr[item.idx] && isVideoQuestion(arr[item.idx])) {
            count++;
        }
    }
    return count;
}

/**
 * Count remaining unfinished teams OTHER than mainTeamId.
 */
function countOtherUnfinishedTeams(state, mainTeamId, isTeamFinishedFn) {
    const teams = Array.isArray(state && state.teams) ? state.teams : [];
    const mid = Number(mainTeamId);
    let count = 0;
    for (const t of teams) {
        if (!t || Number(t.id) === mid) continue;
        if (typeof isTeamFinishedFn === 'function') {
            if (!isTeamFinishedFn(state, t.id)) count++;
        } else {
            const played = (state.turnStats && (state.turnStats[t.id] || state.turnStats[String(t.id)])) || 0;
            const Q = (state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3;
            if (played < Q) count++;
        }
    }
    return count;
}

function getAvailableByKind(state, pts, excludeSet = null) {
    const pStr = String(pts);
    const bankArr = getTierBank(state && state.questionBank, pStr);
    const totalQs = bankArr.length > 0
        ? bankArr.length
        : ((state && state.questionCount && parseInt(state.questionCount[pStr], 10)) || 0);
    const playedArr = (state && state.playedQuestions && (state.playedQuestions[pStr] || state.playedQuestions[Number(pts)])) || [];
    const playedSet = new Set(playedArr.map(Number));
    const video = [];
    const text = [];
    for (let i = 0; i < totalQs; i++) {
        if (playedSet.has(i)) continue;
        if (excludeSet && excludeSet.has(i)) continue;
        if (bankArr[i] && isVideoQuestion(bankArr[i])) video.push(i);
        else text.push(i);
    }
    return { video, text, bankArr };
}

function pickRandom(arr, rng = Math.random) {
    if (!arr || arr.length === 0) return null;
    return arr[Math.floor(rng() * arr.length)];
}

function shuffleInPlace(arr, rng = Math.random) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
    }
    return arr;
}

function comb(n, k) {
    if (k < 0 || k > n) return 0;
    if (k === 0 || k === n) return 1;
    const m = Math.min(k, n - k);
    let res = 1;
    for (let i = 1; i <= m; i++) {
        res = (res * (n - m + i)) / i;
    }
    return res;
}

/**
 * Swap two entries in the working state.questionBank[pts] (never mutating originalQuestionBank)
 * and append a structured audit entry to state.swapLog.
 */
function swapBankEntries(state, pts, idxA, idxB, meta = {}) {
    const pStr = String(pts);
    if (!state || !state.questionBank) return null;
    const arr = state.questionBank[pStr] || state.questionBank[Number(pts)];
    if (!Array.isArray(arr) || idxA === idxB || idxA < 0 || idxB < 0 || idxA >= arr.length || idxB >= arr.length) {
        return null;
    }
    // Ensure immutable originalQuestionBank snapshot exists before first swap
    if (!state.originalQuestionBank) {
        state.originalQuestionBank = cloneAndTagBank(state.questionBank);
    }
    const origA = (arr[idxA] && typeof arr[idxA]._origIdx === 'number') ? arr[idxA]._origIdx : idxA;
    const origB = (arr[idxB] && typeof arr[idxB]._origIdx === 'number') ? arr[idxB]._origIdx : idxB;

    const tmp = arr[idxA];
    arr[idxA] = arr[idxB];
    arr[idxB] = tmp;
    state.questionBankRevision = (state.questionBankRevision || 0) + 1;

    if (!Array.isArray(state.swapLog)) state.swapLog = [];
    const entry = {
        id: 'sw_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        turnKey: meta.turnKey || null,
        teamId: meta.teamId || null,
        mode: meta.mode || null,
        points: Number(pStr),
        slotA: Number(idxA),
        slotB: Number(idxB),
        origSlotA: Number(origA),
        origSlotB: Number(origB),
        reason: meta.reason || 'exceed_K',
        time: Date.now()
    };
    state.swapLog.push(entry);
    return entry;
}

/**
 * LIFO Rollback of swaps performed during a specific turnKey (used on "Hủy gói").
 * If excludeSlotSetByTier is provided (e.g. already-revealed slots), only rolls back swaps not touching revealed slots.
 */
function rollbackSwapsForTurn(state, turnKey, excludeSlotSetByTier = null) {
    if (!state || !turnKey || !Array.isArray(state.swapLog) || !state.questionBank) return 0;
    let undone = 0;
    const keep = [];
    const toUndo = [];
    for (const entry of state.swapLog) {
        if (entry && entry.turnKey === turnKey) {
            toUndo.push(entry);
        } else {
            keep.push(entry);
        }
    }
    if (toUndo.length === 0) return 0;

    // Reverse LIFO order!
    const remainingForTurn = [];
    for (let i = toUndo.length - 1; i >= 0; i--) {
        const e = toUndo[i];
        const pStr = String(e.points);
        const lockedSlots = excludeSlotSetByTier && excludeSlotSetByTier[pStr];
        if (lockedSlots && (lockedSlots.has(Number(e.slotA)) || lockedSlots.has(Number(e.slotB)))) {
            remainingForTurn.unshift(e);
            continue;
        }
        const arr = state.questionBank[pStr] || state.questionBank[Number(e.points)];
        if (Array.isArray(arr) && e.slotA >= 0 && e.slotB >= 0 && e.slotA < arr.length && e.slotB < arr.length) {
            const tmp = arr[e.slotA];
            arr[e.slotA] = arr[e.slotB];
            arr[e.slotB] = tmp;
            undone++;
        }
    }
    state.swapLog = [...keep, ...remainingForTurn];
    if (undone > 0) {
        state.questionBankRevision = (state.questionBankRevision || 0) + 1;
    }
    return undone;
}

/**
 * Mode 1 (setQuestion): Silent Swap + Exact Look-ahead Reservation for a single selected (pts, idx).
 * Look-ahead formula (when V[p] > 0):
 *   needText = R * (Q - K) + max(0, (picksLeft - 1) - (K - vidUsed))
 *   if (V_rem > 0 && T_now - 1 < needText) -> Silent Swap chosen text slot with random unplayed video slot!
 */
function applySilentSwapForMode1(state, mainTeamId, pts, idx, isTeamFinishedFn, rng = Math.random) {
    const Q = (state && state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3;
    const K = normalizeMaxVideoSetting(state && state.settings && state.settings.maxVideoPerTeam, Q);
    const arr = getTierBank(state && state.questionBank, pts);
    if (K === null || !arr || idx === undefined || idx === null || idx < 0 || idx >= arr.length) {
        return { swapped: false, isVideo: Boolean(arr && arr[idx] && isVideoQuestion(arr[idx])) };
    }

    const chosenIsVideo = isVideoQuestion(arr[idx]);
    const alreadyVideo = countTeamVideoQuestions(state, mainTeamId);
    const playedByTeam = (state.turnStats && (state.turnStats[mainTeamId] || state.turnStats[String(mainTeamId)])) || 0;
    const picksLeft = Math.max(1, Q - playedByTeam);
    const otherTeams = countOtherUnfinishedTeams(state, mainTeamId, isTeamFinishedFn);
    const turnKey = `m1_${mainTeamId}_${Date.now()}`;

    const excludeSet = new Set([Number(idx)]);
    const otherAvail = getAvailableByKind(state, pts, excludeSet);
    const textAvailNow = otherAvail.text.length + (chosenIsVideo ? 0 : 1);

    // Case A: Chosen slot is video, but team already reached quota K -> Silent Swap to random unplayed text question
    if (chosenIsVideo && alreadyVideo >= K) {
        if (otherAvail.text.length > 0) {
            const swapIdx = pickRandom(otherAvail.text, rng);
            const logEntry = swapBankEntries(state, pts, Number(idx), swapIdx, {
                turnKey, teamId: mainTeamId, mode: 1, reason: 'exceed_K'
            });
            return { swapped: true, swapReason: 'exceed_K', swappedWith: swapIdx, logEntry, isVideo: false };
        }
        return { swapped: false, fallbackForcedVideo: true, isVideo: true };
    }

    // Case B: Chosen slot is text, team still has video capacity, and tier still has unplayed videos (V > 0)
    if (!chosenIsVideo && alreadyVideo < K && otherAvail.video.length > 0) {
        const needText = otherTeams * (Q - K) + Math.max(0, (picksLeft - 1) - (K - alreadyVideo));
        if ((textAvailNow - 1) < needText) {
            const swapIdx = pickRandom(otherAvail.video, rng);
            const logEntry = swapBankEntries(state, pts, Number(idx), swapIdx, {
                turnKey, teamId: mainTeamId, mode: 1, reason: 'look_ahead'
            });
            return { swapped: true, swapReason: 'look_ahead', swappedWith: swapIdx, logEntry, isVideo: true };
        }
    }

    return { swapped: false, isVideo: chosenIsVideo };
}

/**
 * Solve exact video count per tier { '10': v10, '20': v20, '40': v40 } for a multi-question package
 * respecting BOTH:
 *  - Team cap: sum(v_p) <= maxVidThisPkg
 *  - Cross-tier safe Look-ahead Reservation for remaining R = otherTeams:
 *      if tier p has V_p > 0: remaining text after package MUST be >= R * (Q - K) (unless all videos at tier p are exhausted by this package!)
 */
function solvePackageVideoDistribution(tierDemands, tierAvailCounts, maxVidThisPkg, otherTeams, Q, K, rng = Math.random, preferCurrentVideos = null) {
    const activeTiers = TIERS.filter(p => (tierDemands[p] || 0) > 0);
    if (activeTiers.length === 0) return {};

    const bounds = {};
    for (const p of activeTiers) {
        const d = tierDemands[p];
        const vNow = tierAvailCounts[p].video;
        const cNow = tierAvailCounts[p].text;
        const vHardMin = Math.max(0, d - cNow);
        const vHardMax = Math.min(d, vNow);

        // If vNow === 0, zero videos exist in this tier so Look-ahead is NOT needed!
        // If vNow > 0, after taking (d - v) text and v video:
        //   - Either we exhaust all remaining videos in tier p (v === vNow -> V_after === 0, safe!), OR
        //   - cNow - (d - v) >= otherTeams * (Q - K)
        const cReserve = vNow > 0 ? otherTeams * (Q - K) : 0;
        const cMaxTake = Math.max(0, cNow - cReserve);
        const vReserveMinRaw = vNow > 0 ? Math.max(0, d - cMaxTake) : 0;
        const vReserveMin = Math.min(vHardMax, Math.max(vHardMin, vReserveMinRaw));

        bounds[p] = { d, vNow, cNow, vHardMin, vReserveMin, vHardMax };
    }

    function enumerateSolutions(useReserveMin, enforceCap) {
        const solutions = [];
        const cur = {};
        function dfs(pos, sumV) {
            if (pos === activeTiers.length) {
                if (enforceCap && sumV > maxVidThisPkg) return;
                let weight = 1;
                for (const p of activeTiers) {
                    const b = bounds[p];
                    weight *= comb(b.vNow, cur[p]) * comb(b.cNow, b.d - cur[p]);
                }
                if (weight > 0) {
                    solutions.push({ dist: { ...cur }, sumV, weight });
                }
                return;
            }
            const p = activeTiers[pos];
            const b = bounds[p];
            const lo = useReserveMin ? b.vReserveMin : b.vHardMin;
            const hi = enforceCap ? Math.min(b.vHardMax, maxVidThisPkg - sumV) : b.vHardMax;
            for (let v = lo; v <= hi; v++) {
                cur[p] = v;
                dfs(pos + 1, sumV + v);
            }
        }
        dfs(0, 0);
        return solutions;
    }

    // Priority 1: Satisfy BOTH cross-tier Look-ahead Reservation AND team cap K
    let sols = enumerateSolutions(true, true);
    // Priority 2: Relax Look-ahead if bank wasn't balanced, still strictly enforce team cap K
    if (sols.length === 0) sols = enumerateSolutions(false, true);
    // Priority 3: Bank physically ran out of text questions -> pick minimum total videos possible
    if (sols.length === 0) {
        const fallback = {};
        for (const p of activeTiers) fallback[p] = bounds[p].vHardMin;
        return fallback;
    }

    // Mode 2 (Silent Swap): keep 0 swaps if chosen package is already valid; otherwise fewest swaps!
    if (preferCurrentVideos) {
        const exactMatch = sols.find(s => activeTiers.every(p => s.dist[p] === (preferCurrentVideos[p] || 0)));
        if (exactMatch) return exactMatch.dist;
        let minSwaps = Infinity;
        let bestSols = [];
        for (const s of sols) {
            let diff = 0;
            for (const p of activeTiers) diff += Math.abs(s.dist[p] - (preferCurrentVideos[p] || 0));
            if (diff < minSwaps) {
                minSwaps = diff;
                bestSols = [s];
            } else if (diff === minSwaps) {
                bestSols.push(s);
            }
        }
        sols = bestSols;
    }

    let totalWeight = 0;
    for (const s of sols) totalWeight += s.weight;
    let r = rng() * totalWeight;
    for (const s of sols) {
        r -= s.weight;
        if (r <= 0) return s.dist;
    }
    return sols[sols.length - 1].dist;
}

/**
 * Mode 2 (lockPackage): Silent Swap + Cross-Tier Look-ahead Reservation across the locked package.
 * Randomizes WHICH slot in the package gets swapped (so video never deterministically lands on Q3!).
 * Records all swaps under `turnKey` for exact LIFO rollback on "Hủy gói".
 */
function applySilentSwapForMode2Package(state, mainTeamId, packageItems, isTeamFinishedFn, turnKey = null, rng = Math.random) {
    const Q = (state && state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3;
    const K = normalizeMaxVideoSetting(state && state.settings && state.settings.maxVideoPerTeam, Q);
    if (K === null || !Array.isArray(packageItems) || packageItems.length === 0) {
        return { swaps: [] };
    }

    const alreadyVideo = countTeamVideoQuestions(state, mainTeamId);
    const maxVidThisPkg = Math.max(0, K - alreadyVideo);
    const otherTeams = countOtherUnfinishedTeams(state, mainTeamId, isTeamFinishedFn);

    const byTier = { '10': [], '20': [], '40': [] };
    const tierDemands = { '10': 0, '20': 0, '40': 0 };
    const curVideos = { '10': 0, '20': 0, '40': 0 };
    const tierAvailCounts = {};

    for (const q of packageItems) {
        if (!q || q.points === undefined || q.idx === undefined || q.idx < 0) continue;
        const p = String(q.points);
        if (!byTier[p]) continue;
        const arr = getTierBank(state.questionBank, p);
        if (q.idx >= arr.length) continue;
        const isVid = isVideoQuestion(arr[q.idx]);
        byTier[p].push({ idx: Number(q.idx), isVid });
        tierDemands[p]++;
        if (isVid) curVideos[p]++;
    }

    for (const p of TIERS) {
        const chosenSet = new Set(byTier[p].map(x => x.idx));
        const outside = getAvailableByKind(state, p, chosenSet);
        tierAvailCounts[p] = {
            video: outside.video.length + curVideos[p],
            text: outside.text.length + (tierDemands[p] - curVideos[p]),
            outsideVideo: outside.video,
            outsideText: outside.text
        };
    }

    const targetDist = solvePackageVideoDistribution(
        tierDemands, tierAvailCounts, maxVidThisPkg, otherTeams, Q, K, rng, curVideos
    );

    const swaps = [];
    for (const p of TIERS) {
        if (tierDemands[p] === 0) continue;
        const targetV = targetDist[p] || 0;
        const curV = curVideos[p];
        if (targetV === curV) continue;

        if (curV > targetV) {
            const need = curV - targetV;
            // Randomize WHICH chosen video slot(s) in the package are swapped (anti-pattern!)
            const chosenVidSlots = shuffleInPlace(byTier[p].filter(x => x.isVid).map(x => x.idx), rng);
            const poolText = shuffleInPlace([...tierAvailCounts[p].outsideText], rng);
            const doCount = Math.min(need, chosenVidSlots.length, poolText.length);
            for (let i = 0; i < doCount; i++) {
                const entry = swapBankEntries(state, p, chosenVidSlots[i], poolText[i], {
                    turnKey, teamId: mainTeamId, mode: 2, reason: 'exceed_K'
                });
                if (entry) swaps.push(entry);
            }
        } else {
            const need = targetV - curV;
            // Randomize WHICH chosen text slot(s) in the package become video (never always Q3!)
            const chosenTextSlots = shuffleInPlace(byTier[p].filter(x => !x.isVid).map(x => x.idx), rng);
            const poolVid = shuffleInPlace([...tierAvailCounts[p].outsideVideo], rng);
            const doCount = Math.min(need, chosenTextSlots.length, poolVid.length);
            for (let i = 0; i < doCount; i++) {
                const entry = swapBankEntries(state, p, chosenTextSlots[i], poolVid[i], {
                    turnKey, teamId: mainTeamId, mode: 2, reason: 'look_ahead'
                });
                if (entry) swaps.push(entry);
            }
        }
    }

    return { swaps };
}

/**
 * Mode 3 (lockPackage): Draw random question indices for a requested point sequence (e.g. [10, 20, 40])
 * respecting maxVideoPerTeam + Cross-Tier Look-ahead Reservation, with uniform position shuffling!
 */
function drawMode3PackageWithQuota(state, mainTeamId, pkgArr, isTeamFinishedFn, rng = Math.random) {
    const Q = (state && state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3;
    const K = normalizeMaxVideoSetting(state && state.settings && state.settings.maxVideoPerTeam, Q);
    const normalizedPoints = (Array.isArray(pkgArr) ? pkgArr : [])
        .map(item => (item && typeof item === 'object') ? parseInt(item.points, 10) : parseInt(item, 10))
        .filter(p => !isNaN(p));

    if (K === null) {
        const finalPackage = [];
        for (const points of normalizedPoints) {
            const avail = getAvailableByKind(state, points);
            const all = [...avail.video, ...avail.text];
            let chosenIdx = -1;
            if (all.length > 0) {
                chosenIdx = pickRandom(all, rng);
                if (!state.playedQuestions[points]) state.playedQuestions[points] = [];
                state.playedQuestions[points].push(chosenIdx);
            }
            finalPackage.push({ points, idx: chosenIdx });
        }
        return finalPackage;
    }

    const alreadyVideo = countTeamVideoQuestions(state, mainTeamId);
    const maxVidThisPkg = Math.max(0, K - alreadyVideo);
    const otherTeams = countOtherUnfinishedTeams(state, mainTeamId, isTeamFinishedFn);

    const tierDemands = { '10': 0, '20': 0, '40': 0 };
    const tierAvailCounts = {};
    const tierPools = {};

    for (const pts of normalizedPoints) {
        const p = String(pts);
        if (tierDemands[p] !== undefined) tierDemands[p]++;
    }

    for (const p of TIERS) {
        const avail = getAvailableByKind(state, p);
        tierPools[p] = avail;
        tierAvailCounts[p] = {
            video: avail.video.length,
            text: avail.text.length
        };
    }

    const targetDist = solvePackageVideoDistribution(
        tierDemands, tierAvailCounts, maxVidThisPkg, otherTeams, Q, K, rng, null
    );

    const drawnQueues = {};
    for (const p of TIERS) {
        const d = tierDemands[p];
        if (d === 0) continue;
        const poolV = shuffleInPlace([...tierPools[p].video], rng);
        const poolC = shuffleInPlace([...tierPools[p].text], rng);
        const takeV = Math.min(targetDist[p] || 0, poolV.length);
        const takeC = Math.min(d - takeV, poolC.length);
        const picked = [...poolV.slice(0, takeV), ...poolC.slice(0, takeC)];
        let remV = takeV;
        let remC = takeC;
        while (picked.length < d) {
            if (remC < poolC.length) picked.push(poolC[remC++]);
            else if (remV < poolV.length) picked.push(poolV[remV++]);
            else picked.push(-1);
        }
        shuffleInPlace(picked, rng);
        drawnQueues[p] = picked;
    }

    const finalPackage = [];
    for (const points of normalizedPoints) {
        const p = String(points);
        let chosenIdx = -1;
        if (drawnQueues[p] && drawnQueues[p].length > 0) {
            chosenIdx = drawnQueues[p].shift();
        } else {
            const avail = getAvailableByKind(state, points);
            const all = [...avail.text, ...avail.video];
            if (all.length > 0) chosenIdx = pickRandom(all, rng);
        }
        if (chosenIdx !== -1) {
            if (!state.playedQuestions[points]) state.playedQuestions[points] = [];
            if (!state.playedQuestions[points].includes(chosenIdx)) {
                state.playedQuestions[points].push(chosenIdx);
            }
        }
        finalPackage.push({ points, idx: chosenIdx });
    }
    return finalPackage;
}

module.exports = {
    TIERS,
    isVideoQuestion,
    normalizeMaxVideoSetting,
    cloneAndTagBank,
    computeVideoQuotaStats,
    clampMaxVideoPerTeam,
    countTeamVideoQuestions,
    rollbackSwapsForTurn,
    applySilentSwapForMode1,
    applySilentSwapForMode2Package,
    drawMode3PackageWithQuota
};
