/**
 * userManager.js — Hệ thống Tài Khoản & Bảo Mật Đa Lớp cho Econova Show
 * - Lớp 1: Chống dò mật khẩu (Rate limiting + Khóa tạm sau nhiều lần sai)
 * - Lớp 2: Mật khẩu băm Scrypt + Salt ngẫu nhiên (timingSafeEqual) + Token ký HMAC-SHA256
 * - Lớp 3: Phân quyền RBAC (superadmin / host) + Quyền sở hữu phòng + Thu hồi phiên (tokenVersion)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const basePath = process.env.ECONOVA_USER_DATA || __dirname;
const USERS_FILE = process.env.ECONOVA_USERS_FILE || path.join(basePath, 'users.json');
const SECRET_FILE = path.join(basePath, '.auth_secret');
const AUDIT_LOG_FILE = path.join(basePath, 'security_audit.log');

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 giờ
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000; // Khóa 5 phút sau 5 lần sai liên tiếp

function ensureParentDir(filePath) {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
        try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
    }
}

function loadOrCreateSecret() {
    if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 24) {
        return process.env.AUTH_SECRET;
    }
    try {
        if (fs.existsSync(SECRET_FILE)) {
            const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
            if (s.length >= 24) return s;
        }
        ensureParentDir(SECRET_FILE);
        const generated = crypto.randomBytes(48).toString('hex');
        fs.writeFileSync(SECRET_FILE, generated, { encoding: 'utf8', mode: 0o600 });
        return generated;
    } catch (e) {
        return crypto.randomBytes(48).toString('hex');
    }
}

const AUTH_SECRET = loadOrCreateSecret();

function hashPassword(password, existingSalt = null) {
    const salt = existingSalt || crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

function verifyPasswordHash(password, storedHash) {
    if (!password || !storedHash || typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, keyHex] = parts;
    try {
        const keyBuf = Buffer.from(keyHex, 'hex');
        const derivedBuf = crypto.scryptSync(password, salt, 64);
        if (keyBuf.length !== derivedBuf.length) return false;
        return crypto.timingSafeEqual(keyBuf, derivedBuf);
    } catch (e) {
        return false;
    }
}

function base64UrlEncode(str) {
    return Buffer.from(str, 'utf8').toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str) {
    let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return Buffer.from(b64, 'base64').toString('utf8');
}

class UserManager {
    constructor() {
        this.users = new Map(); // username (lowercase) -> user record
        this.failedAttempts = new Map(); // key (ip or username) -> { count, lockedUntil }
        this.rateBuckets = new Map(); // key -> { count, resetAt }
        this.loadUsers();
    }

    audit(event, meta = {}) {
        try {
            ensureParentDir(AUDIT_LOG_FILE);
            const line = JSON.stringify({ ts: new Date().toISOString(), event, ...meta }) + '\n';
            fs.appendFile(AUDIT_LOG_FILE, line, () => {});
        } catch (e) {}
    }

    loadUsers() {
        try {
            if (fs.existsSync(USERS_FILE)) {
                const raw = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
                if (Array.isArray(raw)) {
                    raw.forEach(u => {
                        if (u && u.username) {
                            this.users.set(u.username.toLowerCase(), u);
                        }
                    });
                }
            }
        } catch (e) {
            console.error('[UserManager] Lỗi đọc users.json:', e.message);
        }
    }

    saveUsers() {
        try {
            ensureParentDir(USERS_FILE);
            const arr = Array.from(this.users.values());
            fs.writeFileSync(USERS_FILE, JSON.stringify(arr, null, 2), { encoding: 'utf8', mode: 0o600 });
        } catch (e) {
            console.error('[UserManager] Lỗi lưu users.json:', e.message);
        }
    }

    checkRateLimit(bucketKey, limit = 20, windowMs = 60 * 1000) {
        const now = Date.now();
        let entry = this.rateBuckets.get(bucketKey);
        if (!entry || now > entry.resetAt) {
            entry = { count: 1, resetAt: now + windowMs };
            this.rateBuckets.set(bucketKey, entry);
            return { allowed: true, remaining: limit - 1 };
        }
        entry.count++;
        if (entry.count > limit) {
            return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
        }
        return { allowed: true, remaining: limit - entry.count };
    }

    checkLockout(key) {
        const entry = this.failedAttempts.get(key);
        if (!entry) return { locked: false };
        if (entry.lockedUntil && Date.now() < entry.lockedUntil) {
            return { locked: true, retryAfterSec: Math.ceil((entry.lockedUntil - Date.now()) / 1000) };
        }
        if (entry.lockedUntil && Date.now() >= entry.lockedUntil) {
            this.failedAttempts.delete(key);
        }
        return { locked: false };
    }

    recordFailedAttempt(key) {
        const now = Date.now();
        const entry = this.failedAttempts.get(key) || { count: 0, lockedUntil: 0 };
        entry.count += 1;
        if (entry.count >= MAX_FAILED_ATTEMPTS) {
            entry.lockedUntil = now + LOCKOUT_MS;
        }
        this.failedAttempts.set(key, entry);
        return entry;
    }

    clearFailedAttempts(key) {
        this.failedAttempts.delete(key);
    }

    signToken(user) {
        const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'ECONOVA' }));
        const payload = base64UrlEncode(JSON.stringify({
            sub: user.id,
            usr: user.username,
            role: user.role,
            ver: user.tokenVersion || 1,
            iat: Date.now(),
            exp: Date.now() + TOKEN_TTL_MS
        }));
        const sig = crypto.createHmac('sha256', AUTH_SECRET).update(`${header}.${payload}`).digest('base64')
            .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        return `${header}.${payload}.${sig}`;
    }

    verifyToken(token) {
        if (!token || typeof token !== 'string') return null;
        const clean = token.startsWith('Bearer ') ? token.slice(7).trim() : token.trim();
        const parts = clean.split('.');
        if (parts.length !== 3) return null;
        const [header, payload, sig] = parts;
        const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(`${header}.${payload}`).digest('base64')
            .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        try {
            const a = Buffer.from(sig);
            const b = Buffer.from(expectedSig);
            if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
            const decoded = JSON.parse(base64UrlDecode(payload));
            if (!decoded || !decoded.usr || !decoded.exp || Date.now() > decoded.exp) return null;
            const user = this.users.get(decoded.usr.toLowerCase());
            if (!user || user.disabled) return null;
            if ((user.tokenVersion || 1) !== (decoded.ver || 1)) return null;
            return this.toPublicUser(user);
        } catch (e) {
            return null;
        }
    }

    toPublicUser(user) {
        return {
            id: user.id,
            username: user.username,
            displayName: user.displayName,
            role: user.role,
            createdAt: user.createdAt,
            lastLoginAt: user.lastLoginAt || null
        };
    }

    register({ username, password, displayName }, ip = 'unknown') {
        const cleanUser = (username || '').toString().trim();
        if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(cleanUser)) {
            return { success: false, status: 400, message: 'Tên đăng nhập phải từ 3–32 ký tự (chỉ gồm chữ cái, số, dấu chấm, gạch dưới, gạch ngang).' };
        }
        if (!password || typeof password !== 'string' || password.length < 8) {
            return { success: false, status: 400, message: 'Mật khẩu phải có ít nhất 8 ký tự để đảm bảo bảo mật!' };
        }
        if (password.length > 128) {
            return { success: false, status: 400, message: 'Mật khẩu quá dài (tối đa 128 ký tự).' };
        }
        const key = cleanUser.toLowerCase();
        if (this.users.has(key)) {
            return { success: false, status: 409, message: 'Tên đăng nhập này đã tồn tại! Vui lòng chọn tên khác.' };
        }

        // Tài khoản đầu tiên trên hệ thống tự động nhận quyền superadmin; các tài khoản sau là host
        const isFirstUser = this.users.size === 0;
        const userRecord = {
            id: 'usr_' + crypto.randomBytes(8).toString('hex'),
            username: cleanUser,
            displayName: ((displayName || cleanUser).toString().trim()).slice(0, 60) || cleanUser,
            role: isFirstUser ? 'superadmin' : 'host',
            passwordHash: hashPassword(password),
            tokenVersion: 1,
            disabled: false,
            createdAt: Date.now(),
            lastLoginAt: Date.now()
        };

        this.users.set(key, userRecord);
        this.saveUsers();
        this.audit('USER_REGISTER', { username: cleanUser, role: userRecord.role, ip });

        const token = this.signToken(userRecord);
        return { success: true, token, user: this.toPublicUser(userRecord) };
    }

    login({ username, password }, ip = 'unknown') {
        const cleanUser = (username || '').toString().trim();
        const key = cleanUser.toLowerCase();
        const lockUser = this.checkLockout(`u:${key}`);
        const lockIp = this.checkLockout(`ip:${ip}`);
        if (lockUser.locked || lockIp.locked) {
            const wait = Math.max(lockUser.retryAfterSec || 0, lockIp.retryAfterSec || 0);
            return { success: false, status: 429, message: `Nhập sai quá nhiều lần. Vui lòng thử lại sau ${wait} giây.` };
        }

        const user = this.users.get(key);
        if (!user || user.disabled || !verifyPasswordHash(password, user.passwordHash)) {
            this.recordFailedAttempt(`u:${key}`);
            this.recordFailedAttempt(`ip:${ip}`);
            this.audit('LOGIN_FAILED', { username: cleanUser, ip });
            return { success: false, status: 401, message: 'Tên đăng nhập hoặc mật khẩu không chính xác!' };
        }

        this.clearFailedAttempts(`u:${key}`);
        this.clearFailedAttempts(`ip:${ip}`);
        user.lastLoginAt = Date.now();
        this.saveUsers();
        this.audit('LOGIN_SUCCESS', { username: user.username, role: user.role, ip });

        const token = this.signToken(user);
        return { success: true, token, user: this.toPublicUser(user) };
    }

    changePassword(username, currentPassword, newPassword, ip = 'unknown') {
        const user = this.users.get((username || '').toLowerCase());
        if (!user) return { success: false, status: 404, message: 'Không tìm thấy tài khoản.' };
        if (!verifyPasswordHash(currentPassword, user.passwordHash)) {
            return { success: false, status: 401, message: 'Mật khẩu hiện tại không đúng!' };
        }
        if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
            return { success: false, status: 400, message: 'Mật khẩu mới phải có ít nhất 8 ký tự!' };
        }
        user.passwordHash = hashPassword(newPassword);
        user.tokenVersion = (user.tokenVersion || 1) + 1; // Thu hồi toàn bộ token cũ
        this.saveUsers();
        this.audit('PASSWORD_CHANGED', { username: user.username, ip });
        const token = this.signToken(user);
        return { success: true, token, message: 'Đổi mật khẩu thành công! Các phiên cũ đã được đăng xuất.' };
    }

    revokeAllSessions(username, ip = 'unknown') {
        const user = this.users.get((username || '').toLowerCase());
        if (!user) return false;
        user.tokenVersion = (user.tokenVersion || 1) + 1;
        this.saveUsers();
        this.audit('SESSIONS_REVOKED', { username: user.username, ip });
        return true;
    }

    listUsers() {
        return Array.from(this.users.values()).map(u => this.toPublicUser(u));
    }
}

module.exports = new UserManager();
