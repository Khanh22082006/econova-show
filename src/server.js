const express = require('express');
const crypto = require('crypto');
function generateVideoFilename(base, ext) {
    return 'v_' + crypto.randomBytes(8).toString('hex') + ext;
}

// Ngăn sập server Quản trị viên nếu có lỗi không mong đợi từ socket/kết nối
process.on('uncaughtException', (err) => {
    console.error('SERVER ĐÃ BẮT ĐƯỢC LỖI UNCAUGHT EXCEPTION:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('SERVER ĐÃ BẮT ĐƯỢC LỖI UNHANDLED REJECTION:', reason);
});

const http = require('http');
const zlib = require('zlib');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const basePath = process.env.ECONOVA_USER_DATA || __dirname;
const pptController = require('./pptController');
const roomManager = require('./roomManager');
const userManager = require('./userManager');
const videoQuota = require('./videoQuotaEngine');
const { exec, execSync } = require('child_process');
const chokidar = require('chokidar');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    },
    maxHttpBufferSize: 1e8, // 100 MB
    pingInterval: 20000,
    pingTimeout: 25000
});
const SERVER_BOOT_ID = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);

// --- ANTI-CHEAT: CENTRALIZED STATE FILTERING BY AUTHENTICATED ROLE ---
function buildFilteredState(data, role) {
    if (!data) return data;
    if (role === 'admin') {
        data.serverBootId = SERVER_BOOT_ID;
        data.serverNow = Date.now();
        return data;
    }

    const cloned = JSON.parse(JSON.stringify(data));
    cloned.serverBootId = SERVER_BOOT_ID;
    cloned.serverNow = Date.now();
    delete cloned.questionBank;
    delete cloned.originalQuestionBank;
    delete cloned.questions;
    delete cloned.videoQuotaStats;
    delete cloned.swapLog;
    delete cloned.matchLedger;
    delete cloned.auditLog;
    delete cloned.questionBankRevision;
    // Lọc sạch mọi cờ nội bộ (isVideo / swapped / originalSlotId) khỏi teamQuestionHistory & lockedPackage cho các vai trò không phải Admin
    if (cloned.teamQuestionHistory && typeof cloned.teamQuestionHistory === 'object') {
        Object.keys(cloned.teamQuestionHistory).forEach(k => {
            if (Array.isArray(cloned.teamQuestionHistory[k])) {
                cloned.teamQuestionHistory[k] = cloned.teamQuestionHistory[k].map(h => (
                    h && typeof h === 'object' ? { points: h.points, idx: h.idx, mode: h.mode } : h
                ));
            }
        });
    }
    if (cloned.lockedPackage && typeof cloned.lockedPackage === 'object') {
        delete cloned.lockedPackage.turnKey;
    }
    if (cloned.tieBreak && typeof cloned.tieBreak === 'object') {
        // Không bao giờ gửi ngân hàng đáp án Câu hỏi phụ xuống MC / Display / Contestant
        delete cloned.tieBreak.questions;
    }

    if (role === 'mc') {
        // MC chỉ xem được text & đáp án của câu ĐANG ACTIVE, ẩn các câu chưa mở
        if (cloned.lockedPackage && Array.isArray(cloned.lockedPackage.questions)) {
            cloned.lockedPackage.questions.forEach((q, idx) => {
                if (idx !== cloned.lockedPackage.currentIndex) {
                    delete q.text;
                    delete q.answer;
                    delete q.vid;
                }
            });
        }
        if (cloned.pendingPackage && Array.isArray(cloned.pendingPackage.questions)) {
            cloned.pendingPackage.questions.forEach(q => {
                delete q.text;
                delete q.answer;
                delete q.vid;
            });
        }
        return cloned;
    }

    if (role === 'display') {
        // Screen / Overlay / Scoreboard: TUYỆT ĐỐI KHÔNG BAO GIỜ chứa đáp án, questionBank hay video câu chưa mở
        if (cloned.currentQuestion) {
            cloned.currentQuestion.answer = "";
            if (cloned.currentQuestion.isHidden) {
                cloned.currentQuestion.text = "";
                cloned.currentQuestion.vid = "";
            }
        }
        if (cloned.lockedPackage && Array.isArray(cloned.lockedPackage.questions)) {
            cloned.lockedPackage.questions.forEach((q, idx) => {
                delete q.answer;
                if (idx !== cloned.lockedPackage.currentIndex) {
                    delete q.text;
                    delete q.vid;
                }
            });
        }
        if (cloned.pendingPackage && Array.isArray(cloned.pendingPackage.questions)) {
            cloned.pendingPackage.questions.forEach(q => {
                delete q.answer;
                delete q.text;
                delete q.vid;
            });
        }
        return cloned;
    }

    // Default (Thí sinh / public): Xóa hoàn toàn đáp án, ngân hàng đề, và video/text câu chưa mở
    if (cloned.currentQuestion) {
        cloned.currentQuestion.answer = "";
        cloned.currentQuestion.vid = "";
        if (cloned.currentQuestion.isHidden) {
            cloned.currentQuestion.text = "";
        }
    }
    if (cloned.lockedPackage && Array.isArray(cloned.lockedPackage.questions)) {
        cloned.lockedPackage.questions.forEach((q, idx) => {
            delete q.answer;
            delete q.vid;
            if (idx !== cloned.lockedPackage.currentIndex) {
                delete q.text;
            }
        });
    }
    if (cloned.pendingPackage && Array.isArray(cloned.pendingPackage.questions)) {
        cloned.pendingPackage.questions.forEach(q => {
            delete q.answer;
            delete q.text;
            delete q.vid;
        });
    }
    return cloned;
}

function getSocketStateRole(socket) {
    if (socket && socket.isAdmin) return 'admin';
    if (socket && socket.isMC) return 'mc';
    if (socket && socket.isDisplay) return 'display';
    const referer = (socket && socket.handshake && socket.handshake.headers && socket.handshake.headers.referer) || '';
    if (referer.includes('screen') || referer.includes('display') || referer.includes('overlay') || referer.includes('scoreboard')) {
        return 'display';
    }
    return 'contestant';
}

const originalEmit = io.emit;
io.emit = function(event, data, ...args) {
    if (event === 'updateState' && data) {
        const cache = {};
        io.sockets.sockets.forEach(socket => {
            const role = getSocketStateRole(socket);
            if (!cache[role]) cache[role] = buildFilteredState(data, role);
            socket.emit(event, cache[role], ...args);
        });
        return true;
    }
    return originalEmit.apply(this, [event, data, ...args]);
};
// ----------------------------------------------------------------------

// Middleware & Multi-Layer Security Headers
app.set('trust proxy', 1);
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
    res.header('Access-Control-Allow-Headers', 'X-Requested-With, Content-Type, X-Admin-Pin, X-Room-Pin, Authorization');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});
app.use(express.json({ limit: '50mb' }));

// Lightweight built-in gzip compression for HTML/CSS/JS/JSON/SVG (cuts reload transfer by 70-85%)
const COMPRESSIBLE_RE = /^(text\/(html|css|plain|javascript)|application\/(javascript|json|manifest\+json)|image\/svg\+xml)/i;
app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.headers.range) return next();
    const ae = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(ae)) return next();

    const origWrite = res.write;
    const origEnd = res.end;
    const origWriteHead = res.writeHead;
    let gzipStream = null;
    let decided = false;

    function shouldCompress() {
        if (res.statusCode === 204 || res.statusCode === 304) return false;
        if (res.getHeader('Content-Encoding')) return false;
        const ct = String(res.getHeader('Content-Type') || '');
        if (!COMPRESSIBLE_RE.test(ct)) return false;
        const cl = Number(res.getHeader('Content-Length'));
        if (Number.isFinite(cl) && cl > 0 && cl < 1024) return false;
        return true;
    }

    function initCompression() {
        if (decided) return;
        decided = true;
        if (!shouldCompress()) return;
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        gzipStream = zlib.createGzip({ level: 6, highWaterMark: 64 * 1024 });
        gzipStream.on('data', (chunk) => {
            if (origWrite.call(res, chunk) === false && res.socket) {
                gzipStream.pause();
                res.socket.once('drain', () => gzipStream.resume());
            }
        });
        gzipStream.on('drain', () => res.emit('drain'));
        gzipStream.on('end', () => origEnd.call(res));
        gzipStream.on('error', () => { try { origEnd.call(res); } catch (_) {} });
        res.on('close', () => { try { gzipStream.destroy(); } catch (_) {} });
    }

    res.writeHead = function (statusCode, statusMessage, headers) {
        if (typeof statusMessage === 'object' && statusMessage !== null) {
            headers = statusMessage;
            statusMessage = undefined;
        }
        if (headers) {
            for (const [k, v] of Object.entries(headers)) {
                res.setHeader(k, v);
            }
        }
        res.statusCode = statusCode;
        initCompression();
        if (statusMessage !== undefined) return origWriteHead.call(res, statusCode, statusMessage);
        return origWriteHead.call(res, statusCode);
    };

    res.write = function (chunk, encoding, cb) {
        initCompression();
        if (gzipStream) return gzipStream.write(chunk, encoding, cb);
        return origWrite.call(res, chunk, encoding, cb);
    };

    res.end = function (chunk, encoding, cb) {
        initCompression();
        if (gzipStream) {
            if (typeof chunk === 'function') { cb = chunk; chunk = undefined; encoding = undefined; }
            else if (typeof encoding === 'function') { cb = encoding; encoding = undefined; }
            if (chunk !== undefined) gzipStream.write(chunk, encoding);
            gzipStream.end(cb);
            return res;
        }
        return origEnd.call(res, chunk, encoding, cb);
    };

    next();
});

function getRequestUser(req) {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader) return null;
    return userManager.verifyToken(authHeader);
}

// ============================================================
// LAYER 1 & 2: USER ACCOUNTS, REGISTRATION & RBAC AUTH APIS
// ============================================================
app.post('/api/auth/register', (req, res) => {
    const ip = req.ip || 'unknown';
    const rl = userManager.checkRateLimit(`reg:${ip}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
        return res.status(429).json({ success: false, message: `Thao tác quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSec} giây.` });
    }
    const { username, password, displayName } = req.body || {};
    const result = userManager.register({ username, password, displayName }, ip);
    if (!result.success) return res.status(result.status || 400).json(result);
    return res.json(result);
});

app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'unknown';
    const rl = userManager.checkRateLimit(`login:${ip}`, 20, 5 * 60 * 1000);
    if (!rl.allowed) {
        return res.status(429).json({ success: false, message: `Thử đăng nhập quá nhiều lần. Vui lòng thử lại sau ${rl.retryAfterSec} giây.` });
    }
    const { username, password } = req.body || {};
    const result = userManager.login({ username, password }, ip);
    if (!result.success) return res.status(result.status || 401).json(result);
    return res.json(result);
});

app.get('/api/auth/me', (req, res) => {
    const user = getRequestUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'Chưa đăng nhập hoặc phiên đã hết hạn.' });
    return res.json({ success: true, user, rooms: roomManager.listRoomsForUser(user) });
});

app.post('/api/auth/change-password', (req, res) => {
    const user = getRequestUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'Cần đăng nhập để đổi mật khẩu!' });
    const { currentPassword, newPassword } = req.body || {};
    const result = userManager.changePassword(user.username, currentPassword, newPassword, req.ip || 'unknown');
    if (!result.success) return res.status(result.status || 400).json(result);
    return res.json(result);
});

app.post('/api/auth/logout', (req, res) => {
    const user = getRequestUser(req);
    if (user) {
        userManager.revokeAllSessions(user.username, req.ip || 'unknown');
    }
    return res.json({ success: true, message: 'Đã đăng xuất khỏi toàn bộ thiết bị.' });
});

app.get('/api/auth/my-rooms', (req, res) => {
    const user = getRequestUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'Cần đăng nhập tài khoản để xem phòng của bạn!' });
    return res.json({ success: true, user, rooms: roomManager.listRoomsForUser(user) });
});
const logErrorRateMap = new Map();
app.post('/log_error', (req, res) => {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const last = logErrorRateMap.get(ip) || 0;
    if (now - last < 1000) return res.status(429).send('Too Many Requests');
    logErrorRateMap.set(ip, now);
    const payloadStr = JSON.stringify(req.body || {}).slice(0, 4096);
    if (process.env.NODE_ENV !== 'production') {
        try { fs.appendFileSync(path.join(basePath, 'client_errors.log'), payloadStr + '\n'); } catch(e) {}
    } else {
        console.warn('[ClientError]', payloadStr);
    }
    res.sendStatus(200);
});
// NOTE: express.static is moved AFTER all API routes so /api/* is handled first

// --- MULTI-ROOM REST APIS (HỖ TRỢ TẠO PHÒNG & XÁC THỰC MÃ PIN / PASSWORD) ---
// ============================================================
// ROOM PERSISTENCE: 3-layer approach
//   Layer 1 (local disk)  — works for Railway/VPS with persistent volumes
//   Layer 2 (Upstash Redis) — cloud KV, survives ANY restart on ANY platform
//   Layer 3 (in-memory)   — fast access during runtime (always active)
// Set env vars: UPSTASH_REDIS_URL + UPSTASH_REDIS_TOKEN to enable Layer 2
// ============================================================
const ROOMS_PERSIST_FILE = process.env.ECONOVA_ROOMS_FILE || path.join(basePath, 'rooms_persist.json');
const UPSTASH_URL = process.env.UPSTASH_REDIS_URL || '';
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_TOKEN || '';
const UPSTASH_KEY = 'econova_rooms_v1';

// --- Upstash REST helpers (uses built-in fetch, Node 18+) ---
async function upstashSet(key, value) {
    if (!UPSTASH_URL || !UPSTASH_TOKEN) return false;
    try {
        const res = await fetch(`${UPSTASH_URL}/set/${key}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${UPSTASH_TOKEN}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(value)
        });
        const json = await res.json();
        return json.result === 'OK';
    } catch(e) {
        console.error('[Upstash] set error:', e.message);
        return false;
    }
}

async function upstashGet(key) {
    if (!UPSTASH_URL || !UPSTASH_TOKEN) return null;
    try {
        const res = await fetch(`${UPSTASH_URL}/get/${key}`, {
            headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
        });
        const json = await res.json();
        if (json.result === null || json.result === undefined) return null;
        return typeof json.result === 'string' ? JSON.parse(json.result) : json.result;
    } catch(e) {
        console.error('[Upstash] get error:', e.message);
        return null;
    }
}

// --- Build serializable snapshot of all rooms ---
function buildRoomsSnapshot() {
    const toSave = [];
    roomManager.rooms.forEach((room, pin) => {
        toSave.push({
            pin: room.pin,
            name: room.name,
            password: room.password,
            mcPassword: room.mcPassword,
            displayKey: room.displayKey,
            ownerId: room.ownerId || null,
            ownerUsername: room.ownerUsername || null,
            theme: room.theme,
            idleTimeoutMs: room.idleTimeoutMs,
            createdAt: room.createdAt,
            lastActive: room.lastActive || Date.now(),
            gameState: room.gameState
        });
    });
    return toSave;
}

// --- Restore rooms from a snapshot array (NEVER overwrite an already-live room in RAM!) ---
function restoreRoomsFromSnapshot(data, onlyPin = null) {
    if (!Array.isArray(data) || data.length === 0) return 0;
    let count = 0;
    data.forEach(r => {
        if (!r || !r.pin || !r.password) {
            console.log(`[RoomPersist] Bỏ qua và tự động gỡ phòng lỗi: PIN ${r ? r.pin : 'N/A'}`);
            return;
        }
        if (onlyPin && r.pin !== onlyPin) return;
        // CRITICAL ANTI-ROLLBACK GUARD: If room is already live in RAM, NEVER overwrite its live gameState with an older disk/cloud snapshot!
        if (roomManager.rooms.has(r.pin)) return;

        roomManager.createRoom({
            pin: r.pin,
            name: r.name,
            password: r.password,
            mcPassword: r.mcPassword,
            displayKey: r.displayKey,
            ownerId: r.ownerId || null,
            ownerUsername: r.ownerUsername || null,
            theme: r.theme,
            idleTimeoutMinutes: r.idleTimeoutMs ? Math.round(r.idleTimeoutMs / 60000) : 360
        });
        const room = roomManager.getRoom(r.pin);
        if (room) {
            if (r.gameState) {
                room.gameState = r.gameState;
            }
            if (r.idleTimeoutMs) {
                room.idleTimeoutMs = r.idleTimeoutMs;
            }
            // Đảm bảo trạng thái phòng luôn mở và gán đúng PIN
            // Normalize questionSelectionMode on restore
            if (room.gameState && room.gameState.settings && room.gameState.settings.questionSelectionMode !== undefined) {
                const rawM = room.gameState.settings.questionSelectionMode;
                room.gameState.settings.questionSelectionMode = typeof rawM === 'string' ? (parseInt(rawM.replace(/\D/g, ''), 10) || 1) : (parseInt(rawM, 10) || 1);
            }
            room.gameState.isRoomOpen = true;
            room.gameState.roomPIN = r.pin;
            room.gameState.serverBootId = SERVER_BOOT_ID;
            room.lastActive = Date.now();
            if (!Array.isArray(room.gameState.playedTeams)) room.gameState.playedTeams = [];
            if (!Array.isArray(room.gameState.hopeStarUsedTeams)) room.gameState.hopeStarUsedTeams = [];
            if (!Array.isArray(room.gameState.turnOrder) || (room.gameState.turnOrder.length === 0 && room.gameState.playedTeams.length === 0 && (!room.gameState.turnStats || Object.keys(room.gameState.turnStats).length === 0))) {
                room.gameState.turnOrder = (room.gameState.teams || []).map(t => t.id);
            }
            count++;
        }
    });
    return count;
}

// Layer 1: Save to local disk
function saveRoomsToDisk() {
    try {
        fs.writeFileSync(ROOMS_PERSIST_FILE, JSON.stringify(buildRoomsSnapshot(), null, 2), 'utf8');
    } catch(e) {
        console.error('[RoomPersist/Disk] Lỗi lưu phòng:', e.message);
    }
}

// Layer 1: Load from local disk
function loadRoomsFromDisk(onlyPin = null) {
    try {
        if (fs.existsSync(ROOMS_PERSIST_FILE)) {
            const data = JSON.parse(fs.readFileSync(ROOMS_PERSIST_FILE, 'utf8'));
            const n = restoreRoomsFromSnapshot(data, onlyPin);
            if (n > 0) console.log(`[RoomPersist/Disk] Khôi phục ${n} phòng từ disk`);
        }
    } catch(e) {
        console.error('[RoomPersist/Disk] Lỗi đọc phòng:', e.message);
    }
}

// Layer 2: Save to Upstash Redis cloud
async function saveRoomsToCloud() {
    if (!UPSTASH_URL) return;
    const snapshot = buildRoomsSnapshot();
    const ok = await upstashSet(UPSTASH_KEY, JSON.stringify(snapshot));
    if (ok) console.log(`[RoomPersist/Cloud] Đã lưu ${snapshot.length} phòng lên Upstash Redis`);
}

// Layer 2: Load from Upstash Redis cloud
async function loadRoomsFromCloud(onlyPin = null) {
    if (!UPSTASH_URL) return false;
    try {
        const data = await upstashGet(UPSTASH_KEY);
        if (!data) return false;
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        const n = restoreRoomsFromSnapshot(parsed, onlyPin);
        if (n > 0) console.log(`[RoomPersist/Cloud] Khôi phục ${n} phòng từ Upstash Redis`);
        return n > 0;
    } catch(e) {
        console.error('[RoomPersist/Cloud] Lỗi khôi phục:', e.message);
        return false;
    }
}

// Full save: disk + cloud
async function saveRooms() {
    try {
        saveRoomsToDisk();
        await saveRoomsToCloud();
    } catch(e) {
        console.error('[RoomPersist] saveRooms error:', e.message);
    }
}

let saveRoomsTimer = null;
function scheduleSaveRooms(delayMs = 2000) {
    if (saveRoomsTimer) clearTimeout(saveRoomsTimer);
    saveRoomsTimer = setTimeout(() => {
        saveRoomsTimer = null;
        saveRooms().catch(e => console.error('[RoomPersist] Scheduled save error:', e));
    }, delayMs);
}

// Full load on startup: try cloud first, then disk as fallback
async function loadRoomsOnStartup() {
    const cloudOk = await loadRoomsFromCloud();
    if (!cloudOk) {
        loadRoomsFromDisk();
    }
    // Auto-save gameState to cloud every 2 minutes
    setInterval(saveRooms, 2 * 60 * 1000);
    console.log('[RoomPersist] Auto-save mỗi 2 phút đã bật');
}

// Fire and forget — don't block server startup
loadRoomsOnStartup().catch(e => console.error('[RoomPersist] Startup error:', e));

// ===================================================================
// --- CENTRALIZED ASYNC ROOM RESOLVER (RAM -> Cloud -> Disk, with negative lookup throttle) ---
const missingRoomLookupAt = new Map();
async function getOrRestoreRoom(rawPin) {
    if (!rawPin) return null;
    const pin = rawPin.toString().trim().replace(/\D/g, '').padStart(6, '0');
    if (!pin) return null;

    let room = roomManager.getRoom(pin);
    if (room) {
        missingRoomLookupAt.delete(pin);
        room.lastActive = Date.now();
        return room;
    }
    const lastMiss = missingRoomLookupAt.get(pin) || 0;
    if (Date.now() - lastMiss < 15000) {
        return null;
    }
    try {
        await loadRoomsFromCloud(pin);
        room = roomManager.getRoom(pin);
        if (room) console.log(`[RoomResolver] Phòng ${pin} đã được khôi phục từ Cloud`);
    } catch(e) {
        console.error('[RoomResolver] Lỗi Cloud:', e.message);
    }
    if (!room) {
        try {
            loadRoomsFromDisk(pin);
            room = roomManager.getRoom(pin);
            if (room) console.log(`[RoomResolver] Phòng ${pin} đã được khôi phục từ Disk`);
        } catch(e) {
            console.error('[RoomResolver] Lỗi Disk:', e.message);
        }
    }
    if (room) {
        missingRoomLookupAt.delete(pin);
        room.lastActive = Date.now();
    } else {
        missingRoomLookupAt.set(pin, Date.now());
    }
    return room;
}

// TỰ ĐỘNG GIẢI PHÓNG PHÒNG KHÔNG HOẠT ĐỘNG SAU 6 GIỜ (tránh đóng nhầm giữa buổi duyệt/nghỉ giải lao)
// Điều kiện: không có client nào đang kết nối
// Kiểm tra mỗi 60 giây
// ===================================================================
const ROOM_IDLE_TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6 giờ

setInterval(() => {
    const now = Date.now();
    const toDelete = [];

    roomManager.rooms.forEach((room, pin) => {
        // Đếm số socket đang thực sự kết nối tới phòng này
        const roomSocketSet = io.sockets.adapter.rooms.get(pin);
        const connectedCount = roomSocketSet ? roomSocketSet.size : 0;

        // Nếu có client online → bỏ qua, cập nhật lastActive
        if (connectedCount > 0) {
            room.lastActive = now;
            return;
        }

        // Không có ai → kiểm tra thời gian không hoạt động
        const roomTimeout = room.idleTimeoutMs || ROOM_IDLE_TIMEOUT_MS;
        const idleMs = now - (room.lastActive || room.createdAt || now);
        if (idleMs >= roomTimeout) {
            toDelete.push(pin);
        }
    });

    if (toDelete.length > 0) {
        toDelete.forEach(pin => {
            console.log(`[RoomIdle] Tự động gỡ phòng ${pin} (không hoạt động ${Math.round(ROOM_IDLE_TIMEOUT_MS / 60000)} phút)`);
            io.to(pin).emit('roomClosed', { message: 'Phòng thi đã tự động đóng do không có hoạt động trong 60 phút.' });
            roomManager.deleteRoom(pin);
        });
        saveRooms().catch(e => console.error('[RoomIdle] Save after cleanup error:', e));
    }
}, 60 * 1000); // Kiểm tra mỗi 60 giây


