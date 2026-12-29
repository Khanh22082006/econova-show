/**
 * roomManager.js - Hệ Thống Quản Lý Đa Phòng Động (1 Triệu Phòng 000000 - 999999)
 * Không có phòng tiêu chuẩn có sẵn. Toàn bộ phòng do người dùng tự tạo động trên Web.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const videoQuota = require('./videoQuotaEngine');

const MAX_ACTIVE_ROOMS = parseInt(process.env.MAX_ACTIVE_ROOMS, 10) || 500;

class RoomManager {
    constructor() {
        this.rooms = new Map();
        this.defaultStateTemplate = this.loadDefaultStateTemplate();
        
        // Chỉ khởi tạo phòng cục bộ nếu là chế độ Desktop Offline App
        if (process.env.IS_DESKTOP_APP === 'true') {
            this.createRoom({
                pin: "000000",
                name: "Phòng Thi Đấu Cục Bộ (Desktop)",
                password: "admin",
                mcPassword: "mc",
                theme: "o27_sapphire"
            });
        }
    }

    loadDefaultStateTemplate() {
        try {
            const templatePath = path.join(__dirname, '..', 'gameState.json');
            if (fs.existsSync(templatePath)) {
                return JSON.parse(fs.readFileSync(templatePath, 'utf8'));
            }
        } catch (e) {
            console.error('Không thể đọc gameState.json mẫu:', e);
        }
        return {
            currentRound: "Khởi Động",
            currentQuestion: { active: false, points: 0, mainTeamId: null, isHopeStar: false, deductedFromMain: false, text: "", answer: "", idx: null, isHidden: true },
            teams: [
                { id: 1, name: "Đội 1", school: "", score: 0 },
                { id: 2, name: "Đội 2", school: "", score: 0 },
                { id: 3, name: "Đội 3", school: "", score: 0 },
                { id: 4, name: "Đội 4", school: "", score: 0 }
            ],
            claimedTeams: {},
            settings: { theme: "o27_sapphire", questionsPerTeam: 3, maxVideoPerTeam: null, teamCount: 4, language: "vi" },
            isBuzzerLocked: true,
            buzzedTeam: null,
            buzzTimes: {},
            turnOrder: [1, 2, 3, 4],
            turnStats: {},
            playedTeams: [],
            hopeStarUsedTeams: [],
            isGridVisibleOnOverlay: false,
            playedQuestions: { "10": [], "20": [], "40": [] },
            scoreLog: [],
            matchLedger: [],
            auditLog: [],
            antiCheatViolations: {},
            bannedTeams: []
        };
    }

    generatePIN() {
        let pin;
        do {
            // Sinh mã PIN chuẩn 6 chữ số từ 000000 đến 999999
            pin = Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
        } while (this.rooms.has(pin));
        return pin;
    }

    createRoom({ pin, name, password, mcPassword, theme, questions, teamCount, teams, idleTimeoutMinutes, questionSelectionMode, questionsPerTeam, maxVideoPerTeam, turnOrderRule, buzzerDelayMs, antiCheat, language, displayKey, ownerId, ownerUsername }) {
        if (this.rooms.size >= MAX_ACTIVE_ROOMS) {
            return { error: true, message: `Hệ thống đã đạt giới hạn tối đa ${MAX_ACTIVE_ROOMS} phòng hoạt động cùng lúc. Vui lòng thử lại sau!` };
        }
        let cleanPin = (pin || "").toString().trim().replace(/\D/g, '');
        if (cleanPin.length > 0 && cleanPin.length <= 6) {
            cleanPin = cleanPin.padStart(6, '0');
        } else {
            cleanPin = this.generatePIN();
        }

        if (this.rooms.has(cleanPin)) {
            return { error: true, message: `Mã PIN ${cleanPin} đã được sử dụng bởi một phòng khác! Vui lòng chọn mã PIN khác.` };
        }
        
        const initialGameState = JSON.parse(JSON.stringify(this.defaultStateTemplate));
        initialGameState.isRoomOpen = true;
        initialGameState.roomPIN = cleanPin;
        initialGameState.isBuzzerLocked = true;
        initialGameState.buzzedTeam = null;
        initialGameState.buzzTimes = {};
        initialGameState.claimedTeams = {};

        // Xử lý danh sách thí sinh / đội thi và số lượng đội do người dùng truyền vào
        const count = Math.max(2, Math.min(6, parseInt(teamCount, 10) || (Array.isArray(teams) && teams.length ? teams.length : 4)));
        let cleanTeams = [];
        if (Array.isArray(teams) && teams.length > 0) {
            for (let i = 0; i < count; i++) {
                const t = teams[i] || {};
                cleanTeams.push({
                    id: i + 1,
                    name: (t.name && t.name.trim()) ? t.name.trim() : `Đội ${i + 1}`,
                    school: (t.school && t.school.trim()) ? t.school.trim() : '',
                    score: 0
                });
            }
        } else {
            for (let i = 0; i < count; i++) {
                cleanTeams.push({
                    id: i + 1,
                    name: `Đội ${i + 1}`,
                    school: '',
                    score: 0
                });
            }
        }

        initialGameState.teams = cleanTeams;
        initialGameState.turnOrder = cleanTeams.map(t => t.id);
        initialGameState.turnStats = {};
        initialGameState.playedTeams = [];
        initialGameState.hopeStarUsedTeams = [];
        initialGameState.activeTeam = cleanTeams.length > 0 ? cleanTeams[0].id : 1;
        initialGameState.playedQuestions = { "10": [], "20": [], "40": [] };
        initialGameState.scoreLog = [];
        initialGameState.matchLedger = [];
        initialGameState.auditLog = [];
        initialGameState.questionCount = initialGameState.questionCount || { "10": 12, "20": 12, "40": 12 };
        initialGameState.currentQuestion = { active: false, points: 0, mainTeamId: null, isHopeStar: false, deductedFromMain: false, text: "", answer: "", idx: null, isHidden: true };
        const cleanMode = typeof questionSelectionMode === 'string' ? (parseInt(questionSelectionMode.replace(/\D/g, ''), 10) || 1) : (parseInt(questionSelectionMode, 10) || 1);
        initialGameState.settings = initialGameState.settings || {};
        initialGameState.settings.teamCount = count;
        initialGameState.settings.theme = theme || "o27_sapphire";
        initialGameState.settings.questionSelectionMode = cleanMode;
        initialGameState.settings.questionsPerTeam = parseInt(questionsPerTeam, 10) || 3;
        const clampedVid = videoQuota.clampMaxVideoPerTeam(
            maxVideoPerTeam,
            initialGameState.questionBank,
            count,
            initialGameState.settings.questionsPerTeam
        );
        initialGameState.settings.maxVideoPerTeam = clampedVid.value;
        initialGameState.videoQuotaStats = clampedVid.stats;
        initialGameState.settings.turnOrderRule = turnOrderRule || "mode_asc";
        initialGameState.settings.buzzerDelayMs = parseInt(buzzerDelayMs, 10) || 500;
        initialGameState.settings.antiCheat = (antiCheat === true || antiCheat === "1" || antiCheat === 1);
        initialGameState.settings.language = language || "vi";
        initialGameState.activeRound = initialGameState.activeRound || 2;
        initialGameState.timerConfig = initialGameState.timerConfig || {
            position: 'bottom-right',
            fontSize: 64,
            fontColor: '#ffffff',
            strokeColor: '#000000',
            strokeWidth: 0,
            fontFamily: 'Be Vietnam Pro',
            isBold: true,
            isItalic: false,
            isUnderline: false
        };
        initialGameState.round1 = {
            activeTeamId: cleanTeams.length > 0 ? cleanTeams[0].id : 1,
            phase: 'pitching',
            topic: '',
            durationSec: 180,
            remainingSec: 180,
            isRunning: false,
            startedAt: null,
            allowOvertime: true,
            warnYellowSec: 30,
            warnRedSec: 10,
            soundEnabled: true,
            displayMode: 'hud',
            bgMode: 'transparent',
            hudShowMeta: false,
            windowFit: 'contain',
            finishedTeams: [],
            scores: {}
        };

        const roomData = {
            pin: cleanPin,
            name: name || `Phòng Thi ${cleanPin}`,
            password: password || "123456",
            mcPassword: mcPassword || "mc123",
            displayKey: displayKey || crypto.randomBytes(8).toString('hex'),
            ownerId: ownerId || null,
            ownerUsername: ownerUsername || null,
            theme: theme || "v3",
            idleTimeoutMs: (parseInt(idleTimeoutMinutes, 10) || 180) * 60 * 1000,
            createdAt: Date.now(),
            lastActive: Date.now(),
            gameState: initialGameState,
            slides: {
                activeDeckKey: 'shared',
                decks: {
                    shared: { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} }
                }
            },
            connectedClients: new Set()
        };

        if (theme) {
            roomData.gameState.theme = theme;
        }
        if (questions && typeof questions === 'object') {
            if (Array.isArray(questions)) {
                roomData.gameState.questionBank = questions;
            } else {
                const normBank = { "10": [], "20": [], "40": [] };
                ["10", "20", "40"].forEach(pts => {
                    const arr = questions[pts] || questions[Number(pts)] || [];
                    if (Array.isArray(arr)) {
                        normBank[pts] = arr
                            .filter(it => it && typeof it === 'object' && String(it.q || '').trim())
                            .map((it, idx) => ({
                                stt: it.stt || (idx + 1),
                                q: String(it.q || '').trim(),
                                a: String(it.a || '').trim(),
                                vid: String(it.vid || '').trim()
                            }));
                    }
                });
                const totalQ = normBank["10"].length + normBank["20"].length + normBank["40"].length;
                if (totalQ > 0) {
                    roomData.gameState.questionBank = normBank;
                    roomData.gameState.questionCount = {
                        "10": normBank["10"].length,
                        "20": normBank["20"].length,
                        "40": normBank["40"].length
                    };
                    roomData.gameState.activeBankSlot = '1';
                }
            }
        }

        this.rooms.set(cleanPin, roomData);
        console.log(`[RoomManager] Đã khởi tạo phòng mới: ${roomData.name} | PIN: ${cleanPin} | Đội thi: ${cleanTeams.map(t => t.name).join(', ')}`);
        return roomData;
    }

    getRoom(pin) {
        if (!pin) return null;
        let cleanPin = pin.toString().trim().replace(/\D/g, '');
        if (cleanPin.length > 0 && cleanPin.length <= 6) {
            cleanPin = cleanPin.padStart(6, '0');
        }
        const room = this.rooms.get(cleanPin);
        if (room) {
            room.lastActive = Date.now();
            return room;
        }
        return null;
    }

    verifyAdmin(pin, password) {
        const room = this.getRoom(pin);
        if (!room) return { success: false, message: "❌ Mã PIN phòng này không tồn tại hoặc phòng đã đóng!" };
        if (!room.password || !room.gameState) {
            console.log(`[RoomManager] Phát hiện phòng lỗi PIN ${pin} -> Tự động gỡ phòng!`);
            this.deleteRoom(pin);
            return { success: false, message: "❌ Phòng này bị lỗi dữ liệu và đã được tự động gỡ bỏ!" };
        }
        if (!password || typeof password !== 'string') {
            return { success: false, message: "Vui lòng nhập mật khẩu Quản Trị Viên!" };
        }
        const masterPass = process.env.MASTER_ADMIN_PASSWORD;
        if (room.password === password || (masterPass && masterPass.length > 0 && password === masterPass)) {
            return { success: true, room };
        }
        return { success: false, message: "Mật khẩu Quản Trị Viên không chính xác!" };
    }

    verifyMC(pin, password) {
        const room = this.getRoom(pin);
        if (!room) return { success: false, message: "❌ Mã PIN phòng này không tồn tại hoặc phòng đã đóng!" };
        if (!password || typeof password !== 'string') {
            return { success: false, message: "Vui lòng nhập mật khẩu MC!" };
        }
        if (room.mcPassword === password || room.password === password) {
            return { success: true, room };
        }
        return { success: false, message: "Mật khẩu MC không chính xác!" };
    }

    canUserManageRoom(room, user) {
        if (!room || !user) return false;
        if (user.role === 'superadmin') return true;
        return Boolean(room.ownerId && room.ownerId === user.id);
    }

    listRoomsForUser(user) {
        if (!user) return [];
        const list = [];
        this.rooms.forEach((r) => {
            if (user.role === 'superadmin' || (r.ownerId && r.ownerId === user.id)) {
                list.push({
                    pin: r.pin,
                    name: r.name,
                    theme: r.theme,
                    displayKey: r.displayKey,
                    ownerUsername: r.ownerUsername || null,
                    createdAt: r.createdAt,
                    lastActive: r.lastActive || r.createdAt,
                    clientCount: r.connectedClients ? r.connectedClients.size : 0
                });
            }
        });
        return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    verifyDisplayKey(pin, key) {
        const room = this.getRoom(pin);
        if (!room) return false;
        if (!room.displayKey) return true;
        return Boolean(key && key === room.displayKey);
    }

    verifyContestant(pin) {
        const room = this.getRoom(pin);
        if (!room) return { success: false, message: "❌ Phòng thi đấu với mã PIN này không tồn tại! Vui lòng kiểm tra lại hoặc Tạo Phòng Mới." };
        return { success: true, room };
    }

    listPublicRooms() {
        const list = [];
        this.rooms.forEach((r, pin) => {
            list.push({
                pin: r.pin,
                name: r.name,
                theme: r.theme,
                createdAt: r.createdAt,
                clientCount: r.connectedClients.size
            });
        });
        return list;
    }

    // --- WEB / PDF / IMAGE MULTI-DECK SLIDE SYNC ENGINE (SHARED + PER-TEAM) ---
    _ensureSlides(room) {
        if (!room.slides || typeof room.slides !== 'object') {
            room.slides = {
                activeDeckKey: 'shared',
                decks: { shared: { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} } }
            };
        }
        // Migrate legacy flat slides structure if loaded from persisted rooms.json
        if (!room.slides.decks || typeof room.slides.decks !== 'object') {
            const legacyList = Array.isArray(room.slides.slideList) ? room.slides.slideList : [];
            room.slides = {
                activeDeckKey: 'shared',
                decks: {
                    shared: {
                        deckName: room.slides.deckName || '',
                        currentSlide: legacyList.length > 0 ? Math.max(1, room.slides.currentSlide || 1) : 0,
                        totalSlides: legacyList.length,
                        slideList: legacyList,
                        notes: (room.slides.notes && typeof room.slides.notes === 'object') ? room.slides.notes : {}
                    }
                }
            };
        }
        if (!room.slides.activeDeckKey) room.slides.activeDeckKey = 'shared';
        if (!room.slides.decks[room.slides.activeDeckKey]) {
            room.slides.decks[room.slides.activeDeckKey] = { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} };
        }
        return room.slides;
    }

    _cleanDeckKey(deckKey) {
        const raw = String(deckKey || 'shared').trim().toLowerCase();
        if (raw === 'shared' || /^team_[1-6]$/.test(raw)) return raw;
        return 'shared';
    }

    setSlideDeck(pin, { deckKey = 'shared', deckName, slideList }) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const key = this._cleanDeckKey(deckKey);
        const list = Array.isArray(slideList) ? slideList : [];
        slides.decks[key] = {
            deckName: (deckName || '').toString().trim().slice(0, 140),
            currentSlide: list.length > 0 ? 1 : 0,
            totalSlides: list.length,
            slideList: list,
            notes: {}
        };
        slides.activeDeckKey = key;
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    switchSlideDeck(pin, deckKey) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const key = this._cleanDeckKey(deckKey);
        if (!slides.decks[key]) {
            slides.decks[key] = { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} };
        }
        slides.activeDeckKey = key;
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    clearSlideDeck(pin, deckKey) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const key = this._cleanDeckKey(deckKey || slides.activeDeckKey);
        slides.decks[key] = { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} };
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    nextSlide(pin) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const deck = slides.decks[slides.activeDeckKey];
        const max = deck.slideList.length;
        if (max > 0 && deck.currentSlide < max) {
            deck.currentSlide++;
        }
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    prevSlide(pin) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const deck = slides.decks[slides.activeDeckKey];
        if (deck.currentSlide > 1) {
            deck.currentSlide--;
        }
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    gotoSlide(pin, slideIndex) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const deck = slides.decks[slides.activeDeckKey];
        const max = deck.slideList.length;
        if (max <= 0) return this.getSlideStatus(pin);
        deck.currentSlide = Math.max(1, Math.min(max, parseInt(slideIndex, 10) || 1));
        this._syncSlideToGameState(room);
        return this.getSlideStatus(pin);
    }

    getSlideStatus(pin) {
        const room = this.getRoom(pin);
        if (!room) return null;
        const slides = this._ensureSlides(room);
        const key = slides.activeDeckKey;
        const deck = slides.decks[key] || { deckName: '', currentSlide: 0, totalSlides: 0, slideList: [], notes: {} };
        const list = Array.isArray(deck.slideList) ? deck.slideList : [];
        const total = list.length;
        const current = total > 0 ? Math.max(1, Math.min(total, deck.currentSlide || 1)) : 0;
        const notes = (deck.notes && (deck.notes[current] || deck.notes[`slide_${current}`])) || '';
        const decksMeta = {};
        Object.keys(slides.decks).forEach(dk => {
            const d = slides.decks[dk];
            if (d && Array.isArray(d.slideList) && d.slideList.length > 0) {
                decksMeta[dk] = { deckName: d.deckName || '', totalSlides: d.slideList.length };
            }
        });
        return {
            activeDeckKey: key,
            decksMeta,
            currentSlide: current,
            totalSlides: total,
            deckName: deck.deckName || '',
            notes,
            slideImage: current > 0 ? (list[current - 1] || null) : null,
            nextSlideImage: (current > 0 && current < list.length) ? (list[current] || null) : null,
            slideList: list,
            isWebDeck: list.length > 0
        };
    }

    setSlideNotes(pin, slideIndex, notes, deckKey) {
        const room = this.getRoom(pin);
        if (!room) return false;
        const slides = this._ensureSlides(room);
        const key = this._cleanDeckKey(deckKey || slides.activeDeckKey);
        const deck = slides.decks[key];
        if (!deck) return false;
        if (!deck.notes) deck.notes = {};
        deck.notes[String(slideIndex)] = String(notes || '').slice(0, 4000);
        this._syncSlideToGameState(room);
        return true;
    }

    _syncSlideToGameState(room) {
        if (!room || !room.gameState) return;
        const st = this.getSlideStatus(room.pin);
        if (!st) return;
        room.gameState.round1Slide = {
            activeDeckKey: st.activeDeckKey,
            deckName: st.deckName,
            currentSlide: st.currentSlide,
            totalSlides: st.totalSlides,
            slideImage: st.slideImage,
            nextSlideImage: st.nextSlideImage,
            notes: st.notes
        };
    }

    deleteRoom(pin) {
        if (!pin) return false;
        let cleanPin = pin.toString().trim().replace(/\D/g, '');
        if (cleanPin.length > 0 && cleanPin.length <= 6) {
            cleanPin = cleanPin.padStart(6, '0');
        }
        if (this.rooms.has(cleanPin)) {
            const room = this.rooms.get(cleanPin);
            if (room && room.connectedClients) {
                room.connectedClients.clear();
            }
            this.rooms.delete(cleanPin);
            console.log(`[RoomManager] Đã tự động gỡ phòng: PIN ${cleanPin}`);
            return true;
        }
        return false;
    }
}

module.exports = new RoomManager();
