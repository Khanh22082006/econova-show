/**
 * public/shared/olympia3d-hud.js (v11)
 * Hệ thống vật thể 3D liền khối chuẩn truyền hình cho Olympia 26/27 (Display & OBS Overlay):
 * - Xóa hoàn toàn các vật thể rời rạc đứng trơ trọi ở lề.
 * - Sapphire3D (O22/24): Khung vát góc kim loại 2 lớp (vỏ titan-vàng + mặt xanh sapphire lõm) hàn liền nhau,
 *   cửa trượt cùng màu che khung thí sinh bên phải trên Overlay rồi mở trượt ra, trục Timeline dọc cho Tăng Tốc.
 * - Crimson3D (O19/20): Thanh trục thép xước ngang có khớp siết (bolted collars) xuyên và khóa chặt
 *   khung câu hỏi đỏ ruby (gắn liền tab tên mép trên) với hộp điểm chính bên phải căn giữa theo trục ngang.
 * - Chuỗi animation truyền hình 3 nhịp (~0,9–1,1s rồi đứng yên):
 *   (1) Kéo dài thanh trục / sống khung → (2) Nở chiều cao khung & kéo lên tab / mở cửa trượt → (3) Xoay 3D chi tiết.
 */
(function (global) {
    'use strict';

    const hex = (h) => [
        parseInt(h.slice(1, 3), 16) / 255,
        parseInt(h.slice(3, 5), 16) / 255,
        parseInt(h.slice(5, 7), 16) / 255
    ];

    const PALETTES = {
        sapphire3d: {
            style: 'chamfer',
            outerMetal: [hex('#dce6f7'), hex('#667ea8')],
            trim: hex('#e8c15a'),
            accent: hex('#38bdf8'),
            slab: [hex('#0f2d73'), hex('#06153d')],
            bar: [hex('#123688'), hex('#071a4a')],
            plate: {
                normal: [hex('#173e94'), hex('#0a205c')],
                active: [hex('#f8fbff'), hex('#d8e6fb')],
                buzzed: [hex('#f59e0b'), hex('#b45309')],
                winner: [hex('#fde68a'), hex('#eab308')],
                wrong: [hex('#ef4444'), hex('#991b1b')],
                correct: [hex('#34d399'), hex('#047857')]
            },
            chip: [hex('#071438'), hex('#03091f')],
            rod: [hex('#d8e4f5'), hex('#5d749c')]
        },
        crimson3d: {
            style: 'round',
            outerMetal: [hex('#e5e8ef'), hex('#6e7482')],
            trim: hex('#d4d8e2'),
            accent: hex('#f43f5e'),
            slab: [hex('#5e0c18'), hex('#29040a')],
            bar: [hex('#4d0a14'), hex('#230308')],
            plate: {
                normal: [hex('#70111f'), hex('#3d0710')],
                active: [hex('#e11d48'), hex('#9f1239')],
                buzzed: [hex('#f59e0b'), hex('#b45309')],
                winner: [hex('#fde68a'), hex('#eab308')],
                wrong: [hex('#ef4444'), hex('#7f1d1d')],
                correct: [hex('#34d399'), hex('#047857')]
            },
            chip: [hex('#26040a'), hex('#120205')],
            rod: [hex('#f0f3f8'), hex('#6b7280')]
        }
    };

    const SEL = {
        cap: '.o3d-score-cap, .o3d-center-cap, .tt-name-tab',
        chip: '.card-score, .lf-bb-score, .ov-chip-score, .answer-time',
        plate: '.ls-card, .lf-bb-card, .ov-score-chip, .vcnv-buzzer-item, .lm-rank-row',
        bar: '.ls-topbar, .lf-topbar',
        slab: '.ls-question-area, .lf-q-area, .vcnv-q, .lm-question-bar, .lm-media-box, .tt-answer-entry, .reveal-card, ' +
            '.ob-reveal-card, .gs-card, .gs-plinth-header, .gs-plinth-body, .ov-qbox, .ov-stage-main, .ov-sb-card, ' +
            '.lg-row, .lg-center-row, .lg-image-container, .draw-lot-card, .draw-lots-title, .o3d-main-score-box'
    };
    const ALL_SEL = [SEL.cap, SEL.chip, SEL.plate, SEL.bar, SEL.slab].join(', ');

    const HUD_VS = `
        attribute vec3 aPos;
        attribute vec3 aNorm;
        uniform mat4 uM;
        uniform vec2 uView;
        uniform float uD;
        varying vec3 vN;
        varying vec3 vLN;
        varying vec3 vP;
        void main() {
            vec4 p = uM * vec4(aPos, 1.0);
            float w = p.w;
            float cw = w - p.z / uD;
            float f = cw / w;
            gl_Position = vec4(
                (2.0 / uView.x) * (p.x - 0.5 * uView.x * w),
                -(2.0 / uView.y) * (p.y - 0.5 * uView.y * w),
                -p.z / 2400.0 * f,
                cw
            );
            vN = normalize(mat3(uM) * aNorm);
            vLN = aNorm;
            vP = aPos;
        }
    `;

    const HUD_FS = `
        precision mediump float;
        varying vec3 vN;
        varying vec3 vLN;
        varying vec3 vP;
        uniform vec3 uFaceA;
        uniform vec3 uFaceB;
        uniform vec3 uTrim;
        uniform vec3 uAccent;
        uniform vec2 uSize;
        uniform float uMode;
        uniform float uAlpha;
        uniform float uGlow;
        void main() {
            vec3 N = normalize(vN);
            vec3 L1 = normalize(vec3(-0.30, -0.58, 0.76));
            vec3 L2 = normalize(vec3(0.45, 0.35, 0.82));
            vec3 V = vec3(0.0, 0.0, 1.0);
            float d1 = max(dot(N, L1), 0.0);
            float d2 = max(dot(N, L2), 0.0) * 0.35;
            vec3 H1 = normalize(L1 + V);
            float sp = pow(max(dot(N, H1), 0.0), 42.0);
            float isFace = step(0.97, vLN.z);
            vec2 uv = clamp(vP.xy / max(uSize, vec2(1.0)), 0.0, 1.0);
            vec3 col;

            if (uMode < 0.5) {
                // Mode 0: Vật thể hộp 3D mặt đặc + viền vát kim loại nổi
                vec3 faceCol = mix(uFaceA, uFaceB, uv.y);
                // Ánh sáng studio dịu từ mép trên
                faceCol += (uAccent * 0.06 + vec3(0.05)) * exp(-uv.y * 4.5);
                faceCol *= 0.90 + 0.14 * d1 + 0.06 * d2;
                faceCol += vec3(1.0) * sp * 0.05;
                // Viền vát kim loại 2 tông sáng tối theo hướng mặt
                float bevelLit = 0.55 + 0.55 * d1 + 0.25 * d2;
                float sideShade = mix(0.46, 1.0, step(0.25, vLN.z));
                vec3 trimCol = uTrim * bevelLit * sideShade + vec3(1.0) * sp * 0.65;
                col = mix(trimCol, faceCol, isFace);
            } else if (uMode < 1.5) {
                // Mode 1: Thanh trục thép xước / vòng khớp nối (brushed metal cylinder)
                float sheen = smoothstep(-0.75, 0.75, -N.y * 0.85 + N.z * 0.35);
                vec3 base = mix(uFaceB, uFaceA, sheen);
                float specBand = pow(max(dot(N, normalize(vec3(0.0, -0.45, 0.89))), 0.0), 26.0);
                col = base * (0.60 + 0.45 * d1) + vec3(1.0) * (specBand * 0.52 + sp * 0.28);
                col += uAccent * uGlow;
            } else {
                // Mode 2: Nút tròn / trục Timeline phát sáng
                float rim = pow(1.0 - max(N.z, 0.0), 1.8);
                vec3 base = mix(uFaceA, uFaceB, uv.y);
                col = base * (0.75 + 0.35 * d1) + uAccent * (0.35 + rim * 0.65) + vec3(1.0) * sp * 0.55;
            }
            gl_FragColor = vec4(col * uAlpha, uAlpha);
        }
    `;

    function roundedRect(w, h, r, seg) {
        const pts = [];
        const cs = [[w - r, r, -Math.PI / 2], [w - r, h - r, 0], [r, h - r, Math.PI / 2], [r, r, Math.PI]];
        for (const [cx, cy, a0] of cs) {
            for (let i = 0; i <= seg; i++) {
                const a = a0 + (i / seg) * (Math.PI / 2);
                pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
            }
        }
        return pts;
    }

    function circlePts(r, n) {
        const pts = [];
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2;
            pts.push([r + Math.cos(a) * r, r + Math.sin(a) * r]);
        }
        return pts;
    }

    function outlineFor(kind, style, w, h) {
        if (style === 'round') {
            let r;
            if (kind === 'plate' || kind === 'chip') r = Math.min(18, h / 2);
            else if (kind === 'bar') r = Math.min(20, h / 2);
            else r = Math.min(22, h / 2);
            r = Math.max(3, Math.min(r, w / 2 - 1, h / 2 - 1));
            return roundedRect(w, h, r, 6);
        }
        let c;
        if (kind === 'slab') c = Math.min(h * 0.16, 22);
        else if (kind === 'bar') c = Math.min(h * 0.18, 20);
        else if (kind === 'plate') c = Math.min(h * 0.24, 12);
        else c = Math.min(h * 0.26, 7);
        c = Math.max(2, Math.min(c, w / 4, h / 2 - 1));
        return [[c, 0], [w - c, 0], [w, c], [w, h - c], [w - c, h], [c, h], [0, h - c], [0, c]];
    }

    function extrude(P, zf, depth, b) {
        const n = P.length;
        const pos = [], nor = [];
        let cx = 0, cy = 0;
        for (const p of P) { cx += p[0]; cy += p[1]; }
        cx /= n; cy /= n;
        const en = [];
        for (let i = 0; i < n; i++) {
            const a = P[i], c = P[(i + 1) % n];
            const ex = c[0] - a[0], ey = c[1] - a[1];
            const L = Math.hypot(ex, ey);
            if (L < 1e-4) { en.push([0, -1]); continue; }
            let nx = ey / L, ny = -ex / L;
            const mx = (a[0] + c[0]) / 2 - cx, my = (a[1] + c[1]) / 2 - cy;
            if (nx * mx + ny * my < 0) { nx = -nx; ny = -ny; }
            en.push([nx, ny]);
        }
        const Q = P.map((p, i) => {
            const na = en[(i - 1 + n) % n], nb = en[i];
            const denom = Math.max(0.25, 1 + na[0] * nb[0] + na[1] * nb[1]);
            const k = b / denom;
            return [p[0] - (na[0] + nb[0]) * k, p[1] - (na[1] + nb[1]) * k];
        });
        const bz = b * 0.9;
        const zb = zf - bz;
        const zr = zf - depth;
        const tri = (a, bb, c, nn) => {
            pos.push(a[0], a[1], a[2], bb[0], bb[1], bb[2], c[0], c[1], c[2]);
            nor.push(nn[0], nn[1], nn[2], nn[0], nn[1], nn[2], nn[0], nn[1], nn[2]);
        };
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            tri([cx, cy, zf], [Q[i][0], Q[i][1], zf], [Q[j][0], Q[j][1], zf], [0, 0, 1]);
            const bl = Math.hypot(en[i][0] * 0.72, en[i][1] * 0.72, 0.69);
            const bn = [en[i][0] * 0.72 / bl, en[i][1] * 0.72 / bl, 0.69 / bl];
            const Pi = [P[i][0], P[i][1], zb], Pj = [P[j][0], P[j][1], zb];
            const Qi = [Q[i][0], Q[i][1], zf], Qj = [Q[j][0], Q[j][1], zf];
            tri(Pi, Pj, Qj, bn);
            tri(Pi, Qj, Qi, bn);
            const Ri = [P[i][0], P[i][1], zr], Rj = [P[j][0], P[j][1], zr];
            const sn = [en[i][0], en[i][1], 0];
            tri(Pi, Pj, Rj, sn);
            tri(Pi, Rj, Ri, sn);
        }
        return { pos: new Float32Array(pos), nor: new Float32Array(nor), count: pos.length / 3 };
    }

    // Trục trụ ngang (dọc trục X) cho thanh trục thép cơ khí Crimson O19/20
    function cylinderX(r, x0, x1, seg) {
        const pos = [], nor = [];
        const v = (a, x) => [x, Math.cos(a) * r, Math.sin(a) * r];
        const push = (p, n) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); };
        for (let i = 0; i < seg; i++) {
            const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
            const n0 = [0, Math.cos(a0), Math.sin(a0)], n1 = [0, Math.cos(a1), Math.sin(a1)];
            push(v(a0, x0), n0); push(v(a1, x0), n1); push(v(a1, x1), n1);
            push(v(a0, x0), n0); push(v(a1, x1), n1); push(v(a0, x1), n0);
        }
        return { pos: new Float32Array(pos), nor: new Float32Array(nor), count: pos.length / 3 };
    }

    // Trục trụ dọc (dọc trục Y) cho cột Timeline Tăng Tốc
    function cylinderY(r, y0, y1, seg) {
        const pos = [], nor = [];
        const v = (a, y) => [Math.cos(a) * r, y, Math.sin(a) * r];
        const push = (p, n) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); };
        for (let i = 0; i < seg; i++) {
            const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
            const n0 = [Math.cos(a0), 0, Math.sin(a0)], n1 = [Math.cos(a1), 0, Math.sin(a1)];
            push(v(a0, y0), n0); push(v(a1, y0), n1); push(v(a1, y1), n1);
            push(v(a0, y0), n0); push(v(a1, y1), n1); push(v(a0, y1), n0);
        }
        return { pos: new Float32Array(pos), nor: new Float32Array(nor), count: pos.length / 3 };
    }

    function stateOf(el) {
        const c = el.classList;
        if (c.contains('buzzed')) return 'buzzed';
        if (c.contains('winner') || c.contains('gs-rank-1')) return 'winner';
        if (c.contains('tt-wrong-entry') || c.contains('wrong') || c.contains('wrong-row')) return 'wrong';
        if (c.contains('correct') || c.contains('opened') || c.contains('done')) return 'correct';
        if (c.contains('active')) return 'active';
        return 'normal';
    }

    function kindOf(el) {
        if (el.matches(SEL.cap)) return 'plate';
        if (el.matches(SEL.chip)) return 'chip';
        if (el.matches(SEL.plate)) return 'plate';
        if (el.matches(SEL.bar)) return 'bar';
        return 'slab';
    }

    class Olympia3DHud {
        constructor(gl, options = {}) {
            this.gl = gl;
            this.mode = options.mode === 'overlay' ? 'overlay' : 'display';
            this.available = false;
            this.entrance = true;
            this.token = 0;
            this.tokenAt = performance.now();
            this.items = [];
            this.connectors = [];
            this.cache = new Map();
            this.connCache = new Map();
            this.theme = 'sapphire3d';
            this._styleEl = null;
            this._init();
        }

        _init() {
            const gl = this.gl;
            if (!gl) return;
            const compile = (type, src) => {
                const s = gl.createShader(type);
                gl.shaderSource(s, src);
                gl.compileShader(s);
                if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
                    console.warn('[Olympia3DHud] shader compile failed:', gl.getShaderInfoLog(s));
                    return null;
                }
                return s;
            };
            const vs = compile(gl.VERTEX_SHADER, HUD_VS);
            const fs = compile(gl.FRAGMENT_SHADER, HUD_FS);
            if (!vs || !fs) return;
            const prog = gl.createProgram();
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
            this.prog = prog;
            const U = (n) => gl.getUniformLocation(prog, n);
            this.loc = {
                aPos: gl.getAttribLocation(prog, 'aPos'),
                aNorm: gl.getAttribLocation(prog, 'aNorm'),
                uM: U('uM'), uView: U('uView'), uD: U('uD'),
                uFaceA: U('uFaceA'), uFaceB: U('uFaceB'), uTrim: U('uTrim'), uAccent: U('uAccent'),
                uSize: U('uSize'), uMode: U('uMode'), uAlpha: U('uAlpha'), uGlow: U('uGlow')
            };
            this.available = true;
        }

        setEntrance(on) { this.entrance = !!on; }
        bump() { this.token++; this.tokenAt = performance.now(); }

        enableDomReplacement(on) {
            const root = document.documentElement;
            if (on) {
                this._ensureStyle();
                root.classList.add('o3d-hud-on');
            } else {
                root.classList.remove('o3d-hud-on');
            }
        }

        _ensureStyle() {
            if (this._styleEl || typeof document === 'undefined') return;
            const sels = ALL_SEL.split(',').map(s => s.trim());
            const flat = sels.map(s => `html.o3d-hud-on[data-theme] body #mainContainer ${s}, html.o3d-hud-on[data-theme] body ${s}`).join(',\n');
            const pseudo = sels.map(s => `html.o3d-hud-on[data-theme] body #mainContainer ${s}::before, html.o3d-hud-on[data-theme] body #mainContainer ${s}::after`).join(',\n');
            const style = document.createElement('style');
            style.id = 'olympia3dHudStyle';
            style.textContent = `${flat} {
    background: transparent !important;
    background-image: none !important;
    border-color: transparent !important;
    box-shadow: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
}
${pseudo} {
    display: none !important;
}
html.o3d-hud-on #globalScoreboard,
html.o3d-hud-on .draw-lots-stage,
html.o3d-hud-on #lgReveal {
    background: transparent !important;
}
`;
            document.head.appendChild(style);
            this._styleEl = style;
        }

        _meshFor(kind, style, w, h, outer) {
            const rw = Math.round(w), rh = Math.round(h);
            const key = `${kind}|${style}|${rw}|${rh}|${outer ? 'o' : 'i'}|${this.mode}`;
            let m = this.cache.get(key);
            if (m) return m;
            const ov = this.mode === 'overlay';
            let bevel, zf, depth;
            if (outer) {
                bevel = Math.max(5, Math.min(ov ? 7 : 9, rh * 0.14));
                zf = -2;
                depth = ov ? 24 : 36;
            } else {
                bevel = Math.max(2, Math.min(kind === 'slab' || kind === 'bar' ? (ov ? 4 : 6) : 3, rh * 0.12));
                zf = kind === 'chip' ? 9 : (kind === 'plate' ? 5 : 1);
                depth = kind === 'chip' ? 10 : (kind === 'plate' ? 14 : (ov ? 20 : 30));
            }
            const geo = extrude(outlineFor(kind, style, rw, rh), zf, depth, bevel);
            m = this._upload(geo);
            if (this.cache.size > 320) {
                const first = this.cache.keys().next().value;
                this._free(this.cache.get(first));
                this.cache.delete(first);
            }
            this.cache.set(key, m);
            return m;
        }

        _connMesh(key, builder) {
            let m = this.connCache.get(key);
            if (!m) { m = this._upload(builder()); this.connCache.set(key, m); }
            return m;
        }

        _upload(geo) {
            const gl = this.gl;
            const pBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
            gl.bufferData(gl.ARRAY_BUFFER, geo.pos, gl.STATIC_DRAW);
            const nBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, nBuf);
            gl.bufferData(gl.ARRAY_BUFFER, geo.nor, gl.STATIC_DRAW);
            return { pBuf, nBuf, count: geo.count };
        }

        _free(m) {
            if (!m || !this.gl) return;
            try { this.gl.deleteBuffer(m.pBuf); this.gl.deleteBuffer(m.nBuf); } catch (_) {}
        }

        collect(ctx) {
            this.theme = PALETTES[ctx.theme] ? ctx.theme : 'sapphire3d';
            const pal = PALETTES[this.theme];
            const root = document.getElementById('mainContainer') || document.body;
            const rr = root.getBoundingClientRect();
            const rootW = root.offsetWidth || 1920;
            const s = rr.width / rootW || 1;
            const now = ctx.now;
            const items = [];
            const boxMap = new Map();
            const sigParts = [this.theme, ctx.vw, ctx.vh, rr.left.toFixed(1), rr.top.toFixed(1), s.toFixed(4)];

            const opCache = new Map();
            const opacityOf = (node) => {
                let op = 1, cur = node;
                while (cur && cur !== document.documentElement) {
                    if (opCache.has(cur)) { op *= opCache.get(cur); break; }
                    const cs = getComputedStyle(cur);
                    if (cs.display === 'none') { op = 0; break; }
                    op *= parseFloat(cs.opacity);
                    if (op < 0.01) break;
                    cur = cur.parentElement;
                }
                opCache.set(node, op);
                return op;
            };

            const els = document.querySelectorAll(ALL_SEL);
            let idx = 0;
            for (const el of els) {
                const w = el.offsetWidth, h = el.offsetHeight;
                if (!w || !h) { el._o3dVis = false; continue; }
                const cs = getComputedStyle(el);
                if (cs.visibility === 'hidden') { el._o3dVis = false; continue; }
                const op = opacityOf(el);
                if (op < 0.02) { el._o3dVis = false; continue; }

                let x = 0, y = 0, cur = el, reached = false;
                while (cur) {
                    if (cur === root) { reached = true; break; }
                    x += cur.offsetLeft; y += cur.offsetTop;
                    const op2 = cur.offsetParent;
                    if (!op2) break;
                    if (op2 !== root) { x += op2.clientLeft; y += op2.clientTop; }
                    cur = op2;
                }
                if (cur === root) reached = true;

                const kind = kindOf(el);
                if (kind === 'bar' && this.theme === 'crimson3d') { el._o3dVis = false; continue; }
                const isSapphireOverlay = this.mode === 'overlay' && this.theme === 'sapphire3d';
                if (el.classList.contains('ov-stage-main') && (!isSapphireOverlay || !el.closest('.ov-rail-wrap.visible'))) {
                    el._o3dVis = false;
                    continue;
                }
                if (isSapphireOverlay && el.classList.contains('ov-qbox') && el.closest('.ov-stage-main')) {
                    el._o3dVis = false;
                    continue;
                }
                const state = stateOf(el);
                let mat;
                if (reached) {
                    let M = new DOMMatrix();
                    let ox = w / 2, oy = h / 2;
                    if (cs.transform && cs.transform !== 'none') {
                        try { M = new DOMMatrix(cs.transform); } catch (_) {}
                        const to = (cs.transformOrigin || '').split(' ');
                        ox = parseFloat(to[0]) || ox;
                        oy = parseFloat(to[1]) || oy;
                    }
                    const par = kind === 'chip' ? el.parentElement : null;
                    const pcs = par ? getComputedStyle(par) : null;
                    if (pcs && pcs.transform && pcs.transform !== 'none') {
                        try { M = new DOMMatrix(pcs.transform).multiply(M); } catch (_) {}
                    }
                    mat = new DOMMatrix().translate(rr.left, rr.top).scale(s, s, s)
                        .translate(x + ox, y + oy).multiply(M).translate(-ox, -oy);
                    boxMap.set(el, { x, y, w, h, kind, op });
                } else {
                    const r = el.getBoundingClientRect();
                    mat = new DOMMatrix().translate(r.left, r.top).scale(r.width / w || 1, r.height / h || 1, 1);
                }

                // Chuỗi animation 3 nhịp theo vai trò vật thể (không animate lệch pha chip con)
                const wasVisible = el._o3dVis;
                el._o3dVis = true;
                if (this.entrance && kind !== 'chip' && el._o3dEnt !== this.token) {
                    const fresh = wasVisible === undefined ? (now - this.tokenAt < 1400) : (wasVisible === false);
                    if (fresh) {
                        el._o3dEnt = this.token;
                        this._choreograph(el, kind, idx);
                    }
                }

                const inset = (kind === 'plate' || kind === 'chip') ? 2 : 0;
                const mw = Math.max(4, w - inset * 2), mh = Math.max(4, h - inset * 2);
                const drawMat = mat.translate(inset, inset);
                const isMainChassis = el.matches('.ls-question-area, .lf-q-area, .lm-media-box, .vcnv-q, .gs-card, .o3d-main-score-box, .lg-image-container, .ov-sb-card')
                    || (isSapphireOverlay && el.classList.contains('ov-stage-main'))
                    || (el.classList.contains('ov-qbox') && (!isSapphireOverlay || !el.closest('.ov-stage-main')));
                const arr = drawMat.toFloat32Array();
                items.push({ kind, state, w: mw, h: mh, m: arr, alpha: Math.min(1, op), isMainChassis });
                sigParts.push(kind, state, Math.round(mw), Math.round(mh), op.toFixed(2), Array.prototype.map.call(arr, (v) => v.toFixed(2)).join(','));
                idx++;
            }

            this.items = items;
            this.pal = pal;
            this._rootMap = { left: rr.left, top: rr.top, s };
            this.connectors = this._buildConnectors(boxMap, ctx);
            for (const c of this.connectors) {
                sigParts.push(c.type, Math.round(c.x0 || 0), Math.round(c.y0 || 0), Math.round(c.x1 || 0), Math.round(c.y1 || 0), (c.t || 1).toFixed(2));
            }
            return sigParts.join('|');
        }

        // Chuỗi animation truyền hình 3 nhịp: kéo dài trục → nở khung / kéo lên tab → xoay 3D chi tiết
        _choreograph(el, kind, idx) {
            if (document.hidden || typeof el.animate !== 'function') return;
            try {
                if (kind === 'bar') {
                    // Nhịp 1: dải thanh trên kéo dài theo trục ngang
                    el.animate([
                        { transform: 'scaleX(0.12)' },
                        { transform: 'scaleX(1)' }
                    ], { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                } else if (el.matches('.ls-question-area, .lf-q-area, .vcnv-q, .ov-qbox, .lm-media-box')) {
                    // Nhịp 2: khung câu hỏi nở chiều cao khớp từ mép trục
                    el.animate([
                        { transform: 'scaleY(0.18)' },
                        { transform: 'scaleY(1)' }
                    ], { duration: 480, delay: 90, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                } else if (el.matches('.o3d-main-score-box')) {
                    // Hộp điểm chính trượt ngang từ thanh trục thép
                    el.animate([
                        { transform: 'translateX(-48px) scale(0.92)' },
                        { transform: 'translateX(0) scale(1)' }
                    ], { duration: 460, delay: 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                } else if (el.matches('.lf-pkg, .ov-vd-pkg, .draw-lot-card')) {
                    // Nhịp 3: xoay 3D quanh trục Y
                    el.animate([
                        { transform: 'perspective(1200px) rotateY(-68deg)' },
                        { transform: 'perspective(1200px) rotateY(0deg)' }
                    ], { duration: 520, delay: 180 + Math.min(idx, 6) * 45, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                } else if (el.matches('.tt-answer-entry, .lg-row, .lg-center-row')) {
                    // Trượt ngang kéo dài ra từ cột trục timeline / khung VCNV
                    el.animate([
                        { transform: 'translateX(-42px) scaleX(0.86)' },
                        { transform: 'translateX(0) scaleX(1)' }
                    ], { duration: 440, delay: 120 + Math.min(idx, 8) * 40, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                } else if (kind === 'plate') {
                    // Tab tên kéo lên từ mép trên khung câu hỏi
                    el.animate([
                        { transform: 'translateY(16px)' },
                        { transform: 'translateY(0)' }
                    ], { duration: 420, delay: 150 + Math.min(idx, 8) * 32, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none', composite: 'add' });
                }
            } catch (_) {}
        }

        // Xây dựng các khớp nối cơ khí & cột trục Timeline gắn trực tiếp vào tọa độ DOM thực tế
        _buildConnectors(boxMap, ctx) {
            const out = [];
            const railT = Math.min(1, Math.max(0.05, (ctx.now - this.tokenAt) / 360));
            const railEase = 1 - Math.pow(1 - railT, 3);

            // 1) Crimson3D (O19/20): Thanh trục thép ngang + vòng khớp siết nối khung câu hỏi với hộp điểm chính
            if (this.theme === 'crimson3d') {
                const pairs = [
                    ['lsQuestionArea', 'lsMainScoreBox'],
                    ['lfQArea', 'lfMainScoreBox'],
                    ['ovKdQBox', 'ovKdMainScoreBox'],
                    ['ovVdQBox', 'ovVdMainScoreBox']
                ];
                for (const [qId, sId] of pairs) {
                    const qEl = document.getElementById(qId);
                    const sEl = document.getElementById(sId);
                    const qb = qEl && boxMap.get(qEl);
                    const sb = sEl && boxMap.get(sEl);
                    if (qb && sb) {
                        const cy = qb.y + qb.h * 0.5;
                        const fullX0 = this.mode === 'overlay' ? Math.max(24, qb.x - 36) : 0;
                        const fullX1 = this.mode === 'overlay' ? Math.min(1896, sb.x + sb.w + 36) : 1920;
                        const midX = (fullX0 + fullX1) * 0.5;
                        const halfW = (fullX1 - fullX0) * 0.5 * railEase;
                        out.push({
                            type: 'hRod',
                            x0: midX - halfW,
                            x1: midX + halfW,
                            y0: cy,
                            r: this.mode === 'overlay' ? 12 : 16,
                            collars: [qb.x - 8, qb.x + qb.w + 8, sb.x - 8, sb.x + sb.w + 8],
                            t: railEase
                        });
                    }
                }
            }

            // 2) Tăng Tốc Ranking (O22): Cột trục dọc Timeline + nút tròn nối từng thẻ đáp án
            const ttCards = [];
            for (const [el, b] of boxMap.entries()) {
                if (el.classList.contains('tt-answer-entry')) ttCards.push(b);
            }
            if (ttCards.length > 0) {
                // Nhóm theo cột (1 cột cho <=4 TS, 2 cột đối xứng cho 5-8 TS)
                const cols = new Map();
                for (const b of ttCards) {
                    const colKey = b.x < 900 ? 'L' : 'R';
                    if (!cols.has(colKey)) cols.set(colKey, []);
                    cols.get(colKey).push(b);
                }
                for (const list of cols.values()) {
                    list.sort((a, b) => a.y - b.y);
                    const first = list[0], last = list[list.length - 1];
                    const spineX = Math.max(28, first.x - 42);
                    const yTop = first.y + first.h * 0.5 - 26;
                    const yBot = last.y + last.h * 0.5 + 26;
                    const yCur = yTop + (yBot - yTop) * railEase;
                    out.push({
                        type: 'vSpine',
                        x0: spineX,
                        y0: yTop,
                        y1: yCur,
                        nodes: list.map(b => ({ y: b.y + b.h * 0.5, tx: b.x })),
                        t: railEase
                    });
                }
            }

            return out;
        }

        draw(ctx) {
            if (!this.available) return;
            const gl = this.gl;
            const pal = this.pal || PALETTES.sapphire3d;
            gl.useProgram(this.prog);
            gl.enable(gl.DEPTH_TEST);
            gl.depthFunc(gl.LEQUAL);
            gl.disable(gl.CULL_FACE);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.uniform2f(this.loc.uView, ctx.vw, ctx.vh);
            gl.uniform1f(this.loc.uD, 3600);
            gl.uniform3fv(this.loc.uTrim, pal.trim);
            gl.uniform3fv(this.loc.uAccent, pal.accent);

            const rm = this._rootMap || { left: 0, top: 0, s: 1 };

            // Layer 0: Thanh trục thép cơ khí & cột Timeline (vẽ sát phía sau khớp khung)
            if (this.connectors.length) {
                gl.clear(gl.DEPTH_BUFFER_BIT);
                for (const c of this.connectors) this._drawConnector(c, pal, rm);
            }

            // Layer 1..3: Vỏ chassis + các khối bar/slab → plate → chip (4 lần clear depth)
            const layerOf = (k) => (k === 'chip' ? 3 : (k === 'plate' ? 2 : 1));
            const sorted = this.items.slice().sort((x, y) => layerOf(x.kind) - layerOf(y.kind));
            let curLayer = -1;
            for (const it of sorted) {
                const l = layerOf(it.kind);
                if (l !== curLayer) { gl.clear(gl.DEPTH_BUFFER_BIT); curLayer = l; }

                // Với khung chính, vẽ thêm lớp vỏ chassis kim loại dày phía sau (+8px mỗi cạnh)
                if (it.isMainChassis) {
                    const pad = this.mode === 'overlay' ? 6 : 8;
                    const outerMesh = this._meshFor(it.kind, pal.style, it.w + pad * 2, it.h + pad * 2, true);
                    const om = new DOMMatrix(Array.from(it.m)).translate(-pad, -pad, -4);
                    this._bind(outerMesh);
                    gl.uniformMatrix4fv(this.loc.uM, false, om.toFloat32Array());
                    gl.uniform3fv(this.loc.uFaceA, pal.outerMetal[0]);
                    gl.uniform3fv(this.loc.uFaceB, pal.outerMetal[1]);
                    gl.uniform3fv(this.loc.uTrim, pal.outerMetal[0]);
                    gl.uniform2f(this.loc.uSize, it.w + pad * 2, it.h + pad * 2);
                    gl.uniform1f(this.loc.uMode, 0);
                    gl.uniform1f(this.loc.uAlpha, it.alpha);
                    gl.uniform1f(this.loc.uGlow, 0);
                    gl.drawArrays(gl.TRIANGLES, 0, outerMesh.count);
                    gl.uniform3fv(this.loc.uTrim, pal.trim);
                }

                const mesh = this._meshFor(it.kind, pal.style, it.w, it.h, false);
                let a, b;
                if (it.kind === 'plate') [a, b] = pal.plate[it.state] || pal.plate.normal;
                else if (it.kind === 'chip') [a, b] = pal.chip;
                else if (it.kind === 'bar') [a, b] = pal.bar;
                else [a, b] = it.state === 'wrong' ? pal.plate.wrong : (it.state === 'winner' ? pal.plate.winner : pal.slab);

                this._bind(mesh);
                gl.uniformMatrix4fv(this.loc.uM, false, it.m);
                gl.uniform3fv(this.loc.uFaceA, a);
                gl.uniform3fv(this.loc.uFaceB, b);
                gl.uniform2f(this.loc.uSize, it.w, it.h);
                gl.uniform1f(this.loc.uMode, 0);
                gl.uniform1f(this.loc.uAlpha, it.alpha);
                gl.uniform1f(this.loc.uGlow, 0);
                gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
            }
        }

        _drawConnector(c, pal, rm) {
            const gl = this.gl;
            const drawRaw = (mesh, local, opts) => {
                const m = new DOMMatrix().translate(rm.left, rm.top).scale(rm.s, rm.s, rm.s).multiply(local);
                this._bind(mesh);
                gl.uniformMatrix4fv(this.loc.uM, false, m.toFloat32Array());
                gl.uniform3fv(this.loc.uFaceA, opts.a);
                gl.uniform3fv(this.loc.uFaceB, opts.b);
                gl.uniform2f(this.loc.uSize, opts.sw || 1, opts.sh || 1);
                gl.uniform1f(this.loc.uMode, opts.mode);
                gl.uniform1f(this.loc.uAlpha, opts.alpha);
                gl.uniform1f(this.loc.uGlow, opts.glow || 0);
                gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
            };

            if (c.type === 'hRod') {
                const len = Math.max(8, c.x1 - c.x0);
                const rod = this._connMesh(`hRod|${c.r}`, () => cylinderX(c.r, 0, 1, 24));
                drawRaw(rod, new DOMMatrix().translate(c.x0, c.y0, -18).scale(len, 1, 1), {
                    a: pal.rod[0], b: pal.rod[1], mode: 1, alpha: 1
                });
                const collar = this._connMesh(`hCollar|${c.r}`, () => cylinderX(c.r * 1.48, -10, 10, 24));
                for (const cx of c.collars) {
                    if (cx >= c.x0 && cx <= c.x1) {
                        drawRaw(collar, new DOMMatrix().translate(cx, c.y0, -18), {
                            a: pal.outerMetal[0], b: pal.outerMetal[1], mode: 1, alpha: 1
                        });
                    }
                }
            } else if (c.type === 'vSpine') {
                const len = Math.max(8, c.y1 - c.y0);
                const spine = this._connMesh('vSpine', () => cylinderY(4.5, 0, 1, 16));
                drawRaw(spine, new DOMMatrix().translate(c.x0, c.y0, -12).scale(1, len, 1), {
                    a: pal.accent, b: pal.outerMetal[1], mode: 2, alpha: 0.95
                });
                const nodeMesh = this._connMesh('tNode', () => extrude(circlePts(11, 24), 0, 10, 3));
                const armMesh = this._connMesh('tArm', () => cylinderX(2.5, 0, 1, 12));
                for (const nd of c.nodes) {
                    if (nd.y <= c.y1 + 4) {
                        drawRaw(nodeMesh, new DOMMatrix().translate(c.x0 - 11, nd.y - 11, -6), {
                            a: pal.accent, b: pal.outerMetal[0], mode: 2, alpha: 1, sw: 22, sh: 22
                        });
                        const armLen = Math.max(8, nd.tx - c.x0 - 8);
                        drawRaw(armMesh, new DOMMatrix().translate(c.x0 + 8, nd.y, -10).scale(armLen, 1, 1), {
                            a: pal.accent, b: pal.outerMetal[0], mode: 2, alpha: 0.9
                        });
                    }
                }
            }
        }

        _bind(mesh) {
            const gl = this.gl;
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.pBuf);
            gl.enableVertexAttribArray(this.loc.aPos);
            gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 0, 0);
            gl.bindBuffer(gl.ARRAY_BUFFER, mesh.nBuf);
            gl.enableVertexAttribArray(this.loc.aNorm);
            gl.vertexAttribPointer(this.loc.aNorm, 3, gl.FLOAT, false, 0, 0);
        }
    }

    global.Olympia3DHud = Olympia3DHud;
    global.Olympia3DHudPalettes = PALETTES;
})(window);