app.post('/api/room/delete', async (req, res) => {
    try {
        const { pin, password } = req.body || {};
        const cleanPin = (pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        const room = await getOrRestoreRoom(cleanPin);
        if (!room) {
            return res.status(404).json({ success: false, message: "Phòng không tồn tại!" });
        }
        const reqUser = getRequestUser(req);
        const auth = roomManager.verifyAdmin(cleanPin, password);
        const masterPass = process.env.MASTER_ADMIN_PASSWORD;
        const isMaster = Boolean(masterPass && masterPass.length > 0 && password === masterPass);
        const isOwnerOrSuper = roomManager.canUserManageRoom(room, reqUser);
        if (!auth.success && !isMaster && !isOwnerOrSuper) {
            return res.status(403).json({ success: false, message: "Không có quyền gỡ phòng này!" });
        }
        userManager.audit('ROOM_DELETED', { pin: cleanPin, by: reqUser ? reqUser.username : 'room_admin', ip: req.ip || 'unknown' });
        roomManager.deleteRoom(cleanPin);
        await saveRooms();
        io.to(cleanPin).emit('roomClosed', { message: 'Phòng thi này đã được gỡ bỏ.' });
        res.json({ success: true, message: `Đã gỡ phòng ${cleanPin} thành công!` });
    } catch(e) {
        res.status(500).json({ success: false, message: "Lỗi máy chủ khi gỡ phòng!" });
    }
});

app.post('/api/room/create', async (req, res) => {
    try {
        const ip = req.ip || 'unknown';
        const rl = userManager.checkRateLimit(`create_room:${ip}`, 15, 10 * 60 * 1000);
        if (!rl.allowed) {
            return res.status(429).json({ success: false, message: `Tạo phòng quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSec} giây.` });
        }
        const reqUser = getRequestUser(req);
        if (process.env.REQUIRE_ACCOUNT_FOR_ROOM_CREATE === 'true' && !reqUser) {
            return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập tài khoản trước khi tạo phòng thi!' });
        }
        const { name, pin, password, mcPassword, theme, questions, teamCount, teams, idleTimeoutMinutes, questionSelectionMode, questionsPerTeam, maxVideoPerTeam, turnOrderRule, buzzerDelayMs, antiCheat, language } = req.body || {};
        const newRoom = roomManager.createRoom({
            name, pin, password, mcPassword, theme, questions, teamCount, teams, idleTimeoutMinutes,
            questionSelectionMode, questionsPerTeam, maxVideoPerTeam, turnOrderRule, buzzerDelayMs, antiCheat, language,
            ownerId: reqUser ? reqUser.id : null,
            ownerUsername: reqUser ? reqUser.username : null
        });
        if (newRoom.error) {
            return res.status(400).json({ success: false, message: newRoom.message });
        }
        // Nếu người tạo phòng tải sẵn bộ đề lúc tạo phòng -> lưu vào Đề 1 riêng của phòng đó
        if (newRoom.gameState && newRoom.gameState.questionBank && !Array.isArray(newRoom.gameState.questionBank)) {
            try {
                const normBank = normalizeQuestionBankServer(newRoom.gameState.questionBank);
                const totalUploaded = normBank["10"].length + normBank["20"].length + normBank["40"].length;
                if (totalUploaded > 0) {
                    const roomQDir = path.join(basePath, 'questions', `room_${newRoom.pin}`, 'de1');
                    fs.mkdirSync(roomQDir, { recursive: true });
                    const tomb = path.join(roomQDir, '.deleted');
                    if (fs.existsSync(tomb)) { try { fs.unlinkSync(tomb); } catch (_) {} }
                    const initName = (newRoom.name ? `Bộ đề ${newRoom.name}` : 'Đề 1').slice(0, 140);
                    fs.writeFileSync(
                        path.join(roomQDir, 'data.json'),
                        JSON.stringify({ name: initName, questions: normBank, updatedAt: Date.now() }, null, 2),
                        'utf8'
                    );
                    const taggedBank = videoQuota.cloneAndTagBank(normBank);
                    newRoom.gameState.originalQuestionBank = videoQuota.cloneAndTagBank(normBank);
                    newRoom.gameState.questionBank = taggedBank;
                    newRoom.gameState.swapLog = [];
                    newRoom.gameState.activeBankSlot = '1';
                    newRoom.gameState.questionCount = {
                        "10": normBank["10"].length,
                        "20": normBank["20"].length,
                        "40": normBank["40"].length
                    };
                    const clampedOnCreate = videoQuota.clampMaxVideoPerTeam(
                        newRoom.gameState.settings && newRoom.gameState.settings.maxVideoPerTeam,
                        taggedBank,
                        (newRoom.gameState.settings && newRoom.gameState.settings.teamCount) || 4,
                        (newRoom.gameState.settings && newRoom.gameState.settings.questionsPerTeam) || 3
                    );
                    if (newRoom.gameState.settings) {
                        newRoom.gameState.settings.maxVideoPerTeam = clampedOnCreate.value;
                    }
                    newRoom.gameState.videoQuotaStats = clampedOnCreate.stats;
                }
            } catch (qErr) {
                console.warn('[Rooms] Không thể lưu bộ đề khởi tạo cho phòng:', qErr.message);
            }
        }
        userManager.audit('ROOM_CREATED', { pin: newRoom.pin, name: newRoom.name, owner: newRoom.ownerUsername || 'guest', ip });
        // Persist immediately: disk + cloud
        await saveRooms();
        res.json({
            success: true,
            message: "Tạo phòng thi đấu thành công!",
            room: {
                pin: newRoom.pin,
                name: newRoom.name,
                theme: newRoom.theme,
                displayKey: newRoom.displayKey,
                ownerUsername: newRoom.ownerUsername,
                createdAt: newRoom.createdAt
            }
        });
    } catch (err) {
        console.error('Lỗi khi tạo phòng:', err);
        res.status(500).json({ success: false, message: "Lỗi máy chủ khi tạo phòng!" });
    }
});


// Liveness probe — keeps Render from sleeping AND forces room reload if needed
app.get('/api/ping', async (req, res) => {
    const roomCount = roomManager.rooms ? roomManager.rooms.size : 0;
    if (roomCount === 0) {
        // No rooms in memory — try to restore from cloud
        try {
            await loadRoomsFromCloud();
        } catch(e) {}
    }
    res.json({ ok: true, rooms: roomCount, ts: Date.now() });
});
app.get('/api/room/list', (req, res) => {
    res.json({ success: true, rooms: roomManager.listPublicRooms() });
});

// KIỂM TRA TRẠNG THÁI PHÒNG (STATUS) DÀNH CHO CẢ GET & POST (CỐT LÕI CHO INDEX.HTML VÀ CLIENTS)
app.all('/api/room/status', async (req, res) => {
    try {
        const rawPin = req.query?.pin || req.body?.pin;
        const pin = (rawPin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        if (!pin || pin.length !== 6) {
            return res.status(400).json({ success: false, message: 'Mã PIN phòng phải gồm đúng 6 chữ số!' });
        }
        const room = await getOrRestoreRoom(pin);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Phòng thi đấu với mã PIN này không tồn tại hoặc đã hết hạn!' });
        }
        return res.json({
            success: true,
            room: {
                pin: room.pin,
                name: room.name,
                theme: room.theme,
                createdAt: room.createdAt,
                isOpen: room.gameState ? room.gameState.isRoomOpen : true,
                clientCount: room.connectedClients ? room.connectedClients.size : 0
            }
        });
    } catch (err) {
        console.error('Lỗi khi kiểm tra trạng thái phòng:', err);
        res.status(500).json({ success: false, message: "Lỗi máy chủ khi kiểm tra phòng!" });
    }
});

app.post('/api/room/verify_admin', async (req, res) => {
    const ip = req.ip || 'unknown';
    const rl = userManager.checkRateLimit(`vadm:${ip}`, 25, 5 * 60 * 1000);
    if (!rl.allowed) return res.status(429).json({ success: false, message: `Thử quá nhiều lần. Vui lòng đợi ${rl.retryAfterSec} giây.` });
    const { pin, password } = req.body || {};
    const cleanPin = (pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
    const room = await getOrRestoreRoom(cleanPin);
    const reqUser = getRequestUser(req);
    if (room && roomManager.canUserManageRoom(room, reqUser)) {
        return res.json({ success: true, room: { pin: room.pin, name: room.name, theme: room.theme, displayKey: room.displayKey }, authMethod: 'account' });
    }
    const result = roomManager.verifyAdmin(cleanPin, password);
    if (result.success) {
        return res.json({ success: true, room: { pin: result.room.pin, name: result.room.name, theme: result.room.theme, displayKey: result.room.displayKey }, authMethod: 'room_password' });
    }
    res.json(result);
});

app.post('/api/room/verify_mc', async (req, res) => {
    const ip = req.ip || 'unknown';
    const rl = userManager.checkRateLimit(`vmc:${ip}`, 25, 5 * 60 * 1000);
    if (!rl.allowed) return res.status(429).json({ success: false, message: `Thử quá nhiều lần. Vui lòng đợi ${rl.retryAfterSec} giây.` });
    const { pin, password } = req.body || {};
    const cleanPin = (pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
    const room = await getOrRestoreRoom(cleanPin);
    const reqUser = getRequestUser(req);
    if (room && roomManager.canUserManageRoom(room, reqUser)) {
        return res.json({ success: true, room: { pin: room.pin, name: room.name, theme: room.theme }, authMethod: 'account' });
    }
    const result = roomManager.verifyMC(cleanPin, password);
    if (result.success) {
        return res.json({ success: true, room: { pin: result.room.pin, name: result.room.name, theme: result.room.theme }, authMethod: 'room_password' });
    }
    res.json(result);
});

app.all('/api/room/verify_contestant', async (req, res) => {
    const rawPin = req.body?.pin || req.query?.pin;
    const cleanPin = (rawPin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
    await getOrRestoreRoom(cleanPin);
    const result = roomManager.verifyContestant(cleanPin);
    if (!result.success) {
        return res.status(404).json(result);
    }
    res.json(result);
});

// Instant HTTP pre-fetch & self-healing sync endpoint (supports ?role=display|contestant)
app.get('/api/room/state', async (req, res) => {
    const pin = (req.query.pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
    let room = await getOrRestoreRoom(pin);
    if (!room) {
        return res.status(404).json({ success: false, message: 'Phòng không tồn tại hoặc đã bị gỡ. Vui lòng liên hệ Admin tạo lại phòng.' });
    }
    const role = (req.query.role === 'display') ? 'display' : 'contestant';
    const safeState = buildFilteredState(room.gameState, role);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json({ success: true, serverBootId: SERVER_BOOT_ID, stateVersion: safeState.stateVersion || 0, room: { pin: room.pin, name: room.name, theme: room.theme }, gameState: safeState });
});

// HTTP Buzzer Fallback: Cho phép thí sinh bấm chuông qua HTTP POST nếu Socket gián đoạn
app.post('/api/room/buzz', async (req, res) => {
    try {
        const { pin, teamId, token, clientId, clientReactionMs, rttMs } = req.body || {};
        const normalizedPin = (pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        const room = await getOrRestoreRoom(normalizedPin);
        if (!room || !room.gameState) {
            return res.status(404).json({ success: false, message: 'Phòng không tồn tại' });
        }
        const state = room.gameState;
        const tid = parseInt(teamId);
        if (isNaN(tid)) return res.json({ success: false, message: 'TeamId không hợp lệ' });

        // Xác thực danh tính thiết bị đã nhận đội & kiểm tra chống gian lận
        if (Array.isArray(state.bannedTeams) && state.bannedTeams.includes(tid)) {
            return res.status(403).json({ success: false, message: 'Đội này đang bị khóa quyền bấm chuông' });
        }
        const claimed = state.claimedTeams && state.claimedTeams[tid];
        if (claimed && claimed.clientId && (!clientId || claimed.clientId !== clientId)) {
            return res.status(403).json({ success: false, message: 'Thiết bị không khớp với đội đã đăng ký' });
        }

        // Kiểm tra điều kiện Câu Hỏi Phụ (Tie-Breaker): chỉ các đội được chọn và chưa bị loại ở câu phụ hiện tại mới được bấm chuông!
        if (state.tieBreak && state.tieBreak.active) {
            const elig = Array.isArray(state.tieBreak.eligibleTeamIds) ? state.tieBreak.eligibleTeamIds.map(Number) : [];
            const elim = Array.isArray(state.tieBreak.eliminatedTeamIds) ? state.tieBreak.eliminatedTeamIds.map(Number) : [];
            if (!elig.includes(Number(tid))) {
                return res.json({ success: false, message: 'Đội của bạn không tham gia câu hỏi phụ này' });
            }
            if (elim.includes(Number(tid))) {
                return res.json({ success: false, message: 'Đội của bạn đã trả lời sai câu hỏi phụ này' });
            }
        } else if (state.currentQuestion && state.currentQuestion.active && state.currentQuestion.mainTeamId != null && Number(state.currentQuestion.mainTeamId) === Number(tid)) {
            return res.json({ success: false, message: 'Đội chính không thể bấm chuông' });
        }

        const isTieBreakBuzz = Boolean(state.tieBreak && state.tieBreak.active);
        const tbDurationMs = (state.tieBreak && state.tieBreak.durationMs) || 15000;
        const maxBuzzWindowMs = isTieBreakBuzz ? (tbDurationMs + 1500) : ((state.buzzerDurationMs || 5000) + 1500);
        const isLiveQuestion = isTieBreakBuzz || Boolean(state.currentQuestion && state.currentQuestion.active && !state.currentQuestion.resolved);
        const hasWinnerAlready = state.buzzedTeam !== null || state.pendingBuzzerTeam !== null;
        if (!state.roomPIN && normalizedPin) state.roomPIN = normalizedPin;

        const isPendingArbitration = Boolean(state.buzzedTeam === null && state.pendingBuzzerTeam !== null);
        let isOpenNow = Boolean(!state.isBuzzerLocked && state.buzzedTeam === null && !state.pendingBuzzerTeam);

        let isNewBuzz = false;
        let verifiedMs = null;
        if (isLiveQuestion && state.buzzerUnlockTime && state.buzzTimes && typeof state.buzzTimes[tid] !== 'number') {
            const rawServerElapsed = getRoomServerElapsedMs(normalizedPin, state);
            const lateLogLimitMs = hasWinnerAlready ? Math.max(maxBuzzWindowMs, 30000) : maxBuzzWindowMs;
            if (rawServerElapsed <= lateLogLimitMs) {
                const tbMeta = roomBuzzerTimingMeta.get(normalizedPin || '__DEFAULT__');
                const inTbGracePre = Boolean(isTieBreakBuzz && !hasWinnerAlready && !(state.tieBreak && state.tieBreak.winnerTeamId) && tbMeta && tbMeta.graceUntil && Date.now() <= tbMeta.graceUntil);
                verifiedMs = computeVerifiedBuzzTimeMs(normalizedPin, state, null, clientReactionMs, rttMs, !(isOpenNow || isPendingArbitration || inTbGracePre));
                if (inTbGracePre && typeof verifiedMs === 'number' && verifiedMs <= tbDurationMs) {
                    isOpenNow = true;
                }
                state.buzzTimes[tid] = verifiedMs;
                isNewBuzz = true;
            }
        }

        if (isOpenNow) {
            clearRoomBuzzerTimeout(normalizedPin);
            playSoundInRoom(null, 'buzzed', normalizedPin);
            const winMs = (typeof verifiedMs === 'number') ? verifiedMs : getRoomServerElapsedMs(normalizedPin, state);
            let delay = state.settings && state.settings.buzzerDelayMs !== undefined ? Number(state.settings.buzzerDelayMs) : 500;
            if (!Number.isFinite(delay) || delay < 0) delay = 0;

            if (isTieBreakBuzz) {
                const clampedWinMs = Math.min(tbDurationMs, Math.max(0, winMs));
                pauseTieBreakTimerForRoom(normalizedPin, state, clampedWinMs);
                const pausePayload = makeTieBreakPausePayload(state);
                emitToRoomReliable(null, 'pauseCountdown', pausePayload, normalizedPin);

                if (delay > 0) {
                    state.isBuzzerLocked = true;
                    state.pendingBuzzerTeam = tid;
                    addRoomBuzzCandidate(normalizedPin, tid, clampedWinMs);
                    const verPending = bumpStateVersion(state);
                    broadcastState(null, 'updateState', state, true);
                    setRoomBuzzerDelayTimer(normalizedPin, setTimeout(() => {
                        if (state.pendingBuzzerTeam !== null && state.tieBreak && state.tieBreak.active) {
                            const best = pickFastestBuzzCandidate(normalizedPin, state.pendingBuzzerTeam, clampedWinMs);
                            const winnerId = best.teamId;
                            const winnerMs = Math.min(tbDurationMs, Math.max(0, best.timeMs));
                            state.tieBreak.remainingMs = Math.max(0, Math.min(tbDurationMs, Math.round(tbDurationMs - winnerMs)));
                            state.buzzedTeam = winnerId;
                            state.pendingBuzzerTeam = null;
                            state.isBuzzerLocked = true;
                            const verFinal = bumpStateVersion(state);
                            const buzzedPayload = {
                                buzzedTeam: winnerId,
                                buzzTimes: state.buzzTimes,
                                pin: normalizedPin,
                                isTieBreak: true,
                                remainingMs: state.tieBreak.remainingMs,
                                stateVersion: verFinal
                            };
                            emitToRoomReliable(null, 'buzzed', buzzedPayload, normalizedPin);
                            broadcastState(null, 'updateState', state, true);
                        }
                    }, delay));
                    return res.json({ success: true, buzzedTeam: null, pending: true, isTieBreak: true, timeMs: state.buzzTimes[tid], remainingMs: state.tieBreak.remainingMs, stateVersion: verPending });
                }

                state.isBuzzerLocked = true;
                state.buzzedTeam = tid;
                state.pendingBuzzerTeam = null;
                const ver = bumpStateVersion(state);
                const buzzedPayload = {
                    buzzedTeam: tid,
                    buzzTimes: state.buzzTimes,
                    pin: normalizedPin,
                    isTieBreak: true,
                    remainingMs: state.tieBreak.remainingMs,
                    stateVersion: ver
                };
                emitToRoomReliable(null, 'buzzed', buzzedPayload, normalizedPin);
                broadcastState(null, 'updateState', state, true);
                return res.json({ success: true, buzzedTeam: tid, timeMs: state.buzzTimes[tid], remainingMs: state.tieBreak.remainingMs, stateVersion: ver });
            }

            // Vòng 2 thường: TUYỆT ĐỐI KHÔNG pause thanh 5s bấm chuông khi có đội bấm chuông!
            if (delay > 0) {
                state.isBuzzerLocked = true;
                state.pendingBuzzerTeam = tid;
                addRoomBuzzCandidate(normalizedPin, tid, winMs);
                const verPending = bumpStateVersion(state);
                broadcastState(null, 'updateState', state, true);
                setRoomBuzzerDelayTimer(normalizedPin, setTimeout(() => {
                    if (state.pendingBuzzerTeam !== null) {
                        const best = pickFastestBuzzCandidate(normalizedPin, state.pendingBuzzerTeam, winMs);
                        const winnerId = best.teamId;
                        state.buzzedTeam = winnerId;
                        state.pendingBuzzerTeam = null;
                        state.isBuzzerLocked = true;
                        const verFinal = bumpStateVersion(state);
                        const buzzedPayload = {
                            buzzedTeam: winnerId,
                            buzzTimes: state.buzzTimes,
                            pin: normalizedPin,
                            stateVersion: verFinal
                        };
                        emitToRoomReliable(null, 'buzzed', buzzedPayload, normalizedPin);
                        broadcastState(null, 'updateState', state, true);
                    }
                }, delay));
                return res.json({ success: true, buzzedTeam: null, pending: true, timeMs: state.buzzTimes[tid], stateVersion: verPending });
            } else {
                state.isBuzzerLocked = true;
                state.buzzedTeam = tid;
                state.pendingBuzzerTeam = null;
                const verFinal = bumpStateVersion(state);
                const buzzedPayload = {
                    buzzedTeam: tid,
                    buzzTimes: state.buzzTimes,
                    pin: normalizedPin,
                    stateVersion: verFinal
                };
                emitToRoomReliable(null, 'buzzed', buzzedPayload, normalizedPin);
                broadcastState(null, 'updateState', state, true);
                return res.json({ success: true, buzzedTeam: tid, timeMs: state.buzzTimes[tid], stateVersion: verFinal });
            }
        } else if (isPendingArbitration && isNewBuzz) {
            addRoomBuzzCandidate(normalizedPin, tid, verifiedMs);
            broadcastState(null, 'updateState', state);
            res.json({ success: true, buzzedTeam: null, pending: true, timeMs: state.buzzTimes[tid], stateVersion: state.stateVersion || 0 });
        } else if (isNewBuzz) {
            broadcastState(null, 'updateState', state);
            res.json({ success: true, buzzedTeam: state.buzzedTeam, timeMs: state.buzzTimes[tid], stateVersion: state.stateVersion || 0 });
        } else {
            res.json({ success: false, message: 'Chuông đang khóa hoặc đã có đội bấm', buzzedTeam: state.buzzedTeam, stateVersion: state.stateVersion || 0 });
        }
    } catch(err) {
        console.error('Lỗi khi xử lý HTTP buzz:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// ============================================================================
// BROADCAST AUDIO STUDIO — CUSTOM SOUND UPLOAD & LIBRARY API
// ============================================================================
const CUSTOM_SOUNDS_DIR = path.join(basePath, 'custom_sounds');
const CUSTOM_SOUNDS_INDEX = path.join(CUSTOM_SOUNDS_DIR, 'index.json');
const CUSTOM_OVERRIDES_FILE = path.join(CUSTOM_SOUNDS_DIR, 'overrides.json');
try {
    if (!fs.existsSync(CUSTOM_SOUNDS_DIR)) fs.mkdirSync(CUSTOM_SOUNDS_DIR, { recursive: true });
} catch (e) { console.error('[AudioStudio] Init custom_sounds dir error:', e.message); }

function readAudioOverrides() {
    try {
        if (!fs.existsSync(CUSTOM_OVERRIDES_FILE)) return {};
        const raw = JSON.parse(fs.readFileSync(CUSTOM_OVERRIDES_FILE, 'utf8'));
        const clean = {};
        if (raw && typeof raw === 'object') {
            for (const [k, v] of Object.entries(raw)) {
                if (v && v.filename && fs.existsSync(path.join(CUSTOM_SOUNDS_DIR, v.filename))) {
                    clean[k] = v;
                }
            }
        }
        return clean;
    } catch (e) { return {}; }
}

function writeAudioOverrides(map) {
    try {
        if (!fs.existsSync(CUSTOM_SOUNDS_DIR)) fs.mkdirSync(CUSTOM_SOUNDS_DIR, { recursive: true });
        fs.writeFileSync(CUSTOM_OVERRIDES_FILE, JSON.stringify(map, null, 2), 'utf8');
    } catch (e) {}
}

function readCustomSoundsIndex() {
    try {
        if (!fs.existsSync(CUSTOM_SOUNDS_INDEX)) return [];
        const parsed = JSON.parse(fs.readFileSync(CUSTOM_SOUNDS_INDEX, 'utf8'));
        return Array.isArray(parsed) ? parsed.filter(item => item && item.filename && fs.existsSync(path.join(CUSTOM_SOUNDS_DIR, item.filename))) : [];
    } catch (e) {
        return [];
    }
}

function writeCustomSoundsIndex(list) {
    try {
        if (!fs.existsSync(CUSTOM_SOUNDS_DIR)) fs.mkdirSync(CUSTOM_SOUNDS_DIR, { recursive: true });
        fs.writeFileSync(CUSTOM_SOUNDS_INDEX, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) {
        console.error('[AudioStudio] Save index error:', e.message);
    }
}

app.use('/custom_sounds', express.static(CUSTOM_SOUNDS_DIR));

app.get('/api/audio/custom', (req, res) => {
    res.json({ success: true, sounds: readCustomSoundsIndex(), overrides: readAudioOverrides() });
});

app.post('/api/audio/override', express.json({ limit: '35mb' }), (req, res) => {
    try {
        const { slotId, filename, dataBase64 } = req.body || {};
        const cleanSlot = String(slotId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        if (!cleanSlot || !dataBase64) {
            return res.status(400).json({ success: false, message: 'Thiếu slotId hoặc dữ liệu âm thanh' });
        }
        const rawExt = path.extname(String(filename || 'audio.mp3')).toLowerCase();
        const allowedExts = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.webm', '.flac'];
        if (!allowedExts.includes(rawExt)) {
            return res.status(400).json({ success: false, message: 'Định dạng không hỗ trợ' });
        }
        const cleanB64 = String(dataBase64).replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanB64, 'base64');
        if (buf.length > 25 * 1024 * 1024) {
            return res.status(413).json({ success: false, message: 'Tối đa 25 MB' });
        }
        const safeFilename = 'ov_' + cleanSlot + '_' + Date.now() + rawExt;
        if (!fs.existsSync(CUSTOM_SOUNDS_DIR)) fs.mkdirSync(CUSTOM_SOUNDS_DIR, { recursive: true });
        fs.writeFileSync(path.join(CUSTOM_SOUNDS_DIR, safeFilename), buf);

        const overrides = readAudioOverrides();
        if (overrides[cleanSlot] && overrides[cleanSlot].filename) {
            try { fs.unlinkSync(path.join(CUSTOM_SOUNDS_DIR, overrides[cleanSlot].filename)); } catch (e) {}
        }
        overrides[cleanSlot] = {
            slotId: cleanSlot,
            filename: safeFilename,
            originalName: String(filename || safeFilename).slice(0, 80),
            url: '/custom_sounds/' + safeFilename,
            updatedAt: Date.now()
        };
        writeAudioOverrides(overrides);
        io.emit('audioOverridesUpdated', overrides);
        res.json({ success: true, overrides });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.delete('/api/audio/override/:slotId', (req, res) => {
    try {
        const cleanSlot = String(req.params.slotId || '').replace(/[^a-zA-Z0-9_-]/g, '');
        const overrides = readAudioOverrides();
        if (overrides[cleanSlot] && overrides[cleanSlot].filename) {
            try { fs.unlinkSync(path.join(CUSTOM_SOUNDS_DIR, overrides[cleanSlot].filename)); } catch (e) {}
        }
        delete overrides[cleanSlot];
        writeAudioOverrides(overrides);
        io.emit('audioOverridesUpdated', overrides);
        res.json({ success: true, overrides });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/audio/custom', express.json({ limit: '35mb' }), (req, res) => {
    try {
        const { name, category, filename, dataBase64 } = req.body || {};
        if (!dataBase64 || typeof dataBase64 !== 'string') {
            return res.status(400).json({ success: false, message: 'Thiếu dữ liệu file âm thanh!' });
        }
        const rawExt = path.extname(String(filename || 'audio.mp3')).toLowerCase();
        const allowedExts = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.webm', '.flac'];
        if (!allowedExts.includes(rawExt)) {
            return res.status(400).json({ success: false, message: 'Chỉ hỗ trợ định dạng .mp3, .wav, .ogg, .m4a, .aac, .webm, .flac!' });
        }
        const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
        const buf = Buffer.from(cleanB64, 'base64');
        if (buf.length > 25 * 1024 * 1024) {
            return res.status(413).json({ success: false, message: 'Dung lượng file tối đa 25 MB!' });
        }
        const id = 'cs_' + crypto.randomBytes(6).toString('hex');
        const safeFilename = id + rawExt;
        if (!fs.existsSync(CUSTOM_SOUNDS_DIR)) fs.mkdirSync(CUSTOM_SOUNDS_DIR, { recursive: true });
        fs.writeFileSync(path.join(CUSTOM_SOUNDS_DIR, safeFilename), buf);

        const cleanName = String(name || path.basename(String(filename || 'Audio'), rawExt)).trim().slice(0, 64) || 'Âm thanh tùy chỉnh';
        const cleanCat = (category === 'bgm') ? 'bgm' : 'sfx';
        const entry = {
            id,
            name: cleanName,
            category: cleanCat,
            filename: safeFilename,
            url: '/custom_sounds/' + safeFilename,
            sizeBytes: buf.length,
            createdAt: Date.now()
        };
        const list = readCustomSoundsIndex();
        list.unshift(entry);
        writeCustomSoundsIndex(list);
        io.emit('customAudioUpdated', list);
        res.json({ success: true, sound: entry, sounds: list });
    } catch (err) {
        console.error('[AudioStudio] Upload error:', err);
        res.status(500).json({ success: false, message: 'Lỗi lưu file âm thanh: ' + err.message });
    }
});

app.delete('/api/audio/custom/:id', (req, res) => {
    try {
        const targetId = String(req.params.id || '').trim();
        const list = readCustomSoundsIndex();
        const found = list.find(x => x.id === targetId);
        if (!found) return res.status(404).json({ success: false, message: 'Không tìm thấy âm thanh!' });
        const fullPath = path.join(CUSTOM_SOUNDS_DIR, found.filename);
        if (fs.existsSync(fullPath)) {
            try { fs.unlinkSync(fullPath); } catch (e) {}
        }
        const nextList = list.filter(x => x.id !== targetId);
        writeCustomSoundsIndex(nextList);
        io.emit('customAudioUpdated', nextList);
        res.json({ success: true, sounds: nextList });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// =========================================================================
// VIDEO & INTRO 3D MANAGER API (/api/intros/list & /api/video/custom)
// =========================================================================
const CUSTOM_VIDEOS_DIR = path.join(basePath, 'custom_videos');
const CUSTOM_VIDEOS_INDEX = path.join(CUSTOM_VIDEOS_DIR, 'index.json');
try { if (!fs.existsSync(CUSTOM_VIDEOS_DIR)) fs.mkdirSync(CUSTOM_VIDEOS_DIR, { recursive: true }); } catch (e) {}
app.use('/custom_videos', express.static(CUSTOM_VIDEOS_DIR));

function readCustomVideosIndex() {
    try {
        if (!fs.existsSync(CUSTOM_VIDEOS_INDEX)) return [];
        const parsed = JSON.parse(fs.readFileSync(CUSTOM_VIDEOS_INDEX, 'utf8'));
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(item => item && item.id && (item.type === 'url' || (item.filename && fs.existsSync(path.join(CUSTOM_VIDEOS_DIR, item.filename)))));
    } catch (e) { return []; }
}

function writeCustomVideosIndex(list) {
    try {
        if (!fs.existsSync(CUSTOM_VIDEOS_DIR)) fs.mkdirSync(CUSTOM_VIDEOS_DIR, { recursive: true });
        fs.writeFileSync(CUSTOM_VIDEOS_INDEX, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) { console.error('[VideoManager] Save index error:', e.message); }
}

app.get('/api/intros/list', (req, res) => {
    const introsDir = path.join(__dirname, 'public', 'intros');
    const defs = [
        { id: 'opening', name: 'Intro Mở màn Econova', subtitle: 'Hình hiệu chương trình chung · 28.0s · 60fps', durationMs: 28000 },
        { id: 'r1', name: 'Intro Round 1 — Pitching Challenge', subtitle: 'Hình hiệu Vòng 1 · 11.4s · 60fps', durationMs: 11400 },
        { id: 'r2', name: 'Intro Round 2 — Mystery Box', subtitle: 'Hình hiệu Vòng 2 · 11.4s · 60fps', durationMs: 11400 },
        { id: 'audience', name: 'Intro Vòng Khán Giả — ECHONOVA', subtitle: 'Interactive Quiz · 11.4s · 60fps', durationMs: 11400 },
        { id: 'rules', name: 'Background Bảng Thể Lệ', subtitle: 'Nền bảng giới thiệu luật chơi 3D · 30.0s · 60fps (câm)', durationMs: 30000 }
    ];
    // Optional Vocal Anthem Intro slot (appears automatically when user adds intro_opening_vocal_*.mp4/webm)
    if (
        fs.existsSync(path.join(introsDir, 'intro_opening_vocal_sapphire.mp4')) ||
        fs.existsSync(path.join(introsDir, 'intro_opening_vocal_sapphire.webm')) ||
        fs.existsSync(path.join(introsDir, 'intro_opening_vocal_crimson.mp4')) ||
        fs.existsSync(path.join(introsDir, 'intro_opening_vocal_crimson.webm'))
    ) {
        defs.splice(1, 0, { id: 'opening_vocal', name: 'Intro Mở màn (Bản Có Lời)', subtitle: 'Anthem Vocals Edition · 28.0s · 60fps', durationMs: 28000 });
    }
    const intros = defs.map(d => {
        const sapWebm = path.join(introsDir, `intro_${d.id}_sapphire.webm`);
        const sapMp4 = path.join(introsDir, `intro_${d.id}_sapphire.mp4`);
        const criWebm = path.join(introsDir, `intro_${d.id}_crimson.webm`);
        const criMp4 = path.join(introsDir, `intro_${d.id}_crimson.mp4`);
        return {
            ...d,
            available: {
                sapphire: fs.existsSync(sapWebm) || fs.existsSync(sapMp4),
                crimson: fs.existsSync(criWebm) || fs.existsSync(criMp4),
                sapphireMp4: fs.existsSync(sapMp4) ? `/intros/intro_${d.id}_sapphire.mp4` : null,
                crimsonMp4: fs.existsSync(criMp4) ? `/intros/intro_${d.id}_crimson.mp4` : null
            }
        };
    });
    res.json({ success: true, intros, videos: readCustomVideosIndex() });
});

app.get('/api/video/custom', (req, res) => {
    res.json({ success: true, videos: readCustomVideosIndex() });
});

app.post('/api/video/custom', express.json({ limit: '160mb' }), (req, res) => {
    try {
        const { name, type, url, filename, dataBase64 } = req.body || {};
        const cleanName = String(name || '').trim().slice(0, 80) || 'Video chương trình';
        const list = readCustomVideosIndex();
        if (type === 'url' || (!dataBase64 && url)) {
            const cleanUrl = String(url || '').trim();
            if (!cleanUrl) return res.status(400).json({ success: false, message: 'Thiếu đường dẫn video!' });
            const entry = {
                id: 'vid_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                type: 'url',
                name: cleanName,
                url: cleanUrl,
                sizeBytes: 0,
                createdAt: Date.now()
            };
            list.unshift(entry);
            writeCustomVideosIndex(list);
            io.emit('customVideosUpdated', list);
            return res.json({ success: true, video: entry, videos: list });
        }
        if (!dataBase64 || typeof dataBase64 !== 'string') {
            return res.status(400).json({ success: false, message: 'Thiếu dữ liệu tệp video!' });
        }
        const match = dataBase64.match(/^data:([^;]+);base64,(.+)$/);
        const rawB64 = match ? match[2] : dataBase64;
        const buf = Buffer.from(rawB64, 'base64');
        if (buf.length === 0 || buf.length > 120 * 1024 * 1024) {
            return res.status(400).json({ success: false, message: 'Tệp video phải từ 1 byte đến tối đa 120 MB!' });
        }
        const extRaw = path.extname(String(filename || '')).toLowerCase();
        const safeExt = ['.mp4', '.webm', '.mov', '.m4v', '.ogg'].includes(extRaw) ? extRaw : '.mp4';
        const id = 'vid_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        const safeFile = id + safeExt;
        if (!fs.existsSync(CUSTOM_VIDEOS_DIR)) fs.mkdirSync(CUSTOM_VIDEOS_DIR, { recursive: true });
        fs.writeFileSync(path.join(CUSTOM_VIDEOS_DIR, safeFile), buf);
        const entry = {
            id,
            type: 'file',
            name: cleanName,
            filename: safeFile,
            originalName: String(filename || safeFile),
            url: '/custom_videos/' + safeFile,
            sizeBytes: buf.length,
            createdAt: Date.now()
        };
        list.unshift(entry);
        writeCustomVideosIndex(list);
        io.emit('customVideosUpdated', list);
        return res.json({ success: true, video: entry, videos: list });
    } catch (err) {
        console.error('[VideoManager] Upload error:', err);
        res.status(500).json({ success: false, message: 'Lỗi lưu video: ' + err.message });
    }
});

app.delete('/api/video/custom/:id', (req, res) => {
    try {
        const targetId = String(req.params.id || '').trim();
        const list = readCustomVideosIndex();
        const found = list.find(x => x.id === targetId);
        if (!found) return res.status(404).json({ success: false, message: 'Không tìm thấy video!' });
        if (found.filename) {
            const fullPath = path.join(CUSTOM_VIDEOS_DIR, found.filename);
            if (fs.existsSync(fullPath)) { try { fs.unlinkSync(fullPath); } catch (e) {} }
        }
        const nextList = list.filter(x => x.id !== targetId);
        writeCustomVideosIndex(nextList);
        io.emit('customVideosUpdated', nextList);
        res.json({ success: true, videos: nextList });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Server-Side Zero-Flash Theme Injection for Display / Overlay / Scoreboard
function normalizePublicTheme(raw) {
    const t = String(raw || '').trim();
    if (t === 'v4_crystal') return 'o27_sapphire';
    if (['default', 'ascend_2026', 'v3', 'o27_sapphire', 'o27_crimson'].includes(t)) return t;
    return '';
}

async function resolveInitialRoomContext(req, role = 'display') {
    try {
        const rawPin = req.query && req.query.pin ? String(req.query.pin).trim().replace(/\D/g, '') : '';
        let rawState = null;
        let resolvedTheme = '';
        if (rawPin) {
            const cleanPin = rawPin.padStart(6, '0');
            const room = await getOrRestoreRoom(cleanPin);
            if (room && room.gameState) {
                rawState = room.gameState;
                resolvedTheme = normalizePublicTheme(room.gameState.settings && room.gameState.settings.theme) || normalizePublicTheme(room.theme);
            } else if (room && room.theme) {
                resolvedTheme = normalizePublicTheme(room.theme);
            }
        } else if (gameState) {
            // Desktop single-room fallback (only when no explicit cloud PIN is provided)
            rawState = gameState;
            resolvedTheme = normalizePublicTheme(gameState.settings && gameState.settings.theme);
        }
        const safeState = rawState ? buildFilteredState(rawState, role) : null;
        if (safeState && typeof safeState === 'object') {
            safeState.serverNow = Date.now();
        }
        return { theme: resolvedTheme, state: safeState };
    } catch (_) {}
    return { theme: '', state: null };
}

function safeJsonForInlineScript(val) {
    return JSON.stringify(val)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

const themeHtmlCache = new Map();
function readPublicHtmlFresh(fileName) {
    const fullPath = path.join(__dirname, 'public', fileName);
    const stat = fs.statSync(fullPath);
    const cached = themeHtmlCache.get(fileName);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.content;
    const content = fs.readFileSync(fullPath, 'utf8');
    themeHtmlCache.set(fileName, { mtimeMs: stat.mtimeMs, content });
    return content;
}

app.get(['/screen.html', '/overlay.html', '/scoreboard.html', '/contestant.html'], async (req, res, next) => {
    try {
        const fileName = req.path.replace(/^\/+/, '');
        let html = readPublicHtmlFresh(fileName);
        const stateRole = (fileName === 'contestant.html') ? 'contestant' : 'display';
        const { theme: resolvedTheme, state: safeInitialState } = await resolveInitialRoomContext(req, stateRole);
        const bootClass = resolvedTheme || 'theme-booting';

        let headInjection = `<script>window.__INITIAL_ROOM_THEME__=${safeJsonForInlineScript(resolvedTheme)};`;
        if (safeInitialState) {
            headInjection += `window.__INITIAL_ROOM_STATE__=${safeJsonForInlineScript(safeInitialState)};`;
        }
        headInjection += `</script>`;

        const isO27Boot = (fileName === 'screen.html' || fileName === 'overlay.html') && (resolvedTheme === 'o27_sapphire' || resolvedTheme === 'o27_crimson');
        if (isO27Boot) {
            const o27Mode = fileName === 'overlay.html' ? 'overlay' : 'display';
            const styleHref = o27Mode === 'overlay' ? '/o27/overlay-style.css?v=6' : '/o27/display-style.css?v=6';
            const bgPreloadHref = resolvedTheme === 'o27_crimson' ? '/o27/media/bg_crimson3d.webp?v=5' : '/o27/media/bg_sapphire3d.webp?v=5';
            const preloadParts = [
                `\n    <link rel="preload" href="${styleHref}" as="style">`,
                `\n    <link rel="preload" href="/o27/shared/olympia3d-themes.css?v=4" as="style">`,
                `\n    <link rel="preload" href="/o27/shared/vendor/three.min.js" as="script">`,
                `\n    <link rel="preload" href="/o27/shared/olympia3d-scene.js?v=8" as="script">`,
                `\n    <link rel="preload" href="/o27/shared/olympia3d-engine.js?v=7" as="script">`,
                `\n    <link rel="preload" href="/o27/o27_bridge.js?v=11" as="script">`
            ];
            if (o27Mode === 'display') {
                preloadParts.push(`\n    <link rel="preload" href="${bgPreloadHref}" as="image" type="image/webp">`);
                if (resolvedTheme === 'o27_crimson') {
                    preloadParts.push(`\n    <link rel="preload" href="/assets/logo-owl-crimson.png?v=2" as="image">`);
                    preloadParts.push(`\n    <link rel="preload" href="/assets/logo-text-crimson.png?v=2" as="image">`);
                }
            }
            headInjection += preloadParts.join('');
        } else if (fileName === 'scoreboard.html' && (resolvedTheme === 'o27_sapphire' || resolvedTheme === 'o27_crimson')) {
            const sbBgHref = resolvedTheme === 'o27_crimson' ? '/o27/media/bg_crimson3d.webp?v=5' : '/o27/media/bg_sapphire3d.webp?v=5';
            headInjection += `\n    <link rel="preload" href="${sbBgHref}" as="image" type="image/webp">`;
        }

        html = html.replace('<head>', '<head>\n    ' + headInjection);
        if (fileName === 'screen.html') {
            const hideO27Initially = Boolean(safeInitialState && (safeInitialState.showOverallScoreboard || safeInitialState.showQRCode || safeInitialState.isVideoPlaying || safeInitialState.activeRound === 1));
            const earlyFrame = isO27Boot
                ? `\n    <iframe id="o27StageFrame" class="${hideO27Initially ? '' : 'active'}" src="/o27/stage.html?mode=display&theme=${resolvedTheme === 'o27_crimson' ? 'crimson3d' : 'sapphire3d'}&v=13" allow="autoplay" allowtransparency="true"></iframe>`
                : '';
            const r1InitActive = Boolean(safeInitialState && safeInitialState.activeRound === 1);
            const r1BgModeRaw = (safeInitialState && safeInitialState.round1 && safeInitialState.round1.bgMode) || 'transparent';
            const r1BgModeSafe = ['transparent', 'window', 'chroma-green', 'black', 'theme'].includes(r1BgModeRaw) ? r1BgModeRaw : 'transparent';
            const r1BodyCls = r1InitActive ? ` r1-active r1-bg-${r1BgModeSafe}` : '';
            if (r1InitActive && r1BgModeSafe === 'transparent') {
                html = html.replace('<html ', '<html class="r1-html-transparent" ');
            }
            html = html.replace(/<body[^>]*>/i, `<body class="${bootClass} main-screen${r1BodyCls}">${earlyFrame}`);
        } else if (fileName === 'overlay.html') {
            const hideO27Initially = Boolean(safeInitialState && (safeInitialState.showOverallScoreboard || safeInitialState.showQRCode || safeInitialState.isVideoPlaying || safeInitialState.activeRound === 1));
            const earlyFrame = isO27Boot
                ? `\n    <iframe id="o27StageFrame" class="${hideO27Initially ? '' : 'active'}" src="/o27/stage.html?mode=overlay&theme=${resolvedTheme === 'o27_crimson' ? 'crimson3d' : 'sapphire3d'}&v=13" allow="autoplay" allowtransparency="true"></iframe>`
                : '';
            const r1OvCls = Boolean(safeInitialState && safeInitialState.activeRound === 1 && !safeInitialState.showOverallScoreboard && !safeInitialState.showQRCode && !safeInitialState.isVideoPlaying) ? ' r1-active' : '';
            html = html.replace(/<body[^>]*>/i, `<body class="${bootClass} overlay-mode${r1OvCls}">${earlyFrame}`);
        } else if (fileName === 'scoreboard.html') {
            html = html.replace(/<body[^>]*>/i, `<body class="${bootClass} scoreboard-page">`);
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        return res.send(html);
    } catch (err) {
        return next();
    }
});

// Static file serving AFTER all API routes (so /api/* requests reach handlers first)
const staticOptions = {
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
        const normPath = String(filePath || '').replace(/\\/g, '/').toLowerCase();
        const hasVersionParam = Boolean(res && res.req && res.req.query && res.req.query.v);
        if (hasVersionParam && normPath.includes('/o27/')) {
            res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
        } else if (normPath.endsWith('.html')) {
            if (normPath.endsWith('/o27/stage.html')) {
                res.setHeader('Cache-Control', 'no-cache');
            } else {
                res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
                res.setHeader('Pragma', 'no-cache');
                res.setHeader('Expires', '0');
            }
        } else if (normPath.includes('/vendor/three.min.js') || normPath.includes('/o27/shared/fonts/') || normPath.includes('/o27/media/bg_') || normPath.endsWith('.woff2')) {
            res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
        } else if (/\.(webp|png|jpg|jpeg|gif|ico|webm|mp3|ogg|wav)$/.test(normPath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400');
        } else if (normPath.endsWith('.js') || normPath.endsWith('.css')) {
            // Allow ETag 304 validation instead of no-store full re-download on every F5
            res.setHeader('Cache-Control', 'no-cache');
        }
    }
};
// Versioned static O27 assets (?v=...) are immutable -> 0ms browser/OBS disk cache hit on reload!
app.use('/o27', (req, res, next) => {
    if (req.method === 'GET' && req.query && req.query.v) {
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    }
    next();
});
app.use(express.static(path.join(__dirname, 'public'), staticOptions));
app.get('/api/capabilities', (req, res) => {
    const isDesktop = process.env.IS_DESKTOP_APP === 'true';
    const isWindows = process.platform === 'win32';
    const isMac = process.platform === 'darwin';
    res.json({
        isDesktopApp: isDesktop,
        isWindows,
        isMac,
        platform: process.platform,
        pptAvailable: isDesktop && (isWindows || isMac),
        cloudMode: !isDesktop,
        hasCloudPersistence: Boolean(UPSTASH_URL && UPSTASH_TOKEN)
    });
});

app.use('/Themes', express.static(path.join(basePath, 'Themes')));
const thumbsDir = path.join(os.tmpdir(), 'econova_ppt_thumbs');
if (!fs.existsSync(thumbsDir)) {
    fs.mkdirSync(thumbsDir, { recursive: true });
}
app.use('/temp_thumbs', express.static(thumbsDir));
app.use('/sounds', express.static(path.join(__dirname, 'sounds')));
const v4CustomMediaDir = path.join(basePath, 'v4_custom_media');
if (!fs.existsSync(v4CustomMediaDir)) {
    fs.mkdirSync(v4CustomMediaDir, { recursive: true });
}
app.use('/v4_custom_media', express.static(v4CustomMediaDir));

const slideDecksDir = path.join(basePath, 'slide_decks');
if (!fs.existsSync(slideDecksDir)) {
    fs.mkdirSync(slideDecksDir, { recursive: true });
}
app.use('/slide_decks', express.static(slideDecksDir));
// NOTE: /questions is intentionally NOT exposed statically — access only via authenticated /api/questions
app.get('/ping', (req, res) => res.send('ok'));

function verifyAdminHeader(req) {
    // Layer 1: Authenticated user account token (superadmin or owner of requested room)
    const reqUser = getRequestUser(req);
    const roomPinRaw = req.headers['x-room-pin'];
    if (reqUser) {
        if (reqUser.role === 'superadmin') return true;
        if (roomPinRaw) {
            const cleanRoomPin = roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0');
            const room = cleanRoomPin ? roomManager.getRoom(cleanRoomPin) : null;
            if (room && roomManager.canUserManageRoom(room, reqUser)) return true;
        }
    }

    // Layer 2: Room admin password or Master/Desktop PIN
    const pin = req.headers['x-admin-pin'];
    if (!pin || typeof pin !== 'string') return false;

    const masterPass = process.env.MASTER_ADMIN_PASSWORD;
    if (pin === ADMIN_PIN || (masterPass && masterPass.length > 0 && pin === masterPass)) return true;

    if (roomPinRaw) {
        const cleanRoomPin = roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0');
        if (cleanRoomPin && roomManager.rooms && roomManager.rooms.has(cleanRoomPin)) {
            const verified = roomManager.verifyAdmin(cleanRoomPin, pin);
            if (verified && verified.success) return true;
        }
    }
    return false;
}

function getScopedQuestionsDir(req) {
    const rawPin = req.headers['x-room-pin'];
    if (rawPin) {
        const cleanPin = rawPin.toString().trim().replace(/\D/g, '').padStart(6, '0');
        if (cleanPin && cleanPin.length === 6 && cleanPin !== '000000') {
            return path.join(basePath, 'questions', `room_${cleanPin}`);
        }
    }
    return path.join(basePath, 'questions');
}

function resolveValidSetDirName(setIdStr) {
    if (!setIdStr || typeof setIdStr !== 'string') return null;
    if (/^draft_[a-zA-Z0-9_-]{1,48}$/.test(setIdStr)) return setIdStr;
    if (/^custom_[a-zA-Z0-9_-]{1,48}$/.test(setIdStr)) return setIdStr;
    if (/^[1-6]$/.test(setIdStr)) return `de${setIdStr}`;
    return null;
}

function normalizeQuestionBankServer(raw) {
    const out = { "10": [], "20": [], "40": [] };
    if (!raw || typeof raw !== 'object') return out;
    ["10", "20", "40"].forEach(pts => {
        const list = raw[pts] || raw[Number(pts)] || [];
        if (!Array.isArray(list)) return;
        list.forEach((item, idx) => {
            if (!item || typeof item !== 'object') return;
            const q = String(item.q || '').replace(/\r\n/g, '\n').trim();
            const a = String(item.a || '').replace(/\r\n/g, '\n').trim();
            const vid = String(item.vid || '').trim();
            if (!q && !a && !vid) return;
            out[pts].push({
                stt: item.stt !== undefined && item.stt !== null && String(item.stt).trim() !== '' ? item.stt : (idx + 1),
                q,
                a,
                vid
            });
        });
    });
    return out;
}

function writeJsonAtomicSync(filePath, obj) {
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
}

const ALLOWED_VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg', '.mov', '.m4v']);
const ALLOWED_FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);
const MAX_VIDEO_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MB

function isPathInsideDir(filePath, dirPath) {
    const resolvedFile = path.resolve(filePath);
    const resolvedDir = path.resolve(dirPath);
    return resolvedFile === resolvedDir || resolvedFile.startsWith(resolvedDir + path.sep);
}
const ADMIN_PIN = Math.floor(100000 + Math.random() * 900000).toString();
app.get('/api/admin_pin', (req, res) => {
    const ip = req.ip || req.connection.remoteAddress;
    if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
        res.json({ success: true, pin: ADMIN_PIN });
    } else {
        res.status(403).json({ success: false, message: 'Forbidden' });
    }
});

// =============================================
// FONT SCANNER & DELIVERY
// =============================================
const STANDARD_FONTS = [
    'Be Vietnam Pro',
    'Montserrat',
    'Roboto',
    'Inter',
    'Oswald',
    'Anton',
    'Kanit',
    'Russo One',
    'Teko',
    'Barlow Condensed',
    'Arial',
    'Segoe UI',
    'Tahoma',
    'Verdana',
    'Times New Roman',
    'Calibri',
    'Bahnschrift'
];
let fontDictionary = {};
let fontScanPromise = null;

function scanFonts() {
    if (process.platform !== 'win32') {
        fontScanPromise = Promise.resolve();
        return fontScanPromise;
    }
    let scanCommand = (regKey) => {
        return new Promise((resolve) => {
            exec(`reg query "${regKey}"`, { maxBuffer: 1024 * 1024 * 10 }, (err, stdout) => {
                if (!err && stdout) {
                    let lines = stdout.split('\n');
                    for (let line of lines) {
                        let parts = line.split('REG_SZ');
                        if (parts.length === 2) {
                            let namePart = parts[0].trim().replace(' (TrueType)', '').replace(' (All res)', '');
                            let pathPart = parts[1].trim();
                            if (!pathPart.includes(':\\')) {
                                pathPart = path.join(process.env.windir || 'C:\\Windows', 'Fonts', pathPart);
                            }
                            let names = namePart.split(' & ').map(n => n.trim());
                            names.forEach(n => {
                                fontDictionary[n] = pathPart;
                            });
                        }
                    }
                }
                resolve();
            });
        });
    };

    fontScanPromise = Promise.all([
        scanCommand("HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"),
        scanCommand("HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts")
    ]).then(() => {
        console.log("Font scan complete. Found " + Object.keys(fontDictionary).length + " fonts.");
    });
    return fontScanPromise;
}
// Start scan immediately on server boot
const fontsDir = path.join(basePath, 'Themes', 'Fonts');
if (!fs.existsSync(fontsDir)) {
    try { fs.mkdirSync(fontsDir, { recursive: true }); } catch(e) {}
}

function scanCustomFontsDir() {
    if (fs.existsSync(fontsDir)) {
        try {
            const files = fs.readdirSync(fontsDir);
            files.forEach(file => {
                const ext = path.extname(file).toLowerCase();
                if (['.ttf', '.otf', '.woff', '.woff2'].includes(ext)) {
                    const fontName = path.basename(file, ext);
                    fontDictionary[fontName] = path.join(fontsDir, file);
                }
            });
        } catch (e) {
            console.error('Lỗi khi đọc thư mục Themes/Fonts:', e);
        }
    }
}
scanCustomFontsDir();

app.get('/font/:name', (req, res) => {
    let name = decodeURIComponent(req.params.name);
    let fontPath = fontDictionary[name];
    if (fontPath && fs.existsSync(fontPath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
        res.sendFile(fontPath);
    } else {
        res.status(404).send('Not found');
    }
});

app.post('/api/font/upload', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const { fontName, fileData, ext } = req.body || {};
        if (!fontName || !fileData) {
            return res.status(400).json({ success: false, message: 'Thiếu dữ liệu file font!' });
        }
        const cleanName = path.basename(fontName.trim()).replace(/[^a-zA-Z0-9 _-]/g, '').trim();
        const cleanExt = (ext || 'ttf').toLowerCase().replace('.', '');
        if (!cleanName || !ALLOWED_FONT_EXTS.has(cleanExt)) {
            return res.status(400).json({ success: false, message: 'Định dạng font không hợp lệ (chỉ hỗ trợ ttf, otf, woff, woff2)!' });
        }
        const targetFile = path.join(fontsDir, `${cleanName}.${cleanExt}`);
        if (!isPathInsideDir(targetFile, fontsDir)) {
            return res.status(400).json({ success: false, message: 'Đường dẫn font không hợp lệ!' });
        }

        const base64Data = fileData.replace(/^data:.*?;base64,/, '');
        const buf = Buffer.from(base64Data, 'base64');
        if (buf.length > 15 * 1024 * 1024) {
            return res.status(413).json({ success: false, message: 'File font vượt quá giới hạn 15MB!' });
        }
        fs.writeFileSync(targetFile, buf);
        
        fontDictionary[cleanName] = targetFile;
        console.log(`[FontUpload] Đã lưu font mới: ${cleanName} tại ${targetFile}`);
        
        const systemFonts = Object.keys(fontDictionary);
        const combined = Array.from(new Set([...STANDARD_FONTS, ...systemFonts])).sort((a, b) => a.localeCompare(b));
        io.emit('systemFonts', combined);
        
        res.json({ success: true, fontName: cleanName, message: `Đã tải lên font "${cleanName}" thành công!` });
    } catch (err) {
        console.error('Lỗi khi tải font lên:', err);
        res.status(500).json({ success: false, message: 'Lỗi máy chủ khi lưu font!' });
    }
});

function streamVideoFile(filePath, req, res) {
    try {
        if (!fs.existsSync(filePath)) {
            return res.status(404).send('Video not found');
        }
        const ext = path.extname(filePath).toLowerCase();
        const mimeMap = {
            '.mp4': 'video/mp4',
            '.m4v': 'video/mp4',
            '.webm': 'video/webm',
            '.ogg': 'video/ogg',
            '.mov': 'video/quicktime'
        };
        if (mimeMap[ext]) res.setHeader('Content-Type', mimeMap[ext]);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
        res.sendFile(path.resolve(filePath), {
            acceptRanges: true,
            maxAge: '1d',
            immutable: true
        }, (err) => {
            if (err && !res.headersSent && err.code !== 'ECONNABORTED' && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
                console.error('Lỗi khi gửi video file:', err);
                try { res.status(500).send('Video transfer error'); } catch(e) {}
            }
        });
    } catch(err) {
        console.error('Lỗi khi stream video:', err);
        if (!res.headersSent) res.status(500).send('Internal video stream error');
    }
}

// Tự động tối ưu MP4 sau khi upload (đẩy moov lên đầu -movflags +faststart để phát tức thì, không khựng!)
function optimizeUploadedVideoAsync(filePaths) {
    try {
        const list = Array.isArray(filePaths) ? filePaths.filter(p => p && fs.existsSync(p)) : [];
        if (list.length === 0) return;
        const primary = list[0];
        const ext = path.extname(primary).toLowerCase();
        if (!['.mp4', '.m4v', '.mov'].includes(ext)) return;
        const { execFile } = require('child_process');
        const tmpOut = `${primary}.faststart${ext}`;
        execFile('ffmpeg', ['-y', '-i', primary, '-c', 'copy', '-movflags', '+faststart', tmpOut], { timeout: 60000 }, (err) => {
            if (err || !fs.existsSync(tmpOut)) {
                try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_) {}
                return;
            }
            try {
                if (fs.statSync(tmpOut).size > 1024) {
                    fs.renameSync(tmpOut, primary);
                    for (let i = 1; i < list.length; i++) {
                        try { fs.copyFileSync(primary, list[i]); } catch (_) {}
                    }
                    console.log(`[VideoFastStart] Đã tối ưu moov faststart cho ${path.basename(primary)}`);
                } else {
                    fs.unlinkSync(tmpOut);
                }
            } catch (e) {
                try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_) {}
            }
        });
    } catch (_) {}
}

const videosDir1 = path.join(__dirname, 'public', 'videos');
const videosDir2 = path.join(basePath, 'public', 'videos');
try { fs.mkdirSync(videosDir1, { recursive: true }); } catch(e) {}
try { fs.mkdirSync(videosDir2, { recursive: true }); } catch(e) {}


// API: Danh sách toàn bộ file video có sẵn trên server
app.get('/api/videos/list', (req, res) => {
    try {
        const checkDirs = [
            videosDir1,
            videosDir2,
            path.join(basePath, 'videos'),
            path.join(basePath, 'public', 'videos'),
            path.join(__dirname, 'public', 'videos')
        ];
        const allFiles = new Set();
        for (const dir of checkDirs) {
            if (fs.existsSync(dir)) {
                try {
                    const files = fs.readdirSync(dir);
                    files.forEach(f => {
                        const ext = path.extname(f).toLowerCase();
                        if (['.mp4', '.webm', '.ogg', '.mov', '.m4v'].includes(ext)) {
                            allFiles.add(f);
                        }
                    });
                } catch(e) {}
            }
        }
        res.json({ success: true, videos: Array.from(allFiles) });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.get('/videos/:filename', (req, res) => {
    const fn = path.basename(req.params.filename);
    const ext = path.extname(fn).toLowerCase();
    const nameWithoutExt = path.basename(fn, ext);
    const basePrefix = nameWithoutExt.replace(/_\d{10,}$/, '');

    const checkDirs = [
        videosDir1,
        videosDir2,
        path.join(basePath, 'videos'),
        path.join(basePath, 'public', 'videos'),
        path.join(__dirname, 'public', 'videos')
    ];

    // 1. Exact filename match
    for (const dir of checkDirs) {
        const cand = path.join(dir, fn);
        if (fs.existsSync(cand)) {
            return streamVideoFile(cand, req, res);
        }
    }

    // 2. Exact base name without timestamp (e.g. KH__1.mp4)
    if (basePrefix !== nameWithoutExt) {
        const exactBaseFn = `${basePrefix}${ext}`;
        for (const dir of checkDirs) {
            const cand = path.join(dir, exactBaseFn);
            if (fs.existsSync(cand)) {
                return streamVideoFile(cand, req, res);
            }
        }
    }

    // 3. Unicode NFC/NFD + accent-stripped + prefix search in directory (tránh 404 do tiếng Việt có dấu / khác chuẩn NFC-NFD)
    const cleanNfc = (s) => String(s || '').normalize('NFC').toLowerCase().trim();
    const stripAccents = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
    const reqNfc = cleanNfc(fn);
    const reqBaseNfc = cleanNfc(basePrefix);
    const reqStripped = stripAccents(basePrefix);
    for (const dir of checkDirs) {
        if (fs.existsSync(dir)) {
            try {
                const files = fs.readdirSync(dir);
                const found = files.find(f => {
                    const fExt = path.extname(f).toLowerCase();
                    const fBase = path.basename(f, fExt);
                    const fBaseNoTs = fBase.replace(/_\d{10,}$/, '');
                    if (cleanNfc(f) === reqNfc) return true;
                    if ((fExt === ext || fExt === '.mp4') && (
                        cleanNfc(fBase) === reqBaseNfc ||
                        cleanNfc(fBaseNoTs) === reqBaseNfc ||
                        stripAccents(fBaseNoTs) === reqStripped ||
                        fBase === basePrefix ||
                        fBase.startsWith(basePrefix + '_') ||
                        fBase.startsWith(basePrefix)
                    )) return true;
                    return false;
                });
                if (found) {
                    return streamVideoFile(path.join(dir, found), req, res);
                }
            } catch(e) {}
        }
    }

    res.status(404).send('Video not found');
});

app.post('/api/video/upload_raw', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const rawFilename = path.basename(decodeURIComponent(req.query.filename || 'video.mp4'));
        const ext = path.extname(rawFilename).toLowerCase() || '.mp4';
        if (!ALLOWED_VIDEO_EXTS.has(ext)) {
            return res.status(400).json({ success: false, message: 'Định dạng video không được hỗ trợ (chỉ chấp nhận mp4, webm, ogg, mov, m4v)!' });
        }
        const baseName = path.basename(rawFilename, ext).replace(/[^a-zA-Z0-9_-]/g, '_') || 'video';
        const exactName = `${baseName}${ext}`;
        const finalName = generateVideoFilename(baseName, ext);

        const target1 = path.join(videosDir1, finalName);
        if (!isPathInsideDir(target1, videosDir1)) {
            return res.status(400).json({ success: false, message: 'Tên file không hợp lệ!' });
        }
        let receivedBytes = 0;
        let aborted = false;
        const writeStream = fs.createWriteStream(target1);
        req.on('data', (chunk) => {
            receivedBytes += chunk.length;
            if (receivedBytes > MAX_VIDEO_UPLOAD_BYTES && !aborted) {
                aborted = true;
                writeStream.destroy();
                try { fs.unlinkSync(target1); } catch(e) {}
                if (!res.headersSent) res.status(413).json({ success: false, message: 'Video vượt quá giới hạn 150MB!' });
            }
        });
        req.pipe(writeStream);
        
        writeStream.on('finish', () => {
            if (aborted) return;
            const savedCopies = [target1];
            try {
                const copyExact1 = path.join(videosDir1, exactName);
                fs.copyFileSync(target1, copyExact1);
                savedCopies.push(copyExact1);
                if (videosDir1 !== videosDir2) {
                    const copyFinal2 = path.join(videosDir2, finalName);
                    const copyExact2 = path.join(videosDir2, exactName);
                    fs.copyFileSync(target1, copyFinal2);
                    fs.copyFileSync(target1, copyExact2);
                    savedCopies.push(copyFinal2, copyExact2);
                }
            } catch(e) {}
            optimizeUploadedVideoAsync(savedCopies);
            
            const publicUrl = `/videos/${finalName}`;
            console.log(`[VideoUploadRaw] Đã lưu video thành công: ${publicUrl}`);
            res.json({ success: true, url: publicUrl, exactUrl: `/videos/${exactName}`, originalName: rawFilename, message: 'Đã tải lên video thành công!' });
        });
        writeStream.on('error', (err) => {
            if (aborted) return;
            console.error('Lỗi khi ghi file video raw:', err);
            if (!res.headersSent) res.status(500).json({ success: false, message: 'Lỗi ghi file video: ' + err.message });
        });
    } catch(err) {
        console.error('Lỗi upload raw:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/video/upload', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const { fileName, fileData } = req.body || {};
        if (!fileName || !fileData) {
            return res.status(400).json({ success: false, message: 'Thiếu dữ liệu file video!' });
        }
        const safeFileName = path.basename(fileName);
        const ext = path.extname(safeFileName).toLowerCase() || '.mp4';
        if (!ALLOWED_VIDEO_EXTS.has(ext)) {
            return res.status(400).json({ success: false, message: 'Định dạng video không được hỗ trợ!' });
        }
        const baseName = path.basename(safeFileName, ext).replace(/[^a-zA-Z0-9_-]/g, '_') || 'video';
        const exactName = `${baseName}${ext}`;
        const finalName = `${baseName}_${Date.now()}${ext}`;
        
        const base64Data = fileData.replace(/^data:.*?;base64,/, '');
        const buf = Buffer.from(base64Data, 'base64');
        if (buf.length > MAX_VIDEO_UPLOAD_BYTES) {
            return res.status(413).json({ success: false, message: 'Video vượt quá giới hạn 150MB!' });
        }
        const savedPath1 = path.join(videosDir1, finalName);
        const savedExact1 = path.join(videosDir1, exactName);
        fs.writeFileSync(savedPath1, buf);
        fs.writeFileSync(savedExact1, buf);
        const savedCopies = [savedPath1, savedExact1];
        if (videosDir1 !== videosDir2) {
            try { 
                const p2 = path.join(videosDir2, finalName);
                const e2 = path.join(videosDir2, exactName);
                fs.writeFileSync(p2, buf); 
                fs.writeFileSync(e2, buf);
                savedCopies.push(p2, e2);
            } catch(e) {}
        }
        optimizeUploadedVideoAsync(savedCopies);
        
        const publicUrl = `/videos/${finalName}`;
        console.log(`[VideoUpload] Đã lưu video mới: ${publicUrl}`);
        res.json({ success: true, url: publicUrl, exactUrl: `/videos/${exactName}`, message: 'Đã tải lên video thành công!' });
    } catch(err) {
        console.error('Lỗi khi tải video lên:', err);
        res.status(500).json({ success: false, message: 'Lỗi khi lưu video: ' + err.message });
    }
});

const ALLOWED_V4_MEDIA_SLOTS = new Set([
    'stage_idle', 'grid_loop', 'transition_lock', 'question_loop',
    'fx_correct', 'fx_wrong', 'fx_hopestar'
]);

app.post('/api/v4/media/upload', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const slot = String(req.query.slot || '').trim();
        if (!ALLOWED_V4_MEDIA_SLOTS.has(slot)) {
            return res.status(400).json({ success: false, message: 'Slot WebM V4 không hợp lệ!' });
        }
        const rawFilename = path.basename(decodeURIComponent(req.query.filename || `${slot}.webm`));
        if (path.extname(rawFilename).toLowerCase() !== '.webm') {
            return res.status(400).json({ success: false, message: 'Chỉ chấp nhận định dạng .webm (VP9 Alpha)!' });
        }
        const roomPinRaw = req.headers['x-room-pin'] || req.query.pin || '';
        const cleanPin = roomPinRaw ? roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0') : 'global';
        const finalName = `${cleanPin}_${slot}_${Date.now()}.webm`;
        const targetFile = path.join(v4CustomMediaDir, finalName);
        if (!isPathInsideDir(targetFile, v4CustomMediaDir)) {
            return res.status(400).json({ success: false, message: 'Đường dẫn file không hợp lệ!' });
        }
        const MAX_V4_BYTES = 35 * 1024 * 1024;
        const chunks = [];
        let totalBytes = 0;
        let aborted = false;
        req.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_V4_BYTES) {
                aborted = true;
                req.destroy();
                if (!res.headersSent) res.status(413).json({ success: false, message: 'File WebM vượt quá giới hạn 35MB!' });
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (aborted) return;
            const buf = Buffer.concat(chunks);
            // Validate EBML / WebM magic header: 0x1A 0x45 0xDF 0xA3
            if (buf.length < 16 || buf[0] !== 0x1A || buf[1] !== 0x45 || buf[2] !== 0xDF || buf[3] !== 0xA3) {
                return res.status(400).json({ success: false, message: 'Nội dung file không phải định dạng WebM hợp lệ!' });
            }
            fs.writeFileSync(targetFile, buf);
            const publicUrl = `/v4_custom_media/${finalName}`;
            const targetRoom = cleanPin !== 'global' ? roomManager.getRoom(cleanPin) : null;
            const targetState = targetRoom ? targetRoom.gameState : gameState;
            targetState.settings = targetState.settings || {};
            targetState.settings.v4CustomMedia = targetState.settings.v4CustomMedia || {};
            targetState.settings.v4CustomMedia[slot] = publicUrl;
            if (targetRoom) {
                scheduleSaveRooms(200);
                io.to(targetRoom.pin).emit('updateState', targetState);
            } else {
                saveStateToDiskSync();
                io.emit('updateState', targetState);
            }
            res.json({ success: true, slot, url: publicUrl, size: buf.length });
        });
        req.on('error', (err) => {
            if (!res.headersSent) res.status(500).json({ success: false, message: err.message });
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/v4/media/reset', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    const slot = req.body && req.body.slot ? String(req.body.slot).trim() : '';
    const roomPinRaw = req.headers['x-room-pin'] || (req.body && req.body.pin) || '';
    const cleanPin = roomPinRaw ? roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0') : '';
    const targetRoom = cleanPin ? roomManager.getRoom(cleanPin) : null;
    const targetState = targetRoom ? targetRoom.gameState : gameState;
    targetState.settings = targetState.settings || {};
    targetState.settings.v4CustomMedia = targetState.settings.v4CustomMedia || {};
    if (slot && ALLOWED_V4_MEDIA_SLOTS.has(slot)) {
        delete targetState.settings.v4CustomMedia[slot];
    } else {
        targetState.settings.v4CustomMedia = {};
    }
    if (targetRoom) {
        scheduleSaveRooms(200);
        io.to(targetRoom.pin).emit('updateState', targetState);
    } else {
        saveStateToDiskSync();
        io.emit('updateState', targetState);
    }
    res.json({ success: true, v4CustomMedia: targetState.settings.v4CustomMedia });
});

app.post('/api/admin_login', async (req, res) => {
    const pass = req.body && req.body.pass;
    const pin = req.body && req.body.pin;
    if (!pass || typeof pass !== 'string') {
        return res.status(400).json({ success: false, message: 'Vui lòng nhập mật khẩu!' });
    }
    const masterPass = process.env.MASTER_ADMIN_PASSWORD;
    const isMaster = Boolean(masterPass && masterPass.length > 0 && pass === masterPass);
    if (pin) {
        const room = await getOrRestoreRoom(pin);
        if (room && (room.password === pass || room.mcPassword === pass || isMaster)) {
            return res.json({ success: true, pin: room.pin });
        }
        return res.status(401).json({ success: false, message: 'Sai mật khẩu hoặc mã phòng!' });
    }
    if (pass === ADMIN_PIN || isMaster) {
        return res.json({ success: true, pin: '000000' });
    }
    for (const [rPin, r] of roomManager.rooms) {
        if (r.password === pass || r.mcPassword === pass) {
            return res.json({ success: true, pin: rPin });
        }
    }
    return res.status(401).json({ success: false, message: 'Mật khẩu không chính xác!' });
});

app.post('/api/verify_pin', async (req, res) => {
    const rawPin = req.body && req.body.pin;
    const cleanPin = (rawPin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
    const room = await getOrRestoreRoom(cleanPin);
    if (room) {
        return res.json({ success: true, pin: cleanPin, room: { pin: room.pin, name: room.name } });
    }
    res.json({ success: rawPin === gameState.roomPIN, pin: gameState.roomPIN });
});

// Tạo thư mục cần thiết khi khởi động
const dirs = ['sounds', 'questions'];
for (let i = 1; i <= 6; i++) dirs.push(`questions/de${i}`);



const themesDirs = ['Themes/Background', 'Themes/Avatars'];
themesDirs.forEach(d => {
    let p = path.join(basePath, d);
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
});

dirs.forEach(d => { 
    let p = path.join(basePath, d);
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true }); 
});

// =============================================
// REST API: Quản lý ngân hàng câu hỏi
// =============================================

// Liệt kê các bộ đề đã lưu (tách riêng theo phòng, hỗ trợ 6 ô chính thức + bộ đề tùy chỉnh/nháp + tombstone chống đề ma)
app.get('/api/questions', (req, res) => {
    if (!verifyAdminHeader(req)) return res.status(401).json({ error: 'Unauthorized' });
    const sets = [];
    const scopedDir = getScopedQuestionsDir(req);
    const sharedDir = path.join(basePath, 'questions');
    const isRoomScoped = scopedDir !== sharedDir;
    if (!fs.existsSync(scopedDir)) fs.mkdirSync(scopedDir, { recursive: true });

    for (let i = 1; i <= 6; i++) {
        const scopedSlotDir = path.join(scopedDir, `de${i}`);
        const tombstonePath = path.join(scopedSlotDir, '.deleted');
        const scopedJson = path.join(scopedSlotDir, 'data.json');
        let jsonPath = null;
        let isSharedFallback = false;

        if (fs.existsSync(scopedJson)) {
            jsonPath = scopedJson;
        } else if (isRoomScoped && !fs.existsSync(tombstonePath)) {
            const fallbackPath = path.join(sharedDir, `de${i}`, 'data.json');
            if (fs.existsSync(fallbackPath)) {
                jsonPath = fallbackPath;
                isSharedFallback = true;
            }
        }

        if (jsonPath) {
            try {
                const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
                const norm = normalizeQuestionBankServer(raw.questions);
                const count10 = norm["10"].length;
                const count20 = norm["20"].length;
                const count40 = norm["40"].length;
                const totalCount = count10 + count20 + count40;
                const stat = fs.statSync(jsonPath);
                sets.push({
                    id: i.toString(),
                    name: String(raw.name || `Đề ${i}`).trim() || `Đề ${i}`,
                    isDraft: false,
                    isCustom: false,
                    isSharedFallback,
                    hasData: totalCount > 0,
                    count10,
                    count20,
                    count40,
                    totalCount,
                    updatedAt: raw.updatedAt || stat.mtimeMs || 0
                });
            } catch (e) {
                sets.push({ id: i.toString(), name: `Đề ${i}`, isDraft: false, isCustom: false, isSharedFallback: false, hasData: false, count10: 0, count20: 0, count40: 0, totalCount: 0, updatedAt: 0 });
            }
        } else {
            sets.push({ id: i.toString(), name: `Đề ${i}`, isDraft: false, isCustom: false, isSharedFallback: false, hasData: false, count10: 0, count20: 0, count40: 0, totalCount: 0, updatedAt: 0 });
        }
    }

    const extraSets = [];
    try {
        const extraDirs = fs.readdirSync(scopedDir).filter(d => d.startsWith('custom_') || d.startsWith('draft_'));
        for (const d of extraDirs) {
            const jsonPath = path.join(scopedDir, d, 'data.json');
            if (fs.existsSync(jsonPath)) {
                try {
                    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
                    const norm = normalizeQuestionBankServer(raw.questions);
                    const count10 = norm["10"].length;
                    const count20 = norm["20"].length;
                    const count40 = norm["40"].length;
                    const totalCount = count10 + count20 + count40;
                    const stat = fs.statSync(jsonPath);
                    const isDraft = d.startsWith('draft_');
                    extraSets.push({
                        id: d,
                        name: String(raw.name || (isDraft ? 'Bản Nháp' : 'Bộ đề tùy chỉnh')).trim(),
                        isDraft,
                        isCustom: d.startsWith('custom_'),
                        isSharedFallback: false,
                        hasData: totalCount > 0,
                        count10,
                        count20,
                        count40,
                        totalCount,
                        updatedAt: raw.updatedAt || stat.mtimeMs || 0
                    });
                } catch (e) {}
            }
        }
    } catch (e) {}
    extraSets.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    res.json([...sets, ...extraSets]);
});

// Lưu bộ đề (hỗ trợ 6 ô chính thức + bộ đề tùy chỉnh + bản nháp, ghi atomic & gỡ tombstone)
app.post('/api/questions/:setId', (req, res) => {
    if (!verifyAdminHeader(req)) return res.status(401).json({ error: 'Unauthorized' });
    const setIdStr = String(req.params.setId || '').trim();
    const dirName = resolveValidSetDirName(setIdStr);
    if (!dirName) return res.status(400).json({ error: 'Set ID phải từ 1-6, hoặc bắt đầu bằng custom_ / draft_' });

    const normQuestions = normalizeQuestionBankServer(req.body && req.body.questions);
    const count10 = normQuestions["10"].length;
    const count20 = normQuestions["20"].length;
    const count40 = normQuestions["40"].length;
    const totalCount = count10 + count20 + count40;
    if (totalCount === 0) {
        return res.status(400).json({ error: 'Bộ đề trống, chưa có câu hỏi nào để lưu!' });
    }

    const scopedDir = getScopedQuestionsDir(req);
    const dirPath = path.join(scopedDir, dirName);
    if (!isPathInsideDir(dirPath, scopedDir)) return res.status(400).json({ error: 'Đường dẫn không hợp lệ' });
    if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });

    // Gỡ tombstone .deleted nếu slot từng bị xoá trước đó
    const tombstonePath = path.join(dirPath, '.deleted');
    if (fs.existsSync(tombstonePath)) {
        try { fs.unlinkSync(tombstonePath); } catch (_) {}
    }

    const defaultName = /^[1-6]$/.test(setIdStr)
        ? `Đề ${setIdStr}`
        : (setIdStr.startsWith('draft_') ? 'Bản Nháp' : 'Bộ đề tùy chỉnh');
    const cleanName = String((req.body && req.body.name) || '').trim().slice(0, 140) || defaultName;
    const updatedAt = Date.now();

    writeJsonAtomicSync(path.join(dirPath, 'data.json'), {
        name: cleanName,
        questions: normQuestions,
        updatedAt
    });
    res.json({ success: true, setId: setIdStr, name: cleanName, count10, count20, count40, totalCount, updatedAt });
});

// Đổi tên bộ đề trực tiếp (không làm ảnh hưởng đề mẫu dùng chung của phòng khác)
app.patch('/api/questions/:setId/rename', (req, res) => {
    if (!verifyAdminHeader(req)) return res.status(401).json({ error: 'Unauthorized' });
    const setIdStr = String(req.params.setId || '').trim();
    const dirName = resolveValidSetDirName(setIdStr);
    if (!dirName) return res.status(400).json({ error: 'Set ID không hợp lệ' });

    const newName = String((req.body && req.body.name) || '').trim().slice(0, 140);
    if (!newName) return res.status(400).json({ error: 'Tên bộ đề không được để trống!' });

    const scopedDir = getScopedQuestionsDir(req);
    const sharedDir = path.join(basePath, 'questions');
    const isRoomScoped = scopedDir !== sharedDir;
    const scopedSlotDir = path.join(scopedDir, dirName);
    if (!isPathInsideDir(scopedSlotDir, scopedDir)) return res.status(400).json({ error: 'Đường dẫn không hợp lệ' });

    const tombstonePath = path.join(scopedSlotDir, '.deleted');
    const scopedJson = path.join(scopedSlotDir, 'data.json');
    let srcJson = null;

    if (fs.existsSync(scopedJson)) {
        srcJson = scopedJson;
    } else if (isRoomScoped && !fs.existsSync(tombstonePath)) {
        const fallbackPath = path.join(sharedDir, dirName, 'data.json');
        if (fs.existsSync(fallbackPath)) srcJson = fallbackPath;
    }

    if (!srcJson) return res.status(404).json({ error: 'Bộ đề không tồn tại hoặc chưa có dữ liệu' });

    try {
        const raw = JSON.parse(fs.readFileSync(srcJson, 'utf8'));
        const normQuestions = normalizeQuestionBankServer(raw.questions);
        if (!fs.existsSync(scopedSlotDir)) fs.mkdirSync(scopedSlotDir, { recursive: true });
        if (fs.existsSync(tombstonePath)) { try { fs.unlinkSync(tombstonePath); } catch (_) {} }
        const updatedAt = Date.now();
        writeJsonAtomicSync(scopedJson, {
            name: newName,
            questions: normQuestions,
            updatedAt
        });
        res.json({ success: true, setId: setIdStr, name: newName, updatedAt });
    } catch (e) {
        res.status(500).json({ error: 'Lỗi khi đổi tên bộ đề: ' + e.message });
    }
});

// Đọc bộ đề (tôn trọng tombstone .deleted trên Web Room)
app.get('/api/questions/:setId', (req, res) => {
    if (!verifyAdminHeader(req)) return res.status(401).json({ error: 'Unauthorized' });
    const setIdStr = String(req.params.setId || '').trim();
    const dirName = resolveValidSetDirName(setIdStr);
    if (!dirName) return res.status(400).json({ error: 'Set ID không hợp lệ' });

    const scopedDir = getScopedQuestionsDir(req);
    const sharedDir = path.join(basePath, 'questions');
    const isRoomScoped = scopedDir !== sharedDir;
    const scopedSlotDir = path.join(scopedDir, dirName);
    if (!isPathInsideDir(scopedSlotDir, scopedDir)) return res.status(400).json({ error: 'Đường dẫn không hợp lệ' });

    const tombstonePath = path.join(scopedSlotDir, '.deleted');
    const scopedJson = path.join(scopedSlotDir, 'data.json');
    let jsonPath = null;

    if (fs.existsSync(scopedJson)) {
        jsonPath = scopedJson;
    } else if (isRoomScoped && !fs.existsSync(tombstonePath)) {
        const fallbackPath = path.join(sharedDir, dirName, 'data.json');
        if (fs.existsSync(fallbackPath)) jsonPath = fallbackPath;
    }
    if (!jsonPath) return res.status(404).json({ error: 'Chưa có dữ liệu' });

    try {
        const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const normQuestions = normalizeQuestionBankServer(data.questions);
        res.json({
            name: String(data.name || setIdStr).trim(),
            questions: normQuestions,
            updatedAt: data.updatedAt || 0
        });
    } catch (e) {
        res.status(500).json({ error: 'Lỗi đọc file' });
    }
});

// Xóa bộ đề (Chính thức 1-6 ghi tombstone cho phòng Web để không hiện lại đề mẫu; Tùy chỉnh & Nháp xoá hẳn thư mục)
app.delete('/api/questions/:setId', (req, res) => {
    if (!verifyAdminHeader(req)) return res.status(401).json({ error: 'Unauthorized' });
    const setIdStr = String(req.params.setId || '').trim();
    const dirName = resolveValidSetDirName(setIdStr);
    if (!dirName) return res.status(400).json({ error: 'Set ID không hợp lệ' });

    const scopedDir = getScopedQuestionsDir(req);
    const sharedDir = path.join(basePath, 'questions');
    const isRoomScoped = scopedDir !== sharedDir;
    const dirPath = path.join(scopedDir, dirName);
    if (!isPathInsideDir(dirPath, scopedDir)) return res.status(400).json({ error: 'Đường dẫn không hợp lệ' });

    if (isRoomScoped && /^[1-6]$/.test(setIdStr)) {
        if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
        const dataJson = path.join(dirPath, 'data.json');
        if (fs.existsSync(dataJson)) {
            try { fs.unlinkSync(dataJson); } catch (_) {}
        }
        fs.writeFileSync(path.join(dirPath, '.deleted'), String(Date.now()), 'utf8');
    } else if (fs.existsSync(dirPath)) {
        fs.rmSync(dirPath, { recursive: true, force: true });
    }

    // Nếu bộ đề vừa xoá đang là activeBankSlot của phòng này -> clear activeBankSlot
    const rawPin = req.headers['x-room-pin'];
    if (rawPin) {
        const cleanPin = rawPin.toString().trim().replace(/\D/g, '').padStart(6, '0');
        const room = roomManager.getRoom(cleanPin);
        if (room && room.gameState && String(room.gameState.activeBankSlot || '') === setIdStr) {
            room.gameState.activeBankSlot = null;
            if (!room.gameState.roomPIN) room.gameState.roomPIN = cleanPin;
            scheduleSaveRooms(150);
            broadcastState(null, 'updateState', room.gameState);
        }
    } else if (String(gameState.activeBankSlot || '') === setIdStr) {
        gameState.activeBankSlot = null;
        saveStateToDiskSync();
    }

    res.json({ success: true, setId: setIdStr });
});

// =============================================
// ROUND 1 SLIDE DECK UPLOAD / CLEAR (PDF RENDERED WEBP/JPG OR IMAGE BATCH)
// =============================================
app.post('/api/slides/upload', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const body = req.body || {};
        const roomPinRaw = req.headers['x-room-pin'] || body.pin || '';
        const cleanPin = roomPinRaw ? roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0') : '000000';
        const deckKeyRaw = String(body.deckKey || 'shared').trim().toLowerCase();
        const deckKey = (deckKeyRaw === 'shared' || /^team_[1-6]$/.test(deckKeyRaw)) ? deckKeyRaw : 'shared';
        const deckName = String(body.deckName || 'Bộ Slide Vòng 1').trim().slice(0, 140);
        const slidesIn = Array.isArray(body.slides) ? body.slides : [];
        if (slidesIn.length === 0 || slidesIn.length > 80) {
            return res.status(400).json({ success: false, message: 'Số lượng slide phải từ 1 đến 80 trang!' });
        }

        const deckFolder = path.join(slideDecksDir, cleanPin, deckKey);
        if (!isPathInsideDir(deckFolder, slideDecksDir)) {
            return res.status(400).json({ success: false, message: 'Đường dẫn slide không hợp lệ!' });
        }
        // Clean previous slides in this deck folder
        if (fs.existsSync(deckFolder)) {
            fs.readdirSync(deckFolder).forEach(f => {
                try { fs.unlinkSync(path.join(deckFolder, f)); } catch (_) {}
            });
        } else {
            fs.mkdirSync(deckFolder, { recursive: true });
        }

        const stamp = Date.now();
        const savedUrls = [];
        for (let i = 0; i < slidesIn.length; i++) {
            const raw = String(slidesIn[i] || '');
            const m = raw.match(/^data:image\/(webp|jpeg|jpg|png);base64,(.+)$/i);
            if (!m) {
                return res.status(400).json({ success: false, message: `Slide #${i + 1} không đúng định dạng ảnh hợp lệ!` });
            }
            const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
            const buf = Buffer.from(m[2], 'base64');
            if (buf.length < 32 || buf.length > 4 * 1024 * 1024) {
                return res.status(400).json({ success: false, message: `Slide #${i + 1} vượt quá 4MB hoặc bị lỗi!` });
            }
            const fileName = `slide_${String(i + 1).padStart(3, '0')}_${stamp}.${ext}`;
            const outFile = path.join(deckFolder, fileName);
            fs.writeFileSync(outFile, buf);
            savedUrls.push(`/slide_decks/${cleanPin}/${deckKey}/${fileName}`);
        }

        const room = roomManager.getRoom(cleanPin);
        let status = null;
        if (room) {
            status = roomManager.setSlideDeck(cleanPin, { deckKey, deckName, slideList: savedUrls });
            if (room.gameState) {
                room.gameState.activeRound = 1;
                ensureRound1State(room.gameState);
            }
            scheduleSaveRooms(300);
            io.to(cleanPin).emit('ppt-status', status);
            broadcastState(null, 'updateState', room.gameState);
        } else {
            gameState.round1Slide = {
                activeDeckKey: deckKey,
                deckName,
                currentSlide: 1,
                totalSlides: savedUrls.length,
                slideImage: savedUrls[0] || null,
                nextSlideImage: savedUrls[1] || null,
                notes: ''
            };
            status = {
                activeDeckKey: deckKey,
                decksMeta: { [deckKey]: { deckName, totalSlides: savedUrls.length } },
                currentSlide: 1,
                totalSlides: savedUrls.length,
                deckName,
                notes: '',
                slideImage: savedUrls[0] || null,
                nextSlideImage: savedUrls[1] || null,
                slideList: savedUrls,
                isWebDeck: true
            };
            io.emit('ppt-status', status);
            io.emit('updateState', { ...gameState, serverNow: Date.now() });
        }
        res.json({ success: true, status });
    } catch (err) {
        console.error('[SLIDES UPLOAD ERROR]', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

app.delete('/api/slides/clear', (req, res) => {
    if (!verifyAdminHeader(req)) {
        return res.status(401).json({ success: false, message: 'Unauthorized: Cần đăng nhập Quản Trị Viên!' });
    }
    try {
        const roomPinRaw = req.headers['x-room-pin'] || req.query.pin || (req.body && req.body.pin) || '';
        const cleanPin = roomPinRaw ? roomPinRaw.toString().trim().replace(/\D/g, '').padStart(6, '0') : '000000';
        const deckKeyRaw = String(req.query.deckKey || (req.body && req.body.deckKey) || 'shared').trim().toLowerCase();
        const deckKey = (deckKeyRaw === 'shared' || /^team_[1-6]$/.test(deckKeyRaw)) ? deckKeyRaw : 'shared';
        const deckFolder = path.join(slideDecksDir, cleanPin, deckKey);
        if (isPathInsideDir(deckFolder, slideDecksDir) && fs.existsSync(deckFolder)) {
            fs.readdirSync(deckFolder).forEach(f => {
                try { fs.unlinkSync(path.join(deckFolder, f)); } catch (_) {}
            });
        }
        const room = roomManager.getRoom(cleanPin);
        if (room) {
            const status = roomManager.clearSlideDeck(cleanPin, deckKey);
            scheduleSaveRooms(300);
            io.to(cleanPin).emit('ppt-status', status);
            io.to(cleanPin).emit('updateState', { ...room.gameState, serverNow: Date.now() });
            return res.json({ success: true, status });
        }
        gameState.round1Slide = { activeDeckKey: deckKey, deckName: '', currentSlide: 0, totalSlides: 0, slideImage: null, nextSlideImage: null, notes: '' };
        io.emit('ppt-status', { activeDeckKey: deckKey, decksMeta: {}, currentSlide: 0, totalSlides: 0, deckName: '', notes: '', slideImage: null, nextSlideImage: null, slideList: [], isWebDeck: false });
        io.emit('updateState', { ...gameState, serverNow: Date.now() });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

let authorizedVideoPath = null;

// Stream video an toàn (chặn Path Traversal & chỉ cho phép file video trong thư mục hợp lệ)
app.get('/api/video', (req, res) => {
    const videoPath = req.query.path;
    if (!videoPath || typeof videoPath !== 'string') {
        return res.status(404).send('Video not found');
    }
    const safeName = path.basename(videoPath);
    const ext = path.extname(safeName).toLowerCase();
    if (!ALLOWED_VIDEO_EXTS.has(ext)) {
        return res.status(403).send('Forbidden: Only video files are allowed');
    }

    // Chỉ cho phép đường dẫn cục bộ ngoài thư mục app khi đang chạy Desktop Offline App
    if (process.env.IS_DESKTOP_APP === 'true') {
        const resolvedDesktop = path.resolve(videoPath);
        if (fs.existsSync(resolvedDesktop)) {
            return streamVideoFile(resolvedDesktop, req, res);
        }
    }

    const allowedDirs = [
        videosDir1,
        videosDir2,
        path.join(basePath, 'videos'),
        path.join(basePath, 'Themes')
    ];
    for (const dir of allowedDirs) {
        const cand = path.join(dir, safeName);
        if (isPathInsideDir(cand, dir) && fs.existsSync(cand)) {
            return streamVideoFile(cand, req, res);
        }
    }
    res.status(404).send('Video not found');
});

// =============================================
// GAME STATE
// =============================================
const STATE_FILE = process.env.ECONOVA_STATE_FILE || path.join(basePath, 'gameState.json');
let savedData = null;
if (fs.existsSync(STATE_FILE)) {
    try {
        let raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        if (Array.isArray(raw)) {
            savedData = { teams: raw }; // Hỗ trợ format cũ
        } else {
            savedData = raw;
        }
    } catch (e) {
        console.error("Loi doc file gameState.json:", e);
    }
}

const DEFAULT_TIEBREAK_QUESTIONS = [
    {
        q: "In international macroeconomics, a country cannot simultaneously maintain a fixed exchange rate, free capital movement, and an independent monetary policy. What is the exact economic name of this constraint?",
        a: "The Impossible Trinity (Monetary Trilemma / Mundell-Fleming Trilemma) — Bộ ba bất khả thi.",
        topic: "Kinh tế vĩ mô",
        vid: "", used: false
    },
    {
        q: "In a closed economy without taxes, the marginal propensity to consume (MPC) is 0.8. If the government increases spending by 50 billion VND, what is the maximum total increase in equilibrium GDP under the simple Keynesian multiplier?",
        a: "250 billion VND (Số nhân = 1 / (1 - 0.8) = 5; 5 × 50 = 250 tỷ VND).",
        topic: "Số liệu · Số nhân chi tiêu",
        vid: "", used: false
    },
    {
        q: "When nominal interest rates fall close to zero, households and banks prefer holding cash rather than investing in bonds or lending, rendering conventional expansionary monetary policy ineffective. What phenomenon is this?",
        a: "Liquidity Trap — Bẫy thanh khoản (Keynes).",
        topic: "Chính sách tiền tệ",
        vid: "", used: false
    },
    {
        q: "When the price of a specialty coffee increases by 20%, its quantity demanded falls by 10%. What is the absolute value of the price elasticity of demand, and is demand elastic or inelastic?",
        a: "0.5 — Inelastic / Cầu không co giãn (|-10% / 20%| = 0.5 < 1).",
        topic: "Số liệu · Co giãn cầu",
        vid: "", used: false
    },
    {
        q: "Before a transaction takes place, hidden information causes low-quality goods or high-risk borrowers to crowd out high-quality ones, famously illustrated by George Akerlof's used-car market. What asymmetric information problem is this?",
        a: "Adverse Selection — Lựa chọn bất lợi (Akerlof, 1970).",
        topic: "Kinh tế vi mô",
        vid: "", used: false
    },
    {
        q: "Using the Rule of 70, approximately how many years will it take for a country's real GDP per capita to double if its annual real economic growth rate stays constant at 7%?",
        a: "10 years / 10 năm (70 / 7 = 10 năm).",
        topic: "Số liệu · Tăng trưởng",
        vid: "", used: false
    },
    {
        q: "Which macroeconomic theorem argues that financing government spending through debt rather than immediate taxes has no net effect on aggregate demand because rational consumers save today expecting higher future taxes?",
        a: "Ricardian Equivalence — Tương đương Ricardo.",
        topic: "Chính sách tài khóa",
        vid: "", used: false
    },
    {
        q: "An economy records Nominal GDP of 440 billion USD and a GDP Deflator of 110 (base year = 100). What is its Real GDP?",
        a: "400 billion USD (Real GDP = 440 / 110 × 100 = 400 tỷ USD).",
        topic: "Số liệu · GDP thực",
        vid: "", used: false
    },
    {
        q: "When a booming natural-resource export sector triggers a sharp real appreciation of the domestic currency, making manufacturing and other tradable industries less competitive globally, what phenomenon occurs?",
        a: "Dutch Disease — Căn bệnh Hà Lan.",
        topic: "Thương mại quốc tế",
        vid: "", used: false
    },
    {
        q: "Country A can produce either 120 laptops or 40 electric bikes per day with its fixed resources. What is Country A's opportunity cost of producing 1 electric bike?",
        a: "3 laptops (120 / 40 = 3 laptop).",
        topic: "Số liệu · Chi phí cơ hội",
        vid: "", used: false
    },
    {
        q: "In game theory, what do we call a strategy profile where no player can improve their payoff by unilaterally changing their own strategy while all other players keep theirs unchanged?",
        a: "Nash Equilibrium — Cân bằng Nash (John Nash).",
        topic: "Lý thuyết trò chơi",
        vid: "", used: false
    },
    {
        q: "If a commercial bank offers a nominal annual deposit interest rate of 8.5% while annual inflation is 3.5%, what is the approximate real interest rate according to the Fisher Equation?",
        a: "5% (r ≈ i - π = 8.5% - 3.5% = 5%).",
        topic: "Số liệu · Lãi suất thực",
        vid: "", used: false
    }
];

function cloneDefaultTieBreakQuestions() {
    return DEFAULT_TIEBREAK_QUESTIONS.map(item => ({ ...item, used: false }));
}

let gameState = {
    roomPIN: (savedData && savedData.roomPIN) || "",
    isRoomOpen: (savedData && savedData.isRoomOpen) || false,
    teams: (savedData && savedData.teams) || [
        { id: 1, name: "Đội 1", school: "", score: 0, avatarSize: 100, avatarOverlap: 10 },
        { id: 2, name: "Đội 2", school: "", score: 0, avatarSize: 100, avatarOverlap: 10 },
        { id: 3, name: "Đội 3", school: "", score: 0, avatarSize: 100, avatarOverlap: 10 },
        { id: 4, name: "Đội 4", school: "", score: 0, avatarSize: 100, avatarOverlap: 10 }
    ],
    buzzedTeam: null,
    isBuzzerLocked: true,
    buzzerUnlockTime: null,
    buzzToken: null,
    scoreLog: [],
    buzzTimes: {},
    wrongBuzzes: [],
    claimedTeams: {},  // { teamId: socketId }
    currentQuestion: (savedData && savedData.currentQuestion) || {
        active: false,
        points: 0,
        mainTeamId: null,
        isHopeStar: false,
        deductedFromMain: false,
        text: "",
        answer: "",
        idx: null
    },
    playedQuestions: (savedData && savedData.playedQuestions) || { "10": [], "20": [], "40": [] },
    turnOrder: (savedData && savedData.turnOrder) || [], // Array of teamIds in order of play
    turnStats: (savedData && savedData.turnStats) || {}, // { teamId: questionsPlayedCount }
    playedTeams: (savedData && savedData.playedTeams) || [], // Explicit list of teamIds that finished their turn
    hopeStarUsedTeams: (savedData && savedData.hopeStarUsedTeams) || [], // TeamIds that already used Hope Star this round
    hopeStarPendingNext: false, // True when Hope Star was armed BEFORE opening the upcoming question (Q1, Q2, Q3...)
    tieBreak: (savedData && savedData.tieBreak) || {
        active: false,
        questionNumber: 0,
        eligibleTeamIds: [],
        eliminatedTeamIds: [],
        durationMs: 15000,
        remainingMs: 15000,
        timerRunning: false,
        timerEndTime: null,
        winnerTeamId: null,
        awardPoints: 0,
        defaultBankSeeded: true,
        questions: cloneDefaultTieBreakQuestions()
    },
    audioConsole: (savedData && savedData.audioConsole) || {
        bgmId: null,
        bgmUrl: null,
        bgmName: null,
        bgmPlaying: false,
        bgmLoop: true,
        bgmVolume: 0.45,
        sfxVolume: 1.0,
        autoDuck: true,
        muted: false
    },
    buzzerTimeout: null, // For 5s automatic lock
    settings: (savedData && savedData.settings) || { theme: 'o27_sapphire', brightness: 100, scale: 100, avatarSize: 100, avatarOverlap: 10, teamCount: 4, questionsPerTeam: 3, questionSelectionMode: 1, mode2Rows: 3, mode2StartQ: 1, globalFontEnabled: false, fontGlobal: 'SF Pro Display Bold', fontGeneral: 'SF Pro Display Bold', fontTeamName: 'SF Pro Display Bold', fontScore: 'Orbitron', fontQuestion: 'SF Pro Display Bold', hideRound2Graphics: true },
    lockedTeams: (savedData && savedData.lockedTeams) || [],
    isGridVisibleOnOverlay: false,
    showOverallScoreboard: false,
    scoreboardBg: (savedData && savedData.scoreboardBg) || null,
    avatarTimestamps: (savedData && savedData.avatarTimestamps) || { 1: 1, 2: 1, 3: 1, 4: 1 },
    questionCount: (savedData && savedData.questionCount) || { "10": 12, "20": 12, "40": 12 },
    lockedPackage: (savedData && savedData.lockedPackage) || null,
    teamQuestionHistory: (savedData && savedData.teamQuestionHistory) || { 1: [], 2: [], 3: [], 4: [] },
    timerConfig: (savedData && savedData.timerConfig) || {
        position: 'bottom-right',
        fontSize: 120,
        fontColor: '#FFFFFF',
        strokeColor: '#000000',
        strokeWidth: 4,
        fontFamily: 'Arial',
        isBold: true,
        isItalic: false,
        isUnderline: false,
        timeSeconds: 180, // Default to 3 minutes for Pitching
        isRunning: false
    },
    activeRound: (savedData && savedData.activeRound) || 2,
    activeBankSlot: (savedData && savedData.activeBankSlot) || null,
    antiCheatViolations: (savedData && savedData.antiCheatViolations) || {},
    bannedTeams: (savedData && savedData.bannedTeams) || []
};

// Migration: ensure new settings fields have defaults for old saved states
if (gameState.settings && gameState.settings.hideRound2Graphics === undefined) {
    gameState.settings.hideRound2Graphics = true;
}

// Watch gameState.json for external updates (e.g. from tests)
if (fs.existsSync(STATE_FILE) && process.env.ECONOVA_WATCH_STATE === '1') {
    chokidar.watch(STATE_FILE, { persistent: true, ignoreInitial: true }).on('change', () => {
        try {
            const content = fs.readFileSync(STATE_FILE, 'utf8');
            let raw = JSON.parse(content);
            let loadedData = Array.isArray(raw) ? { teams: raw } : raw;
            
            // Check if there is actual difference
            let hasDiff = false;
            for (let key in loadedData) {
                if (JSON.stringify(gameState[key]) !== JSON.stringify(loadedData[key])) {
                    hasDiff = true;
                    break;
                }
            }
            
            if (hasDiff) {
                Object.assign(gameState, loadedData);
                io.emit('updateState', gameState);
                console.log("Game state reloaded from external change.");
            }
        } catch (e) {
            console.error("Lỗi khi nạp lại gameState từ file:", e);
        }
    });
}

// =============================================
// HELPER: Auto-sort turn order
// =============================================
// QUẢN LÝ TIMER CHUÔNG NGOÀI GAMESTATE (TRÁNH LỖI CIRCULAR SOCKET.IO)
// =============================================
const roomBuzzerTimeouts = new Map();
function computeBuzzSignature(token, challenge, teamId) {
    if (!token || !challenge || teamId == null) return null;
    return require('crypto').createHash('sha256').update(String(token) + String(challenge) + String(teamId)).digest('hex');
}

const roomBuzzerDelayTimers = new Map();

function setRoomBuzzerTimeout(pin, timer) {
    const key = pin || 'DEFAULT';
    if (roomBuzzerTimeouts.has(key)) clearTimeout(roomBuzzerTimeouts.get(key));
    if (timer) roomBuzzerTimeouts.set(key, timer);
    else roomBuzzerTimeouts.delete(key);
}

function clearRoomBuzzerTimeout(pin) {
    setRoomBuzzerTimeout(pin, null);
}

function setRoomBuzzerDelayTimer(pin, timer) {
    const key = pin || 'DEFAULT';
    if (roomBuzzerDelayTimers.has(key)) clearTimeout(roomBuzzerDelayTimers.get(key));
    if (timer) roomBuzzerDelayTimers.set(key, timer);
    else roomBuzzerDelayTimers.delete(key);
}

function clearRoomBuzzerDelayTimer(pin) {
    setRoomBuzzerDelayTimer(pin, null);
}

const roomBuzzerTimingMeta = new Map();

function initRoomBuzzerTiming(roomPin, { baseElapsedMs = 0, totalMs = 5000, isTieBreak = false, graceUntil = 0 } = {}) {
    const key = roomPin || '__DEFAULT__';
    roomBuzzerTimingMeta.set(key, {
        unlockHrNs: process.hrtime.bigint(),
        baseElapsedMs: Math.max(0, Math.round(baseElapsedMs)),
        totalMs: Math.max(1000, Math.round(totalMs)),
        isTieBreak: Boolean(isTieBreak),
        graceUntil: Number(graceUntil) || 0,
        candidates: new Map()
    });
}

function clearRoomBuzzerTiming(roomPin) {
    roomBuzzerTimingMeta.delete(roomPin || '__DEFAULT__');
}

function addRoomBuzzCandidate(roomPin, teamId, timeMs) {
    const key = roomPin || '__DEFAULT__';
    const meta = roomBuzzerTimingMeta.get(key);
    if (!meta) return;
    if (!meta.candidates) meta.candidates = new Map();
    const tid = Number(teamId);
    if (!meta.candidates.has(tid) || timeMs < meta.candidates.get(tid)) {
        meta.candidates.set(tid, timeMs);
    }
}

function pickFastestBuzzCandidate(roomPin, fallbackTeamId, fallbackTimeMs) {
    const key = roomPin || '__DEFAULT__';
    const meta = roomBuzzerTimingMeta.get(key);
    if (!meta || !meta.candidates || meta.candidates.size === 0) {
        return { teamId: Number(fallbackTeamId), timeMs: fallbackTimeMs };
    }
    let bestId = Number(fallbackTeamId);
    let bestMs = Infinity;
    for (const [tid, ms] of meta.candidates.entries()) {
        if (typeof ms === 'number' && ms < bestMs) {
            bestMs = ms;
            bestId = tid;
        }
    }
    if (!isFinite(bestMs)) bestMs = fallbackTimeMs;
    return { teamId: bestId, timeMs: bestMs };
}

function getRoomServerElapsedMs(roomPin, state) {
    const key = roomPin || '__DEFAULT__';
    const meta = roomBuzzerTimingMeta.get(key);
    if (meta && typeof meta.unlockHrNs === 'bigint') {
        const deltaMs = Number(process.hrtime.bigint() - meta.unlockHrNs) / 1e6;
        return Math.max(meta.baseElapsedMs, Math.round(meta.baseElapsedMs + Math.max(0, deltaMs)));
    }
    if (state && state.buzzerUnlockTime) {
        return Math.max(0, Math.round(Date.now() - state.buzzerUnlockTime));
    }
    return 0;
}

function computeVerifiedBuzzTimeMs(roomPin, state, socket, clientReactionMs, clientRttMs, isLateAfterLock) {
    const key = roomPin || '__DEFAULT__';
    const meta = roomBuzzerTimingMeta.get(key);
    const baseElapsedMs = meta ? meta.baseElapsedMs : 0;
    const totalMs = meta ? meta.totalMs : ((state && state.buzzerDurationMs) || 5000);
    const serverElapsedMs = getRoomServerElapsedMs(roomPin, state);

    // Ưu tiên RTT do Server trực tiếp đo bằng clockProbe, dự phòng rttMs từ client (kẹp cứng [0, 450] ms)
    let rtt = 50;
    if (socket && typeof socket.measuredRttMs === 'number' && isFinite(socket.measuredRttMs) && socket.measuredRttMs >= 0) {
        rtt = socket.measuredRttMs;
    } else if (typeof clientRttMs === 'number' && isFinite(clientRttMs) && clientRttMs >= 0) {
        rtt = clientRttMs;
    }
    const clampedRtt = Math.max(0, Math.min(450, Math.round(rtt)));
    // Mức bù tối đa hợp lệ theo vật lý mạng (1.15 * RTT + 65ms jitter, trần 450ms -> chống gian lận sửa giờ giả)
    const maxCompMs = Math.min(450, Math.round(clampedRtt * 1.15 + 65));

    let verifiedMs;
    const hasClientMs = typeof clientReactionMs === 'number' && isFinite(clientReactionMs) && clientReactionMs >= baseElapsedMs;
    if (hasClientMs) {
        const cMs = Math.round(clientReactionMs);
        const minAllowed = Math.max(baseElapsedMs, serverElapsedMs - maxCompMs);
        const maxAllowed = serverElapsedMs + 30;
        if (cMs >= minAllowed && cMs <= maxAllowed) {
            verifiedMs = cMs;
        } else if (cMs < minAllowed) {
            // Chống gian lận: client gửi thời gian nhỏ phi vật lý vượt quá RTT thực tế
            verifiedMs = minAllowed;
        } else {
            verifiedMs = Math.max(baseElapsedMs, serverElapsedMs - clampedRtt);
        }
    } else {
        verifiedMs = Math.max(baseElapsedMs, serverElapsedMs - clampedRtt);
    }

    if (!isLateAfterLock && verifiedMs > totalMs) {
        verifiedMs = totalMs;
    }
    return Math.max(baseElapsedMs, Math.round(verifiedMs));
}

function resetBuzzerState(state, pin = null) {
    if (!state) state = gameState;
    const targetPin = pin || state.roomPIN;
    state.buzzedTeam = null;
    state.pendingBuzzerTeam = null;
    state.isBuzzerLocked = true;
    state.buzzerUnlockTime = null;
    state.buzzTimes = {};
    state.wrongBuzzes = [];
    delete state.buzzerTimeout;
    delete state.buzzerDelayTimer;
    clearRoomBuzzerDelayTimer(targetPin);
    clearRoomBuzzerTiming(targetPin);
}

function clearBuzzerTimeout(state, pin = null) {
    if (!state) state = gameState;
    delete state.buzzerTimeout;
    clearRoomBuzzerTimeout(pin || state.roomPIN);
}

function closeCurrentQuestion(pin = null) {
    if (gameState.currentQuestion) {
        gameState.currentQuestion.active = false;
        gameState.currentQuestion.mainTeamId = null;
        gameState.currentQuestion.isHopeStar = false;
        gameState.currentQuestion.resolved = false;
    }
    resetBuzzerState(gameState, pin);
    clearBuzzerTimeout(gameState, pin);
}

const MAX_SCORE_LOG_ENTRIES = 2000;
const MAX_MATCH_LEDGER_ENTRIES = 500;
const MAX_AUDIT_LOG_ENTRIES = 500;

function formatVnTimeStr(ts) {
    try {
        return new Date(ts).toLocaleTimeString('vi-VN', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'Asia/Ho_Chi_Minh'
        });
    } catch (_) {
        const d = new Date(ts);
        return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    }
}

function getTeamNameById(state, teamId) {
    if (teamId == null || !state || !Array.isArray(state.teams)) return '';
    const t = state.teams.find(x => Number(x.id) === Number(teamId));
    return t ? (t.name || `Đội ${t.id}`) : `Đội ${teamId}`;
}

function buildQuestionSnapshot(state, q) {
    if (!q || typeof q !== 'object') return null;
    const isTieBreak = Boolean(q.isTieBreak || (state && state.tieBreak && state.tieBreak.active));
    const idxNum = (q.idx != null && !isNaN(Number(q.idx))) ? Number(q.idx) : null;
    const mainTeamId = q.mainTeamId != null ? Number(q.mainTeamId) : null;
    const isVideo = Boolean(q.vid && String(q.vid).trim()) || Boolean(q.isVideo);
    return {
        isTieBreak,
        tieBreakNumber: isTieBreak ? (q.tieBreakNumber || (state && state.tieBreak && state.tieBreak.questionNumber) || 1) : null,
        points: Number(q.points) || 0,
        idx: idxNum,
        displayIdx: idxNum !== null ? (idxNum + 1) : null,
        isVideo,
        isHopeStar: Boolean(q.isHopeStar && !(state && state.hopeStarPendingNext)),
        text: String(q.text || '').trim(),
        answer: String(q.answer || '').trim(),
        mainTeamId,
        mainTeamName: mainTeamId != null ? getTeamNameById(state, mainTeamId) : ''
    };
}

function appendScoreLog(state, opts = {}) {
    if (!state) return null;
    if (!Array.isArray(state.scoreLog)) state.scoreLog = [];
    const now = opts.time || Date.now();
    const teamId = opts.teamId != null ? Number(opts.teamId) : null;
    const team = (teamId != null && Array.isArray(state.teams))
        ? state.teams.find(t => Number(t.id) === teamId)
        : null;
    const entry = {
        id: require('crypto').randomUUID(),
        time: now,
        timeStr: formatVnTimeStr(now),
        teamId,
        teamName: opts.teamName || (team ? team.name : getTeamNameById(state, teamId)),
        delta: Number(opts.delta) || 0,
        scoreAfter: opts.scoreAfter != null ? Number(opts.scoreAfter) : (team ? Number(team.score) || 0 : null),
        reason: String(opts.reason || 'Chỉnh sửa thủ công'),
        category: opts.category || 'manual',
        round: opts.round || (state.tieBreak && state.tieBreak.active ? 'Câu hỏi phụ' : (state.activeRound === 1 ? 'Vòng 1' : 'Vòng 2')),
        buzzTimeMs: (opts.buzzTimeMs != null && Number.isFinite(Number(opts.buzzTimeMs))) ? Math.round(Number(opts.buzzTimeMs)) : null,
        questionMeta: opts.questionMeta || null
    };
    state.scoreLog.unshift(entry);
    if (state.scoreLog.length > MAX_SCORE_LOG_ENTRIES) {
        state.scoreLog.length = MAX_SCORE_LOG_ENTRIES;
    }
    return entry;
}

function upsertMatchLedger(state, patch = {}) {
    if (!state) return null;
    if (!Array.isArray(state.matchLedger)) state.matchLedger = [];
    const now = Date.now();
    const q = state.currentQuestion || {};
    const snap = patch.questionMeta || buildQuestionSnapshot(state, q) || {};
    const isTieBreak = Boolean(patch.isTieBreak ?? snap.isTieBreak);
    const round = patch.round || (isTieBreak ? 'Câu hỏi phụ' : 'Vòng 2');
    const key = patch.ledgerKey || (isTieBreak
        ? `TB_${snap.tieBreakNumber || (state.tieBreak && state.tieBreak.questionNumber) || 1}`
        : `R2_${snap.mainTeamId ?? 'X'}_${snap.points ?? 0}_${snap.idx ?? 'X'}_${(state.lockedPackage && state.lockedPackage.currentIndex != null) ? state.lockedPackage.currentIndex : ''}`);

    let rec = state.matchLedger.find(r => r.ledgerKey === key);
    if (!rec) {
        rec = {
            seq: state.matchLedger.length + 1,
            ledgerKey: key,
            id: require('crypto').randomUUID(),
            time: now,
            timeStr: formatVnTimeStr(now),
            round,
            isTieBreak,
            tieBreakNumber: isTieBreak ? (snap.tieBreakNumber || null) : null,
            mainTeamId: snap.mainTeamId != null ? snap.mainTeamId : null,
            mainTeamName: snap.mainTeamName || '',
            points: Number(snap.points) || 0,
            idx: snap.idx != null ? snap.idx : null,
            displayIdx: snap.displayIdx != null ? snap.displayIdx : null,
            isVideo: Boolean(snap.isVideo),
            isHopeStar: Boolean(snap.isHopeStar),
            text: snap.text || '',
            answer: snap.answer || '',
            mainResult: isTieBreak ? 'tiebreak' : 'unanswered',
            mainDelta: 0,
            stealTeamId: null,
            stealTeamName: '',
            stealResult: null,
            stealDelta: 0,
            buzzTimeMs: null,
            tieBreakWrongTeams: []
        };
        state.matchLedger.push(rec);
        if (state.matchLedger.length > MAX_MATCH_LEDGER_ENTRIES) {
            state.matchLedger.shift();
        }
    }

    // Keep text/answer/hopeStar fresh if edited or revealed mid-question
    if (snap.text) rec.text = snap.text;
    if (snap.answer) rec.answer = snap.answer;
    if (snap.isHopeStar) rec.isHopeStar = true;
    if (snap.isVideo) rec.isVideo = true;
    if (patch.mainResult !== undefined) rec.mainResult = patch.mainResult;
    if (patch.mainDelta !== undefined) rec.mainDelta = Number(patch.mainDelta) || 0;
    if (patch.addMainDelta) rec.mainDelta = (Number(rec.mainDelta) || 0) + Number(patch.addMainDelta);
    if (patch.stealTeamId !== undefined) {
        rec.stealTeamId = patch.stealTeamId != null ? Number(patch.stealTeamId) : null;
        rec.stealTeamName = patch.stealTeamName || (rec.stealTeamId != null ? getTeamNameById(state, rec.stealTeamId) : '');
    }
    if (patch.stealResult !== undefined) rec.stealResult = patch.stealResult;
    if (patch.stealDelta !== undefined) rec.stealDelta = Number(patch.stealDelta) || 0;
    if (patch.buzzTimeMs != null && Number.isFinite(Number(patch.buzzTimeMs))) {
        rec.buzzTimeMs = Math.round(Number(patch.buzzTimeMs));
    }
    if (patch.addTieBreakWrong) {
        if (!Array.isArray(rec.tieBreakWrongTeams)) rec.tieBreakWrongTeams = [];
        rec.tieBreakWrongTeams.push(patch.addTieBreakWrong);
    }
    rec.updatedAt = now;
    return rec;
}

function appendAuditLog(state, action, detail, teamId = null, extra = {}) {
    if (!state) return;
    if (!Array.isArray(state.auditLog)) state.auditLog = [];
    const now = Date.now();
    state.auditLog.unshift({
        id: require('crypto').randomUUID(),
        time: now,
        timeStr: formatVnTimeStr(now),
        action: String(action || ''),
        teamId: teamId != null ? Number(teamId) : null,
        teamName: teamId != null ? getTeamNameById(state, teamId) : '',
        detail: String(detail || ''),
        ...extra
    });
    if (state.auditLog.length > MAX_AUDIT_LOG_ENTRIES) {
        state.auditLog.length = MAX_AUDIT_LOG_ENTRIES;
    }
}

function updateTeamScore(teamId, points, reason = "Chỉnh sửa thủ công", targetState = null, extraOpts = {}) {
    let state = targetState || gameState;
    let team = state.teams ? state.teams.find(t => t.id === teamId) : null;
    if (team) {
        team.score += points;
        if (team.score < 0) team.score = 0;

        appendScoreLog(state, {
            teamId: team.id,
            teamName: team.name,
            delta: points,
            scoreAfter: team.score,
            reason: reason,
            category: extraOpts.category || 'manual',
            round: extraOpts.round,
            buzzTimeMs: extraOpts.buzzTimeMs,
            questionMeta: extraOpts.questionMeta
        });

        updateTurnOrder(state);
    }
}

function ensureTurnRuleArrays(targetState) {
    if (!targetState) return;
    if (!targetState.turnStats || typeof targetState.turnStats !== 'object') targetState.turnStats = {};
    if (!Array.isArray(targetState.playedTeams)) targetState.playedTeams = [];
    if (!Array.isArray(targetState.hopeStarUsedTeams)) targetState.hopeStarUsedTeams = [];
    if (!Array.isArray(targetState.turnOrder)) targetState.turnOrder = [];
    if (typeof targetState.hopeStarPendingNext !== 'boolean') targetState.hopeStarPendingNext = false;
    if (!targetState.tieBreak || typeof targetState.tieBreak !== 'object') {
        targetState.tieBreak = {
            active: false, questionNumber: 0, eligibleTeamIds: [], eliminatedTeamIds: [],
            durationMs: 15000, remainingMs: 15000, timerRunning: false, timerEndTime: null,
            winnerTeamId: null, awardPoints: 0, defaultBankSeeded: true, questions: cloneDefaultTieBreakQuestions()
        };
    }
    if (!Array.isArray(targetState.tieBreak.eligibleTeamIds)) targetState.tieBreak.eligibleTeamIds = [];
    if (!Array.isArray(targetState.tieBreak.eliminatedTeamIds)) targetState.tieBreak.eliminatedTeamIds = [];
    if (!Array.isArray(targetState.tieBreak.questions)) targetState.tieBreak.questions = [];
    if (!targetState.tieBreak.defaultBankSeeded && targetState.tieBreak.questions.length === 0) {
        targetState.tieBreak.questions = cloneDefaultTieBreakQuestions();
        targetState.tieBreak.defaultBankSeeded = true;
    }
    if (!targetState.audioConsole || typeof targetState.audioConsole !== 'object') {
        targetState.audioConsole = {
            bgmId: null, bgmUrl: null, bgmName: null, bgmPlaying: false,
            bgmLoop: true, bgmVolume: 0.45, sfxVolume: 1.0, autoDuck: true, muted: false
        };
    }
    const qPerTeam = (targetState.settings && parseInt(targetState.settings.questionsPerTeam, 10)) || 3;
    // Backfill legacy rooms where turnStats reached qPerTeam before playedTeams existed
    (targetState.teams || []).forEach(t => {
        const stats = targetState.turnStats[t.id] || 0;
        if (stats >= qPerTeam && !targetState.playedTeams.includes(t.id)) {
            targetState.playedTeams.push(t.id);
        }
    });
}

// Trả về true nếu câu hiện tại CHƯA mở hoặc ĐÃ xong lượt đội chính (bật Ngôi sao lúc này = đặt sẵn cho câu tiếp theo!)
function isCurrentQuestionFinishedForMainTeam(targetState) {
    if (!targetState) return true;
    const q = targetState.currentQuestion;
    if (!q || !q.active || q.isHidden) return true;
    if (q.resolved || q.deductedFromMain) return true;
    if (targetState.lockedPackage && Array.isArray(targetState.lockedPackage.questions)) {
        const ci = targetState.lockedPackage.currentIndex;
        if (ci < 0) return true;
        if (targetState.lockedPackage.questions[ci] && targetState.lockedPackage.questions[ci].result) {
            return true;
        }
    }
    return false;
}

// Quản lý bộ hẹn giờ đếm ngược cho Câu Hỏi Phụ (hỗ trợ tạm dừng khi có đội bấm chuông & chạy tiếp phần còn lại!)
const roomTieBreakTimers = new Map();
const roomTieBreakAutoResumeTimers = new Map();
function clearTieBreakTimerForRoom(roomPin) {
    const key = roomPin || '__DEFAULT__';
    const existing = roomTieBreakTimers.get(key);
    if (existing) {
        clearTimeout(existing);
        roomTieBreakTimers.delete(key);
    }
}
function clearTieBreakAutoResumeTimer(roomPin) {
    const key = roomPin || '__DEFAULT__';
    const existing = roomTieBreakAutoResumeTimers.get(key);
    if (existing) {
        clearTimeout(existing);
        roomTieBreakAutoResumeTimers.delete(key);
    }
}
function clearAllTieBreakAsyncTimers(roomPin) {
    clearTieBreakTimerForRoom(roomPin);
    clearTieBreakAutoResumeTimer(roomPin);
    clearRoomBuzzerDelayTimer(roomPin);
}
function pauseTieBreakTimerForRoom(roomPin, targetState, exactElapsedMs = null) {
    clearTieBreakTimerForRoom(roomPin);
    clearTieBreakAutoResumeTimer(roomPin);
    if (!targetState || !targetState.tieBreak) return;
    const totalMs = targetState.tieBreak.durationMs || 15000;
    if (typeof exactElapsedMs === 'number' && isFinite(exactElapsedMs)) {
        targetState.tieBreak.remainingMs = Math.max(0, Math.min(totalMs, Math.round(totalMs - exactElapsedMs)));
    } else if (targetState.tieBreak.timerRunning && targetState.tieBreak.timerEndTime) {
        const rem = Math.max(0, targetState.tieBreak.timerEndTime - Date.now());
        targetState.tieBreak.remainingMs = rem;
    }
    targetState.tieBreak.timerRunning = false;
    targetState.tieBreak.timerEndTime = null;
}

function makeTieBreakPausePayload(targetState) {
    const tb = targetState && targetState.tieBreak;
    if (!tb || !tb.active) return null;
    const totalMs = tb.durationMs || 15000;
    const remMs = (typeof tb.remainingMs === 'number') ? Math.max(0, Math.min(totalMs, tb.remainingMs)) : totalMs;
    const elapsedMs = Math.max(0, totalMs - remMs);
    return {
        isTieBreak: true,
        remainingMs: remMs,
        totalMs,
        elapsedMs,
        progress: Math.max(0, Math.min(1, elapsedMs / totalMs)),
        serverNow: Date.now()
    };
}

function isTeamFinished(targetState, teamId) {
    const id = parseInt(teamId, 10);
    if (isNaN(id) || id <= 0) return false;
    ensureTurnRuleArrays(targetState);
    const qPerTeam = (targetState.settings && parseInt(targetState.settings.questionsPerTeam, 10)) || 3;
    return targetState.playedTeams.includes(id) || ((targetState.turnStats[id] || 0) >= qPerTeam);
}

function markHopeStarUsed(targetState, teamId) {
    const id = parseInt(teamId, 10);
    if (isNaN(id) || id <= 0) return;
    ensureTurnRuleArrays(targetState);
    if (!targetState.hopeStarUsedTeams.includes(id)) {
        targetState.hopeStarUsedTeams.push(id);
    }
}

function emitActionError(socket, message) {
    if (socket && typeof socket.emit === 'function') {
        socket.emit('actionError', message);
    }
}

function markTeamTurnFinished(targetState, teamId) {
    const id = parseInt(teamId, 10);
    ensureTurnRuleArrays(targetState);
    const qPerTeam = (targetState.settings && parseInt(targetState.settings.questionsPerTeam, 10)) || 3;
    if (!isNaN(id) && id > 0) {
        if (targetState.forcedTeamId === id) targetState.forcedTeamId = null;
        targetState.turnStats[id] = Math.max(targetState.turnStats[id] || 0, qPerTeam);
        if (!targetState.playedTeams.includes(id)) targetState.playedTeams.push(id);
        targetState.turnOrder = targetState.turnOrder.filter(tid => tid !== id);
    }
    if (targetState.currentQuestion && targetState.currentQuestion.isHopeStar && !targetState.hopeStarPendingNext && targetState.currentQuestion.mainTeamId === id && targetState.currentQuestion.active) {
        markHopeStarUsed(targetState, id);
    }
    targetState.hopeStarPendingNext = false;
    targetState.currentQuestion = {
        active: false,
        resolved: false,
        points: 0,
        mainTeamId: null,
        isHopeStar: false,
        deductedFromMain: false,
        text: "",
        answer: "",
        idx: null,
        isHidden: true
    };
    targetState.buzzedTeam = null;
    targetState.isBuzzerLocked = true;
    clearBuzzerTimeout(targetState);
    if (targetState.lockedPackage && (isNaN(id) || targetState.lockedPackage.mainTeamId === id)) {
        targetState.lockedPackage = null;
    }
    targetState.pendingPackage = null;
    targetState.isGridVisibleOnOverlay = false;
    updateTurnOrder(targetState, false);
}

function updateTurnOrder(targetState = gameState, lockActive = true) {
    if (typeof targetState === 'boolean') {
        lockActive = targetState;
        targetState = gameState;
    }
    targetState = targetState || gameState;
    ensureTurnRuleArrays(targetState);
    let rule = (targetState.settings && targetState.settings.turnOrderRule) || 'mode_asc';
    let qPerTeam = (targetState.settings && targetState.settings.questionsPerTeam) || 3;
    let allTeams = targetState.teams || [];

    // Filter out teams that have finished their turn (strictly respects playedTeams + turnStats)
    let remainingTeams = allTeams.filter(t => !isTeamFinished(targetState, t.id));

    if (remainingTeams.length === 0) {
        targetState.turnOrder = [];
        return;
    }

    // Sort all unplayed teams so reopened teams are always included
    let teamsToSort = remainingTeams;

    let lockedTeamId = null;
    if (lockActive && targetState.turnOrder && targetState.turnOrder.length > 0) {
        let candidate = targetState.turnOrder[0];
        if (!isTeamFinished(targetState, candidate)) {
            let candStats = (targetState.turnStats && targetState.turnStats[candidate]) || 0;
            let hasStarted = (candStats > 0);
            let isActive = (targetState.currentQuestion && targetState.currentQuestion.active && targetState.currentQuestion.mainTeamId === candidate);
            let hasLocked = (targetState.lockedPackage && targetState.lockedPackage.mainTeamId === candidate);
            let isForced = (targetState.forcedTeamId === candidate);
            
            if (hasStarted || isActive || hasLocked || isForced) {
                lockedTeamId = candidate;
            }
        }
    }

    let others = teamsToSort.filter(t => t.id !== lockedTeamId);
    others.sort((a, b) => {
        let aStats = (targetState.turnStats && targetState.turnStats[a.id]) || 0;
        let bStats = (targetState.turnStats && targetState.turnStats[b.id]) || 0;
        
        // Mid-turn priority: if a team has started questions (0 < aStats < qPerTeam) and another has 0
        if (aStats > 0 && bStats === 0) return -1;
        if (bStats > 0 && aStats === 0) return 1;
        if (aStats > 0 && bStats > 0) return targetState.turnOrder.indexOf(a.id) - targetState.turnOrder.indexOf(b.id);
        
        if (rule === 'mode_order') return a.id - b.id;
        if (rule === 'mode_desc') {
            if (a.score !== b.score) return b.score - a.score;
            return a.id - b.id;
        }
        // Default mode_asc: lowest score first
        if (a.score !== b.score) return a.score - b.score;
        return a.id - b.id;
    });

    let finalOrder = others.map(t => t.id);
    if (lockedTeamId !== null && !finalOrder.includes(lockedTeamId)) {
        finalOrder.unshift(lockedTeamId);
    }
    targetState.turnOrder = finalOrder;
}

// Khởi tạo lượt chơi nếu mảng trống (ví dụ: lần đầu chạy server)
if (gameState.turnOrder.length === 0) {
    updateTurnOrder(gameState);
}

// =============================================
// SOCKET.IO
// =============================================

// =============================================
// QUẢN LÝ THIẾT BỊ & TRẠNG THÁI KẾT NỐI THEO PHÒNG
// =============================================
function getRoomClientsList(roomPin) {
    const list = {
        teams: {},
        mc: false,
        screen: false,
        overlay: false,
        scoreboard: false,
        totalConnected: 0
    };
    
    let targetState = gameState;
    if (roomPin && roomManager && typeof roomManager.getRoom === 'function') {
        const room = roomManager.getRoom(roomPin);
        if (room && room.gameState) {
            targetState = room.gameState;
        }
    }

    const teams = targetState.teams || [];
    teams.forEach(teamObj => {
        const tid = teamObj.id;
        const claim = targetState.claimedTeams ? targetState.claimedTeams[tid] : null;
        list.teams[tid] = {
            id: tid,
            name: teamObj.name || `Đội ${tid}`,
            school: teamObj.school || '',
            claimed: !!claim,
            socketId: claim ? claim.socketId : null,
            online: false
        };
    });

    const pin = roomPin || 'DEFAULT';
    const socketsInRoom = io.sockets.adapter.rooms.get(pin);
    if (socketsInRoom) {
        list.totalConnected = socketsInRoom.size;
        socketsInRoom.forEach(socketId => {
            const s = io.sockets.sockets.get(socketId);
            if (s) {
                const ref = s.handshake.headers.referer || '';
                if (s.isMC || ref.includes('/mc')) list.mc = true;
                if (ref.includes('screen') || ref.includes('display')) list.screen = true;
                if (ref.includes('overlay')) list.overlay = true;
                if (ref.includes('scoreboard')) list.scoreboard = true;
                
                for (let tid in list.teams) {
                    if (list.teams[tid].socketId === socketId) {
                        list.teams[tid].online = true;
                    }
                }
            }
        });
    }

    return list;
}

function broadcastDeviceStatus(roomPin) {
    if (!roomPin) return;
    const info = getRoomClientsList(roomPin);
    io.to(roomPin).emit('deviceStatusUpdate', info);
}


// =============================================
// MULTI-ROOM STATE ROUTING & BROADCASTING
// =============================================
function getActiveState(socket) {
    if (socket && socket.currentRoomPin) {
        const room = roomManager.getRoom(socket.currentRoomPin);
        if (room && room.gameState) return room.gameState;
    }
    return gameState;
}

function ensureRound1State(state) {
    if (!state) return null;
    if (!state.round1 || typeof state.round1 !== 'object') {
        const firstId = (state.teams && state.teams[0]) ? state.teams[0].id : 1;
        state.round1 = {
            activeTeamId: firstId,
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
            displayMode: 'off',
            bgMode: 'transparent',
            hudShowMeta: false,
            windowFit: 'contain',
            finishedTeams: [],
            scores: {}
        };
    }
    if (!['transparent', 'window', 'chroma-green', 'black', 'theme'].includes(state.round1.bgMode)) {
        state.round1.bgMode = 'transparent';
    }
    if (typeof state.round1.hudShowMeta !== 'boolean') state.round1.hudShowMeta = false;
    if (!['contain', 'cover'].includes(state.round1.windowFit)) state.round1.windowFit = 'contain';
    if (!Array.isArray(state.round1.finishedTeams)) state.round1.finishedTeams = [];
    if (!state.round1.scores || typeof state.round1.scores !== 'object') state.round1.scores = {};
    return state.round1;
}

function getRound1LiveRemaining(r1) {
    if (!r1) return 0;
    const base = Number(r1.remainingSec) || 0;
    if (!r1.isRunning || !r1.startedAt) return base;
    const elapsed = Math.floor((Date.now() - r1.startedAt) / 1000);
    const live = base - elapsed;
    return r1.allowOvertime ? live : Math.max(0, live);
}

function emitToSocketFiltered(targetSocket, event, data) {
    if (event === 'updateState' && data) {
        ensureRound1State(data);
        const role = getSocketStateRole(targetSocket);
        const filtered = buildFilteredState(data, role);
        const payload = (filtered && typeof filtered === 'object') ? { ...filtered, serverNow: Date.now() } : filtered;
        targetSocket.emit(event, payload);
        return;
    }
    targetSocket.emit(event, data);
}

function makeBuzzerPausePayload(targetState, exactElapsedMs = null) {
    if (targetState && targetState.settings && targetState.settings.disableBuzzerTimerBar) {
        return {
            isBuzzer: true,
            holdBar: true,
            serverNow: Date.now()
        };
    }
    const totalMs = (targetState && targetState.buzzerDurationMs) ? targetState.buzzerDurationMs : 5000;
    const pin = (targetState && targetState.roomPIN) || null;
    const rawElapsed = (typeof exactElapsedMs === 'number' && isFinite(exactElapsedMs))
        ? exactElapsedMs
        : getRoomServerElapsedMs(pin, targetState);
    const elapsedMs = Math.max(0, Math.min(totalMs, Math.round(rawElapsed)));
    const remMs = Math.max(0, totalMs - elapsedMs);
    return {
        isBuzzer: true,
        remainingMs: remMs,
        totalMs,
        elapsedMs,
        progress: Math.max(0, Math.min(1, elapsedMs / totalMs)),
        serverNow: Date.now()
    };
}

function bumpStateVersion(targetState) {
    if (!targetState || typeof targetState !== 'object') return 0;
    targetState.stateVersion = (Number(targetState.stateVersion) || 0) + 1;
    targetState.serverBootId = SERVER_BOOT_ID;
    targetState.serverNow = Date.now();
    return targetState.stateVersion;
}

function broadcastState(socket, customEvent = 'updateState', customData = null, skipVersionBump = false) {
    const targetState = customData || getActiveState(socket);
    if (targetState && typeof targetState === 'object') {
        if (!skipVersionBump && customEvent === 'updateState') {
            bumpStateVersion(targetState);
        } else {
            if (!targetState.stateVersion) targetState.stateVersion = 1;
            targetState.serverNow = Date.now();
        }
    }
    const pin = (socket && socket.currentRoomPin) || (targetState && targetState.roomPIN) || null;
    
    if (pin) {
        scheduleSaveRooms(2000);
        const targetSockets = new Set();
        const socketsInRoom = io.sockets.adapter.rooms.get(pin);
        if (socketsInRoom) {
            socketsInRoom.forEach(sid => targetSockets.add(sid));
        }
        io.sockets.sockets.forEach(s => {
            if (s.currentRoomPin === pin) {
                if (!s.rooms.has(pin)) {
                    try { s.join(pin); } catch(e) {}
                }
                targetSockets.add(s.id);
            }
        });
        targetSockets.forEach(sid => {
            const s = io.sockets.sockets.get(sid);
            if (s) emitToSocketFiltered(s, customEvent, targetState);
        });
        broadcastDeviceStatus(pin);
    } else {
        io.sockets.sockets.forEach(s => {
            emitToSocketFiltered(s, customEvent, targetState);
        });
    }
}


function emitToRoomReliable(socket, eventName, data, explicitPin = null) {
    const pin = explicitPin || (socket && socket.currentRoomPin) || null;
    if (pin) {
        const targetSockets = new Set();
        const socketsInRoom = io.sockets.adapter.rooms.get(pin);
        if (socketsInRoom) {
            socketsInRoom.forEach(sid => targetSockets.add(sid));
        }
        io.sockets.sockets.forEach(s => {
            if (s.currentRoomPin === pin) {
                if (!s.rooms.has(pin)) {
                    try { s.join(pin); } catch (e) {}
                }
                targetSockets.add(s.id);
            }
        });
        targetSockets.forEach(sid => {
            const s = io.sockets.sockets.get(sid);
            if (s) {
                if (data === undefined) s.emit(eventName);
                else s.emit(eventName, data);
            }
        });
    } else {
        if (data === undefined) io.emit(eventName);
        else io.emit(eventName, data);
    }
}

function playSoundInRoom(socket, sound, explicitPin = null) {
    emitToRoomReliable(socket, 'playSound', sound, explicitPin);
}

io.on('connection', (socket) => {
    // --- PRECISION CLOCK & RTT CALIBRATION (Đo RTT thật từ phía Server, chống giả mạo độ trễ) ---
    socket._rttSamples = [];
    socket.measuredRttMs = null;
    function recordSocketRtt(rttMs) {
        if (typeof rttMs !== 'number' || !isFinite(rttMs) || rttMs < 0 || rttMs > 2000) return;
        socket._rttSamples.push(Math.round(rttMs));
        if (socket._rttSamples.length > 5) socket._rttSamples.shift();
        const sorted = [...socket._rttSamples].sort((a, b) => a - b);
        socket.measuredRttMs = sorted[Math.floor(sorted.length / 2)];
    }
    function runClockProbe() {
        if (!socket.connected) return;
        const t0 = process.hrtime.bigint();
        socket.timeout(3000).emit('clockProbe', Date.now(), (err) => {
            if (!err) {
                const rttMs = Number(process.hrtime.bigint() - t0) / 1e6;
                recordSocketRtt(rttMs);
            }
        });
    }
    socket.on('syncClock', (clientSendMs, ack) => {
        if (typeof ack === 'function') {
            ack({ serverNow: Date.now(), clientSendMs, measuredRttMs: socket.measuredRttMs });
        }
    });
    setTimeout(runClockProbe, 350);
    setTimeout(runClockProbe, 1200);
    socket._clockProbeInterval = setInterval(runClockProbe, 10000);

    // --- MULTI-ROOM SOCKET JOIN & AUTH HANDLERS ---
    socket.on('joinRoom', async (pinOrOpts, callback) => {
        const rawPin = (typeof pinOrOpts === 'object' && pinOrOpts !== null) ? pinOrOpts.pin : pinOrOpts;
        const displayKey = (typeof pinOrOpts === 'object' && pinOrOpts !== null) ? pinOrOpts.displayKey : null;
        const roomPin = (rawPin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        let room = await getOrRestoreRoom(roomPin);
        if (room) {
            socket.join(roomPin);
            socket.currentRoomPin = roomPin;
            room.lastActive = Date.now();
            if (room.gameState) room.gameState.roomPIN = roomPin;
            if (displayKey && roomManager.verifyDisplayKey(roomPin, displayKey)) {
                socket.isDisplay = true;
            }
            room.connectedClients.add(socket.id);

            const role = getSocketStateRole(socket);
            const stateToSend = buildFilteredState(room.gameState, role);
            
            if (typeof callback === 'function') {
                callback({ success: true, room: { pin: room.pin, name: room.name, theme: room.theme }, gameState: stateToSend });
            }
            socket.emit('ppt-status', roomManager.getSlideStatus(roomPin));
        } else {
            if (typeof callback === 'function') {
                callback({ success: false, message: "Phòng không tồn tại!" });
            }
        }
    });

    socket.on('verifyRoomPIN', (pin, callback) => {
        const state = getActiveState(socket);
const roomPin = (pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        const result = roomManager.verifyContestant(roomPin);
        if (result.success) {
            socket.join(roomPin);
            socket.currentRoomPin = roomPin;
            result.room.connectedClients.add(socket.id);
        }
        if (typeof callback === 'function') callback(result);
    });

        // --- QUẢN LÝ THIẾT BỊ ---
    socket.on('getDeviceStatus', () => {
        const pin = socket.currentRoomPin || 'DEFAULT';
        socket.emit('deviceStatusUpdate', getRoomClientsList(pin));
    });


    socket.on('deleteRoom', (pin, callback) => {
        if (!socket.isAdmin) {
            if (typeof callback === 'function') callback({ success: false, message: 'Unauthorized' });
            return;
        }
        const targetPin = (pin || socket.currentRoomPin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
        roomManager.deleteRoom(targetPin);
        scheduleSaveRooms(2000);
        io.to(targetPin).emit('roomClosed', { message: 'Phòng thi này đã được gỡ bỏ.' });
        if (typeof callback === 'function') callback({ success: true, message: `Đã gỡ phòng ${targetPin}` });
    });

    socket.on('adminLogin', async (data, callback) => {
        let pin = '';
        let pass = '';
        let authToken = '';
        const masterPass = process.env.MASTER_ADMIN_PASSWORD;
        const isMasterPass = (p) => Boolean(masterPass && masterPass.length > 0 && p === masterPass);
        if (typeof data === 'string') {
            pass = data;
            if (pass === ADMIN_PIN || isMasterPass(pass)) {
                socket.isAdmin = true;
                socket.emit('updateState', gameState);
                if (typeof callback === 'function') callback({ success: true });
                return;
            }
        } else if (data && typeof data === 'object') {
            pin = (data.pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
            pass = data.password || '';
            authToken = data.authToken || '';
        }

        if (process.env.IS_DESKTOP_APP === 'true' && pass === ADMIN_PIN) {
            socket.isAdmin = true;
            socket.emit('updateState', gameState);
            socket.emit('desktopAdminPin', ADMIN_PIN);
            if (typeof callback === 'function') callback({ success: true });
            return;
        }

        const room = pin ? await getOrRestoreRoom(pin) : null;
        // Layer 1: Account Token authentication (room owner or superadmin)
        const tokenUser = authToken ? userManager.verifyToken(authToken) : null;
        if (room && tokenUser && roomManager.canUserManageRoom(room, tokenUser)) {
            socket.isAdmin = true;
            socket.authUser = tokenUser;
            socket.join(room.pin);
            socket.currentRoomPin = room.pin;
            if (room.connectedClients) room.connectedClients.add(socket.id);
            emitToSocketFiltered(socket, 'updateState', room.gameState || gameState);
            socket.emit('ppt-status', roomManager.getSlideStatus(room.pin));
            if (typeof callback === 'function') {
                callback({
                    success: true,
                    authMethod: 'account',
                    user: tokenUser,
                    room: { pin: room.pin, name: room.name, theme: room.theme, displayKey: room.displayKey }
                });
            }
            return;
        }

        // Layer 2: Room password authentication
        const result = roomManager.verifyAdmin(pin, pass);
        if (result.success) {
            socket.isAdmin = true;
            if (tokenUser) socket.authUser = tokenUser;
            socket.join(result.room.pin);
            socket.currentRoomPin = result.room.pin;
            if (result.room.connectedClients) result.room.connectedClients.add(socket.id);
            emitToSocketFiltered(socket, 'updateState', result.room.gameState || gameState);
            socket.emit('ppt-status', roomManager.getSlideStatus(result.room.pin));
            if (typeof callback === 'function') {
                callback({
                    success: true,
                    authMethod: 'room_password',
                    room: {
                        pin: result.room.pin,
                        name: result.room.name,
                        theme: result.room.theme,
                        displayKey: result.room.displayKey
                    }
                });
            }
            return;
        }
        if (typeof callback === 'function') callback(result);
    });

    socket.on('mcLogin', async (data, callback) => {
        let pin = '';
        let pass = '';
        let authToken = '';
        const masterPass = process.env.MASTER_ADMIN_PASSWORD;
        const isMasterPass = (p) => Boolean(masterPass && masterPass.length > 0 && p === masterPass);
        if (typeof data === 'string') {
            pass = data;
            if (pass === ADMIN_PIN || isMasterPass(pass)) {
                socket.isMC = true;
                emitToSocketFiltered(socket, 'updateState', gameState);
                if (typeof callback === 'function') callback({ success: true });
                return;
            }
        } else if (data && typeof data === 'object') {
            pin = (data.pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
            pass = data.password || '';
            authToken = data.authToken || '';
        }

        if (process.env.IS_DESKTOP_APP === 'true' && pass === ADMIN_PIN) {
            socket.isMC = true;
            emitToSocketFiltered(socket, 'updateState', gameState);
            if (typeof callback === 'function') callback({ success: true });
            return;
        }

        const room = pin ? await getOrRestoreRoom(pin) : null;
        const tokenUser = authToken ? userManager.verifyToken(authToken) : null;
        if (room && tokenUser && roomManager.canUserManageRoom(room, tokenUser)) {
            socket.isMC = true;
            socket.authUser = tokenUser;
            socket.join(room.pin);
            socket.currentRoomPin = room.pin;
            if (room.connectedClients) room.connectedClients.add(socket.id);
            emitToSocketFiltered(socket, 'updateState', room.gameState || gameState);
            socket.emit('ppt-status', roomManager.getSlideStatus(room.pin));
            if (typeof callback === 'function') callback({ success: true, authMethod: 'account', room: { pin: room.pin, name: room.name, theme: room.theme } });
            return;
        }

        const result = roomManager.verifyMC(pin, pass);
        if (result.success) {
            socket.isMC = true;
            socket.join(result.room.pin);
            socket.currentRoomPin = result.room.pin;
            if (result.room.connectedClients) result.room.connectedClients.add(socket.id);
            emitToSocketFiltered(socket, 'updateState', result.room.gameState || gameState);
            socket.emit('ppt-status', roomManager.getSlideStatus(result.room.pin));
            if (typeof callback === 'function') callback({ success: true, authMethod: 'room_password', room: { pin: result.room.pin, name: result.room.name, theme: result.room.theme } });
            return;
        }
        if (typeof callback === 'function') callback(result);
    });

    // Danh sách các event MC được phép gọi
    const mcAllowedEvents = [
        'correctMainTeam', 'startBuzzer', 'correctBuzzedTeam', 'wrongBuzzedTeam',
        'startCountdown', 'playSound', 'closeQuestion', 'timer-action', 'stop-timer',
        'round1:timer', 'round1:update', 'change-round',
        'ppt-next', 'ppt-prev', 'ppt-jump', 'ppt-sync', 'ppt-switch-deck', 'ppt-save-notes',
        'audioPlayBgm', 'audioStopBgm', 'audioSetConfig', 'audioStopAll', 'audioPlayCustomSfx', 'audioStopSfx',
        'playRoundIntro', 'stopRoundIntro', 'playVideo', 'closeVideo',
        'tieBreakStartTimer', 'tieBreakPauseTimer', 'tieBreakResetTimer', 'tieBreakJudgeCorrect', 'tieBreakJudgeWrong'
    ];

    socket.use(([event, ...args], next) => {
        const publicEvents = [
            'joinRoom', 'adminLogin', 'mcLogin', 'verifyRoomPIN', 'claimTeam', 'releaseTeam',
            'buzz', 'getSystemFonts', 'get-state', 'requestState', 'getDeviceStatus',
            'ppt-sync', 'disconnect', 'antiCheatViolation', 'secretExitRequest',
            'audioSfxEnded', 'roundIntroEnded'
        ];
        if (publicEvents.includes(event)) return next();
        if (socket.isAdmin) return next();
        if (socket.isMC && mcAllowedEvents.includes(event)) return next();
        return next(new Error('Unauthorized: Bạn chưa đăng nhập Quản Trị Viên!'));
    });

    function markSfxPlaying(socket, key) {
        if (!key) return;
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!Array.isArray(state.audioConsole.activeSfx)) state.audioConsole.activeSfx = [];
        let changed = false;
        if (typeof key === 'string' && key.startsWith('vip_intro_')) {
            const before = state.audioConsole.activeSfx.length;
            state.audioConsole.activeSfx = state.audioConsole.activeSfx.filter(k => !(typeof k === 'string' && k.startsWith('vip_intro_') && k !== key));
            if (state.audioConsole.activeSfx.length !== before) changed = true;
        }
        if (!state.audioConsole.activeSfx.includes(key)) {
            state.audioConsole.activeSfx.push(key);
            changed = true;
        }
        if (changed) broadcastState(socket);
    }

    function clearSfxPlaying(socket, key) {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!Array.isArray(state.audioConsole.activeSfx)) state.audioConsole.activeSfx = [];
        const before = state.audioConsole.activeSfx.length;
        state.audioConsole.activeSfx = key ? state.audioConsole.activeSfx.filter(k => k !== key) : [];
        if (state.audioConsole.activeSfx.length !== before) broadcastState(socket);
    }

    socket.on('playSound', (sound) => {
        if (typeof sound === 'string' && sound) markSfxPlaying(socket, sound);
        playSoundInRoom(socket, sound);
    });

    // =========================================================================
    // BROADCAST AUDIO STUDIO SOCKET CONTROLS (BGM / SFX / DUCKING / STOP ALL)
    // =========================================================================
    function emitAudioCommand(sock, cmdPayload) {
        emitToRoomReliable(sock, 'audio:command', cmdPayload);
    }

    socket.on('audioPlayBgm', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!data || (!data.url && !data.id)) return;
        const url = data.url || ('/sounds/' + data.id + '.mp3');
        state.audioConsole.bgmId = data.id || url;
        state.audioConsole.bgmUrl = url;
        state.audioConsole.bgmName = data.name || data.id || 'Nhạc nền';
        state.audioConsole.bgmPlaying = true;
        if (data.loop !== undefined) state.audioConsole.bgmLoop = Boolean(data.loop);
        emitAudioCommand(socket, {
            action: 'playBgm',
            id: state.audioConsole.bgmId,
            url: state.audioConsole.bgmUrl,
            name: state.audioConsole.bgmName,
            loop: state.audioConsole.bgmLoop,
            volume: state.audioConsole.bgmVolume,
            fadeMs: typeof data.fadeMs === 'number' ? data.fadeMs : 900
        });
        broadcastState(socket);
    });

    socket.on('audioStopBgm', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        state.audioConsole.bgmPlaying = false;
        emitAudioCommand(socket, {
            action: 'stopBgm',
            fadeMs: (data && typeof data.fadeMs === 'number') ? data.fadeMs : 900
        });
        broadcastState(socket);
    });

    socket.on('audioPlayCustomSfx', (data) => {
        if (!data || !data.url) return;
        const sfxKey = data.key || data.id || data.url;
        markSfxPlaying(socket, sfxKey);
        emitAudioCommand(socket, {
            action: 'playSfxUrl',
            key: sfxKey,
            url: data.url,
            name: data.name || 'Custom SFX'
        });
    });

    socket.on('audioStopSfx', (data) => {
        const key = (typeof data === 'string') ? data : (data && (data.key || data.id || data.url)) || null;
        clearSfxPlaying(socket, key);
        emitAudioCommand(socket, { action: 'stopSfx', key });
    });

    socket.on('audioSfxEnded', (data) => {
        const key = (typeof data === 'string') ? data : (data && (data.key || data.id)) || null;
        if (key) clearSfxPlaying(socket, key);
    });

    socket.on('audioSetConfig', (cfg) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!cfg || typeof cfg !== 'object') return;
        if (typeof cfg.bgmVolume === 'number') state.audioConsole.bgmVolume = Math.max(0, Math.min(1, cfg.bgmVolume));
        if (typeof cfg.sfxVolume === 'number') state.audioConsole.sfxVolume = Math.max(0, Math.min(1, cfg.sfxVolume));
        if (typeof cfg.autoDuck === 'boolean') state.audioConsole.autoDuck = cfg.autoDuck;
        if (typeof cfg.muted === 'boolean') state.audioConsole.muted = cfg.muted;
        if (typeof cfg.bgmLoop === 'boolean') state.audioConsole.bgmLoop = cfg.bgmLoop;
        emitAudioCommand(socket, { action: 'setConfig', config: state.audioConsole });
        broadcastState(socket);
    });

    socket.on('audioStopAll', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        state.audioConsole.bgmPlaying = false;
        state.audioConsole.activeSfx = [];
        state.activeIntro = null;
        state.activeVideoUrl = null;
        emitAudioCommand(socket, { action: 'stopAll' });
        emitToRoomReliable(socket, 'stopCountdown');
        emitToRoomReliable(socket, 'stopRoundIntro');
        emitToRoomReliable(socket, 'closeVideo');
        broadcastState(socket);
    });

    // =========================================================================
    // HỆ THỐNG CÂU HỎI PHỤ (TIE-BREAKER — KHÔNG GIỚI HẠN SỐ CÂU)
    // =========================================================================
    socket.on('tieBreakEnter', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        clearTieBreakTimerForRoom(roomPin);
        resetBuzzerState(state);

        const tb = state.tieBreak;
        tb.active = true;
        tb.timerRunning = false;
        tb.timerEndTime = null;
        tb.remainingMs = tb.durationMs || 15000;
        tb.eliminatedTeamIds = [];
        tb.winnerTeamId = null;

        if (data && Array.isArray(data.eligibleTeamIds) && data.eligibleTeamIds.length > 0) {
            tb.eligibleTeamIds = data.eligibleTeamIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n) && n > 0);
        } else if (Array.isArray(state.teams) && state.teams.length > 0) {
            const maxScore = Math.max(...state.teams.map(t => Number(t.score) || 0));
            const tiedLeaders = state.teams.filter(t => (Number(t.score) || 0) === maxScore).map(t => t.id);
            tb.eligibleTeamIds = tiedLeaders.length >= 2 ? tiedLeaders : state.teams.map(t => t.id);
        }

        state.isGridVisibleOnOverlay = false;
        state.lockedPackage = null;
        state.pendingPackage = null;
        state.hopeStarPendingNext = false;
        state.currentQuestion = {
            active: false, resolved: false, isTieBreak: true, tieBreakNumber: tb.questionNumber || 0,
            points: 0, mainTeamId: null, isHopeStar: false, deductedFromMain: false,
            text: "", answer: "", idx: null, isHidden: true
        };
        if (roomPin) io.to(roomPin).emit('stopCountdown');
        else io.emit('stopCountdown');
        broadcastState(socket);
        // Không tự động phát âm thanh mở đầu khi chuyển sang phần Câu hỏi phụ
        // (KTV vẫn có thể chủ động bấm nút "Nhạc chuyển vòng" trên thanh công cụ nếu muốn).
    });

    socket.on('tieBreakResetTimer', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        clearAllTieBreakAsyncTimers(roomPin);
        clearRoomBuzzerTiming(roomPin);
        state.tieBreak.timerRunning = false;
        state.tieBreak.timerEndTime = null;
        state.tieBreak.remainingMs = state.tieBreak.durationMs || 15000;
        state.tieBreak.eliminatedTeamIds = [];
        state.tieBreak.winnerTeamId = null;
        state.buzzedTeam = null;
        state.pendingBuzzerTeam = null;
        state.buzzTimes = {};
        state.wrongBuzzes = [];
        state.isBuzzerLocked = true;
        if (state.currentQuestion) state.currentQuestion.resolved = false;
        if (roomPin) {
            io.to(roomPin).emit('stopCountdown');
            io.to(roomPin).emit('lockBuzzer');
        } else {
            io.emit('stopCountdown');
            io.emit('lockBuzzer');
        }
        broadcastState(socket);
    });

    socket.on('tieBreakResetDefaultBank', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        state.tieBreak.questions = cloneDefaultTieBreakQuestions();
        state.tieBreak.defaultBankSeeded = true;
        state.tieBreak.questionNumber = 0;
        broadcastState(socket);
    });

    socket.on('tieBreakConfigure', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!data || typeof data !== 'object') return;
        const tb = state.tieBreak;
        if (typeof data.active === 'boolean') {
            tb.active = data.active;
            if (tb.active) {
                state.isGridVisibleOnOverlay = false;
                state.lockedPackage = null;
                state.pendingPackage = null;
                state.hopeStarPendingNext = false;
            }
        }
        if (Array.isArray(data.eligibleTeamIds)) {
            tb.eligibleTeamIds = data.eligibleTeamIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n) && n > 0);
        }
        if (typeof data.durationSec === 'number' && data.durationSec >= 5 && data.durationSec <= 60) {
            tb.durationMs = Math.round(data.durationSec * 1000);
            if (!tb.timerRunning) tb.remainingMs = tb.durationMs;
        }
        if (typeof data.awardPoints === 'number' && data.awardPoints >= 0) {
            tb.awardPoints = Math.round(data.awardPoints);
        }
        if (Array.isArray(data.questions)) {
            tb.defaultBankSeeded = true;
            tb.questions = data.questions.map(item => ({
                q: String(item.q || '').trim(),
                a: String(item.a || '').trim(),
                topic: String(item.topic || 'Chung kết').trim(),
                vid: String(item.vid || '').trim(),
                used: Boolean(item.used)
            })).filter(item => item.q.length > 0);
        }
        broadcastState(socket);
    });

    socket.on('tieBreakOpenQuestion', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        clearAllTieBreakAsyncTimers(roomPin);
        resetBuzzerState(state, roomPin);

        const tb = state.tieBreak;
        tb.active = true;
        if (Array.isArray(data && data.eligibleTeamIds) && data.eligibleTeamIds.length > 0) {
            tb.eligibleTeamIds = data.eligibleTeamIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n) && n > 0);
        }
        if (tb.eligibleTeamIds.length === 0 && Array.isArray(state.teams)) {
            tb.eligibleTeamIds = state.teams.map(t => t.id);
        }
        if (data && typeof data.durationSec === 'number' && data.durationSec >= 5) {
            tb.durationMs = Math.round(data.durationSec * 1000);
        }
        tb.eliminatedTeamIds = [];
        tb.winnerTeamId = null;
        tb.timerRunning = false;
        tb.timerEndTime = null;
        tb.remainingMs = tb.durationMs || 15000;
        tb.questionNumber = (data && typeof data.questionNumber === 'number' && data.questionNumber > 0)
            ? data.questionNumber
            : ((tb.questionNumber || 0) + 1);

        let qText = (data && data.text) ? String(data.text) : '';
        let qAns = (data && data.answer) ? String(data.answer) : '';
        let qVid = (data && data.vid) ? String(data.vid) : '';
        if (data && typeof data.qIdx === 'number' && tb.questions[data.qIdx]) {
            const item = tb.questions[data.qIdx];
            item.used = true;
            if (!qText) qText = item.q;
            if (!qAns) qAns = item.a;
            if (!qVid) qVid = item.vid || '';
        }

        state.isGridVisibleOnOverlay = false;
        state.lockedPackage = null;
        state.pendingPackage = null;
        state.hopeStarPendingNext = false;
        state.currentQuestion = {
            active: true,
            resolved: false,
            isTieBreak: true,
            tieBreakNumber: tb.questionNumber,
            points: tb.awardPoints || 0,
            mainTeamId: null,
            isHopeStar: false,
            deductedFromMain: false,
            text: qText,
            answer: qAns,
            vid: qVid,
            idx: (data && typeof data.qIdx === 'number') ? data.qIdx : null,
            isHidden: false
        };

        if (roomPin) io.to(roomPin).emit('stopCountdown');
        else io.emit('stopCountdown');
        broadcastState(socket);
        playSoundInRoom(socket, 'open_question');
    });

    function runStartOrResumeTieBreakTimer(socket, state) {
        ensureTurnRuleArrays(state);
        const tb = state.tieBreak;
        if (!tb.active || !state.currentQuestion || !state.currentQuestion.active) return;
        // TM3.A: Không cho bấm Chạy tiếp khi đang có đội giành quyền chờ chấm, đang so phản xạ buzzerDelayMs, hoặc đang chạy
        if (state.buzzedTeam != null || state.pendingBuzzerTeam != null || tb.timerRunning) return;

        const roomPin = (socket && socket.currentRoomPin) || state.roomPIN || null;
        clearAllTieBreakAsyncTimers(roomPin);

        const totalMs = tb.durationMs || 15000;
        let remMs;
        if (state.currentQuestion.resolved) {
            state.currentQuestion.resolved = false;
            tb.winnerTeamId = null;
            remMs = totalMs;
        } else if (typeof tb.remainingMs === 'number') {
            // Đã hết giờ thực sự (<= 10ms): tuyệt đối không lẳng lặng reset về 15s (phải bấm Đặt lại 15s tường minh)
            if (tb.remainingMs <= 10) return;
            remMs = Math.max(10, Math.min(totalMs, Math.round(tb.remainingMs)));
        } else {
            remMs = totalMs;
        }
        const elapsedMs = Math.max(0, totalMs - remMs);
        const isFreshStart = elapsedMs <= 10;
        const nowServer = Date.now();

        tb.remainingMs = remMs;
        tb.timerRunning = true;
        tb.timerEndTime = nowServer + remMs;

        state.buzzedTeam = null;
        state.pendingBuzzerTeam = null;
        state.isBuzzerLocked = false;
        // Đồng bộ mốc chuẩn theo đồng hồ tổng 15s (không reset về 0 khi chạy tiếp sau đội bấm sai!)
        state.buzzerUnlockTime = nowServer - elapsedMs;
        state.buzzToken = require('crypto').randomUUID();
        if (isFreshStart || !state.buzzTimes || typeof state.buzzTimes !== 'object') {
            state.buzzTimes = {};
            state.wrongBuzzes = [];
        } else {
            // Xóa buzzTimes của các đội CHƯA bị loại để đội từng bấm chậm ở lượt trước vẫn bấm lại được ngay khi Chạy tiếp!
            const elimSet = new Set((tb.eliminatedTeamIds || []).map(Number));
            for (const tidKey of Object.keys(state.buzzTimes)) {
                if (!elimSet.has(Number(tidKey))) {
                    delete state.buzzTimes[tidKey];
                }
            }
        }
        // Grace window 250ms ở 0.1s cuối cùng cho tín hiệu hợp lệ có verifiedMs <= totalMs
        initRoomBuzzerTiming(roomPin, {
            baseElapsedMs: elapsedMs,
            totalMs: totalMs,
            isTieBreak: true,
            graceUntil: nowServer + remMs + 250
        });

        const verTbOpen = bumpStateVersion(state);
        const tbPayload = {
            remainingMs: remMs,
            totalMs: totalMs,
            elapsedMs: elapsedMs,
            progress: Math.max(0, Math.min(1, elapsedMs / totalMs)),
            serverNow: nowServer,
            duration: remMs / 1000,
            isTieBreak: true,
            eligibleTeamIds: tb.eligibleTeamIds,
            eliminatedTeamIds: tb.eliminatedTeamIds,
            buzzToken: state.buzzToken,
            stateVersion: verTbOpen
        };

        emitToRoomReliable(socket, 'openBuzzer', tbPayload, roomPin);
        emitToRoomReliable(socket, 'startTieBreakCountdown', tbPayload, roomPin);
        broadcastState(socket, 'updateState', state, true);

        const key = roomPin || '__DEFAULT__';
        roomTieBreakTimers.set(key, setTimeout(() => {
            roomTieBreakTimers.delete(key);
            if (!state.tieBreak || !state.tieBreak.timerRunning) return;
            if (state.pendingBuzzerTeam != null || state.buzzedTeam != null) return;
            state.tieBreak.timerRunning = false;
            state.tieBreak.timerEndTime = null;
            state.tieBreak.remainingMs = 0;
            state.isBuzzerLocked = true;
            const verTbLock = bumpStateVersion(state);
            emitToRoomReliable(null, 'pauseCountdown', {
                isTieBreak: true,
                remainingMs: 0,
                totalMs: totalMs,
                elapsedMs: totalMs,
                progress: 1,
                serverNow: Date.now()
            }, roomPin);
            emitToRoomReliable(null, 'lockBuzzer', { pin: roomPin, stateVersion: verTbLock }, roomPin);
            broadcastState(null, 'updateState', state, true);
        }, remMs));
    }

    socket.on('tieBreakStartTimer', () => {
        const state = getActiveState(socket);
        runStartOrResumeTieBreakTimer(socket, state);
    });

    socket.on('tieBreakUpdateQuestion', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!data || typeof data.index !== 'number') return;
        const item = state.tieBreak.questions[data.index];
        if (!item) return;
        if (typeof data.q === 'string' && data.q.trim()) item.q = data.q.trim();
        if (typeof data.a === 'string') item.a = data.a.trim();
        if (typeof data.topic === 'string') item.topic = data.topic.trim() || 'Câu hỏi phụ';
        broadcastState(socket);
    });

    socket.on('tieBreakImportQuestions', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!data || !Array.isArray(data.items) || data.items.length === 0) return;
        const cleaned = data.items
            .filter(it => it && typeof it.q === 'string' && it.q.trim())
            .map(it => ({
                q: it.q.trim(),
                a: typeof it.a === 'string' ? it.a.trim() : '',
                topic: typeof it.topic === 'string' && it.topic.trim() ? it.topic.trim() : 'Nhập ngoài',
                used: false
            }));
        if (cleaned.length === 0) return;
        if (data.replace) {
            state.tieBreak.questions = cleaned;
        } else {
            state.tieBreak.questions.push(...cleaned);
        }
        broadcastState(socket);
    });

    socket.on('tieBreakPauseTimer', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        pauseTieBreakTimerForRoom(roomPin, state);
        clearRoomBuzzerDelayTimer(roomPin);
        state.pendingBuzzerTeam = null;
        state.isBuzzerLocked = true;
        const pausePayload = makeTieBreakPausePayload(state);
        if (roomPin) {
            io.to(roomPin).emit('pauseCountdown', pausePayload);
            io.to(roomPin).emit('lockBuzzer');
        } else {
            io.emit('pauseCountdown', pausePayload);
            io.emit('lockBuzzer');
        }
        broadcastState(socket);
    });

    socket.on('tieBreakJudgeCorrect', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const tb = state.tieBreak;
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        const winnerId = state.buzzedTeam;
        // Chống double-click cộng điểm 2 lần!
        if (!winnerId || tb.winnerTeamId != null || (state.currentQuestion && state.currentQuestion.resolved)) return;
        clearAllTieBreakAsyncTimers(roomPin);
        pauseTieBreakTimerForRoom(roomPin, state);
        state.pendingBuzzerTeam = null;

        tb.winnerTeamId = winnerId;
        state.isBuzzerLocked = true;
        if (state.currentQuestion) state.currentQuestion.resolved = true;

        const buzzMs = (state.buzzTimes && state.buzzTimes[winnerId] != null) ? Number(state.buzzTimes[winnerId]) : null;
        const tbSnap = buildQuestionSnapshot(state, state.currentQuestion);
        if (tb.awardPoints > 0) {
            const tObj = (state.teams || []).find(t => Number(t.id) === Number(winnerId));
            if (tObj) {
                tObj.score += tb.awardPoints;
                appendScoreLog(state, {
                    teamId: tObj.id,
                    teamName: tObj.name,
                    delta: tb.awardPoints,
                    scoreAfter: tObj.score,
                    reason: `Thắng Câu hỏi phụ #${tb.questionNumber || 1}`,
                    category: 'tiebreak_win',
                    round: 'Câu hỏi phụ',
                    buzzTimeMs: buzzMs,
                    questionMeta: tbSnap
                });
            }
        } else {
            appendScoreLog(state, {
                teamId: winnerId,
                delta: 0,
                reason: `Thắng Câu hỏi phụ #${tb.questionNumber || 1} (Phân hạng)`,
                category: 'tiebreak_win',
                round: 'Câu hỏi phụ',
                buzzTimeMs: buzzMs,
                questionMeta: tbSnap
            });
        }
        upsertMatchLedger(state, {
            isTieBreak: true,
            round: 'Câu hỏi phụ',
            questionMeta: tbSnap,
            stealTeamId: winnerId,
            stealResult: 'correct',
            stealDelta: tb.awardPoints || 0,
            buzzTimeMs: buzzMs
        });
        broadcastState(socket);
        playSoundInRoom(socket, 'correct');
    });

    socket.on('tieBreakJudgeWrong', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const tb = state.tieBreak;
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        const wrongId = state.buzzedTeam;
        // Idempotent guard: chỉ chấm sai khi thực sự có đội đang giữ chuông
        if (!wrongId) return;
        clearAllTieBreakAsyncTimers(roomPin);
        pauseTieBreakTimerForRoom(roomPin, state);
        state.pendingBuzzerTeam = null;

        if (!tb.eliminatedTeamIds.includes(Number(wrongId))) {
            tb.eliminatedTeamIds.push(Number(wrongId));
        }
        if (!Array.isArray(state.wrongBuzzes)) state.wrongBuzzes = [];
        if (!state.wrongBuzzes.includes(Number(wrongId))) state.wrongBuzzes.push(Number(wrongId));
        const wrongBuzzMs = (state.buzzTimes && state.buzzTimes[wrongId] != null) ? Number(state.buzzTimes[wrongId]) : null;
        const tbWrongSnap = buildQuestionSnapshot(state, state.currentQuestion);
        upsertMatchLedger(state, {
            isTieBreak: true,
            round: 'Câu hỏi phụ',
            questionMeta: tbWrongSnap,
            addTieBreakWrong: {
                teamId: Number(wrongId),
                teamName: getTeamNameById(state, wrongId),
                buzzTimeMs: wrongBuzzMs != null ? Math.round(wrongBuzzMs) : null
            }
        });
        appendScoreLog(state, {
            teamId: wrongId,
            delta: 0,
            reason: `Câu hỏi phụ #${tb.questionNumber || 1} — Trả lời SAI (bị loại khỏi câu này)`,
            category: 'tiebreak_wrong',
            round: 'Câu hỏi phụ',
            buzzTimeMs: wrongBuzzMs,
            questionMeta: tbWrongSnap
        });
        state.buzzedTeam = null;
        state.isBuzzerLocked = true;
        broadcastState(socket);
        playSoundInRoom(socket, 'wrong');

        // Nếu Admin bấm "Sai & Chạy tiếp" và vẫn còn đội đủ điều kiện & còn > 10ms -> tự chạy tiếp sau 850ms (có lưu handle để hủy sạch khi chuyển câu/pause/thoát!)
        const remainingElig = tb.eligibleTeamIds.filter(id => !tb.eliminatedTeamIds.includes(Number(id)));
        if (data && data.autoResume && remainingElig.length > 0 && tb.remainingMs > 10) {
            const key = roomPin || '__DEFAULT__';
            const expectedQNum = tb.questionNumber;
            roomTieBreakAutoResumeTimers.set(key, setTimeout(() => {
                roomTieBreakAutoResumeTimers.delete(key);
                if (state.tieBreak && state.tieBreak.active && state.tieBreak.questionNumber === expectedQNum && state.buzzedTeam === null && state.pendingBuzzerTeam === null && !state.tieBreak.timerRunning && state.currentQuestion && state.currentQuestion.active && !state.currentQuestion.resolved) {
                    runStartOrResumeTieBreakTimer(socket, state);
                }
            }, 850));
        }
    });

    socket.on('tieBreakExit', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        const roomPin = socket.currentRoomPin || state.roomPIN || null;
        clearAllTieBreakAsyncTimers(roomPin);
        resetBuzzerState(state, roomPin);

        state.tieBreak.active = false;
        state.tieBreak.timerRunning = false;
        state.tieBreak.timerEndTime = null;
        state.tieBreak.eliminatedTeamIds = [];
        state.tieBreak.winnerTeamId = null;
        state.currentQuestion = {
            active: false, resolved: false, points: 0, mainTeamId: null,
            isHopeStar: false, deductedFromMain: false, text: "", answer: "", idx: null, isHidden: true
        };
        if (roomPin) io.to(roomPin).emit('stopCountdown');
        else io.emit('stopCountdown');
        broadcastState(socket);
    });

    if (process.env.IS_DESKTOP_APP === 'true') {
        socket.emit('updateState', gameState);
        if (gameState.timerConfig) socket.emit('timer-config-updated', gameState.timerConfig);
    }
    socket.emit('serverIPs', getLocalIPs());
    if (global.activeTunnel) socket.emit('publicLinkResult', { success: true, url: global.activeTunnel.url });
    console.log('[SERVER] Socket connected:', socket.id);

    // Allow clients to request current state (for late-connecting listeners)
    socket.on('get-state', () => {
        if (socket.currentRoomPin) {
            const room = roomManager.getRoom(socket.currentRoomPin);
            if (room) { emitToSocketFiltered(socket, 'updateState', room.gameState); return; }
        }
        socket.emit('updateState', gameState);
    });

    socket.on('requestState', () => {
        if (socket.currentRoomPin) {
            const room = roomManager.getRoom(socket.currentRoomPin);
            if (room) { emitToSocketFiltered(socket, 'updateState', room.gameState); return; }
        }
        socket.emit('updateState', gameState);
    });

    // --- THÍ SINH: Chọn đội ---
    socket.on('claimTeam', async (data, callback) => {
        // Accept pin from payload as fallback (race condition: HTTP prefetch faster than WebSocket joinRoom)
        let pin = socket.currentRoomPin;
        if (!pin && data && data.pin) {
            const fallbackPin = (data.pin || '').toString().trim().replace(/\D/g, '').padStart(6, '0');
            let fallbackRoom = roomManager.getRoom(fallbackPin);
            if (!fallbackRoom) {
                try {
                    await loadRoomsFromCloud();
                    fallbackRoom = roomManager.getRoom(fallbackPin);
                } catch (e) {
                    console.error('[ClaimTeam] Cloud restore error:', e.message);
                }
            }
            if (fallbackRoom) {
                // Auto-join the socket to this room
                socket.join(fallbackPin);
                socket.currentRoomPin = fallbackPin;
                if (fallbackRoom.connectedClients) fallbackRoom.connectedClients.add(socket.id);
                pin = fallbackPin;
                console.log('[ClaimTeam] Auto-joined socket', socket.id, 'to room', pin, '(race condition recovery)');
            }
        }
        if (!pin) {
            if (typeof callback === 'function') callback({ success: false, message: 'Phòng không tồn tại hoặc chưa tham gia phòng!' });
            return;
        }
        let room = roomManager.getRoom(pin);
        if (!room) {
            try {
                await loadRoomsFromCloud();
                room = roomManager.getRoom(pin);
            } catch (e) {}
        }
        if (!room) {
            if (typeof callback === 'function') callback({ success: false, message: 'Phòng không tồn tại hoặc đã đóng!' });
            return;
        }
        const state = room.gameState;
        const teamId = parseInt(data.teamId);
        const clientId = data.clientId;

        if (!state.claimedTeams) state.claimedTeams = {};

        // Kiểm tra đội này đã bị người khác chọn chưa
        const existing = state.claimedTeams[teamId];
        if (existing) {
            const existingSocket = io.sockets.sockets.get(existing.socketId);
            const isOnline = existingSocket && existingSocket.connected;
            const isSameClient = existing.clientId && clientId && existing.clientId === clientId;
            if (!isSameClient) {
                if (isOnline || !existing.disconnectedAt || (Date.now() - existing.disconnectedAt < 60000)) {
                    if (typeof callback === 'function') callback({ success: false, message: 'Đội này đã có thí sinh khác chọn trên thiết bị khác!' });
                    socket.emit('claimError', { message: 'Đội này đã có thí sinh khác chọn trên thiết bị khác! Vui lòng chọn đội khác.' });
                    return;
                }
            }
        }

        // Đăng ký đội cho socket này
        state.claimedTeams[teamId] = { socketId: socket.id, clientId: clientId, teamId: teamId };
        socket.teamId = teamId;
        socket.clientId = clientId;

        if (typeof callback === 'function') callback({ success: true, teamId: teamId });
        broadcastState(socket);
        scheduleSaveRooms(2000);
    });

    // --- ADMIN: Giải phóng thiết bị thí sinh ---
    socket.on('releaseTeam', (teamId) => {
        const pin = socket.currentRoomPin;
        if (!pin) return;
        const room = roomManager.getRoom(pin);
        if (!room) return;
        const state = room.gameState;
        if (!state.claimedTeams) return;

        const claim = state.claimedTeams[teamId];
        if (claim) {
            const targetSocket = io.sockets.sockets.get(claim.socketId);
            if (targetSocket) targetSocket.emit('teamReleased', { teamId: teamId });
        }
        delete state.claimedTeams[teamId];
        broadcastState(socket);
        scheduleSaveRooms(2000);
    });

    // Mở phòng / Đóng phòng (cô lập theo từng phòng)
    socket.on('toggleRoom', (isOpen, pin) => {
        const state = getActiveState(socket);
        state.isRoomOpen = !!isOpen;
        if (socket.currentRoomPin) {
            state.roomPIN = socket.currentRoomPin;
        } else if (isOpen) {
            state.roomPIN = pin || Math.floor(100000 + Math.random() * 900000).toString();
        }
        if (!isOpen) {
            state.claimedTeams = {};
        }
        broadcastState(socket);
    });

    // Tạo Server Public
    socket.on('startPublicServer', (data) => {
        startFixedTunnel(socket, data);
    });

    socket.on('toggleQRCode', () => {
        if (socket.currentRoomPin) {
            io.to(socket.currentRoomPin).emit('toggleQRCode');
        } else {
            io.emit('toggleQRCode');
        }
    });

    // --- ADMIN: Đặt tên đội & trường ---
    socket.on('setTeamNames', (data) => {
        const state = getActiveState(socket);
        // Initialize teams array if missing
        if (!state.teams || !Array.isArray(state.teams)) {
            state.teams = [
                { id: 1, name: 'Đội 1', school: '', score: 0 },
                { id: 2, name: 'Đội 2', school: '', score: 0 },
                { id: 3, name: 'Đội 3', school: '', score: 0 },
                { id: 4, name: 'Đội 4', school: '', score: 0 }
            ];
        }
        data.forEach((item, idx) => {
            if (state.teams[idx]) {
                if (item.name && item.name.trim()) state.teams[idx].name = item.name.trim();
                if (item.school !== undefined) state.teams[idx].school = item.school.trim();
            }
        });
        updateTurnOrder(state);
        broadcastState(socket);
    });

    // --- ADMIN: Bật/Tắt Ngôi sao hy vọng (giới hạn 1 lần/đội) ---
    socket.on('toggleHopeStar', (teamId) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        if (!state.currentQuestion) {
            state.currentQuestion = { active: false, isHopeStar: false, points: 0, isHidden: true, mainTeamId: null };
        }
        var wasOn = Boolean(state.currentQuestion.isHopeStar);

        if (!wasOn) {
            // Đang bật: xác định đội mục tiêu
            let targetTeam = null;
            if (state.lockedPackage && state.lockedPackage.mainTeamId) {
                targetTeam = parseInt(state.lockedPackage.mainTeamId, 10);
            } else if (state.currentQuestion.active && state.currentQuestion.mainTeamId) {
                targetTeam = parseInt(state.currentQuestion.mainTeamId, 10);
            } else {
                const parsed = parseInt(teamId, 10);
                if (!isNaN(parsed) && parsed > 0) {
                    targetTeam = parsed;
                } else if (state.turnOrder && state.turnOrder.length > 0) {
                    targetTeam = state.turnOrder[0];
                }
            }

            if (!targetTeam || isNaN(targetTeam)) {
                emitActionError(socket, '🏁 Tất cả các đội đã hoàn thành lượt thi — không thể bật Ngôi sao Hy vọng!');
                return;
            }
            if (isTeamFinished(state, targetTeam)) {
                const tObj = (state.teams || []).find(t => t.id === targetTeam);
                emitActionError(socket, `⛔ ${tObj ? tObj.name : ('Đội ' + targetTeam)} đã hoàn thành lượt thi!`);
                return;
            }
            if (state.hopeStarUsedTeams.includes(targetTeam)) {
                const tObj = (state.teams || []).find(t => t.id === targetTeam);
                emitActionError(socket, `⭐ ${tObj ? tObj.name : ('Đội ' + targetTeam)} đã dùng Ngôi sao Hy vọng trong lượt này rồi!`);
                return;
            }

            state.currentQuestion.isHopeStar = true;
            state.currentQuestion.mainTeamId = targetTeam;
            // Nếu câu hiện tại chưa mở hoặc đã xong lượt đội chính -> đánh dấu sao đang đặt sẵn cho câu tiếp theo (Q1/Q2/Q3...)!
            state.hopeStarPendingNext = isCurrentQuestionFinishedForMainTeam(state);
            broadcastState(socket);
            playSoundInRoom(socket, 'hope_star');
        } else {
            // Đang tắt (nếu câu chưa chấm thì không tính đã dùng)
            state.currentQuestion.isHopeStar = false;
            state.hopeStarPendingNext = false;
            broadcastState(socket);
        }
    });

        // --- ADMIN: Ép chọn lượt chơi (cho đội chưa chơi) ---
    socket.on('forceTurn', (data) => {
        const state = getActiveState(socket);
        if (!state) return;
        ensureTurnRuleArrays(state);
        let teamId = (typeof data === 'object' && data !== null) ? data.teamId : data;
        teamId = parseInt(teamId);
        if (isNaN(teamId)) return;
        if (isTeamFinished(state, teamId)) {
            const tObj = (state.teams || []).find(t => t.id === teamId);
            emitActionError(socket, `⛔ ${tObj ? tObj.name : ('Đội ' + teamId)} đã chơi xong! Hãy bấm "Mở lại lượt" trước nếu muốn cho thi lại.`);
            return;
        }

        state.forcedTeamId = teamId;
        // Find team in turnOrder and move to front
        let idx = state.turnOrder ? state.turnOrder.indexOf(teamId) : -1;
        if (idx > -1) {
            state.turnOrder.splice(idx, 1);
            state.turnOrder.unshift(teamId);
        } else if (state.teams && state.teams.some(t => t.id === teamId)) {
            if (!state.turnOrder) state.turnOrder = [];
            state.turnOrder.unshift(teamId);
        }

        // Tắt câu hỏi hiện tại và dọn dẹp viền sáng
        if (!state.currentQuestion) {
            state.currentQuestion = { active: false, isHopeStar: false, points: 0, isHidden: true, mainTeamId: null };
        } else {
            state.currentQuestion.active = false;
            state.currentQuestion.mainTeamId = null;
            state.currentQuestion.isHopeStar = false;
        }
        state.isGridVisibleOnOverlay = false;

        broadcastState(socket);
    });

    // --- ADMIN: Đặt câu hỏi (Mode 1) ---
    socket.on('setQuestion', (data) => {
        const state = getActiveState(socket);
        try {
            ensureTurnRuleArrays(state);
            updateTurnOrder(state, true);
            // If mainTeamId is not provided (auto), pick the first unplayed team from turnOrder
            let mainTeamId = parseInt(data && data.mainTeamId, 10);
            if (isNaN(mainTeamId) || mainTeamId <= 0) {
                if (state.turnOrder && state.turnOrder.length > 0) {
                    mainTeamId = state.turnOrder[0];
                } else {
                    emitActionError(socket, '🏁 Tất cả các đội đã hoàn thành lượt thi! Dùng "Mở lại lượt" hoặc "Reset Game" để chơi tiếp.');
                    return;
                }
            }

            if (isTeamFinished(state, mainTeamId)) {
                const tObj = (state.teams || []).find(t => t.id === mainTeamId);
                emitActionError(socket, `⛔ ${tObj ? tObj.name : ('Đội ' + mainTeamId)} đã hoàn thành lượt thi! Không thể mở thêm câu hỏi.`);
                return;
            }

            // If Admin manually selected another unplayed team, promote it to front of turnOrder
            if (state.turnOrder && state.turnOrder[0] !== mainTeamId) {
                state.forcedTeamId = mainTeamId;
                state.turnOrder = [mainTeamId, ...state.turnOrder.filter(id => id !== mainTeamId)];
            }

            const canUseHopeStar = !state.hopeStarUsedTeams.includes(mainTeamId);
            const hopeStarActive = Boolean(state.currentQuestion && state.currentQuestion.isHopeStar && canUseHopeStar);
            state.hopeStarPendingNext = false;

            // Bảo đảm maxVideoPerTeam luôn hợp lệ >= K_min ngay trước khi mở câu
            if (state.settings && state.settings.maxVideoPerTeam !== null && state.settings.maxVideoPerTeam !== undefined) {
                const preCheckM1 = videoQuota.clampMaxVideoPerTeam(
                    state.settings.maxVideoPerTeam,
                    state.questionBank,
                    state.settings.teamCount || (Array.isArray(state.teams) ? state.teams.length : 4),
                    state.settings.questionsPerTeam || 3
                );
                state.videoQuotaStats = preCheckM1.stats;
                if (preCheckM1.clamped) {
                    state.settings.maxVideoPerTeam = preCheckM1.value;
                    emitActionError(socket, `⚠️ Đã tự động nâng định mức video tối đa từ ${preCheckM1.previousValue} lên ${preCheckM1.value} câu/đội cho phù hợp bộ đề!`);
                }
            }

            // Nguyên tắc tối đa K câu video/thí sinh (Mode 1): Hoán đổi ngầm (Silent Swap) + Look-ahead Reservation
            let swapRes = { swapped: false, isVideo: Boolean(data && data.vid && String(data.vid).trim()) };
            if (data.points && data.idx !== undefined && data.idx !== null && data.idx !== -1) {
                swapRes = videoQuota.applySilentSwapForMode1(state, mainTeamId, data.points, data.idx, isTeamFinished);
            }
            const bankSlotObj = (state.questionBank && state.questionBank[String(data.points)] && data.idx !== undefined && data.idx >= 0)
                ? state.questionBank[String(data.points)][data.idx]
                : null;
            const resolvedText = (bankSlotObj && (swapRes.swapped || !data.text)) ? (bankSlotObj.q || "") : (data.text || (bankSlotObj && bankSlotObj.q) || "");
            const resolvedAnswer = (bankSlotObj && (swapRes.swapped || !data.answer)) ? (bankSlotObj.a || "") : (data.answer || (bankSlotObj && bankSlotObj.a) || "");
            const resolvedVid = bankSlotObj ? (bankSlotObj.vid || "") : (data.vid || "");
            const resolvedIsVideo = Boolean(resolvedVid && String(resolvedVid).trim().length > 0);

            state.currentQuestion = {
                active: true,
                resolved: false,
                points: data.points || 0,
                mainTeamId: mainTeamId,
                isHopeStar: hopeStarActive,
                deductedFromMain: false,
                text: resolvedText,
                answer: resolvedAnswer,
                vid: resolvedVid,
                idx: data.idx
            };
            
            // Mark question as played
            if (data.points && data.idx !== undefined && data.idx !== -1) {
                if (!state.playedQuestions[data.points]) state.playedQuestions[data.points] = [];
                if (!state.playedQuestions[data.points].includes(data.idx)) {
                    state.playedQuestions[data.points].push(data.idx);
                }
                
                // Cập nhật lịch sử của đội
                if (!state.teamQuestionHistory) state.teamQuestionHistory = { 1: [], 2: [], 3: [], 4: [] };
                if (!state.teamQuestionHistory[mainTeamId]) state.teamQuestionHistory[mainTeamId] = [];
                let exists = state.teamQuestionHistory[mainTeamId].find(q => q.points == data.points && q.idx == data.idx);
                if (!exists) {
                    state.teamQuestionHistory[mainTeamId].push({ points: data.points, idx: data.idx, mode: 1, isVideo: resolvedIsVideo });
                }
            }
            
            resetBuzzerState(typeof state !== 'undefined' ? state : gameState);
            state.isGridVisibleOnOverlay = false;
            
            broadcastState(socket);
            playSoundInRoom(socket, 'question_open_mode1');
        } catch (err) {
            console.error("Loi server khi setQuestion:", err);
        }
    });

    // --- ADMIN: Chốt gói câu hỏi (Mode 2 & 3) ---
    socket.on('lockPackage', (data) => {
        const state = getActiveState(socket);
        try {
            if (!data) return;
            ensureTurnRuleArrays(state);
            updateTurnOrder(state, true);

            if (state.lockedPackage) {
                emitActionError(socket, '🔒 Đang có gói câu hỏi đã chốt! Hãy hoàn thành hoặc bấm "HUỶ GÓI" trước.');
                return;
            }

            const mode = typeof data.mode === 'string' ? (parseInt(String(data.mode).replace(/\D/g, ''), 10) || 1) : (parseInt(data.mode, 10) || 1);
            let mainTeamId = parseInt(data.mainTeamId, 10);
            if (isNaN(mainTeamId) || mainTeamId <= 0) {
                if (state.turnOrder && state.turnOrder.length > 0) {
                    mainTeamId = state.turnOrder[0];
                } else {
                    emitActionError(socket, '🏁 Tất cả các đội đã hoàn thành lượt thi! Dùng "Mở lại lượt" hoặc "Reset Game" để chơi tiếp.');
                    return;
                }
            }

            if (isTeamFinished(state, mainTeamId)) {
                const tObj = (state.teams || []).find(t => t.id === mainTeamId);
                emitActionError(socket, `⛔ ${tObj ? tObj.name : ('Đội ' + mainTeamId)} đã hoàn thành lượt thi! Không thể chốt thêm gói câu hỏi.`);
                return;
            }

            // If Admin manually selected another unplayed team, promote it to front of turnOrder
            if (state.turnOrder && state.turnOrder[0] !== mainTeamId) {
                state.forcedTeamId = mainTeamId;
                state.turnOrder = [mainTeamId, ...state.turnOrder.filter(id => id !== mainTeamId)];
            }

            // Bảo đảm maxVideoPerTeam luôn >= K_min ngay tại thời điểm chốt gói
            if (state.settings && state.settings.maxVideoPerTeam !== null && state.settings.maxVideoPerTeam !== undefined) {
                const preCheckPkg = videoQuota.clampMaxVideoPerTeam(
                    state.settings.maxVideoPerTeam,
                    state.questionBank,
                    state.settings.teamCount || (Array.isArray(state.teams) ? state.teams.length : 4),
                    state.settings.questionsPerTeam || 3
                );
                state.videoQuotaStats = preCheckPkg.stats;
                if (preCheckPkg.clamped) {
                    state.settings.maxVideoPerTeam = preCheckPkg.value;
                    emitActionError(socket, `⚠️ Đã tự động nâng định mức video tối đa từ ${preCheckPkg.previousValue} lên ${preCheckPkg.value} câu/đội cho phù hợp bộ đề!`);
                }
            }

            let finalPackage = [];
            const lockTimestamp = Date.now();
            const pkgTurnKey = `pkg_${mainTeamId}_${lockTimestamp}`;
            
            if (mode === 2) {
                // Mode 2: data.package is [{points, idx}, ...]
                finalPackage = Array.isArray(data.package) ? data.package : [];
                // Nguyên tắc tối đa K câu video/thí sinh (Mode 2): Hoán đổi ngầm + Look-ahead Reservation trước khi khóa
                videoQuota.applySilentSwapForMode2Package(state, mainTeamId, finalPackage, isTeamFinished, pkgTurnKey);
                // Mode 2: Mark all chosen questions as played immediately
                finalPackage.forEach(q => {
                    if (q && q.points && q.idx !== undefined && q.idx !== -1) {
                        if (!state.playedQuestions[q.points]) state.playedQuestions[q.points] = [];
                        if (!state.playedQuestions[q.points].includes(q.idx)) {
                            state.playedQuestions[q.points].push(q.idx);
                        }
                    }
                });
            } else if (mode === 3) {
                // Mode 3: data.package is [{points, idx}, ...] — Bốc gói tổ hợp theo định mức K video + Look-ahead Reservation
                const pkgArr = Array.isArray(data.package) ? data.package : [];
                finalPackage = videoQuota.drawMode3PackageWithQuota(state, mainTeamId, pkgArr, isTeamFinished);
            }

            state.isGridVisibleOnOverlay = false;
            state.pendingPackage = null;
            state.lockedPackage = {
                mode: mode,
                mainTeamId: mainTeamId,
                questions: finalPackage,
                currentIndex: -1,
                lockedAt: lockTimestamp,
                turnKey: pkgTurnKey
            };
            
            // Lịch sử câu hỏi (kèm cờ isVideo phục vụ bộ đếm định mức)
            if (!state.teamQuestionHistory) state.teamQuestionHistory = { 1: [], 2: [], 3: [], 4: [] };
            if (!state.teamQuestionHistory[mainTeamId]) state.teamQuestionHistory[mainTeamId] = [];
            finalPackage.forEach(q => {
                if (q && q.points && q.idx !== undefined) {
                    const bankItem = (state.questionBank && state.questionBank[String(q.points)] && q.idx >= 0)
                        ? state.questionBank[String(q.points)][q.idx]
                        : null;
                    const itemIsVideo = videoQuota.isVideoQuestion(bankItem);
                    let exists = state.teamQuestionHistory[mainTeamId].find(x => x.points == q.points && x.idx == q.idx);
                    if (!exists) {
                        state.teamQuestionHistory[mainTeamId].push({ points: q.points, idx: q.idx, mode: mode, isVideo: itemIsVideo });
                    }
                }
            });

            state.currentQuestion = {
                active: false,
                resolved: false,
                points: 0,
                mainTeamId: null,
                isHopeStar: false,
                deductedFromMain: false,
                text: "",
                answer: "",
                vid: "",
                idx: -1,
                isHidden: true
            };
            
            broadcastState(socket);
            playSoundInRoom(socket, 'open_question');
            if (socket.currentRoomPin) {
                io.to(socket.currentRoomPin).emit('packageLocked', state.lockedPackage);
            } else {
                io.emit('packageLocked', state.lockedPackage);
            }
        } catch(err) {
            console.error("Lỗi khi lockPackage:", err);
        }
    });

        // --- ADMIN: Chuyển câu trong gói (Mode 2 & 3) ---
    socket.on('nextQuestionInPackage', (data) => {
        try {
            const state = getActiveState(socket);
            ensureTurnRuleArrays(state);
            if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('stopCountdown');
            else io.emit('stopCountdown');
            if (!data) data = {};
            let pkg = state.lockedPackage;

            if (data.cancel) {
                // Hoàn trả các câu chưa mở VÀ hoàn tác LIFO các cặp Silent Swap của lượt này
                if (pkg && Array.isArray(pkg.questions)) {
                    const startReturnIdx = (typeof pkg.currentIndex === 'number' && pkg.currentIndex >= 0) ? (pkg.currentIndex + 1) : 0;
                    const pkgTeamId = pkg.mainTeamId;
                    const revealedSlotsByTier = { '10': new Set(), '20': new Set(), '40': new Set() };
                    for (let i = 0; i < startReturnIdx && i < pkg.questions.length; i++) {
                        const rq = pkg.questions[i];
                        if (rq && rq.points !== undefined && rq.idx !== undefined && rq.idx !== -1 && revealedSlotsByTier[String(rq.points)]) {
                            revealedSlotsByTier[String(rq.points)].add(Number(rq.idx));
                        }
                    }
                    if (pkg.turnKey) {
                        videoQuota.rollbackSwapsForTurn(state, pkg.turnKey, startReturnIdx > 0 ? revealedSlotsByTier : null);
                    }
                    for (let i = startReturnIdx; i < pkg.questions.length; i++) {
                        const q = pkg.questions[i];
                        if (q && q.points !== undefined && q.idx !== undefined && q.idx !== -1) {
                            if (Array.isArray(state.playedQuestions[q.points])) {
                                state.playedQuestions[q.points] = state.playedQuestions[q.points].filter(x => x !== q.idx);
                            }
                            if (pkgTeamId && state.teamQuestionHistory && Array.isArray(state.teamQuestionHistory[pkgTeamId])) {
                                state.teamQuestionHistory[pkgTeamId] = state.teamQuestionHistory[pkgTeamId].filter(
                                    x => !(x.points == q.points && x.idx == q.idx)
                                );
                            }
                        }
                    }
                }
                state.lockedPackage = null;
                state.pendingPackage = null;
                state.isGridVisibleOnOverlay = false;
                state.buzzedTeam = null;
                state.isBuzzerLocked = true;
                clearBuzzerTimeout(typeof state !== 'undefined' ? state : gameState);
                state.currentQuestion = {
                    active: false,
                    resolved: false,
                    points: 0,
                    mainTeamId: null,
                    isHopeStar: false,
                    deductedFromMain: false,
                    text: "",
                    answer: "",
                    idx: null,
                    isHidden: true
                };
                updateTurnOrder(state, true);
                broadcastState(socket);
                return;
            }

            if (!pkg || !Array.isArray(pkg.questions)) return;
            const pkgMainTeamId = parseInt(pkg.mainTeamId || (state.currentQuestion && state.currentQuestion.mainTeamId), 10) || null;

            if (data.revealOnly) {
                if (state.currentQuestion) {
                    state.currentQuestion.isHidden = false;
                    state.currentQuestion.text = data.text || state.currentQuestion.text || "";
                    state.currentQuestion.answer = data.answer || state.currentQuestion.answer || "";
                    state.currentQuestion.vid = data.vid || state.currentQuestion.vid || "";
                    if (pkg.questions[pkg.currentIndex]) {
                        state.currentQuestion.points = pkg.questions[pkg.currentIndex].points;
                    }
                    if (data.isHopeStar !== undefined && pkgMainTeamId && !state.hopeStarUsedTeams.includes(pkgMainTeamId)) {
                        state.currentQuestion.isHopeStar = Boolean(data.isHopeStar);
                    }
                }
                broadcastState(socket);
                return;
            }

            const prevIndex = pkg.currentIndex;
            const wasArmedForNext = Boolean(state.hopeStarPendingNext);
            if (prevIndex >= 0 && pkgMainTeamId !== null) {
                // Chỉ đánh dấu đã dùng cho câu vừa xong nếu sao thuộc về CÂU VỪA XONG (không phải sao vừa đặt sẵn cho câu tiếp theo!)
                if (state.currentQuestion && state.currentQuestion.isHopeStar && !wasArmedForNext) {
                    markHopeStarUsed(state, pkgMainTeamId);
                }
                // Tính chính xác số câu đã hoàn thành trong gói (không bị đếm trùng)
                state.turnStats[pkgMainTeamId] = Math.max(state.turnStats[pkgMainTeamId] || 0, prevIndex + 1);
            }

            pkg.currentIndex++;

            if (pkg.currentIndex < pkg.questions.length) {
                let qData = pkg.questions[pkg.currentIndex] || {};
                const bankItem = (state.questionBank && state.questionBank[String(qData.points)] && qData.idx !== undefined && qData.idx >= 0)
                    ? state.questionBank[String(qData.points)][qData.idx]
                    : null;
                // Ưu tiên tuyệt đối dữ liệu chuẩn trên server (đảm bảo phản ánh đúng câu sau Silent Swap!)
                let qText = bankItem ? (bankItem.q || "") : (data.text || "");
                let qAns = bankItem ? (bankItem.a || "") : (data.answer || "");
                let qVid = bankItem ? (bankItem.vid || "") : (data.vid || "");

                // Giữ nguyên Ngôi sao Hy vọng khi chuyển sang bất kỳ câu nào (Q1, Q2, Q3...) nếu Admin đã bật sẵn trước khi mở câu!
                // Chỉ tắt sao khi câu trước ĐÃ thực sự dùng Ngôi sao (wasArmedForNext === false & đội đã vào hopeStarUsedTeams).
                let hopeStarActive = false;
                if (pkgMainTeamId && !state.hopeStarUsedTeams.includes(pkgMainTeamId)) {
                    if (prevIndex === -1) {
                        hopeStarActive = Boolean(wasArmedForNext || (state.currentQuestion && state.currentQuestion.isHopeStar) || data.isHopeStar);
                    } else if (wasArmedForNext) {
                        hopeStarActive = true;
                    }
                }
                state.hopeStarPendingNext = false;

                state.currentQuestion = {
                    active: true,
                    resolved: false,
                    points: qData.points || 0,
                    mainTeamId: pkgMainTeamId || 1,
                    isHopeStar: hopeStarActive,
                    deductedFromMain: false,
                    text: qText,
                    answer: qAns,
                    vid: qVid,
                    idx: qData.idx,
                    isHidden: false,
                    mode: pkg.mode
                };
                
                state.isGridVisibleOnOverlay = false;
                resetBuzzerState(typeof state !== 'undefined' ? state : gameState);
                broadcastState(socket);
            } else {
                // Hết gói -> kết thúc đúng lượt của đội đang chơi trong gói!
                if (pkgMainTeamId !== null) {
                    markTeamTurnFinished(state, pkgMainTeamId);
                } else {
                    state.lockedPackage = null;
                    state.pendingPackage = null;
                    state.isGridVisibleOnOverlay = false;
                    updateTurnOrder(state, false);
                }
                broadcastState(socket);
                playSoundInRoom(socket, 'finish_turn');
            }
        } catch (err) {
            console.error("Lỗi khi nextQuestionInPackage:", err);
        }
    });

    function countSelectedInPendingPkg(pkg) {
        if (!pkg || typeof pkg !== 'object') return 0;
        const m = parseInt(pkg.mode, 10) || 1;
        if (m === 1) {
            return (pkg.points !== null && pkg.points !== undefined && Number(pkg.idx) >= 0) ? 1 : 0;
        }
        const arr = Array.isArray(pkg.questions) ? pkg.questions : (Array.isArray(pkg.package) ? pkg.package : []);
        return arr.filter(q => q && q.points !== null && q.points !== undefined && (m === 3 || Number(q.idx) >= 0)).length;
    }

    socket.on('syncPendingPackage', (data) => {
        const state = getActiveState(socket);
        const prevCount = countSelectedInPendingPkg(state.pendingPackage);
        if (data && data.mode !== undefined) {
            data.mode = typeof data.mode === 'string' ? (parseInt(String(data.mode).replace(/\D/g, ''), 10) || 1) : (parseInt(data.mode, 10) || 1);
        }
        if (data && (data.mode === 2 || data.mode === 3)) {
            const list = Array.isArray(data.package) ? data.package : (Array.isArray(data.questions) ? data.questions : []);
            data.package = list;
            data.questions = list;
        }
        const nextCount = countSelectedInPendingPkg(data);
        const isDeselectOrClear = (nextCount === 0) || (nextCount < prevCount);
        state.pendingPackage = nextCount === 0 ? null : data;
        broadcastState(socket);
        if (data && data.playSound !== false && !isDeselectOrClear) {
            playSoundInRoom(socket, 'choose_each_question');
        }
    });

    socket.on('setActiveBankSlot', (slotId) => {
        const state = getActiveState(socket);
        const cleanSlot = (slotId && typeof slotId === 'object') ? (slotId.slotId ?? null) : (slotId || null);
        state.activeBankSlot = cleanSlot ? String(cleanSlot) : null;
        if (socket.currentRoomPin) {
            scheduleSaveRooms(150);
        } else {
            saveStateToDiskSync();
        }
        broadcastState(socket);
    });

    // --- ADMIN: Đội chính ĐÚNG ---
    socket.on('correctMainTeam', () => {
        const state = getActiveState(socket);
        if (!state) return;
        let q = state.currentQuestion || {};
        if (!q.active || !q.mainTeamId || q.resolved) return;

        const effectiveHopeStar = Boolean(q.isHopeStar && !state.hopeStarPendingNext);
        const qSnap = buildQuestionSnapshot(state, q);
        if (qSnap) qSnap.isHopeStar = effectiveHopeStar;
        let team = state.teams.find(t => t.id === q.mainTeamId);
        let pts = effectiveHopeStar ? q.points * 2 : q.points;
        if (team) {
            team.score += pts;
            appendScoreLog(state, {
                teamId: team.id,
                teamName: team.name,
                delta: pts,
                scoreAfter: team.score,
                reason: effectiveHopeStar ? "Đội chính ĐÚNG (Ngôi sao hy vọng)" : "Đội chính trả lời ĐÚNG",
                category: 'main_correct',
                round: 'Vòng 2',
                questionMeta: qSnap
            });
        }
        upsertMatchLedger(state, {
            round: 'Vòng 2',
            questionMeta: qSnap,
            mainResult: 'correct',
            mainDelta: pts
        });
        q.resolved = true;
        if (state.lockedPackage && Array.isArray(state.lockedPackage.questions)) {
            const ci = state.lockedPackage.currentIndex;
            if (ci >= 0 && state.lockedPackage.questions[ci]) {
                state.lockedPackage.questions[ci].result = 'correct';
            }
        }
        if (effectiveHopeStar && q.mainTeamId) {
            markHopeStarUsed(state, q.mainTeamId);
        }
        // Giữ q.isHopeStar hiển thị đến khi chuyển câu/đóng câu, nhưng đã đánh dấu đã dùng
        if (state.turnStats && state.turnStats[q.mainTeamId] >= (state.settings.questionsPerTeam || 3)) {
            state.turnOrder = state.turnOrder.filter(id => id !== q.mainTeamId);
        }
        updateTurnOrder(state); // Sort after score change
        broadcastState(socket);
        if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('pauseCountdown');
        else io.emit('pauseCountdown');
        playSoundInRoom(socket, 'correct');
    });

    // --- ADMIN: Đội chính SAI / Mở chuông giành quyền ---
    socket.on('startBuzzer', (data) => {
        let customDuration, pin;
        if (typeof data === 'object' && data !== null) {
            customDuration = data.duration;
            pin = data.pin;
        } else {
            customDuration = data;
        }
        if (pin) {
            const normalizedPin = pin.toString().trim().replace(/\D/g, '').padStart(6, '0');
            if (normalizedPin && normalizedPin !== '000000') {
                socket.currentRoomPin = normalizedPin;
                socket.join(normalizedPin);
            }
        }
        const state = getActiveState(socket);
        if (!state) return;
        const roomPin = socket.currentRoomPin || (state && state.roomPIN) || null;
        if (roomPin && !state.roomPIN) state.roomPIN = roomPin;

        if (!state.currentQuestion) {
            state.currentQuestion = { active: false, points: 10, mainTeamId: null, isHopeStar: false };
        }
        let q = state.currentQuestion;

        const startQSnap = (q && q.active) ? buildQuestionSnapshot(state, q) : null;
        let mainWrongDelta = 0;
        if (q && q.active && q.isHopeStar && !state.hopeStarPendingNext && !q.deductedFromMain) {
            let team = state.teams.find(t => t.id === q.mainTeamId);
            if (team) { 
                team.score -= q.points; 
                if (team.score < 0) team.score = 0; 
                mainWrongDelta = -q.points;
                appendScoreLog(state, {
                    teamId: team.id,
                    teamName: team.name,
                    delta: -q.points,
                    scoreAfter: team.score,
                    reason: "Đội chính SAI (Ngôi sao hy vọng)",
                    category: 'main_wrong',
                    round: 'Vòng 2',
                    questionMeta: startQSnap
                });
            }
            markHopeStarUsed(state, q.mainTeamId);
            q.deductedFromMain = true;
        }
        if (q && q.active && q.mainTeamId) {
            upsertMatchLedger(state, {
                round: 'Vòng 2',
                questionMeta: startQSnap,
                mainResult: 'wrong',
                addMainDelta: mainWrongDelta
            });
        }

        if (state.lockedPackage && Array.isArray(state.lockedPackage.questions)) {
            const ci = state.lockedPackage.currentIndex;
            if (ci >= 0 && state.lockedPackage.questions[ci]) {
                state.lockedPackage.questions[ci].result = 'wrong';
            }
        }

        const duration = (typeof customDuration === 'number' && customDuration > 0) ? customDuration : ((state.settings && state.settings.buzzerDuration) ? state.settings.buzzerDuration : 5);

        clearRoomBuzzerDelayTimer(roomPin);
        clearRoomBuzzerTimeout(roomPin);
        state.buzzedTeam = null;
        state.pendingBuzzerTeam = null;
        state.isBuzzerLocked = false;
        state.buzzerDurationMs = duration * 1000;
        state.buzzToken = require('crypto').randomUUID();
        state.buzzChallenge = require('crypto').randomBytes(8).toString('hex');
        state.buzzTimes = {};
        state.wrongBuzzes = [];
        state.buzzerUnlockTime = Date.now();
        initRoomBuzzerTiming(roomPin, { baseElapsedMs: 0, totalMs: duration * 1000, isTieBreak: false });
        const verOpen = bumpStateVersion(state);

        const buzzerPayload = {
            duration: duration,
            totalMs: duration * 1000,
            elapsedMs: 0,
            buzzToken: state.buzzToken,
            buzzChallenge: state.buzzChallenge,
            mainTeamId: (state.currentQuestion && state.currentQuestion.mainTeamId) || null,
            unlockTime: state.buzzerUnlockTime,
            pin: roomPin,
            stateVersion: verOpen
        };
        emitToRoomReliable(socket, 'openBuzzer', buzzerPayload, roomPin);

        broadcastState(socket, 'updateState', state, true);
        playSoundInRoom(socket, 'buzzer_5s', roomPin);

        let hideBar = (state.settings && state.settings.disableBuzzerTimerBar) || false;
        if (!hideBar) {
            emitToRoomReliable(socket, 'startBuzzerCountdown', { seconds: duration, stateVersion: verOpen }, roomPin);
        } else {
            // Setting "Không chạy thanh thời gian ở 5s bấm chuông": giữ thanh đứng yên tại vị trí hiện tại (100% hoặc vị trí dừng)!
            emitToRoomReliable(socket, 'pauseCountdown', undefined, roomPin);
        }

        setRoomBuzzerTimeout(roomPin, setTimeout(() => {
            if (!state.isBuzzerLocked && state.buzzedTeam === null && !state.pendingBuzzerTeam) {
                state.isBuzzerLocked = true;
                const verLock = bumpStateVersion(state);
                const lockPayload = { pin: roomPin, stateVersion: verLock };
                emitToRoomReliable(null, 'lockBuzzer', lockPayload, roomPin);
                broadcastState(socket, 'updateState', state, true);
            }
        }, duration * 1000));
    });

    // --- ADMIN: Đội giành quyền ĐÚNG ---
    socket.on('correctBuzzedTeam', () => {
        const state = getActiveState(socket);
        if (!state) return;
        let q = state.currentQuestion || {};
        let buzzedId = state.buzzedTeam;

        if (buzzedId && !q.resolved) {
            const stealSnap = buildQuestionSnapshot(state, q);
            const stealBuzzMs = (state.buzzTimes && state.buzzTimes[buzzedId] != null) ? Number(state.buzzTimes[buzzedId]) : null;
            let bTeam = state.teams.find(t => t.id === buzzedId);
            let pts = (q && q.points) ? q.points : 10;
            if (bTeam) {
                bTeam.score += pts;
                appendScoreLog(state, {
                    teamId: bTeam.id,
                    teamName: bTeam.name,
                    delta: pts,
                    scoreAfter: bTeam.score,
                    reason: "Giành quyền trả lời ĐÚNG",
                    category: 'steal_correct',
                    round: 'Vòng 2',
                    buzzTimeMs: stealBuzzMs,
                    questionMeta: stealSnap
                });
            }

            let mainDeductDelta = 0;
            if (q.active && q.mainTeamId && !q.deductedFromMain) {
                let mTeam = state.teams.find(t => t.id === q.mainTeamId);
                if (mTeam && mTeam.id !== buzzedId) { 
                    mTeam.score -= pts; 
                    if (mTeam.score < 0) mTeam.score = 0; 
                    mainDeductDelta = -pts;
                    appendScoreLog(state, {
                        teamId: mTeam.id,
                        teamName: mTeam.name,
                        delta: -pts,
                        scoreAfter: mTeam.score,
                        reason: "Bị trừ vì đội khác giành quyền",
                        category: 'steal_deduct',
                        round: 'Vòng 2',
                        buzzTimeMs: stealBuzzMs,
                        questionMeta: stealSnap
                    });
                }
                q.deductedFromMain = true;
            }
            upsertMatchLedger(state, {
                round: 'Vòng 2',
                questionMeta: stealSnap,
                mainResult: 'wrong',
                addMainDelta: mainDeductDelta,
                stealTeamId: buzzedId,
                stealResult: 'correct',
                stealDelta: pts,
                buzzTimeMs: stealBuzzMs
            });
        }
        q.resolved = true;
        // Không reset isHopeStar ở đây - để MC tắt thủ công
        state.isBuzzerLocked = true;
        if (q.mainTeamId && state.turnStats && state.turnStats[q.mainTeamId] >= (state.settings.questionsPerTeam || 3)) {
            state.turnOrder = state.turnOrder.filter(id => id !== q.mainTeamId);
        }
        updateTurnOrder(state); // Sort after score change
        broadcastState(socket);
        if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('pauseCountdown');
        else io.emit('pauseCountdown');
        playSoundInRoom(socket, 'correct');
    });

    // --- ADMIN: Đội giành quyền SAI ---
    socket.on('wrongBuzzedTeam', () => {
        const state = getActiveState(socket);
        if (!state) return;
        let q = state.currentQuestion || {};
        let buzzedId = state.buzzedTeam;
        let pts = (q && q.points) ? q.points : 10;

        if (buzzedId && !q.resolved) {
            const wrongSnap = buildQuestionSnapshot(state, q);
            const wrongBuzzMs = (state.buzzTimes && state.buzzTimes[buzzedId] != null) ? Number(state.buzzTimes[buzzedId]) : null;
            updateTeamScore(buzzedId, -(pts / 2), "Bấm chuông trả lời SAI", state, {
                category: 'steal_wrong',
                round: 'Vòng 2',
                buzzTimeMs: wrongBuzzMs,
                questionMeta: wrongSnap
            });
            upsertMatchLedger(state, {
                round: 'Vòng 2',
                questionMeta: wrongSnap,
                mainResult: 'wrong',
                stealTeamId: buzzedId,
                stealResult: 'wrong',
                stealDelta: -(pts / 2),
                buzzTimeMs: wrongBuzzMs
            });
        }

        q.resolved = true;
        // Không reset isHopeStar ở đây - để MC tắt thủ công
        state.buzzedTeam = null;
        state.isBuzzerLocked = true;
        state.buzzerUnlockTime = null;
        state.buzzTimes = {};

        clearBuzzerTimeout(typeof state !== 'undefined' ? state : gameState);

        broadcastState(socket);
        if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('pauseCountdown');
        else io.emit('pauseCountdown');
        playSoundInRoom(socket, 'wrong');
    });

    // --- ADMIN: Đóng câu hỏi, quay về Grid (Mode 1) hoặc chỉ ẩn câu hiện tại nếu đang trong gói (Mode 2/3) ---
    socket.on('closeQuestion', () => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        let mainTeamId = (state.currentQuestion && state.currentQuestion.mainTeamId) ? state.currentQuestion.mainTeamId : null;
        let hadHopeStar = Boolean(state.currentQuestion && state.currentQuestion.active && state.currentQuestion.isHopeStar && !state.hopeStarPendingNext);

        if (hadHopeStar && mainTeamId) {
            markHopeStarUsed(state, mainTeamId);
        }

        if (state.currentQuestion) {
            state.currentQuestion.active = false;
            state.currentQuestion.isHopeStar = false;
            state.currentQuestion.resolved = false; // Reset trạng thái
            if (!state.lockedPackage) {
                state.currentQuestion.mainTeamId = null;
            }
        }
        state.hopeStarPendingNext = false;

        state.buzzedTeam = null;
        state.isBuzzerLocked = true;
        clearBuzzerTimeout(typeof state !== 'undefined' ? state : gameState);
        if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('stopCountdown');
        else io.emit('stopCountdown');

        // Mode 2/3 (đang có lockedPackage): không tăng turnStats trùng và không mở lại grid giữa gói!
        if (state.lockedPackage) {
            broadcastState(socket);
            return;
        }

        // Mode 1: Xoá lựa chọn tạm câu vừa thi để tắt xanh ô câu cũ (đồng bộ Admin, Display, Overlay)
        state.pendingPackage = null;

        // Mode 1: Tăng đếm số câu đã chơi SAU KHI đóng câu hỏi
        if (mainTeamId !== null) {
            if (!state.turnStats[mainTeamId]) state.turnStats[mainTeamId] = 0;
            state.turnStats[mainTeamId]++;
            
            if (state.turnStats[mainTeamId] >= (state.settings.questionsPerTeam || 3)) {
                markTeamTurnFinished(state, mainTeamId);
                playSoundInRoom(socket, 'finish_turn');
            } else {
                state.isGridVisibleOnOverlay = true;
            }
        }

        broadcastState(socket);
    });

    // --- ADMIN: Sửa câu hỏi hiện tại ---
    socket.on('editCurrentQuestion', (data) => {
        const state = getActiveState(socket);
        if (!socket.isAdmin) return;
        if (state.currentQuestion && state.currentQuestion.active) {
            state.currentQuestion.text = data.text;
            state.currentQuestion.answer = data.answer;
            broadcastState(socket);
        }
    });

    socket.on('undoScore', (logId) => {
        const state = getActiveState(socket);
if (!socket.isAdmin || !state.scoreLog) return;
        let logIndex = state.scoreLog.findIndex(l => l.id === logId);
        if (logIndex !== -1) {
            let log = state.scoreLog[logIndex];
            let team = state.teams.find(t => t.id === log.teamId);
            if (team) {
                team.score -= log.delta;
                if (team.score < 0) team.score = 0;
            }
            appendAuditLog(state, 'undo_score', `Hoàn tác (${log.delta >= 0 ? '+' : ''}${log.delta}đ): ${log.reason}`, log.teamId, {
                originalDelta: log.delta,
                originalReason: log.reason,
                scoreAfter: team ? team.score : null
            });
            state.scoreLog.splice(logIndex, 1);
            updateTurnOrder(state);
            broadcastState(socket);
        }
    });

    // --- ADMIN: Chỉnh điểm thủ công ---
    socket.on('updateTeamAvatarSettings', (data) => {
        const state = getActiveState(socket);
let team = state.teams.find(t => t.id === data.id);
        if (team) {
            if (data.avatarSize !== undefined) team.avatarSize = data.avatarSize;
            if (data.avatarOverlap !== undefined) team.avatarOverlap = data.avatarOverlap;
            if (data.avatarOffsetX !== undefined) team.avatarOffsetX = data.avatarOffsetX;
            broadcastState(socket);
        }
    });

    // Cập nhật cài đặt chung avatar cho tất cả các đội
    socket.on('updateAllAvatarSettings', (data) => {
        const state = getActiveState(socket);
        state.teams.forEach(t => {
            if (data.avatarSize !== undefined) t.avatarSize = data.avatarSize;
            if (data.avatarOverlap !== undefined) t.avatarOverlap = data.avatarOverlap;
            if (data.avatarOffsetX !== undefined) t.avatarOffsetX = data.avatarOffsetX;
        });
        broadcastState(socket);
    });

    socket.on('updateScore', (data) => {
        const state = getActiveState(socket);
        updateTeamScore(data.teamId, data.points, "Chỉnh sửa thủ công", state);
        broadcastState(socket);
    });

        // --- ADMIN: Kết thúc phần chơi của đội hiện tại (ưu tiên đội đang chạy gói/câu hỏi) ---
    socket.on('finishTurn', () => {
        const state = getActiveState(socket);
        if (!state) return;
        ensureTurnRuleArrays(state);
        let teamId = null;
        if (state.lockedPackage && state.lockedPackage.mainTeamId) {
            teamId = state.lockedPackage.mainTeamId;
        } else if (state.currentQuestion && state.currentQuestion.active && state.currentQuestion.mainTeamId) {
            teamId = state.currentQuestion.mainTeamId;
        } else if (state.turnOrder && state.turnOrder.length > 0) {
            teamId = state.turnOrder[0];
        }

        markTeamTurnFinished(state, teamId);
        broadcastState(socket);
        playSoundInRoom(socket, 'finish_turn');
    });

    // --- ADMIN: Kết thúc phần chơi cho một đội cụ thể ---
    socket.on('finishTurnForTeam', (data) => {
        const state = getActiveState(socket);
        if (!state) return;
        let teamId = (typeof data === 'object' && data !== null) ? data.teamId : data;
        teamId = parseInt(teamId, 10);
        if (isNaN(teamId)) return;

        markTeamTurnFinished(state, teamId);
        broadcastState(socket);
        playSoundInRoom(socket, 'finish_turn');
    });

    // --- ADMIN: Mở lại lượt thi cho một đội đã chơi (xử lý sự cố kỹ thuật) ---
    socket.on('reopenTurnForTeam', (data) => {
        const state = getActiveState(socket);
        if (!state) return;
        ensureTurnRuleArrays(state);
        let teamId = (typeof data === 'object' && data !== null) ? data.teamId : data;
        teamId = parseInt(teamId, 10);
        if (isNaN(teamId) || !(state.teams || []).some(t => t.id === teamId)) return;

        state.playedTeams = state.playedTeams.filter(id => id !== teamId);
        state.hopeStarUsedTeams = state.hopeStarUsedTeams.filter(id => id !== teamId);
        state.turnStats[teamId] = 0;
        if (!state.turnOrder.includes(teamId)) {
            state.turnOrder.push(teamId);
        }
        updateTurnOrder(state, true);
        broadcastState(socket);
    });
    // --- ADMIN: Cài đặt Hệ thống đồ hoạ ---
    socket.on('updateSettings', (newSettings) => {
        const state = getActiveState(socket);
let oldQuestionsPerTeam = state.settings.questionsPerTeam || 3;
        let oldRule = state.settings.turnOrderRule || 'mode_asc';
        // Sanitize questionSelectionMode in updateSettings
        if (newSettings && newSettings.questionSelectionMode !== undefined) {
            const rawM = newSettings.questionSelectionMode;
            newSettings.questionSelectionMode = typeof rawM === 'string' ? (parseInt(String(rawM).replace(/\D/g, ''), 10) || 1) : (parseInt(rawM, 10) || 1);
        }
        state.settings = { ...state.settings, ...newSettings };
        let newQuestionsPerTeam = state.settings.questionsPerTeam || 3;
        let newRule = state.settings.turnOrderRule || 'mode_asc';

        // Xử lý khi thay đổi số câu hỏi mỗi đội
        if (newSettings.questionsPerTeam !== undefined && oldQuestionsPerTeam !== newQuestionsPerTeam) {
            let changed = false;
            state.turnOrder = state.turnOrder.filter(id => {
                if (state.turnStats[id] && state.turnStats[id] >= newQuestionsPerTeam) {
                    changed = true;
                    return false;
                }
                return true;
            });
            if (changed && state.turnOrder.length === 0) {
                updateTurnOrder(state);
            }
        }

        if (newSettings.turnOrderRule !== undefined && oldRule !== newRule) {
            updateTurnOrder(state, false);
        }

        // Chuẩn hóa & ép định mức tối thiểu K_min cho maxVideoPerTeam (chuẩn liên mức điểm)
        const teamCntNow = (state.settings && parseInt(state.settings.teamCount, 10)) || (Array.isArray(state.teams) ? state.teams.length : 4);
        const clampedVidSetting = videoQuota.clampMaxVideoPerTeam(
            state.settings.maxVideoPerTeam,
            state.questionBank,
            teamCntNow,
            newQuestionsPerTeam
        );
        state.settings.maxVideoPerTeam = clampedVidSetting.value;
        state.videoQuotaStats = clampedVidSetting.stats;
        if (clampedVidSetting.clamped) {
            emitActionError(socket, `⚠️ Đã tự động nâng định mức video tối đa từ ${clampedVidSetting.previousValue} lên ${clampedVidSetting.value} câu/đội để phù hợp bộ đề hiện tại!`);
        }

        broadcastState(socket);
    });

    // --- ADMIN: VÒNG 1 (TIMER CONFIG) ---
    socket.on('update-timer-config', (config) => {
        const state = getActiveState(socket);
        state.timerConfig = { ...state.timerConfig, ...config };
        if (socket.currentRoomPin) {
            io.to(socket.currentRoomPin).emit('timer-config-updated', state.timerConfig);
        } else {
            io.emit('timer-config-updated', state.timerConfig);
        }
        scheduleSaveRooms(2000);
    });

    socket.on('forceUpdateTurnOrder', () => {
        const state = getActiveState(socket);
        updateTurnOrder(state, false);
        broadcastState(socket);
    });

    socket.on('timer-action', (action) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        if (r1 && action && typeof action === 'object') {
            state.activeRound = 1;
            if (action.type === 'SET_TIME') {
                const secs = Math.max(0, Math.min(7200, parseInt(action.seconds, 10) || 0));
                r1.durationSec = secs;
                r1.remainingSec = secs;
                r1.isRunning = false;
                r1.startedAt = null;
            } else if (action.type === 'PLAY') {
                if (!r1.isRunning) {
                    if (r1.remainingSec <= 0 && !r1.allowOvertime) {
                        r1.remainingSec = r1.durationSec || 180;
                    }
                    r1.isRunning = true;
                    r1.startedAt = Date.now();
                }
            } else if (action.type === 'PAUSE') {
                if (r1.isRunning) {
                    r1.remainingSec = getRound1LiveRemaining(r1);
                    r1.isRunning = false;
                    r1.startedAt = null;
                }
            } else if (action.type === 'RESET') {
                r1.remainingSec = r1.durationSec || 180;
                r1.isRunning = false;
                r1.startedAt = null;
            } else if (action.type === 'ADJUST') {
                const delta = parseInt(action.delta, 10) || 0;
                if (r1.isRunning) {
                    r1.remainingSec = getRound1LiveRemaining(r1) + delta;
                    r1.startedAt = Date.now();
                } else {
                    r1.remainingSec = r1.remainingSec + delta;
                }
                if (!r1.allowOvertime && r1.remainingSec < 0) r1.remainingSec = 0;
                if (r1.remainingSec > r1.durationSec) r1.durationSec = r1.remainingSec;
            }
            broadcastState(socket);
        }
        if (socket.currentRoomPin) {
            io.to(socket.currentRoomPin).emit('timer-action', action);
        } else {
            io.emit('timer-action', action);
        }
    });

    // --- ADMIN / MC: VÒNG 1 PITCHING STUDIO CONTROLS ---
    socket.on('round1:timer', (action) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        if (!r1 || !action || typeof action !== 'object') return;
        state.activeRound = 1;
        const type = String(action.type || '').toUpperCase();
        if (type === 'SET' || type === 'SET_TIME') {
            const secs = Math.max(5, Math.min(7200, parseInt(action.seconds, 10) || 180));
            r1.durationSec = secs;
            r1.remainingSec = secs;
            r1.isRunning = false;
            r1.startedAt = null;
            if (action.phase && ['prep', 'pitching', 'qa'].includes(action.phase)) {
                r1.phase = action.phase;
            }
        } else if (type === 'PLAY') {
            if (!r1.isRunning) {
                if (r1.remainingSec <= 0 && !r1.allowOvertime) {
                    r1.remainingSec = r1.durationSec || 180;
                }
                r1.isRunning = true;
                r1.startedAt = Date.now();
            }
        } else if (type === 'PAUSE') {
            if (r1.isRunning) {
                r1.remainingSec = getRound1LiveRemaining(r1);
                r1.isRunning = false;
                r1.startedAt = null;
            }
        } else if (type === 'RESET') {
            r1.remainingSec = r1.durationSec || 180;
            r1.isRunning = false;
            r1.startedAt = null;
        } else if (type === 'ADJUST') {
            const delta = parseInt(action.delta, 10) || 0;
            if (r1.isRunning) {
                r1.remainingSec = getRound1LiveRemaining(r1) + delta;
                r1.startedAt = Date.now();
            } else {
                r1.remainingSec = r1.remainingSec + delta;
            }
            if (!r1.allowOvertime && r1.remainingSec < 0) r1.remainingSec = 0;
            if (r1.remainingSec > r1.durationSec) r1.durationSec = r1.remainingSec;
        }
        broadcastState(socket);
    });

    socket.on('round1:update', (patch) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        if (!r1 || !patch || typeof patch !== 'object') return;
        state.activeRound = 1;
        if (patch.activeTeamId !== undefined) {
            const tid = parseInt(patch.activeTeamId, 10);
            if (!isNaN(tid) && tid > 0) r1.activeTeamId = tid;
        }
        if (patch.phase && ['prep', 'pitching', 'qa'].includes(patch.phase)) {
            r1.phase = patch.phase;
        }
        if (typeof patch.topic === 'string') {
            r1.topic = patch.topic.slice(0, 160);
        }
        if (patch.displayMode && ['off', 'hud', 'stage', 'slide'].includes(patch.displayMode)) {
            r1.displayMode = patch.displayMode;
        }
        if (patch.bgMode && ['transparent', 'window', 'chroma-green', 'black', 'theme'].includes(patch.bgMode)) {
            r1.bgMode = patch.bgMode;
        }
        if (typeof patch.hudShowMeta === 'boolean') {
            r1.hudShowMeta = patch.hudShowMeta;
        }
        if (patch.windowFit && ['contain', 'cover'].includes(patch.windowFit)) {
            r1.windowFit = patch.windowFit;
        }
        if (typeof patch.allowOvertime === 'boolean') {
            r1.allowOvertime = patch.allowOvertime;
        }
        if (typeof patch.soundEnabled === 'boolean') {
            r1.soundEnabled = patch.soundEnabled;
        }
        if (patch.warnYellowSec !== undefined) {
            r1.warnYellowSec = Math.max(0, Math.min(600, parseInt(patch.warnYellowSec, 10) || 30));
        }
        if (patch.warnRedSec !== undefined) {
            r1.warnRedSec = Math.max(0, Math.min(300, parseInt(patch.warnRedSec, 10) || 10));
        }
        broadcastState(socket);
    });

    socket.on('round1:toggleFinished', (data) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        const tid = parseInt(data && data.teamId, 10);
        if (!r1 || isNaN(tid) || tid <= 0) return;
        if (r1.finishedTeams.includes(tid)) {
            r1.finishedTeams = r1.finishedTeams.filter(id => id !== tid);
        } else {
            r1.finishedTeams.push(tid);
        }
        broadcastState(socket);
    });

    socket.on('round1:saveScore', (data) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        const tid = parseInt(data && data.teamId, 10);
        if (!r1 || isNaN(tid) || tid <= 0) return;
        const prev = r1.scores[tid] || { pitch: 0, qa: 0, total: 0, appliedDelta: 0 };
        const pitch = Math.max(0, Math.min(9999, Number(data.pitch ?? prev.pitch) || 0));
        const qa = Math.max(0, Math.min(9999, Number(data.qa ?? prev.qa) || 0));
        r1.scores[tid] = {
            pitch: Math.round(pitch * 10) / 10,
            qa: Math.round(qa * 10) / 10,
            total: Math.round((pitch + qa) * 10) / 10,
            appliedDelta: Number(prev.appliedDelta) || 0
        };
        broadcastState(socket);
    });

    socket.on('round1:applyScores', (data) => {
        const state = getActiveState(socket);
        const r1 = ensureRound1State(state);
        if (!r1 || !Array.isArray(state.teams)) return;
        const targetTeamId = (data && data.teamId) ? parseInt(data.teamId, 10) : null;
        let changed = 0;
        state.teams.forEach(t => {
            if (targetTeamId && t.id !== targetTeamId) return;
            const sc = r1.scores[t.id];
            if (!sc) return;
            const desired = Math.round(Number(sc.total) || 0);
            const alreadyApplied = Math.round(Number(sc.appliedDelta) || 0);
            const diff = desired - alreadyApplied;
            if (diff !== 0) {
                t.score = Math.max(0, (Number(t.score) || 0) + diff);
                sc.appliedDelta = desired;
                appendScoreLog(state, {
                    teamId: t.id,
                    teamName: t.name,
                    delta: diff,
                    scoreAfter: t.score,
                    reason: `Chấm điểm Vòng 1 (Pitch ${sc.pitch} + Q&A ${sc.qa})`,
                    category: 'round1',
                    round: 'Vòng 1'
                });
                changed++;
            }
        });
        if (changed > 0) {
            updateTurnOrder(state);
        }
        broadcastState(socket);
    });

    socket.on('change-round', (roundNum) => {
        const state = getActiveState(socket);
        const nextRound = parseInt(roundNum, 10) === 1 ? 1 : 2;
        state.activeRound = nextRound;
        ensureRound1State(state);
        // NEVER wipe Round 2 playedTeams / hopeStarUsedTeams / turnStats when switching tabs!
        broadcastState(socket);
    });

    socket.on('ppt-switch-deck', (deckKey) => {
        const pin = socket.currentRoomPin;
        if (!pin) return;
        const status = roomManager.switchSlideDeck(pin, deckKey);
        if (status) {
            const state = getActiveState(socket);
            if (state) {
                state.activeRound = 1;
                ensureRound1State(state);
            }
            scheduleSaveRooms(300);
            io.to(pin).emit('ppt-status', status);
            broadcastState(socket);
        }
    });

    socket.on('ppt-save-notes', (data) => {
        const pin = socket.currentRoomPin;
        if (!pin || !data) return;
        const slideIdx = parseInt(data.slideIndex, 10) || 1;
        const notes = String(data.notes || '');
        const ok = roomManager.setSlideNotes(pin, slideIdx, notes, data.deckKey);
        if (ok) {
            const status = roomManager.getSlideStatus(pin);
            scheduleSaveRooms(300);
            if (status) io.to(pin).emit('ppt-status', status);
            broadcastState(socket);
        }
    });

    socket.on('stop-timer', () => {
        if (socket.currentRoomPin) {
            io.to(socket.currentRoomPin).emit('timer-action', { type: 'PAUSE' });
        } else {
            io.emit('timer-action', { type: 'PAUSE' });
        }
    });
    // --- PPT FILE WATCHER ---
    let pptWatcher = null;
    let pptWatchTimeout = null;

    async function setupPptWatcher() {
        try {
            const activePath = await pptController.getActivePresentationPath();
            if (activePath && activePath.trim() !== "" && activePath.toLowerCase().endsWith('.pptx')) {
                if (pptWatcher) {
                    pptWatcher.close();
                }
                pptWatcher = chokidar.watch(activePath, {
                    persistent: true,
                    awaitWriteFinish: {
                        stabilityThreshold: 500,
                        pollInterval: 100
                    }
                });

                pptWatcher.on('change', () => {
                    // Debounce: Wait 2 seconds before generating thumbnails
                    if (pptWatchTimeout) clearTimeout(pptWatchTimeout);
                    pptWatchTimeout = setTimeout(async () => {
                        console.log('PPT File saved! Regenerating ONLY current slide thumbnail...');
                        try {
                            const statusStr = await pptController.getStatus();
                            if (statusStr.startsWith("{")) {
                                const status = JSON.parse(statusStr);
                                broadcastPptStatus(statusStr);
                                
                                // Update only the current slide
                                const currentSlide = status.currentSlide;
                                const fileName = `slide_${currentSlide}.jpg`;
                                const filePath = path.join(thumbsDir, fileName);
                                
                                await pptController.exportThumbnail(currentSlide, filePath);
                                io.emit('ppt-thumbnails-ready', { index: currentSlide, url: `temp_thumbs/${fileName}?t=${Date.now()}` });
                            }
                        } catch (e) {}
                    }, 2000);
                });
            }
        } catch (e) {}
    }

    // --- ADMIN: VÒNG 1 (POWERPOINT CONTROL) ---
    // PPT Thumbnails cache state
    let isCachingThumbnails = false;

    async function startCachingThumbnails(totalSlides) {
        if (isCachingThumbnails) return;
        isCachingThumbnails = true;
        
        // Let's cache them one by one with a small delay so we don't block the UI
        for (let i = 1; i <= totalSlides; i++) {
            if (!isCachingThumbnails) break; // if someone refreshed, we might abort or restart
            const fileName = `slide_${i}.jpg`;
            const filePath = path.join(thumbsDir, fileName);
            await pptController.exportThumbnail(i, filePath);
            io.emit('ppt-thumbnails-ready', { index: i, url: `temp_thumbs/${fileName}?t=${Date.now()}` });
            await new Promise(r => setTimeout(r, 100)); // 100ms delay between slides
        }
        isCachingThumbnails = false;
    }

    socket.on('ppt-refresh-thumbs', async () => {
        isCachingThumbnails = false; // stop current
        setTimeout(async () => {
            try {
                const statusStr = await pptController.getStatus();
                if (statusStr.startsWith("{")) {
                    const status = JSON.parse(statusStr);
                    startCachingThumbnails(status.totalSlides);
                }
            } catch (e) {}
        }, 500);
    });

    async function broadcastPptStatus(statusStr) {
        if (statusStr && statusStr.startsWith("{")) {
            try {
                const status = JSON.parse(statusStr);
                io.emit('ppt-status', status);
            } catch (e) {}
        }
    }

    let lastPptStatusStr = "";
    pptController.onAsyncStatus = (statusStr) => {
        if (statusStr && statusStr.startsWith("{") && statusStr !== lastPptStatusStr) {
            lastPptStatusStr = statusStr;
            broadcastPptStatus(statusStr);
        }
    };

    socket.on('ppt-next', async () => {
        const pin = socket.currentRoomPin;
        if (pin) {
            const state = getActiveState(socket);
            if (state) { state.activeRound = 1; ensureRound1State(state); }
            const status = roomManager.nextSlide(pin);
            if (status) io.to(pin).emit('ppt-status', status);
            broadcastState(socket);
            return;
        }
        const statusStr = await pptController.nextSlideAndGetNotes();
        broadcastPptStatus(statusStr);
    });

    socket.on('ppt-prev', async () => {
        const pin = socket.currentRoomPin;
        if (pin) {
            const state = getActiveState(socket);
            if (state) { state.activeRound = 1; ensureRound1State(state); }
            const status = roomManager.prevSlide(pin);
            if (status) io.to(pin).emit('ppt-status', status);
            broadcastState(socket);
            return;
        }
        const statusStr = await pptController.prevSlideAndGetNotes();
        broadcastPptStatus(statusStr);
    });

    socket.on('ppt-prewarm', async () => {
        const pin = socket.currentRoomPin;
        if (pin) {
            socket.emit('ppt-prewarm-done');
            return;
        }
        await pptController.getStatus();
        socket.emit('ppt-prewarm-done');
    });

    socket.on('ppt-sync', async () => {
        const pin = socket.currentRoomPin;
        if (pin) {
            const status = roomManager.getSlideStatus(pin);
            if (status) io.to(pin).emit('ppt-status', status);
            return;
        }
        const statusStr = await pptController.getStatus();
        broadcastPptStatus(statusStr);
        try {
            if (statusStr.startsWith("{")) {
                const status = JSON.parse(statusStr);
                startCachingThumbnails(status.totalSlides);
                setupPptWatcher(); // setup watcher when synced
            }
        } catch (e) {}
    });

    socket.on('ppt-jump', async (slideIndex) => {
        const pin = socket.currentRoomPin;
        if (pin) {
            const state = getActiveState(socket);
            if (state) { state.activeRound = 1; ensureRound1State(state); }
            const status = roomManager.gotoSlide(pin, slideIndex);
            if (status) io.to(pin).emit('ppt-status', status);
            broadcastState(socket);
            return;
        }
        const statusStr = await pptController.gotoSlide(slideIndex);
        broadcastPptStatus(statusStr);
    });

    socket.on('resetGame', () => {
        const state = getActiveState(socket);
        state.teams.forEach(t => t.score = 0);
        state.forcedTeamId = null;
        resetBuzzerState(state);
        state.antiCheatViolations = {};
        state.bannedTeams = [];
        state.currentQuestion = {
            active: false, points: 0, mainTeamId: null,
            isHopeStar: false, deductedFromMain: false, text: "", answer: "", idx: null
        };
        state.isGridVisibleOnOverlay = false;
        state.showOverallScoreboard = false;
        state.activeBankSlot = null;
        state.lockedPackage = null;
        state.pendingPackage = null;
        state.swapLog = [];
        state.scoreLog = [];
        state.matchLedger = [];
        state.auditLog = [];
        state.teamQuestionHistory = {};
        if (state.round1 && state.round1.scores) {
            state.round1.scores = {};
            state.round1.finishedTeams = [];
        }
        if (state.originalQuestionBank) {
            state.questionBank = videoQuota.cloneAndTagBank(state.originalQuestionBank);
            state.questionBankRevision = (state.questionBankRevision || 0) + 1;
        }
        state.currentMedia = null;
        state.isVideoPlaying = false;
        state.playedQuestions = { "10": [], "20": [], "40": [] };
        state.turnStats = {};
        state.playedTeams = [];
        state.hopeStarUsedTeams = [];
        state.hopeStarPendingNext = false;
        clearTieBreakTimerForRoom(socket.currentRoomPin || state.roomPIN);
        if (state.tieBreak) {
            state.tieBreak.active = false;
            state.tieBreak.questionNumber = 0;
            state.tieBreak.eliminatedTeamIds = [];
            state.tieBreak.timerRunning = false;
            state.tieBreak.timerEndTime = null;
            state.tieBreak.remainingMs = state.tieBreak.durationMs || 15000;
            state.tieBreak.winnerTeamId = null;
        }
        state.turnOrder = []; // Bắt buộc nạp lại toàn bộ các đội
        updateTurnOrder(state);
        if (socket.currentRoomPin) {
            scheduleSaveRooms(100);
            io.to(socket.currentRoomPin).emit('timer-action', { type: 'STOP' });
        } else {
            saveStateToDiskSync();
            io.emit('timer-action', { type: 'STOP' });
        }
        broadcastState(socket);
    });

    socket.on('changeTeamCount', (newCount) => {
        const state = getActiveState(socket);
if (newCount < 2 || newCount > 6) return;
        state.forcedTeamId = null;
        state.settings.teamCount = newCount;

        let newTeams = [];
        for (let i = 1; i <= newCount; i++) {
            let existing = state.teams.find(t => t.id === i);
            if (existing) {
                newTeams.push(existing);
            } else {
                newTeams.push({ id: i, name: "Đội " + i, school: "", score: 0, avatarSize: 100, avatarOverlap: 10 });
            }
        }
        state.teams = newTeams;
        const clampedOnTeamCnt = videoQuota.clampMaxVideoPerTeam(
            state.settings && state.settings.maxVideoPerTeam,
            state.questionBank,
            newCount,
            (state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3
        );
        state.settings.maxVideoPerTeam = clampedOnTeamCnt.value;
        state.videoQuotaStats = clampedOnTeamCnt.stats;
        if (clampedOnTeamCnt.clamped) {
            emitActionError(socket, `⚠️ Đã tự động nâng định mức video tối đa từ ${clampedOnTeamCnt.previousValue} lên ${clampedOnTeamCnt.value} câu/đội sau khi đổi số đội!`);
        }

        // Cập nhật lại avatar timestamps
        let newTimestamps = {};
        for (let i = 1; i <= newCount; i++) {
            newTimestamps[i] = state.avatarTimestamps[i] || 1;
        }
        state.avatarTimestamps = newTimestamps;

        // Reset toàn bộ game để tương thích với số lượng đội mới
        state.teams.forEach(t => t.score = 0);
        resetBuzzerState(typeof state !== 'undefined' ? state : gameState);
        state.currentQuestion = {
            active: false, points: 0, mainTeamId: null,
            isHopeStar: false, deductedFromMain: false, text: "", answer: "", idx: null
        };
        state.isGridVisibleOnOverlay = false;
        state.playedQuestions = { "10": [], "20": [], "40": [] };
        state.turnStats = {};
        state.playedTeams = [];
        state.hopeStarUsedTeams = [];
        state.hopeStarPendingNext = false;
        clearTieBreakTimerForRoom(socket.currentRoomPin || state.roomPIN);
        if (state.tieBreak) {
            state.tieBreak.active = false;
            state.tieBreak.eligibleTeamIds = [];
            state.tieBreak.eliminatedTeamIds = [];
            state.tieBreak.timerRunning = false;
            state.tieBreak.timerEndTime = null;
            state.tieBreak.winnerTeamId = null;
        }
        state.turnOrder = [];
        updateTurnOrder(state, false);
        broadcastState(socket);
    });

    // --- ADMIN: Cập nhật Video câu hỏi ---
    socket.on('updateCurrentQuestionVideo', (data) => {
        const state = getActiveState(socket);
        if (state.currentQuestion) {
            state.currentQuestion.vid = (data && data.vid) ? data.vid : "";
            broadcastState(socket);
            if (state.currentQuestion.vid) {
                if (socket.currentRoomPin) io.to(socket.currentRoomPin).emit('preloadVideo', state.currentQuestion.vid);
                else io.emit('preloadVideo', state.currentQuestion.vid);
            }
        }
    });

    // --- ADMIN / MC: Phát Video ---
    socket.on('playVideo', (url) => {
        const state = getActiveState(socket);
        authorizedVideoPath = url;
        if (state) {
            state.activeIntro = null;
            state.activeVideoUrl = url;
            state.isVideoPlaying = true;
            broadcastState(socket);
        }
        emitToRoomReliable(socket, 'stopRoundIntro');
        emitToRoomReliable(socket, 'playVideo', url);
    });

    // --- ADMIN / MC: Đóng Video ---
    socket.on('closeVideo', () => {
        const state = getActiveState(socket);
        authorizedVideoPath = null;
        if (state) {
            state.activeVideoUrl = null;
            state.isVideoPlaying = false;
            broadcastState(socket);
        }
        emitToRoomReliable(socket, 'closeVideo');
    });

    // --- ADMIN / MC: Phát / Dừng Intro 3D (Opening / Round 1 / Round 2 / Rules BG) ---
    // Cinema V7.5: Âm thanh được nhúng trực tiếp trong tệp .webm/.mp4 (riêng 'rules' là nền câm, giữ nguyên BGM)
    socket.on('playRoundIntro', (data) => {
        const state = getActiveState(socket);
        ensureTurnRuleArrays(state);
        let introId = 'r1';
        if (data && typeof data.introId === 'string' && ['opening', 'opening_vocal', 'r1', 'r2', 'audience', 'rules'].includes(data.introId)) {
            introId = data.introId;
        } else if (data && Number(data.round) === 2) {
            introId = 'r2';
        } else if (data && data.round === 'audience') {
            introId = 'audience';
        } else if (data && data.round === 'opening') {
            introId = 'opening';
        } else if (data && data.round === 'rules') {
            introId = 'rules';
        }
        const themeName = (state && state.settings && state.settings.theme) || 'o27_sapphire';
        const reqVariant = data && data.variant;
        const variant = (reqVariant === 'crimson' || reqVariant === 'sapphire')
            ? reqVariant
            : (themeName === 'o27_crimson' ? 'crimson' : 'sapphire');
        const roundNum = introId === 'r2' ? 2 : (introId === 'r1' ? 1 : 0);
        const durationMs = introId === 'rules' ? 30200 : ((introId === 'opening' || introId === 'opening_vocal') ? 28200 : 11600);
        const muxedAudio = introId !== 'rules';
        const payload = { introId, round: roundNum, variant, muxedAudio, durationMs, startedAt: Date.now() };
        if (muxedAudio) {
            state.audioConsole.bgmPlaying = false;
            state.audioConsole.activeSfx = [];
            emitToRoomReliable(socket, 'stopAudio', 'intro_preempt');
        }
        state.activeVideoUrl = null;
        state.activeIntro = payload;
        emitToRoomReliable(socket, 'closeVideo');
        emitToRoomReliable(socket, 'playRoundIntro', payload);
        broadcastState(socket);
    });

    socket.on('stopRoundIntro', () => {
        const state = getActiveState(socket);
        if (state) {
            state.activeIntro = null;
            broadcastState(socket);
        }
        emitToRoomReliable(socket, 'stopRoundIntro');
    });

    socket.on('roundIntroEnded', (data) => {
        const state = getActiveState(socket);
        if (state && state.activeIntro) {
            if (!data || !data.startedAt || state.activeIntro.startedAt === data.startedAt) {
                state.activeIntro = null;
                broadcastState(socket);
            }
        }
    });

    socket.on('videoSync', (time) => {
        if(socket.currentRoomPin) socket.to(socket.currentRoomPin).emit('videoSync', time); else socket.broadcast.emit('videoSync', time);
    });

    socket.on('videoPlayState', (state) => {
        if(socket.currentRoomPin) socket.to(socket.currentRoomPin).emit('videoPlayState', state); else socket.broadcast.emit('videoPlayState', state);
    });

    // --- ADMIN: Hàm lấy tất cả IP (LAN, VPN)
    function getLocalIPs() {
        const interfaces = os.networkInterfaces();
        const ips = [];
        for (let k in interfaces) {
            for (let k2 in interfaces[k]) {
                let address = interfaces[k][k2];
                if (address.family === 'IPv4' && !address.internal) {
                    ips.push(address.address);
                }
            }
        }
        return ips;
    }

    // --- ADMIN / MC: Bắt đầu đếm ngược (15s, 10s, 20s, 30s) ---
    socket.on('startCountdown', (payload) => {
        const rawSeconds = (typeof payload === 'object' && payload !== null) ? payload.seconds : payload;
        const seconds = parseInt(rawSeconds, 10) || 15;
        const targetPin = socket.currentRoomPin || (typeof payload === 'object' && payload !== null ? payload.pin : null);
        if (targetPin) {
            io.to(targetPin).emit('startCountdown', seconds);
        } else {
            io.emit('startCountdown', seconds);
        }
        const countdownSoundMap = {
            10: 'countdown_10s',
            15: 'countdown_15s',
            20: 'countdown_20s',
            30: 'countdown_30s'
        };
        playSoundInRoom(socket, countdownSoundMap[seconds] || 'countdown_15s', targetPin || null);
    });

// Duplicate claimTeam removed

    // --- THÍ SINH: Bấm chuông ---
    socket.on('buzz', (data, tokenArg) => {
        const ackCb = (typeof tokenArg === 'function') ? tokenArg : null;
        const replyAck = (payload) => { if (ackCb) { try { ackCb(payload); } catch(_) {} } };
        let teamId, token, clientId, pin, clientReactionMs, clientRttMs;
        if (typeof data === 'object' && data !== null) {
            teamId = parseInt(data.teamId);
            token = data.token;
            clientId = data.clientId;
            pin = data.pin;
            clientReactionMs = (typeof data.clientReactionMs === 'number') ? data.clientReactionMs : null;
            clientRttMs = (typeof data.rttMs === 'number') ? data.rttMs : null;
        } else {
            teamId = parseInt(data);
            token = (typeof tokenArg === 'string') ? tokenArg : null;
        }

        if (pin && !socket.currentRoomPin) {
            const roomPin = pin.toString().trim().replace(/\D/g, '').padStart(6, '0');
            socket.currentRoomPin = roomPin;
            socket.join(roomPin);
        }

        const state = getActiveState(socket);
        if (!state) return replyAck({ success: false, reason: 'no_state' });
        
        // Chống gian lận: Yêu cầu phải gửi kèm buzzToken khớp với server
        if (state.buzzToken && token && token !== state.buzzToken) {
            console.log(`[BUZZ] Token mismatch for team ${teamId} (client token: ${token}, server token: ${state.buzzToken}).`);
            if (state.isBuzzerLocked || state.buzzedTeam !== null || state.pendingBuzzerTeam !== null) {
                return replyAck({ success: false, reason: 'stale_token', stateVersion: state.stateVersion || 0 });
            }
        }
        
        // Xác minh xem socket này có đúng là người sở hữu đội không
        if (!state.claimedTeams) state.claimedTeams = {};
        let claim = state.claimedTeams[teamId];
        if (!claim) {
            state.claimedTeams[teamId] = { socketId: socket.id, clientId: clientId || socket.clientId, teamId: teamId };
            claim = state.claimedTeams[teamId];
        }
        if (claim && claim.socketId !== socket.id) {
            const isMatch = (clientId && claim.clientId === clientId) || 
                            (socket.clientId && claim.clientId === socket.clientId) || 
                            (socket.teamId && Number(socket.teamId) === Number(teamId)) ||
                            (!claim.clientId);
            if (isMatch) {
                claim.socketId = socket.id;
                if (clientId) claim.clientId = clientId;
            } else {
                return replyAck({ success: false, reason: 'not_owner' });
            }
        }
        
        // Kiểm tra điều kiện Câu Hỏi Phụ (Tie-Breaker): chỉ đội đồng điểm được chọn và chưa bị loại ở câu phụ hiện tại mới được bấm chuông!
        const isTieBreakBuzz = Boolean(state.tieBreak && state.tieBreak.active);
        if (isTieBreakBuzz) {
            const elig = Array.isArray(state.tieBreak.eligibleTeamIds) ? state.tieBreak.eligibleTeamIds.map(Number) : [];
            const elim = Array.isArray(state.tieBreak.eliminatedTeamIds) ? state.tieBreak.eliminatedTeamIds.map(Number) : [];
            if (!elig.includes(Number(teamId)) || elim.includes(Number(teamId))) {
                return replyAck({ success: false, reason: 'not_eligible' });
            }
        } else {
            // Ngăn đội chính bấm chuông giành quyền trong câu hỏi của chính họ
            if (state.currentQuestion && state.currentQuestion.active && state.currentQuestion.mainTeamId != null && Number(state.currentQuestion.mainTeamId) === Number(teamId)) {
                return replyAck({ success: false, reason: 'main_team' });
            }
        }

        const roomPin = socket.currentRoomPin || (state && state.roomPIN) || null;
        const tbDurationMs = (state.tieBreak && state.tieBreak.durationMs) || 15000;
        const maxBuzzWindowMs = isTieBreakBuzz ? (tbDurationMs + 1500) : ((state.buzzerDurationMs || 5000) + 1500);
        const isLiveQuestion = isTieBreakBuzz || Boolean(state.currentQuestion && state.currentQuestion.active && !state.currentQuestion.resolved);
        const hasWinnerAlready = state.buzzedTeam !== null || state.pendingBuzzerTeam !== null;
        const isPendingArbitration = Boolean(state.buzzedTeam === null && state.pendingBuzzerTeam !== null);
        let isOpenNow = Boolean(!state.isBuzzerLocked && state.buzzedTeam === null && !state.pendingBuzzerTeam);

        let isNewBuzz = false;
        let verifiedMs = null;
        if (isLiveQuestion && state.buzzerUnlockTime && state.buzzTimes && typeof state.buzzTimes[teamId] !== 'number') {
            const rawServerElapsed = getRoomServerElapsedMs(roomPin, state);
            const lateLogLimitMs = hasWinnerAlready ? Math.max(maxBuzzWindowMs, 30000) : maxBuzzWindowMs;
            if (rawServerElapsed <= lateLogLimitMs) {
                const tbMeta = roomBuzzerTimingMeta.get(roomPin || '__DEFAULT__');
                const inTbGracePre = Boolean(isTieBreakBuzz && !hasWinnerAlready && !(state.tieBreak && state.tieBreak.winnerTeamId) && tbMeta && tbMeta.graceUntil && Date.now() <= tbMeta.graceUntil);
                verifiedMs = computeVerifiedBuzzTimeMs(roomPin, state, socket, clientReactionMs, clientRttMs, !(isOpenNow || isPendingArbitration || inTbGracePre));
                if (inTbGracePre && typeof verifiedMs === 'number' && verifiedMs <= tbDurationMs) {
                    isOpenNow = true;
                }
                state.buzzTimes[teamId] = verifiedMs;
                isNewBuzz = true;
            }
        }

        if (isOpenNow) {
            clearRoomBuzzerTimeout(roomPin);
            playSoundInRoom(socket, 'buzzed', roomPin);
            const winMs = (typeof verifiedMs === 'number') ? verifiedMs : getRoomServerElapsedMs(roomPin, state);
            let delay = state.settings && state.settings.buzzerDelayMs !== undefined ? Number(state.settings.buzzerDelayMs) : 500;
            if (!Number.isFinite(delay) || delay < 0) delay = 0;

            if (isTieBreakBuzz) {
                // Câu hỏi phụ: đóng băng đồng hồ + dừng nhạc 15s + vang chuông NGAY LẬP TỨC, đồng thời áp dụng cửa sổ tranh chấp buzzerDelayMs đồng bộ Vòng 2!
                const clampedWinMs = Math.min(tbDurationMs, Math.max(0, winMs));
                pauseTieBreakTimerForRoom(roomPin, state, clampedWinMs);
                const pausePayload = makeTieBreakPausePayload(state);
                emitToRoomReliable(socket, 'pauseCountdown', pausePayload, roomPin);

                if (delay > 0) {
                    state.isBuzzerLocked = true;
                    state.pendingBuzzerTeam = teamId;
                    addRoomBuzzCandidate(roomPin, teamId, clampedWinMs);
                    const verPending = bumpStateVersion(state);
                    broadcastState(socket, 'updateState', state, true);
                    setRoomBuzzerDelayTimer(roomPin, setTimeout(() => {
                        if (state.pendingBuzzerTeam !== null && state.tieBreak && state.tieBreak.active) {
                            const best = pickFastestBuzzCandidate(roomPin, state.pendingBuzzerTeam, clampedWinMs);
                            const winnerId = best.teamId;
                            const winnerMs = Math.min(tbDurationMs, Math.max(0, best.timeMs));
                            state.tieBreak.remainingMs = Math.max(0, Math.min(tbDurationMs, Math.round(tbDurationMs - winnerMs)));
                            state.buzzedTeam = winnerId;
                            state.pendingBuzzerTeam = null;
                            state.isBuzzerLocked = true;
                            const verFinal = bumpStateVersion(state);
                            const buzzedPayload = {
                                buzzedTeam: winnerId,
                                buzzTimes: state.buzzTimes,
                                pin: roomPin,
                                isTieBreak: true,
                                remainingMs: state.tieBreak.remainingMs,
                                stateVersion: verFinal
                            };
                            emitToRoomReliable(socket, 'buzzed', buzzedPayload, roomPin);
                            broadcastState(socket, 'updateState', state, true);
                        }
                    }, delay));
                    return replyAck({ success: true, pending: true, buzzedTeam: null, isTieBreak: true, timeMs: state.buzzTimes[teamId], stateVersion: verPending });
                }

                state.isBuzzerLocked = true;
                state.buzzedTeam = teamId;
                state.pendingBuzzerTeam = null;
                const verTb = bumpStateVersion(state);
                const buzzedPayload = {
                    buzzedTeam: teamId,
                    buzzTimes: state.buzzTimes,
                    pin: roomPin,
                    isTieBreak: true,
                    remainingMs: state.tieBreak.remainingMs,
                    stateVersion: verTb
                };
                emitToRoomReliable(socket, 'buzzed', buzzedPayload, roomPin);
                broadcastState(socket, 'updateState', state, true);
                return replyAck({ success: true, buzzedTeam: teamId, timeMs: state.buzzTimes[teamId], stateVersion: verTb });
            }

            // Vòng 2 thường: TUYỆT ĐỐI KHÔNG pause thanh thời gian 5s bấm chuông khi có đội bấm!
            if (delay > 0) {
                state.isBuzzerLocked = true;
                state.pendingBuzzerTeam = teamId;
                addRoomBuzzCandidate(roomPin, teamId, winMs);
                const verPending = bumpStateVersion(state);
                broadcastState(socket, 'updateState', state, true);
                setRoomBuzzerDelayTimer(roomPin, setTimeout(() => {
                    if (state.pendingBuzzerTeam !== null) {
                        const best = pickFastestBuzzCandidate(roomPin, state.pendingBuzzerTeam, winMs);
                        const winnerId = best.teamId;
                        state.buzzedTeam = winnerId;
                        state.pendingBuzzerTeam = null;
                        state.isBuzzerLocked = true;
                        const verFinal = bumpStateVersion(state);
                        const buzzedPayload = {
                            buzzedTeam: winnerId,
                            buzzTimes: state.buzzTimes,
                            pin: roomPin,
                            stateVersion: verFinal
                        };
                        emitToRoomReliable(socket, 'buzzed', buzzedPayload, roomPin);
                        broadcastState(socket, 'updateState', state, true);
                    }
                }, delay));
                return replyAck({ success: true, pending: true, buzzedTeam: null, timeMs: state.buzzTimes[teamId], stateVersion: verPending });
            } else {
                state.isBuzzerLocked = true;
                state.buzzedTeam = teamId;
                state.pendingBuzzerTeam = null;
                const verFinal = bumpStateVersion(state);
                const buzzedPayload = {
                    buzzedTeam: teamId,
                    buzzTimes: state.buzzTimes,
                    pin: roomPin,
                    stateVersion: verFinal
                };
                emitToRoomReliable(socket, 'buzzed', buzzedPayload, roomPin);
                broadcastState(socket, 'updateState', state, true);
                return replyAck({ success: true, buzzedTeam: teamId, timeMs: state.buzzTimes[teamId], stateVersion: verFinal });
            }
        } else if (isPendingArbitration && isNewBuzz) {
            // Cửa sổ tranh chấp công bằng buzzerDelayMs: thêm ứng viên để so sánh thời gian phản xạ thực nhanh nhất!
            addRoomBuzzCandidate(roomPin, teamId, verifiedMs);
            broadcastState(socket);
            return replyAck({ success: true, pending: true, buzzedTeam: null, timeMs: state.buzzTimes[teamId], stateVersion: state.stateVersion || 0 });
        } else if (isNewBuzz) {
            // Cập nhật lại cho admin thấy thời gian của các đội bấm sau
            broadcastState(socket);
            return replyAck({ success: true, buzzedTeam: state.buzzedTeam, timeMs: state.buzzTimes[teamId], stateVersion: state.stateVersion || 0 });
        } else {
            return replyAck({ success: false, reason: 'locked', buzzedTeam: state.buzzedTeam, stateVersion: state.stateVersion || 0 });
        }
    });

    // --- NGẮT KẾT NỐI -> Xử lý giải phóng đội an toàn (có grace period) ---
    socket.on('disconnect', () => {
        if (socket._clockProbeInterval) {
            clearInterval(socket._clockProbeInterval);
            socket._clockProbeInterval = null;
        }
        const roomPin = socket.currentRoomPin;
        if (roomPin) {
            const room = roomManager.getRoom(roomPin);
            if (room) {
                if (room.connectedClients) room.connectedClients.delete(socket.id);
                const state = room.gameState;
                if (state.claimedTeams) {
                    for (let tid in state.claimedTeams) {
                        if (state.claimedTeams[tid].socketId === socket.id) {
                            state.claimedTeams[tid].disconnectedAt = Date.now();
                            // Grace period 30s trước khi giải phóng hoàn toàn
                            setTimeout(() => {
                                const currentRoom = roomManager.getRoom(roomPin);
                                if (currentRoom && currentRoom.gameState && currentRoom.gameState.claimedTeams) {
                                    const c = currentRoom.gameState.claimedTeams[tid];
                                    if (c && c.socketId === socket.id && c.disconnectedAt) {
                                        delete currentRoom.gameState.claimedTeams[tid];
                                        broadcastState(null, 'updateState', currentRoom.gameState);
                                        scheduleSaveRooms(2000);
                                    }
                                }
                            }, 30000);
                        }
                    }
                }
                broadcastDeviceStatus(roomPin);
            }
        } else {
            // Legacy desktop mode fallback
            let changed = false;
            for (let tid in gameState.claimedTeams) {
                if (gameState.claimedTeams[tid].socketId === socket.id) {
                    delete gameState.claimedTeams[tid];
                    changed = true;
                }
            }
            if (changed) io.emit('updateState', gameState);
        }
    });

    // --- ANTI-CHEAT: Ghi nhận gian lận và mở khoá ---
    socket.on('antiCheatViolation', (data) => {
        const state = getActiveState(socket);
        let tid = data.teamId;
        if (!tid) return;

        if (!state.antiCheatViolations) state.antiCheatViolations = {};
        if (!state.bannedTeams) state.bannedTeams = [];

        if (state.bannedTeams.includes(tid)) return;

        state.antiCheatViolations[tid] = (state.antiCheatViolations[tid] || 0) + 1;
        let count = state.antiCheatViolations[tid];

        if (count >= 3) {
            state.bannedTeams.push(tid);
            if (socket.currentRoomPin) {
                io.to(socket.currentRoomPin).emit('antiCheatBanned', { teamId: tid });
            } else { io.emit('antiCheatBanned', { teamId: tid }); }
            playSoundInRoom(socket, 'wrong');
        } else {
            if (socket.currentRoomPin) {
                io.to(socket.currentRoomPin).emit('antiCheatWarning', { teamId: tid, count: count, reason: data.reason });
            } else { io.emit('antiCheatWarning', { teamId: tid, count: count, reason: data.reason }); }
        }

        broadcastState(socket);
    });
    
    socket.on('unbanTeam', (teamId) => {
        const state = getActiveState(socket);
        if (!state.bannedTeams) return;
        state.bannedTeams = state.bannedTeams.filter(id => id !== teamId);
        if (state.antiCheatViolations) {
            state.antiCheatViolations[teamId] = 0;
        }
        if (socket.currentRoomPin) {
            io.to(socket.currentRoomPin).emit('antiCheatUnbanned', { teamId: teamId });
        } else { io.emit('antiCheatUnbanned', { teamId: teamId }); }
        broadcastState(socket);
    });


    // --- LỐI THOÁT KHẨN CẤP BÍ MẬT (Cô lập đúng phòng) ---
    socket.on('secretExitRequest', (data) => {
        const pin = socket.currentRoomPin;
        if (pin) {
            io.sockets.sockets.forEach(s => {
                if (s.isAdmin && s.currentRoomPin === pin) {
                    s.emit('secretExitRequest', data);
                }
            });
        } else {
            io.sockets.sockets.forEach(s => {
                if (s.isAdmin) s.emit('secretExitRequest', data);
            });
        }
    });
    
    socket.on('approveSecretExit', (data) => {
        const state = getActiveState(socket);
        if (!socket.isAdmin || !data) return;
        // Gửi lệnh thoát trực tiếp tới socket của đội yêu cầu
        for (let tid in state.claimedTeams) {
            if (String(tid) === String(data.teamId) && state.claimedTeams[tid] && state.claimedTeams[tid].socketId) {
                io.to(state.claimedTeams[tid].socketId).emit('approveSecretExit');
                break;
            }
        }
    });

    socket.on('showOverlayGrid', () => {
        const state = getActiveState(socket);
state.isGridVisibleOnOverlay = true;
        broadcastState(socket);
        playSoundInRoom(socket, 'choose_package');
    });

    socket.on('hideOverlayGrid', () => {
        const state = getActiveState(socket);
state.isGridVisibleOnOverlay = false;
        broadcastState(socket);
    });


    // --- ADMIN: Bảng Điểm Tổng Hợp ---
    socket.on('toggleOverallScoreboard', (show) => {
        const state = getActiveState(socket);
state.showOverallScoreboard = show;
        broadcastState(socket);
    });

    socket.on('updateScoreboardBg', (base64Data) => {
        const state = getActiveState(socket);
        try {
            if (typeof base64Data !== 'string') return;
            const matches = base64Data.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
            if (matches && matches.length === 3) {
                const buffer = Buffer.from(matches[2], 'base64');
                if (buffer.length > 10 * 1024 * 1024) return; // Max 10MB
                const ext = matches[1] === 'image/jpeg' ? 'jpg' : (matches[1] === 'image/webp' ? 'webp' : 'png');
                const roomPrefix = socket.currentRoomPin ? `room_${socket.currentRoomPin}_` : '';
                const filename = `${roomPrefix}bg_custom_${Date.now()}.${ext}`;
                const bgPath = path.join(basePath, 'Themes', 'Background', filename);
                fs.writeFileSync(bgPath, buffer);
                state.scoreboardBg = `/Themes/Background/${filename}`;
                broadcastState(socket);
            }
        } catch(e) {
            console.error("Lỗi cập nhật ảnh nền bảng điểm:", e);
        }
    });

    socket.on('updateTeamAvatar', (data) => {
        const state = getActiveState(socket);
        try {
            if (!data || typeof data.base64Data !== 'string') return;
            const tid = parseInt(data.teamId, 10);
            if (isNaN(tid) || tid < 1 || tid > 6) return;
            const matches = data.base64Data.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
            if (matches && matches.length === 3) {
                const buffer = Buffer.from(matches[2], 'base64');
                if (buffer.length > 5 * 1024 * 1024) return; // Max 5MB
                const roomPrefix = (socket.currentRoomPin && socket.currentRoomPin !== '000000') ? `room_${socket.currentRoomPin}_` : '';
                const filename = `${roomPrefix}${tid}.png`;
                const avatarPath = path.join(basePath, 'Themes', 'Avatars', filename);
                fs.writeFileSync(avatarPath, buffer);
                
                if (!state.avatarTimestamps) state.avatarTimestamps = {};
                if (!state.teamAvatars) state.teamAvatars = {};
                state.avatarTimestamps[tid] = Date.now();
                state.teamAvatars[tid] = `/Themes/Avatars/${filename}`;
                
                broadcastState(socket);
            }
        } catch(e) {
            console.error("Lỗi cập nhật avatar đội:", e);
        }
    });

    socket.on('syncQuestionBank', (payload) => {
        const state = getActiveState(socket);
        const rawBank = (payload && payload.bank) ? payload.bank : payload;
        if (!rawBank || typeof rawBank !== 'object') return;
        const normBank = normalizeQuestionBankServer(rawBank);
        const taggedWorking = videoQuota.cloneAndTagBank(normBank);
        state.originalQuestionBank = videoQuota.cloneAndTagBank(normBank);
        state.questionBank = taggedWorking;
        state.swapLog = [];
        state.questionBankRevision = (state.questionBankRevision || 0) + 1;
        state.questionCount = {
            "10": taggedWorking["10"].length,
            "20": taggedWorking["20"].length,
            "40": taggedWorking["40"].length
        };
        const teamCnt = (state.settings && parseInt(state.settings.teamCount, 10)) || (Array.isArray(state.teams) ? state.teams.length : 4);
        const qPerTeam = (state.settings && parseInt(state.settings.questionsPerTeam, 10)) || 3;
        const clamped = videoQuota.clampMaxVideoPerTeam(
            state.settings && state.settings.maxVideoPerTeam,
            taggedWorking,
            teamCnt,
            qPerTeam
        );
        if (state.settings) {
            state.settings.maxVideoPerTeam = clamped.value;
        }
        state.videoQuotaStats = clamped.stats;
        if (clamped.clamped) {
            emitActionError(socket, `⚠️ Bộ đề mới có định mức video tối thiểu K_min = ${clamped.value}. Hệ thống đã tự động nâng giới hạn từ ${clamped.previousValue} lên ${clamped.value} câu/đội!`);
        }
        if (socket.currentRoomPin) {
            scheduleSaveRooms(150);
        } else {
            saveStateToDiskSync();
        }
        broadcastState(socket);
    });

    socket.on('setQuestionCount', (counts) => {
        const state = getActiveState(socket);
        if (counts && typeof counts === 'object') {
            state.questionCount = {
                "10": Math.max(0, parseInt(counts["10"], 10) || 0),
                "20": Math.max(0, parseInt(counts["20"], 10) || 0),
                "40": Math.max(0, parseInt(counts["40"], 10) || 0)
            };
        }
        if (socket.currentRoomPin) {
            scheduleSaveRooms(150);
        } else {
            saveStateToDiskSync();
        }
        broadcastState(socket);
    });

    socket.on('getSystemFonts', () => {
        const systemFonts = Object.keys(fontDictionary);
        const combined = Array.from(new Set([...STANDARD_FONTS, ...systemFonts])).sort((a, b) => a.localeCompare(b));
        socket.emit('systemFonts', combined);
    });
});

// Use fontDictionary keys merged with standard web fonts for precise font delivery
app.get('/api/fonts', async (req, res) => {
    if (fontScanPromise) await fontScanPromise;
    const systemFonts = Object.keys(fontDictionary);
    const combined = Array.from(new Set([...STANDARD_FONTS, ...systemFonts])).sort((a, b) => a.localeCompare(b));
    res.json(combined);
});

const PORT = process.env.PORT || 39281;
const HOST = process.env.HOST || '0.0.0.0';

server.listen(PORT, HOST, () => {
    console.log(`🚀 Server Econova Show đang chạy tại http://${HOST}:${PORT}`);
    if (process.env.IS_DESKTOP_APP === 'true') {
        try {
            const dgram = require('dgram');
            const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
            udp.on('error', () => {});
            udp.on('message', (msg, rinfo) => {
                if (msg && msg.toString('utf8').startsWith('ECONOVA_DISCOVER')) {
                    const reply = Buffer.from(JSON.stringify({
                        app: 'econova-show',
                        hostName: os.hostname(),
                        port: Number(PORT) || 39281,
                        roomPIN: gameState.roomPIN || 'LOCAL'
                    }));
                    try { udp.send(reply, 0, reply.length, rinfo.port, rinfo.address); } catch (_) {}
                }
            });
            udp.bind(39282, () => {
                try { udp.setBroadcast(true); } catch (_) {}
                console.log('📡 LAN Auto-Discovery UDP đang bật trên cổng 39282');
            });
        } catch (_) {}
    }
    
    global.startFixedTunnel = async function(socket, data) {
        // Obsolete function since we use Virtual LAN. Just return success with localhost to not break UI logic.
        if (socket) socket.emit('publicLinkResult', { success: true, url: 'Vui lòng dùng IP LAN ở mục 1.' });
    }
});

// Auto-save logic
let lastSavedState = "";
function saveStateToDiskSync() {
    try {
        let stateToSave = {
            roomPIN: gameState.roomPIN,
            isRoomOpen: gameState.isRoomOpen,
            teams: gameState.teams,
            playedQuestions: gameState.playedQuestions,
            turnOrder: gameState.turnOrder,
            turnStats: gameState.turnStats,
            playedTeams: gameState.playedTeams,
            hopeStarUsedTeams: gameState.hopeStarUsedTeams,
            unlockedAudios: gameState.unlockedAudios,
            hasPlayedIntro: gameState.hasPlayedIntro,
            settings: gameState.settings,
            lockedTeams: gameState.lockedTeams,
            scoreboardBg: gameState.scoreboardBg,
            avatarTimestamps: gameState.avatarTimestamps,
            questionCount: gameState.questionCount,
            lockedPackage: gameState.lockedPackage,
            teamQuestionHistory: gameState.teamQuestionHistory,
            currentQuestion: gameState.currentQuestion,
            activeBankSlot: gameState.activeBankSlot,
            pendingPackage: gameState.pendingPackage,
            antiCheatViolations: gameState.antiCheatViolations,
            bannedTeams: gameState.bannedTeams,
            timerConfig: gameState.timerConfig,
            activeRound: gameState.activeRound
        };
        let currentState = JSON.stringify(stateToSave);
        if (currentState !== lastSavedState) {
            const finalPath = STATE_FILE;
            const tempPath = STATE_FILE + '.tmp';
            fs.writeFileSync(tempPath, currentState);
            fs.renameSync(tempPath, finalPath);
            lastSavedState = currentState;
        }
    } catch (e) {
        console.error("Lỗi khi ghi đĩa gameState:", e);
    }
}
global.saveStateToDiskSync = saveStateToDiskSync;

setInterval(() => {
    saveStateToDiskSync();
}, 2000);

// Xử lý tắt an toàn (Graceful Shutdown) để không bị kẹt mạng
function gracefulShutdown() {
    console.log('\n🛑 Đang ngắt kết nối an toàn để giải phóng đường dẫn...');
    if (global.activeTunnel) {
        global.activeTunnel.close();
    }
    setTimeout(() => {
        process.exit(0);
    }, 500); // Chờ nửa giây để tín hiệu kịp gửi đi
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);