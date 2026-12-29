/**
 * public/shared/olympia3d-scene.js (v13 — Multi-Element True 3D PBR Broadcast Engine via Three.js v0.149 Offline)
 * Kiến trúc tách rời hoàn toàn Lớp Khối 3D Thật (Three.js + PerspectiveCamera + Procedural CanvasTextures)
 * và Lớp Chữ Độc Lập (HTML Typography Layer):
 * - Procedural CanvasTextures: Brushed Metal, Deep Recessed Glass (neon rim + vignette + active top glow bleed),
 *   Contestant Plate gradients, Static Floor Reflection glow, Timer Beam & Flare sprite.
 * - UV Normalization trên ExtrudeGeometry để mọi texture 2D khớp 1:1 với bề mặt 3D không bị méo pixel.
 * - Sapphire3D (O22–O27): Khung titan xước vát cạnh + 4 nẹp góc vàng champagne + 2 khe đèn neon cyan hai bên +
 *   mũ giữa đối xứng + cửa trượt 3D trên OBS Overlay + rãnh timer chìm dưới đáy.
 * - Crimson3D (O19/20): Khung thép xước bo tròn + đinh tán góc kim loại + Top Cap + 2 trụ đứng + thanh trục thép
 *   ngang với vòng lục giác & vòng đệm Torus + rãnh timer đỏ→cam phát sáng.
 * - Render-on-Demand: 60fps khi lắp ráp / timer chạy / mở bi VCNV, 0% GPU khi tĩnh.
 */
(function (global) {
    'use strict';

    const PALETTES = {
        sapphire3d: {
            style: 'chamfer',
            bgTop: '#030a1e',
            bgBot: '#0a2356',
            accentHex: 0x38bdf8,
            accentCss: '#38bdf8',
            glowCss: '#00d4ff',
            trimHex: 0xe6c15a,
            trimCss: '#fbbf24',
            outerMetal: 0xcbd8ec,
            slabFace: 0xffffff,
            barFace: 0xffffff,
            plate: {
                normal: 0xffffff,
                active: 0xffffff,
                buzzed: 0xffffff,
                winner: 0xffffff,
                wrong: 0xffffff,
                correct: 0xffffff
            },
            chipFace: 0x040d29,
            sphereBase: 0x0f2d7a,
            sphereEmissive: 0x061542,
            sphereRevealed: 0x045d4a,
            rodMetal: 0xdbe6f6,
            shutterFace: 0x09215c
        },
        crimson3d: {
            style: 'round',
            bgTop: '#160409',
            bgBot: '#3c0b18',
            accentHex: 0xf43f5e,
            accentCss: '#fb7185',
            glowCss: '#fb923c',
            trimHex: 0xd8dee9,
            trimCss: '#f8fafc',
            outerMetal: 0xd4dbe6,
            slabFace: 0xffffff,
            barFace: 0xffffff,
            plate: {
                normal: 0xffffff,
                active: 0xffffff,
                buzzed: 0xffffff,
                winner: 0xffffff,
                wrong: 0xffffff,
                correct: 0xffffff
            },
            chipFace: 0x160206,
            sphereBase: 0x6e0b25,
            sphereEmissive: 0x2a030d,
            sphereRevealed: 0x880e2f,
            rodMetal: 0xe5eaf2,
            shutterFace: 0x5c0c19
        }
    };

    const SEL = {
        cap: '.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap, .tt-name-tab, .rc-name-tab',
        chip: '.card-score, .lf-bb-score, .ov-chip-score, .answer-time',
        plate: '.ls-card, .lf-bb-card, .ov-score-chip, .vcnv-buzzer-item, .lm-rank-row',
        bar: '.ls-topbar, .lf-topbar',
        slab: '.ls-question-area, .lf-q-area, .vcnv-q, .lm-question-bar, .lm-media-box, .tt-answer-entry, .reveal-card, ' +
            '.ob-reveal-card, .gs-card, .gs-plinth-header, .gs-plinth-body, .gs-stack-row, .ov-qbox, .ov-stage-main, .ov-sb-card, .ov-sb-mini-card, ' +
            '.vcnv-risk-card, .aud-seg-card, ' +
            '.lg-row, .lg-center-row, .lg-image-container, .draw-lot-card, .draw-lots-title, .o3d-main-score-box, .vd-pkg-card'
    };
    const ALL_SEL = [SEL.cap, SEL.chip, SEL.plate, SEL.bar, SEL.slab].join(', ');
    const TIMER_ANCHOR_SEL = '.ls-question-area, .lf-q-area, .vcnv-q, #ovVcnvQBox, .lm-media-box, #ovKdQBox, #ovVdQBox';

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
        if (el.matches(SEL.cap)) return 'cap';
        if (el.matches(SEL.chip)) return 'chip';
        if (el.matches(SEL.plate)) return 'plate';
        if (el.matches(SEL.bar)) return 'bar';
        return 'slab';
    }

    function easeOutCubic(t) {
        const x = Math.max(0, Math.min(1, t));
        return 1 - Math.pow(1 - x, 3);
    }

    function easeOutBack(t, overshoot = 1.15) {
        const x = Math.max(0, Math.min(1, t));
        const c3 = overshoot + 1;
        return 1 + c3 * Math.pow(x - 1, 3) + overshoot * Math.pow(x - 1, 2);
    }

    function makeChamferShape(w, h, cut) {
        const THREE = global.THREE;
        const c = Math.max(2, Math.min(cut, w * 0.25, h * 0.45));
        const hw = w / 2, hh = h / 2;
        const s = new THREE.Shape();
        s.moveTo(-hw + c, -hh);
        s.lineTo(hw - c, -hh);
        s.lineTo(hw, -hh + c);
        s.lineTo(hw, hh - c);
        s.lineTo(hw - c, hh);
        s.lineTo(-hw + c, hh);
        s.lineTo(-hw, hh - c);
        s.lineTo(-hw, -hh + c);
        s.closePath();
        return s;
    }

    function makeRoundedShape(w, h, rad) {
        const THREE = global.THREE;
        const r = Math.max(2, Math.min(rad, w * 0.45, h * 0.45));
        const hw = w / 2, hh = h / 2;
        const s = new THREE.Shape();
        s.moveTo(-hw + r, -hh);
        s.lineTo(hw - r, -hh);
        s.quadraticCurveTo(hw, -hh, hw, -hh + r);
        s.lineTo(hw, hh - r);
        s.quadraticCurveTo(hw, hh, hw - r, hh);
        s.lineTo(-hw + r, hh);
        s.quadraticCurveTo(-hw, hh, -hw, hh - r);
        s.lineTo(-hw, -hh + r);
        s.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
        s.closePath();
        return s;
    }

    function makeHollowChamferShape(outerW, outerH, wallW, wallH, outerCut, innerCut) {
        const THREE = global.THREE;
        const s = makeChamferShape(outerW, outerH, outerCut);
        const iw = Math.max(8, outerW - wallW * 2);
        const ih = Math.max(8, outerH - wallH * 2);
        const ic = Math.max(2, Math.min(innerCut, iw * 0.24, ih * 0.42));
        const hw = iw / 2, hh = ih / 2;
        const hole = new THREE.Path();
        // Clockwise winding for hole inside CCW outer shape
        hole.moveTo(-hw + ic, -hh);
        hole.lineTo(-hw, -hh + ic);
        hole.lineTo(-hw, hh - ic);
        hole.lineTo(-hw + ic, hh);
        hole.lineTo(hw - ic, hh);
        hole.lineTo(hw, hh - ic);
        hole.lineTo(hw, -hh + ic);
        hole.lineTo(hw - ic, -hh);
        hole.closePath();
        s.holes.push(hole);
        return s;
    }

    function makeTimerPedestalShape(w, h, cut) {
        const THREE = global.THREE;
        const hw = w / 2, hh = h / 2;
        const c = Math.max(4, Math.min(cut, h * 0.85, w * 0.14));
        const s = new THREE.Shape();
        // Flat top fused into bottom of hollow armor wall, 45° chamfered trapezoid bottom
        s.moveTo(-hw + c, -hh);
        s.lineTo(hw - c, -hh);
        s.lineTo(hw, hh);
        s.lineTo(-hw, hh);
        s.closePath();
        return s;
    }

    function makeCornerBracketShape(size, thickness, chamferCut) {
        const THREE = global.THREE;
        const s = new THREE.Shape();
        const L = Math.max(16, size);
        const t = Math.max(5, Math.min(thickness, L * 0.42));
        const c = Math.max(4, Math.min(chamferCut || t * 1.1, L * 0.45));
        // Flush 45° chamfered corner armor clasp anchored at outer bounding corner (0, 0) extending +X, -Y
        s.moveTo(c, 0);
        s.lineTo(L, 0);
        s.lineTo(L - t * 0.65, -t);
        s.lineTo(c + t * 0.38, -t);
        s.lineTo(t, -(c + t * 0.38));
        s.lineTo(t, -(L - t * 0.65));
        s.lineTo(0, -L);
        s.lineTo(0, -c);
        s.closePath();
        return s;
    }

    function createSapphireOpticalBackdrop(ctx) {
        // Kiến trúc Lăng kính Quang học — Deep midnight navy with layered translucent polygonal prism facets (NO floor grid, NO spotlight cones!)
        const bg = ctx.createLinearGradient(0, 0, 1024, 576);
        bg.addColorStop(0.0, '#071229');
        bg.addColorStop(0.48, '#0c1f47');
        bg.addColorStop(1.0, '#061024');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 1024, 576);

        // Subtle cool deep-space radial luminance behind center-top
        const rad = ctx.createRadialGradient(512, 230, 30, 512, 260, 520);
        rad.addColorStop(0, 'rgba(30, 64, 175, 0.24)');
        rad.addColorStop(0.55, 'rgba(15, 23, 42, 0.10)');
        rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, 1024, 576);

        // Layered geometric optical prism facets (architectural crystalline depth)
        const facets = [
            { pts: [[0, 0], [380, 0], [190, 576], [0, 576]], c0: 'rgba(14, 165, 233, 0.06)', c1: 'rgba(2, 6, 23, 0)' },
            { pts: [[160, 0], [560, 0], [340, 576], [40, 576]], c0: 'rgba(56, 189, 248, 0.05)', c1: 'rgba(2, 6, 23, 0)' },
            { pts: [[640, 0], [1024, 0], [1024, 576], [830, 576]], c0: 'rgba(14, 165, 233, 0.06)', c1: 'rgba(2, 6, 23, 0)' },
            { pts: [[480, 0], [880, 0], [990, 576], [680, 576]], c0: 'rgba(30, 64, 175, 0.09)', c1: 'rgba(2, 6, 23, 0)' },
            { pts: [[0, 310], [420, 110], [512, 288], [180, 576], [0, 576]], c0: 'rgba(186, 230, 253, 0.04)', c1: 'rgba(2, 6, 23, 0)' },
            { pts: [[1024, 290], [600, 120], [512, 288], [840, 576], [1024, 576]], c0: 'rgba(251, 191, 36, 0.035)', c1: 'rgba(2, 6, 23, 0)' }
        ];
        for (const f of facets) {
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(f.pts[0][0], f.pts[0][1]);
            for (let i = 1; i < f.pts.length; i++) ctx.lineTo(f.pts[i][0], f.pts[i][1]);
            ctx.closePath();
            const fg = ctx.createLinearGradient(f.pts[0][0], f.pts[0][1], f.pts[2][0], f.pts[2][1]);
            fg.addColorStop(0, f.c0);
            fg.addColorStop(1, f.c1);
            ctx.fillStyle = fg;
            ctx.fill();
            ctx.strokeStyle = 'rgba(125, 211, 252, 0.07)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
        }

        // Delicate diagonal optical refraction lines
        ctx.save();
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.065)';
        ctx.lineWidth = 1;
        for (const [x1, y1, x2, y2] of [[120, 0, 340, 576], [904, 0, 684, 576], [0, 180, 1024, 396]]) {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        }
        ctx.restore();
    }

    function createCrimsonVaultBackdrop(ctx) {
        // Vòm Thép Cơ Khí Trường Quay — Deep charcoal-burgundy industrial vault with receding curved steel ribs & warm forge back-glow
        const bg = ctx.createRadialGradient(512, 290, 40, 512, 290, 740);
        bg.addColorStop(0.0, '#440c1a');
        bg.addColorStop(0.48, '#2d0812');
        bg.addColorStop(1.0, '#1f060d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 1024, 576);

        // Receding dark curved architectural steel vault arches
        ctx.save();
        for (let i = 1; i <= 6; i++) {
            const rx = 140 + i * 95;
            const ry = 88 + i * 60;
            ctx.beginPath();
            ctx.ellipse(512, 300, rx, ry, 0, Math.PI * 0.92, Math.PI * 2.08);
            ctx.strokeStyle = `rgba(148, 163, 184, ${0.09 - i * 0.01})`;
            ctx.lineWidth = 14 - i * 1.4;
            ctx.stroke();

            ctx.beginPath();
            ctx.ellipse(512, 300, rx - 5, ry - 4, 0, Math.PI * 0.95, Math.PI * 2.05);
            ctx.strokeStyle = `rgba(244, 63, 94, ${0.07 - i * 0.008})`;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
        ctx.restore();

        // Subtle horizontal industrial steel rail horizon shadow band behind main shaft
        const band = ctx.createLinearGradient(0, 220, 0, 380);
        band.addColorStop(0.0, 'rgba(0,0,0,0)');
        band.addColorStop(0.45, 'rgba(225, 29, 72, 0.14)');
        band.addColorStop(0.55, 'rgba(251, 146, 60, 0.10)');
        band.addColorStop(1.0, 'rgba(0,0,0,0)');
        ctx.fillStyle = band;
        ctx.fillRect(0, 220, 1024, 160);

        // Subtle architectural vignette around screen perimeter
        const vig = ctx.createRadialGradient(512, 288, 260, 512, 288, 660);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(0,0,0,0.34)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, 1024, 576);
    }

    function createStudioBackdropTexture(themeName) {
        const c = document.createElement('canvas');
        c.width = 1024;
        c.height = 576;
        const ctx = c.getContext('2d');
        if (themeName === 'crimson3d') {
            createCrimsonVaultBackdrop(ctx);
        } else {
            createSapphireOpticalBackdrop(ctx);
        }

        const THREE = global.THREE;
        const tex = new THREE.CanvasTexture(c);
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createBrushedMetalTexture(themeName) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 128;
        const ctx = c.getContext('2d');
        const isCrimson = themeName === 'crimson3d';

        const g = ctx.createLinearGradient(0, 0, 0, 128);
        if (isCrimson) {
            // Heavy industrial gunmetal / chrome steel (Image 3 & 4)
            g.addColorStop(0.0, '#eef2f6');
            g.addColorStop(0.22, '#cdd4df');
            g.addColorStop(0.52, '#8b95a5');
            g.addColorStop(0.78, '#667080');
            g.addColorStop(1.0, '#9aa4b4');
        } else {
            // Aerospace cool brushed titanium (Image 5 & 6)
            g.addColorStop(0.0, '#eaf3ff');
            g.addColorStop(0.24, '#cbdcf2');
            g.addColorStop(0.55, '#8fa8c9');
            g.addColorStop(0.82, '#647d9e');
            g.addColorStop(1.0, '#a3bad6');
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 512, 128);

        let seed = isCrimson ? 9173 : 4289;
        const rnd = () => {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        const grainCount = isCrimson ? 560 : 380;
        for (let i = 0; i < grainCount; i++) {
            const y = Math.floor(rnd() * 128);
            const x = Math.floor(rnd() * 440);
            const w = (isCrimson ? 48 : 32) + Math.floor(rnd() * 160);
            const bright = rnd() > 0.48;
            ctx.fillStyle = bright
                ? (isCrimson ? 'rgba(255,255,255,0.16)' : 'rgba(240,249,255,0.13)')
                : (isCrimson ? 'rgba(15,23,42,0.15)' : 'rgba(10,25,60,0.10)');
            ctx.fillRect(x, y, w, 1);
        }

        const sheen = ctx.createLinearGradient(0, 0, 512, 0);
        if (isCrimson) {
            sheen.addColorStop(0, 'rgba(255,255,255,0.04)');
            sheen.addColorStop(0.28, 'rgba(255,255,255,0.26)');
            sheen.addColorStop(0.52, 'rgba(15,23,42,0.10)');
            sheen.addColorStop(0.78, 'rgba(255,255,255,0.22)');
            sheen.addColorStop(1, 'rgba(255,255,255,0.05)');
        } else {
            sheen.addColorStop(0, 'rgba(224,242,254,0.04)');
            sheen.addColorStop(0.38, 'rgba(255,255,255,0.22)');
            sheen.addColorStop(0.68, 'rgba(56,189,248,0.08)');
            sheen.addColorStop(1, 'rgba(255,255,255,0.16)');
        }
        ctx.fillStyle = sheen;
        ctx.fillRect(0, 0, 512, 128);

        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createSapphireGlassTexture(activeGlow) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 256;
        const ctx = c.getContext('2d');

        // Clean borderless deep obsidian-sapphire glass (high white-text contrast, ZERO baked-in inner border lines!)
        const vg = ctx.createLinearGradient(0, 0, 0, 256);
        vg.addColorStop(0.0, '#040c1f');
        vg.addColorStop(0.45, '#071430');
        vg.addColorStop(0.85, '#030a1a');
        vg.addColorStop(1.0, '#020612');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, 512, 256);

        // Very subtle velvety studio depth gradient (đồng bộ chuẩn tối sâu như Overlay, không bị lóa xanh sáng ở giữa Display!)
        const cg = ctx.createRadialGradient(256, 40, 12, 256, 80, 240);
        cg.addColorStop(0, 'rgba(30, 64, 175, 0.08)');
        cg.addColorStop(0.6, 'rgba(15, 23, 42, 0.03)');
        cg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = cg;
        ctx.fillRect(0, 0, 512, 256);

        // Soft recessed edge vignette
        const vig = ctx.createRadialGradient(256, 128, 130, 256, 128, 305);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(1, 3, 10, 0.72)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, 512, 256);

        if (activeGlow) {
            const bleed = ctx.createLinearGradient(0, 0, 0, 32);
            bleed.addColorStop(0, 'rgba(148, 197, 255, 0.10)');
            bleed.addColorStop(1, 'rgba(56, 189, 248, 0)');
            ctx.fillStyle = bleed;
            ctx.fillRect(0, 0, 512, 32);
        }

        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createCrimsonGlassTexture(activeGlow) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 256;
        const ctx = c.getContext('2d');

        // Clean borderless deep obsidian-crimson glass (high white-text contrast, ZERO baked-in inner border lines!)
        const vg = ctx.createLinearGradient(0, 0, 0, 256);
        vg.addColorStop(0.0, '#1c0207');
        vg.addColorStop(0.42, '#2d050d');
        vg.addColorStop(0.82, '#170206');
        vg.addColorStop(1.0, '#0c0103');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, 512, 256);

        // Soft recessed edge vignette
        const vig = ctx.createRadialGradient(256, 128, 130, 256, 128, 300);
        vig.addColorStop(0, 'rgba(0,0,0,0)');
        vig.addColorStop(1, 'rgba(6, 0, 2, 0.72)');
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, 512, 256);

        // Tight top-edge active scarlet glow only (compact 40px)
        if (activeGlow) {
            const bleed = ctx.createLinearGradient(0, 0, 0, 40);
            bleed.addColorStop(0.0, 'rgba(244, 63, 94, 0.28)');
            bleed.addColorStop(0.5, 'rgba(190, 18, 60, 0.10)');
            bleed.addColorStop(1.0, 'rgba(190, 18, 60, 0)');
            ctx.fillStyle = bleed;
            ctx.fillRect(0, 0, 512, 40);
        }

        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createRecessedGlassTexture(themeName, activeGlow) {
        return themeName === 'crimson3d'
            ? createCrimsonGlassTexture(activeGlow)
            : createSapphireGlassTexture(activeGlow);
    }

    function createPlateTexture(themeName, state) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 64;
        const ctx = c.getContext('2d');
        const isCrimson = themeName === 'crimson3d';

        const schemes = {
            normal: isCrimson
                ? ['#4c0a16', '#26030a', 'rgba(226,232,240,0.42)']
                : ['#071a40', '#030d24', 'rgba(125,211,252,0.36)'],
            active: isCrimson
                ? ['#f43f5e', '#9f1239', 'rgba(255,241,242,0.98)']
                : ['#ffffff', '#dbeafe', 'rgba(56,189,248,0.98)'],
            buzzed: ['#fbbf24', '#d97706', 'rgba(254,240,138,0.98)'],
            winner: ['#fde047', '#b45309', 'rgba(255,251,235,0.98)'],
            wrong: ['#dc2626', '#7f1d1d', 'rgba(254,202,202,0.88)'],
            correct: ['#10b981', '#065f46', 'rgba(167,243,208,0.92)']
        };
        const [topCol, botCol, rimCol] = schemes[state] || schemes.normal;

        const g = ctx.createLinearGradient(0, 0, 0, 64);
        g.addColorStop(0, topCol);
        g.addColorStop(1, botCol);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 256, 64);

        if (isCrimson) {
            // Crimson: sharp upper horizontal studio bar gloss (đồng bộ chuẩn đỏ ruby đậm như Overlay, không bị bợt trắng trên Display!)
            const gloss = ctx.createLinearGradient(0, 0, 0, 24);
            gloss.addColorStop(0, state === 'active' ? 'rgba(255,255,255,0.22)' : 'rgba(255,228,230,0.16)');
            gloss.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = gloss;
            ctx.fillRect(0, 0, 256, 24);
        } else {
            // Sapphire: subtle low-glare sheen on normal cards so active ice-white card pops unmistakably!
            const isNormal = !state || state === 'normal';
            const diag = ctx.createLinearGradient(0, 0, 256, 64);
            diag.addColorStop(0.0, isNormal ? 'rgba(186,230,253,0.08)' : 'rgba(255,255,255,0.28)');
            diag.addColorStop(0.50, 'rgba(255,255,255,0.02)');
            diag.addColorStop(0.80, isNormal ? 'rgba(56,189,248,0.06)' : 'rgba(186,230,253,0.16)');
            diag.addColorStop(1.0, 'rgba(255,255,255,0.0)');
            ctx.fillStyle = diag;
            ctx.fillRect(0, 0, 256, 64);
        }

        // Không vẽ viền strokeRect trên mặt thanh tên (giữ mặt thanh tên sạch hoàn toàn, khối kim loại 3D bên ngoài đã tạo hình sắc nét)
        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createFloorGlowTexture(themeName) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 256;
        const ctx = c.getContext('2d');
        const isCrimson = themeName === 'crimson3d';

        ctx.clearRect(0, 0, 512, 256);
        const rad = ctx.createRadialGradient(256, 128, 12, 256, 128, 250);
        if (isCrimson) {
            rad.addColorStop(0, 'rgba(244, 63, 94, 0.55)');
            rad.addColorStop(0.45, 'rgba(251, 146, 60, 0.24)');
            rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        } else {
            rad.addColorStop(0, 'rgba(56, 189, 248, 0.55)');
            rad.addColorStop(0.45, 'rgba(37, 99, 235, 0.24)');
            rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        }
        ctx.save();
        ctx.translate(256, 128);
        ctx.scale(1.0, 0.45);
        ctx.translate(-256, -128);
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, 512, 256);
        ctx.restore();

        const tex = new THREE.CanvasTexture(c);
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createFlareTexture(themeName) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 64;
        c.height = 64;
        const ctx = c.getContext('2d');
        const isCrimson = themeName === 'crimson3d';

        ctx.clearRect(0, 0, 64, 64);
        const rad = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
        rad.addColorStop(0, 'rgba(255, 255, 255, 1.0)');
        rad.addColorStop(0.24, isCrimson ? 'rgba(254, 215, 170, 0.92)' : 'rgba(224, 242, 254, 0.92)');
        rad.addColorStop(0.55, isCrimson ? 'rgba(244, 63, 94, 0.48)' : 'rgba(56, 189, 248, 0.48)');
        rad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, 64, 64);

        // Subtle horizontal flare streak
        const streak = ctx.createLinearGradient(2, 32, 62, 32);
        streak.addColorStop(0, 'rgba(255,255,255,0)');
        streak.addColorStop(0.5, 'rgba(255,255,255,0.85)');
        streak.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = streak;
        ctx.fillRect(2, 30, 60, 4);

        const tex = new THREE.CanvasTexture(c);
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createTimerBeamTexture(themeName, segments = 10) {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 32;
        const ctx = c.getContext('2d');
        const isCrimson = themeName === 'crimson3d';

        const g = ctx.createLinearGradient(0, 0, 512, 0);
        if (isCrimson) {
            g.addColorStop(0.0, '#dc2626');
            g.addColorStop(0.55, '#f97316');
            g.addColorStop(0.88, '#fb923c');
            g.addColorStop(1.0, '#fef08a');
        } else {
            g.addColorStop(0.0, '#0284c7');
            g.addColorStop(0.45, '#38bdf8');
            g.addColorStop(0.82, '#bae6fd');
            g.addColorStop(1.0, '#fde68a');
        }
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 512, 32);

        const shine = ctx.createLinearGradient(0, 0, 0, 32);
        shine.addColorStop(0.0, 'rgba(255,255,255,0.62)');
        shine.addColorStop(0.42, 'rgba(255,255,255,0.14)');
        shine.addColorStop(1.0, 'rgba(0,0,0,0.30)');
        ctx.fillStyle = shine;
        ctx.fillRect(0, 0, 512, 32);

        // Crimson dynamic industrial segmented ticks (exact N segments per round/turn!)
        if (isCrimson) {
            const segCount = Math.max(1, Math.min(36, Math.round(segments || 10)));
            const tickW = segCount <= 12 ? 4 : 3;
            ctx.fillStyle = 'rgba(38, 2, 10, 0.62)';
            for (let i = 1; i < segCount; i++) {
                const x = Math.round((i / segCount) * 512) - Math.floor(tickW / 2);
                ctx.fillRect(x, 0, tickW, 32);
                // Crisp subtle specular edge next to each groove
                ctx.fillStyle = 'rgba(255, 240, 190, 0.28)';
                ctx.fillRect(x + tickW, 0, 1, 32);
                ctx.fillStyle = 'rgba(38, 2, 10, 0.62)';
            }
        }

        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    function createTickFlashTexture() {
        const THREE = global.THREE;
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const ctx = c.getContext('2d');
        const cx = 64, cy = 64;

        // Warm gold-white radial burst core
        const rad = ctx.createRadialGradient(cx, cy, 2, cx, cy, 56);
        rad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
        rad.addColorStop(0.22, 'rgba(255, 245, 180, 0.92)');
        rad.addColorStop(0.55, 'rgba(251, 146, 60, 0.45)');
        rad.addColorStop(1.0, 'rgba(220, 38, 38, 0.0)');
        ctx.fillStyle = rad;
        ctx.fillRect(0, 0, 128, 128);

        // Crisp 4-point broadcast starburst rays (horizontal + vertical)
        const drawRay = (w, h) => {
            ctx.save();
            ctx.translate(cx, cy);
            const rg = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
            rg.addColorStop(0.0, 'rgba(255,255,255,0)');
            rg.addColorStop(0.5, 'rgba(255,255,255,0.95)');
            rg.addColorStop(1.0, 'rgba(255,255,255,0)');
            ctx.fillStyle = rg;
            ctx.fillRect(-w / 2, -h / 2, w, h);
            ctx.restore();
        };
        drawRay(120, 5);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(Math.PI / 2);
        ctx.translate(-cx, -cy);
        drawRay(96, 4);
        ctx.restore();

        const tex = new THREE.CanvasTexture(c);
        tex.encoding = THREE.sRGBEncoding;
        return tex;
    }

    class Olympia3DScene {
        constructor(canvas, options = {}) {
            this.canvas = canvas;
            this.mode = options.mode === 'overlay' ? 'overlay' : 'display';
            this.transparent = this.mode === 'overlay';
            this.theme = 'sapphire3d';
            this.available = false;
            this.token = 0;
            this.tokenAt = performance.now();
            this.items = [];
            this._styleEl = null;
            this._geoCache = new Map();
            this._matSets = {};
            this._eliminatedMats = {};
            this._envMaps = {};
            this._bgTextures = {};
            this._texBrushed = {};
            this._texGlass = {};
            this._texGlassActiveGlow = {};
            this._texPlate = {};
            this._texFloorGlow = {};
            this._texFlare = {};
            this._texTimerBeam = {};
            this._crimsonTimerMats = new Map();
            this._texTickFlash = null;
            this._tickFlashMat = null;
            this._lastCrossedTick = 0;
            this._flashedTicks = new Set();
            this._lastFlashProg = 0;
            this._lastFlashSegCount = 10;
            this._tickFlashAt = 0;
            this._tickFlashFrac = 0;
            this._timerSegments = 10;
            this._timerVisuals = [];
            this._lastSig = '';
            this._lastLayoutSig = '';
            this._lastProgressBucket = -1;
            this._shutterStart = 0;
            this._shutterActive = false;
            this._init();
        }

        _init() {
            const THREE = global.THREE;
            if (!THREE || !this.canvas) return;
            try {
                const gl = this.canvas.getContext('webgl', {
                    alpha: true,
                    antialias: true,
                    premultipliedAlpha: true,
                    preserveDrawingBuffer: true,
                    powerPreference: 'high-performance'
                });
                if (!gl) return;
                this.renderer = new THREE.WebGLRenderer({
                    canvas: this.canvas,
                    context: gl,
                    alpha: true,
                    antialias: true,
                    preserveDrawingBuffer: true
                });
                let isSoftwareGL = false;
                try {
                    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
                    const ren = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
                    isSoftwareGL = /swiftshader|llvmpipe|software|microsoft basic/i.test(ren);
                } catch (_) {}
                this._isSoftwareGL = isSoftwareGL;
                // ALWAYS render at least native 1.0x (1920x1080 sharp — NEVER 0.65x blurry!)
                this.renderer.setPixelRatio(isSoftwareGL ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.5));
                this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
                this.renderer.toneMappingExposure = 1.08;
                this.renderer.outputEncoding = THREE.sRGBEncoding;
                this.renderer.localClippingEnabled = true;
                this.renderer.setClearColor(0x000000, 0);
                this._shutterPlateClip = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 99999);
                this._shutterClippedMatCache = new WeakMap();

                this.gl = this.renderer.getContext();
                this.scene = new THREE.Scene();

                this.fov = 36;
                this.camera = new THREE.PerspectiveCamera(this.fov, 16 / 9, 10, 9000);
                this._baseCamZ = (1080 / 2) / Math.tan(THREE.MathUtils.degToRad(this.fov / 2));
                this.camera.position.set(0, 0, this._baseCamZ);
                this.camera.lookAt(0, 0, 0);

                // Neutral Studio 3-Point Lighting (crisp silver/gunmetal chrome with ZERO pink/red tint!)
                this.ambientLight = new THREE.AmbientLight(0xdbe2ea, 0.42);
                this.scene.add(this.ambientLight);

                this.keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
                this.keyLight.position.set(-540, 980, 620);
                this.scene.add(this.keyLight);

                this.rimLight = new THREE.DirectionalLight(0xe2e8f0, 0.64);
                this.rimLight.position.set(680, -300, 480);
                this.scene.add(this.rimLight);

                // Đèn phụ dạng DirectionalLight đồng đều (thay PointLight cục bộ gây điểm chói trắng ở giữa-trên Display so với Overlay!)
                this.fillLight = new THREE.DirectionalLight(0xf8fafc, 0.24);
                this.fillLight.position.set(0, 320, 820);
                this.scene.add(this.fillLight);

                // Zero-Jump Reload Architecture: Live Display relies 100% on the 0ms CSS center/cover WebP backdrop
                // behind this transparent WebGL canvas (zero 1.06x-1.41x zoom jump, zero ACESFilmic color/brightness shift!).
                // Only mount WebGL bgMesh when offline baking (__O27_BAKE === true) with toneMapped: false & exact vw x vh fit.
                if (!this.transparent && Boolean(global.__O27_BAKE)) {
                    const bgZ = -480;
                    const scale = (this._baseCamZ - bgZ) / this._baseCamZ;
                    this._bgZ = bgZ;
                    this._bgGeo = new THREE.PlaneGeometry(1920 * scale, 1080 * scale);
                    this._bgWebpReady = {};
                    this.bgMat = new THREE.MeshBasicMaterial({
                        color: 0xffffff,
                        depthWrite: false,
                        toneMapped: false
                    });
                    this.bgMesh = new THREE.Mesh(this._bgGeo, this.bgMat);
                    this.bgMesh.position.set(0, 0, bgZ);
                    this.bgMesh.renderOrder = -10;
                    this.bgMesh.visible = false;
                    this.scene.add(this.bgMesh);

                    this._ensureHighResBg = (themeKey) => {
                        if (this._bgWebpReady[themeKey] === 'loading' || this._bgWebpReady[themeKey] === 'done') return;
                        if (typeof THREE.TextureLoader !== 'function') return;
                        this._bgWebpReady[themeKey] = 'loading';
                        const url = themeKey === 'crimson3d' ? '/o27/media/bg_crimson3d.webp?v=5' : '/o27/media/bg_sapphire3d.webp?v=5';
                        new THREE.TextureLoader().load(url, (tex) => {
                            tex.encoding = THREE.sRGBEncoding;
                            tex.minFilter = THREE.LinearFilter;
                            tex.magFilter = THREE.LinearFilter;
                            tex.generateMipmaps = false;
                            tex.needsUpdate = true;
                            this._bgTextures[themeKey] = tex;
                            this._bgWebpReady[themeKey] = 'done';
                            if (this.bgMat && this.theme === themeKey) {
                                this.bgMat.map = tex;
                                this.bgMat.needsUpdate = true;
                                if (this.bgMesh) this.bgMesh.visible = true;
                                if (typeof this._onBackdropReady === 'function') {
                                    this._onBackdropReady();
                                } else if (this.renderer && this.scene && this.camera) {
                                    this.renderer.render(this.scene, this.camera);
                                }
                            }
                        }, undefined, () => {
                            this._bgWebpReady[themeKey] = 'error';
                        });
                    };
                    const initThemeName = (global.__O27_INIT_THEME === 'crimson3d') ? 'crimson3d' : 'sapphire3d';
                    this._ensureHighResBg(initThemeName);
                }

                // Dynamic root group for all 3D HUD meshes
                this.hudGroup = new THREE.Group();
                this.scene.add(this.hudGroup);

                // Shared reusable unit geometries
                this._unitSphereGeo = new THREE.SphereGeometry(1, 20, 16);
                this._unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 16);
                this._unitHexGeo = new THREE.CylinderGeometry(1, 1, 1, 6);
                this._unitTorusGeo = new THREE.TorusGeometry(1, 0.24, 8, 20);
                this._unitPlaneGeo = new THREE.PlaneGeometry(1, 1);
                this._unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);

                this._buildStudioEnvMaps();
                this._buildTextures();
                this._buildMaterials();
                const bootTheme = (global.__O27_INIT_THEME === 'crimson3d') ? 'crimson3d' : 'sapphire3d';
                this._applyThemeMaterials(bootTheme);
                this.available = true;
            } catch (err) {
                console.warn('[Olympia3DScene] Three.js init failed:', err);
                this.available = false;
            }
        }

        _buildStudioEnvMaps() {
            const THREE = global.THREE;
            try {
                for (const name of ['sapphire3d', 'crimson3d']) {
                    const isCrimson = name === 'crimson3d';
                    const c = document.createElement('canvas');
                    c.width = 256;
                    c.height = 128;
                    const ctx = c.getContext('2d');
                    // High-contrast NEUTRAL studio chrome reflection map (ZERO pink/red tint on Crimson steel!)
                    const g = ctx.createLinearGradient(0, 0, 0, 128);
                    if (isCrimson) {
                        g.addColorStop(0.0, '#ffffff');
                        g.addColorStop(0.20, '#d1d5db');
                        g.addColorStop(0.46, '#374151');
                        g.addColorStop(0.52, '#111827');
                        g.addColorStop(0.68, '#9ca3af');
                        g.addColorStop(1.0, '#1f2937');
                    } else {
                        g.addColorStop(0.0, '#f8fafc');
                        g.addColorStop(0.22, '#cbd5e1');
                        g.addColorStop(0.46, '#334155');
                        g.addColorStop(0.52, '#0f172a');
                        g.addColorStop(0.68, '#94a3b8');
                        g.addColorStop(1.0, '#0f172a');
                    }
                    ctx.fillStyle = g;
                    ctx.fillRect(0, 0, 256, 128);

                    // Crisp overhead studio softbox strips for CNC bevel glint
                    ctx.fillStyle = '#ffffff';
                    ctx.fillRect(22, 10, 86, 12);
                    ctx.fillRect(144, 14, 82, 10);
                    ctx.fillStyle = 'rgba(255,255,255,0.75)';
                    ctx.fillRect(0, 58, 256, 4);

                    const tex = new THREE.CanvasTexture(c);
                    tex.mapping = THREE.EquirectangularReflectionMapping;
                    tex.encoding = THREE.sRGBEncoding;
                    this._envMaps[name] = tex;
                }
            } catch (_) {}
        }

        _buildTextures() {
            const plateStates = ['normal', 'active', 'buzzed', 'winner', 'wrong', 'correct'];
            for (const name of ['sapphire3d', 'crimson3d']) {
                this._texBrushed[name] = createBrushedMetalTexture(name);
                this._texGlass[name] = createRecessedGlassTexture(name, false);
                this._texGlassActiveGlow[name] = createRecessedGlassTexture(name, true);
                this._texFloorGlow[name] = createFloorGlowTexture(name);
                this._texFlare[name] = createFlareTexture(name);
                this._texTimerBeam[name] = createTimerBeamTexture(name);
                this._texPlate[name] = {};
                for (const st of plateStates) {
                    this._texPlate[name][st] = createPlateTexture(name, st);
                }
            }
        }

        _buildMaterials() {
            const THREE = global.THREE;
            for (const [name, p] of Object.entries(PALETTES)) {
                const env = this._envMaps[name] || null;
                const isCrimson = name === 'crimson3d';
                const brushedTex = this._texBrushed[name];
                const mkMetal = (col, spec, shine, refl, map = null, flat = false) => new THREE.MeshPhongMaterial({
                    color: col, map, specular: spec, shininess: shine, envMap: env, reflectivity: refl,
                    combine: THREE.MixOperation, flatShading: flat
                });
                const mkGlass = (tex, emi = 0x000000, emiInt = 0) => new THREE.MeshPhongMaterial({
                    color: 0xffffff, map: tex, emissive: emi, emissiveIntensity: emiInt,
                    specular: isCrimson ? 0x2a060e : 0x0c1e4a, shininess: 22
                });

                const plateMats = {};
                const elimMats = {};
                for (const st of Object.keys(p.plate)) {
                    const isActive = st === 'active';
                    const pTex = this._texPlate[name][st];
                    plateMats[st] = new THREE.MeshPhongMaterial({
                        color: 0xffffff,
                        map: pTex,
                        emissive: isActive ? (isCrimson ? 0x6b0f26 : 0x1d4ed8) : (st === 'buzzed' ? 0x78350f : 0x000000),
                        emissiveIntensity: isActive ? (isCrimson ? 0.14 : 0.10) : (st === 'buzzed' ? 0.22 : 0),
                        specular: isActive ? (isCrimson ? 0x6b0f26 : 0x38bdf8) : (isCrimson ? 0x380812 : 0x0b1c3a),
                        shininess: isActive ? 24 : 12
                    });
                    elimMats[st] = new THREE.MeshPhongMaterial({
                        color: 0x94a3b8,
                        map: pTex,
                        specular: 0x334155,
                        shininess: 20,
                        transparent: true,
                        opacity: 0.42
                    });
                }
                this._eliminatedMats[name] = elimMats;

                this._matSets[name] = {
                    outerMetal: mkMetal(isCrimson ? 0xd1d5db : 0xcbd8ec, 0xffffff, 148, 0.44, brushedTex, true),
                    innerStepMetal: mkMetal(isCrimson ? 0x374151 : 0x243b5e, 0x94a3b8, 96, 0.34, null, true),
                    goldMetal: mkMetal(0xe6c15a, 0xfffbeb, 152, 0.48, brushedTex, true),
                    trim: mkMetal(isCrimson ? 0xd1d5db : p.trimHex, 0xffffff, 140, 0.46, brushedTex, true),
                    cncEdge: new THREE.LineBasicMaterial({ color: 0x0f172a, transparent: true, opacity: 0.72 }),
                    cncEdgeLight: new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.36 }),
                    slabFace: mkGlass(this._texGlass[name]),
                    slabFaceActive: mkGlass(this._texGlassActiveGlow[name]),
                    barFace: mkGlass(this._texGlass[name]),
                    chipFace: new THREE.MeshPhongMaterial({
                        color: isCrimson ? 0x26040c : 0x030c24,
                        specular: isCrimson ? 0x3b0815 : 0x0a1c44,
                        shininess: isCrimson ? 18 : 14
                    }),
                    plate: plateMats,
                    rod: mkMetal(0xd8dee9, 0xffffff, 158, 0.56, brushedTex, false),
                    collar: mkMetal(0x64748b, 0xe2e8f0, 128, 0.46, brushedTex, true),
                    collarDark: mkMetal(0x334155, 0x94a3b8, 90, 0.36, null, true),
                    rivet: mkMetal(0x475569, 0xe2e8f0, 120, 0.42, null, true),
                    neonSlot: new THREE.MeshBasicMaterial({
                        color: isCrimson ? 0xfb7185 : 0x38bdf8
                    }),
                    channelOuter: mkMetal(0x334155, 0xcbd5e1, 100, 0.40, null, true),
                    channelTrack: new THREE.MeshBasicMaterial({
                        color: isCrimson ? 0x1a0409 : 0x030c22
                    }),
                    timerBeam: new THREE.MeshBasicMaterial({
                        color: 0xffffff,
                        map: this._texTimerBeam[name]
                    }),
                    flareSprite: new THREE.SpriteMaterial({
                        map: this._texFlare[name],
                        color: 0xffffff,
                        transparent: true,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false
                    }),
                    floorGlow: new THREE.MeshBasicMaterial({
                        map: this._texFloorGlow[name],
                        transparent: true,
                        opacity: 0.52,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false
                    }),
                    sphereBase: new THREE.MeshPhongMaterial({
                        color: p.sphereBase, emissive: p.sphereEmissive, emissiveIntensity: 0.36,
                        specular: 0x94a3b8, shininess: 95, envMap: env, reflectivity: 0.12, combine: THREE.MixOperation
                    }),
                    sphereActive: new THREE.MeshPhongMaterial({
                        color: 0xd97706,
                        emissive: 0x92400e, emissiveIntensity: 0.42,
                        specular: 0xfef3c7, shininess: 115, envMap: env, reflectivity: 0.14, combine: THREE.MixOperation
                    }),
                    sphereRevealed: new THREE.MeshPhongMaterial({
                        color: p.sphereRevealed,
                        emissive: name === 'crimson3d' ? 0x450617 : 0x022c22,
                        emissiveIntensity: 0.38,
                        specular: name === 'crimson3d' ? 0xfda4af : 0x6ee7b7,
                        shininess: 85, envMap: env, reflectivity: 0.08, combine: THREE.MixOperation
                    }),
                    sphereWrong: new THREE.MeshPhongMaterial({
                        color: 0x1e293b, emissive: 0x0f172a, emissiveIntensity: 0.14,
                        specular: 0x475569, shininess: 32, envMap: env, reflectivity: 0.04, combine: THREE.MixOperation
                    }),
                    timelineGlow: new THREE.MeshPhongMaterial({
                        color: p.accentHex, emissive: p.accentHex, emissiveIntensity: 0.80,
                        specular: 0xffffff, shininess: 120, envMap: env, reflectivity: 0.35, combine: THREE.MixOperation
                    }),
                    shutter: new THREE.MeshPhongMaterial({
                        color: isCrimson ? 0x9f1239 : 0x2a57a8,
                        map: this._texGlass[name],
                        emissive: isCrimson ? 0x1a0308 : 0x030c24,
                        emissiveIntensity: 0.25,
                        specular: isCrimson ? 0x3b0712 : 0x0e2554,
                        shininess: 26
                    })
                };
            }
        }

        _getShutterClippedMat(baseMat) {
            if (!baseMat || !this._shutterPlateClip) return baseMat;
            let cached = this._shutterClippedMatCache.get(baseMat);
            if (!cached) {
                cached = baseMat.clone();
                cached.clippingPlanes = [this._shutterPlateClip];
                cached.clipShadows = false;
                this._shutterClippedMatCache.set(baseMat, cached);
            }
            return cached;
        }

        _applyThemeMaterials(themeName) {
            const key = PALETTES[themeName] ? themeName : 'sapphire3d';
            this.theme = key;
            if (this._envMaps[key]) this.scene.environment = this._envMaps[key];
            // Keep studio lights strictly neutral so brushed steel/titanium NEVER gets dyed pink or muddy blue!
            if (this.rimLight) this.rimLight.color.setHex(key === 'crimson3d' ? 0xe2e8f0 : 0xdbeafe);
            if (this.fillLight) this.fillLight.color.setHex(0xf8fafc);
            if (this.bgMat) {
                if (this._bgTextures[key]) {
                    this.bgMat.map = this._bgTextures[key];
                    this.bgMat.needsUpdate = true;
                    if (this.bgMesh) this.bgMesh.visible = true;
                } else {
                    if (this.bgMesh) this.bgMesh.visible = false;
                    if (typeof this._ensureHighResBg === 'function') this._ensureHighResBg(key);
                }
            }
        }

        bump() {
            this.token++;
            this.tokenAt = performance.now();
            this._lastSig = '';
            this._lastLayoutSig = '';
        }

        bumpLocal() {
            // Local update (next question, score change, buzz, hopeStar): NEVER reset tokenAt!
            this._lastSig = '';
            this._lastLayoutSig = '';
        }

        enableDomReplacement(on) {
            if (typeof document === 'undefined') return;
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
            sels.push('.lg-answer-circle');
            const flat = sels.map(s => `html.o3d-hud-on[data-theme] body #mainContainer ${s}, html.o3d-hud-on[data-theme] body ${s}`).join(',\n');
            const pseudo = sels.map(s => `html.o3d-hud-on[data-theme] body #mainContainer ${s}::before, html.o3d-hud-on[data-theme] body #mainContainer ${s}::after, html.o3d-hud-on[data-theme] body ${s}::before, html.o3d-hud-on[data-theme] body ${s}::after`).join(',\n');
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
html.o3d-hud-on #lgReveal,
html.o3d-hud-on #vdPackageOverlay,
html.o3d-hud-on #ovVdPackage {
    background: transparent !important;
    border: none !important;
    box-shadow: none !important;
}
html.o3d-hud-on .ov-shutter-door {
    display: none !important;
}
.o3d-cap-text-hidden {
    color: transparent !important;
    text-shadow: none !important;
}
.o3d-cap-text-hidden * {
    opacity: 0 !important;
    transition: none !important;
}`;
            document.head.appendChild(style);
            this._styleEl = style;
        }

        _normalizeExtrudeUVs(geo, rw, rh, totalDepth) {
            const posAttr = geo.attributes.position;
            const normAttr = geo.attributes.normal;
            const uvAttr = geo.attributes.uv;
            if (!posAttr || !uvAttr) return;
            const invW = 1 / Math.max(1, rw);
            const invH = 1 / Math.max(1, rh);
            const invD = 1 / Math.max(1, totalDepth);
            for (let i = 0; i < posAttr.count; i++) {
                const x = posAttr.getX(i);
                const y = posAttr.getY(i);
                const z = posAttr.getZ(i);
                const nz = normAttr ? normAttr.getZ(i) : 1;
                if (Math.abs(nz) > 0.85) {
                    // Front / Back cap normalized cleanly to [0, 1]
                    const u = Math.max(0, Math.min(1, (x + rw * 0.5) * invW));
                    const v = Math.max(0, Math.min(1, (y + rh * 0.5) * invH));
                    uvAttr.setXY(i, u, v);
                } else {
                    // Side & bevel UVs mapped cleanly for brushed-metal textures without edge distortion
                    const u = Math.max(0, Math.min(1, (x + rw * 0.5) * invW));
                    const v = Math.max(0.05, Math.min(0.95, 0.5 + (y * invH * 0.3) + (z * invD * 0.25)));
                    uvAttr.setXY(i, u, v);
                }
            }
            uvAttr.needsUpdate = true;
        }

        _cacheGeometry(key, geo) {
            if (this._geoCache.size >= 260) {
                const firstKey = this._geoCache.keys().next().value;
                const old = this._geoCache.get(firstKey);
                if (old) { try { old.dispose(); } catch (_) {} }
                this._geoCache.delete(firstKey);
            }
            this._geoCache.set(key, geo);
            return geo;
        }

        _getExtrudeGeo(style, w, h, depth, bevelT, bevelS, cutOrRad) {
            const THREE = global.THREE;
            const rw = Math.max(8, Math.round(w / 2) * 2);
            const rh = Math.max(8, Math.round(h / 2) * 2);
            const key = `${style}_${rw}_${rh}_${depth.toFixed(1)}_${bevelT.toFixed(1)}_${bevelS.toFixed(1)}_${Math.round(cutOrRad)}`;
            const existing = this._geoCache.get(key);
            if (existing) return existing;

            const shape = style === 'round'
                ? makeRoundedShape(rw, rh, cutOrRad)
                : makeChamferShape(rw, rh, cutOrRad);
            const g = new THREE.ExtrudeGeometry(shape, {
                depth,
                bevelEnabled: bevelT > 0,
                bevelThickness: bevelT,
                bevelSize: bevelS,
                bevelSegments: style === 'round' ? 2 : 1,
                curveSegments: style === 'round' ? 6 : 1
            });
            g.translate(0, 0, -depth);
            this._normalizeExtrudeUVs(g, rw, rh, depth + bevelT);
            return this._cacheGeometry(key, g);
        }

        _getBracketGeo(size, thickness, depth, chamferCut) {
            const THREE = global.THREE;
            const sz = Math.max(16, Math.round(size));
            const th = Math.max(5, Math.round(thickness));
            const dp = Math.max(3, Math.round(depth));
            const cc = Math.max(4, Math.round(chamferCut || th * 1.1));
            const key = `bracket_${sz}_${th}_${dp}_${cc}`;
            const existing = this._geoCache.get(key);
            if (existing) return existing;

            const shape = makeCornerBracketShape(sz, th, cc);
            const g = new THREE.ExtrudeGeometry(shape, {
                depth: dp,
                bevelEnabled: true,
                bevelThickness: 2.2,
                bevelSize: 1.8,
                bevelSegments: 1,
                curveSegments: 1
            });
            g.translate(0, 0, -dp * 0.5);
            this._normalizeExtrudeUVs(g, sz, sz, dp + 2);
            return this._cacheGeometry(key, g);
        }

        _getHollowFrameGeo(outerW, outerH, wallW, wallH, depth, bevelT, bevelS, outerCut, innerCut) {
            const THREE = global.THREE;
            const ow = Math.max(24, Math.round(outerW / 2) * 2);
            const oh = Math.max(24, Math.round(outerH / 2) * 2);
            const ww = Math.max(8, Math.round(wallW));
            const wh = Math.max(8, Math.round(wallH));
            const key = `hollow_${ow}_${oh}_${ww}_${wh}_${depth.toFixed(1)}_${bevelT.toFixed(1)}_${Math.round(outerCut)}_${Math.round(innerCut)}`;
            const existing = this._geoCache.get(key);
            if (existing) return existing;

            const shape = makeHollowChamferShape(ow, oh, ww, wh, outerCut, innerCut);
            const g = new THREE.ExtrudeGeometry(shape, {
                depth,
                bevelEnabled: bevelT > 0,
                bevelThickness: bevelT,
                bevelSize: bevelS,
                bevelSegments: 1,
                curveSegments: 1
            });
            g.translate(0, 0, -depth);
            this._normalizeExtrudeUVs(g, ow, oh, depth + bevelT);
            return this._cacheGeometry(key, g);
        }

        _getPedestalGeo(w, h, depth, cut) {
            const THREE = global.THREE;
            const rw = Math.max(40, Math.round(w / 2) * 2);
            const rh = Math.max(14, Math.round(h / 2) * 2);
            const key = `ped_${rw}_${rh}_${depth.toFixed(1)}_${Math.round(cut)}`;
            const existing = this._geoCache.get(key);
            if (existing) return existing;

            const shape = makeTimerPedestalShape(rw, rh, cut);
            const g = new THREE.ExtrudeGeometry(shape, {
                depth,
                bevelEnabled: true,
                bevelThickness: 4,
                bevelSize: 3,
                bevelSegments: 1,
                curveSegments: 1
            });
            g.translate(0, 0, -depth);
            this._normalizeExtrudeUVs(g, rw, rh, depth + 4);
            return this._cacheGeometry(key, g);
        }

        _getEdgeGeo(baseGeo, keySuffix) {
            const THREE = global.THREE;
            const key = `edge_${keySuffix}`;
            const existing = this._geoCache.get(key);
            if (existing) return existing;
            const eg = new THREE.EdgesGeometry(baseGeo, 24);
            return this._cacheGeometry(key, eg);
        }

        _clearGroup() {
            while (this.hudGroup.children.length > 0) {
                this.hudGroup.remove(this.hudGroup.children[0]);
            }
            if (this._timerVisuals && this._timerVisuals.length) {
                for (const tv of this._timerVisuals) {
                    if (tv.beamGeo && tv.beamGeo !== this._unitBoxGeo) {
                        try { tv.beamGeo.dispose(); } catch (_) {}
                    }
                }
            }
            this._timerVisuals = [];
        }

        _getCrimsonTimerMat(segCount) {
            const THREE = global.THREE;
            const seg = Math.max(1, Math.min(36, Math.round(segCount || 10)));
            let mat = this._crimsonTimerMats.get(seg);
            if (!mat) {
                const tex = createTimerBeamTexture('crimson3d', seg);
                mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
                this._crimsonTimerMats.set(seg, mat);
            }
            return mat;
        }

        _getBuzzerTimerMat() {
            if (!this._buzzerTimerMat) {
                const THREE = global.THREE;
                const c = document.createElement('canvas');
                c.width = 512; c.height = 32;
                const ctx = c.getContext('2d');
                const g = ctx.createLinearGradient(0, 0, 512, 0);
                g.addColorStop(0.0, '#b45309');
                g.addColorStop(0.35, '#f59e0b');
                g.addColorStop(0.78, '#fde047');
                g.addColorStop(1.0, '#fefce8');
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, 512, 32);
                const shine = ctx.createLinearGradient(0, 0, 0, 32);
                shine.addColorStop(0.0, 'rgba(255,255,255,0.68)');
                shine.addColorStop(0.45, 'rgba(255,255,255,0.16)');
                shine.addColorStop(1.0, 'rgba(0,0,0,0.28)');
                ctx.fillStyle = shine;
                ctx.fillRect(0, 0, 512, 32);
                const tex = new THREE.CanvasTexture(c);
                tex.wrapS = THREE.ClampToEdgeWrapping;
                tex.wrapT = THREE.ClampToEdgeWrapping;
                this._buzzerTimerMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.98 });
            }
            return this._buzzerTimerMat;
        }

        _updateTimerVisualsInPlace(progress, timerActive, now = performance.now(), timerSegments = 10, timerIsBuzzer = false) {
            const p = Math.max(0, Math.min(1, progress));
            const isCrimson = this.theme === 'crimson3d';
            const segCount = Math.max(1, Math.min(36, Math.round(timerSegments || 10)));
            const showBeam = p > 0.001;
            // TM2.A: Keep luminous head flare lit while paused mid-bar (0.001 < p < 0.999); hide only at 0% or finished 100%!
            const showFlare = Boolean(p > 0.001 && (timerActive || p < 0.999));

            // Detect tick crossing on Crimson3D -> trigger crisp 260ms starburst flash ONCE per tick (immune to 50ms broadcast jitter!)
            if (isCrimson) {
                if (!this._flashedTicks) this._flashedTicks = new Set();
                const segChanged = this._lastFlashSegCount !== segCount;
                const realRestart = p <= 0.008 || (this._lastFlashProg - p > 0.12) || segChanged;
                if (realRestart) {
                    this._flashedTicks.clear();
                    this._lastCrossedTick = 0;
                    this._lastFlashSegCount = segCount;
                    if (p <= 0.008) this._tickFlashAt = 0;
                }
                if (p > 0.008) {
                    const curTick = Math.floor(p * segCount + 0.0005);
                    if (curTick >= 1 && curTick <= segCount && curTick > this._lastCrossedTick && !this._flashedTicks.has(curTick)) {
                        this._flashedTicks.add(curTick);
                        this._lastCrossedTick = curTick;
                        this._tickFlashAt = now;
                        this._tickFlashFrac = Math.min(1, curTick / segCount);
                    }
                }
                this._lastFlashProg = p;
            }

            const flashAge = now - (this._tickFlashAt || 0);
            const showTickFlash = isCrimson && this._tickFlashAt > 0 && flashAge >= 0 && flashAge < 260 && p > 0.01;
            const flashT = showTickFlash ? (flashAge / 260) : 1;

            for (const tv of this._timerVisuals) {
                if (timerIsBuzzer) {
                    const bMat = this._getBuzzerTimerMat();
                    if (tv.beamMesh.material !== bMat) tv.beamMesh.material = bMat;
                    tv._wasBuzzer = true;
                } else if (tv._wasBuzzer || (isCrimson && tv.segCount !== segCount)) {
                    const mats = this._getMats(this.theme);
                    tv.beamMesh.material = isCrimson ? this._getCrimsonTimerMat(segCount) : mats.timerBeam;
                    tv.segCount = segCount;
                    tv._wasBuzzer = false;
                }
                const bw = Math.max(2, tv.cw * p);
                tv.beamMesh.visible = showBeam;
                if (showBeam) {
                    tv.beamMesh.scale.set(bw, tv.beamH, tv.beamD);
                    tv.beamMesh.position.set(tv.leftX + bw * 0.5, tv.cy, tv.z + 2 * tv.scale);
                    // UV-WIPE: cắt mép phải UV theo tỷ lệ p để vạch chia Crimson lộ dần KHÔNG BỊ KÉO DÃN!
                    if (tv.beamGeo && tv.baseU) {
                        const uv = tv.beamGeo.attributes.uv;
                        for (let i = 0; i < uv.count; i++) {
                            uv.setX(i, tv.baseU[i] * p);
                        }
                        uv.needsUpdate = true;
                    }
                }
                tv.flareSprite.visible = showFlare;
                if (showFlare) {
                    tv.flareSprite.position.set(tv.leftX + bw, tv.cy, tv.z + 5 * tv.scale);
                }
                if (tv.tickFlashSprite) {
                    tv.tickFlashSprite.visible = showTickFlash;
                    if (showTickFlash) {
                        const fx = tv.leftX + tv.cw * this._tickFlashFrac;
                        tv.tickFlashSprite.position.set(fx, tv.cy, tv.z + 7 * tv.scale);
                        const burst = Math.sin(flashT * Math.PI);
                        const szX = (54 + 58 * burst) * tv.scale;
                        const szY = (36 + 40 * burst) * tv.scale;
                        tv.tickFlashSprite.scale.set(szX, szY, 1);
                        if (tv.tickFlashSprite.material) {
                            tv.tickFlashSprite.material.opacity = Math.max(0, (1 - flashT) * 1.15);
                        }
                    }
                }
            }
        }

        hasActiveTickFlash(now = performance.now()) {
            if (this.theme !== 'crimson3d') return false;
            if (!this._tickFlashAt || this._tickFlashAt <= 0) return false;
            const age = now - this._tickFlashAt;
            return age >= 0 && age < 320;
        }

        hasActiveVcnvFlip(now = performance.now()) {
            return !!(this._vcnvFlipUntil && now < this._vcnvFlipUntil + 60);
        }

        hasActiveStackAnim(now = performance.now()) {
            return !!(this._stackAnimUntil && now < this._stackAnimUntil + 60);
        }

        render(ctx) {
            if (!this.available || !this.renderer) return false;
            const THREE = global.THREE;
            const vw = Math.max(1, ctx.vw || window.innerWidth || 1920);
            const vh = Math.max(1, ctx.vh || window.innerHeight || 1080);

            if (this._lastVw !== vw || this._lastVh !== vh) {
                this._lastVw = vw;
                this._lastVh = vh;
                this.renderer.setSize(vw, vh, false);
                this.camera.aspect = vw / vh;
                this._baseCamZ = (vh / 2) / Math.tan(THREE.MathUtils.degToRad(this.fov / 2));
                this.camera.updateProjectionMatrix();
                if (this.bgMesh && this._bgGeo) {
                    const bgZ = this._bgZ || -480;
                    const bgScale = (this._baseCamZ - bgZ) / this._baseCamZ;
                    const nextGeo = new THREE.PlaneGeometry(vw * bgScale, vh * bgScale);
                    this.bgMesh.geometry = nextGeo;
                    try { this._bgGeo.dispose(); } catch (_) {}
                    this._bgGeo = nextGeo;
                }
            }

            if (ctx.theme && ctx.theme !== this.theme) {
                this._applyThemeMaterials(ctx.theme);
            }

            const now = ctx.now || performance.now();
            const isHidden = typeof document !== 'undefined' && document.hidden;
            const elapsed = isHidden ? 2000 : Math.max(0, now - this.tokenAt);
            const animT = easeOutCubic(elapsed / 620);
            const progress = Math.max(0, Math.min(1, Number(ctx.progress || 0)));
            const timerActive = !!ctx.timerActive;
            const progressBucket = Math.round(progress * 2000);

            const stepMs = this._isSoftwareGL ? 180 : 16;
            const animBucket = (isHidden || elapsed >= 1600) ? 'settled' : String(Math.floor(elapsed / stepMs));
            const vcnvQElapsed = (ctx.vcnvQEnterAt && !isHidden) ? Math.max(0, now - ctx.vcnvQEnterAt) : 2000;
            const vcnvQBucket = (isHidden || vcnvQElapsed >= 1050) ? 'settled' : String(Math.floor(vcnvQElapsed / stepMs));
            const vdPkgOutroDur = Math.max(250, Number(ctx.vdPkgOutroDur || 650));
            const vdPkgOutroElapsed = (ctx.vdPkgOutroAt && !isHidden) ? Math.max(0, now - ctx.vdPkgOutroAt) : -1;
            const vdPkgOutroActive = vdPkgOutroElapsed >= 0 && vdPkgOutroElapsed <= vdPkgOutroDur + 80;
            const vdPkgOutroBucket = vdPkgOutroActive ? String(Math.floor(vdPkgOutroElapsed / stepMs)) : 'none';
            const els = document.querySelectorAll(ALL_SEL);
            const isCrimsonPre = this.theme === 'crimson3d';
            const stackPillarDoneMs = !this.transparent ? 680 : (isCrimsonPre ? 840 : 740);
            let stackAnimActive = false;
            if (!isHidden) {
                for (const sEl of els) {
                    if (sEl.classList && sEl.classList.contains('gs-stack-row') && !sEl.classList.contains('gs-stack-unrevealed') && sEl.dataset.stackDone !== '1') {
                        const born = Number(sEl.getAttribute('data-stack-born') || 0);
                        const barStart = Math.max(born, this.tokenAt + stackPillarDoneMs);
                        if (now < barStart + 580) {
                            stackAnimActive = true;
                            if (barStart + 620 > (this._stackAnimUntil || 0)) {
                                this._stackAnimUntil = barStart + 620;
                            }
                        } else {
                            sEl.dataset.stackDone = '1';
                        }
                    }
                }
            }
            const stackAnimBucket = stackAnimActive ? String(Math.floor(now / stepMs)) : 'settled';
            const layoutSigParts = [this.theme, this.mode, vw, vh, animBucket, vcnvQBucket, vdPkgOutroBucket, stackAnimBucket, els.length, timerActive ? 1 : 0];
            const visibleEntries = [];
            const timerAnchorEntries = [];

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

            const toWorld = (rect) => ({
                cx: (rect.left + rect.width * 0.5) - vw * 0.5,
                cy: vh * 0.5 - (rect.top + rect.height * 0.5),
                w: rect.width,
                h: rect.height,
                left: rect.left - vw * 0.5,
                right: (rect.left + rect.width) - vw * 0.5,
                top: vh * 0.5 - rect.top,
                bottom: vh * 0.5 - (rect.top + rect.height)
            });

            const isSapphireOverlay = this.transparent && this.theme === 'sapphire3d';
            const isCrimsonOverlay = this.transparent && this.theme === 'crimson3d';

            // Pre-sync cap badge hidden class BEFORE getBoundingClientRect() forces initial style computation
            // so .o3d-cap-pkg pills NEVER flash at opacity:1 on frame 0 and then fade out/in a second time!
            if (typeof document !== 'undefined') {
                const preSettled = isHidden || elapsed >= 1580;
                const preCapHidden = !preSettled && (elapsed < (isCrimsonPre ? 1220 : 920));
                const preCapNodes = document.querySelectorAll('.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap, .ov-vd-pkgs');
                for (const cNode of preCapNodes) {
                    cNode.classList.toggle('o3d-cap-text-hidden', preCapHidden);
                }
            }

            for (const el of els) {
                const w0 = el.offsetWidth, h0 = el.offsetHeight;
                if (!w0 || !h0) continue;
                const cs = getComputedStyle(el);
                if (cs.visibility === 'hidden') continue;
                const op = opacityOf(el);
                if (op < 0.03) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width < 4 || rect.height < 4) continue;
                const b = toWorld(rect);
                const kind = kindOf(el);

                // Keep question/media DOM bounds for embedded bottom timer channel even when Sapphire Overlay skips .ov-qbox chassis
                if (el.matches(TIMER_ANCHOR_SEL)) {
                    timerAnchorEntries.push({ el, b });
                    layoutSigParts.push('TA', Math.round(b.cx), Math.round(b.bottom), Math.round(b.w));
                }

                // .ls-topbar / .lf-topbar in SEL.bar ONLY on sapphire3d; skipped on crimson3d
                if (kind === 'bar' && this.theme === 'crimson3d') continue;

                // Overlay .ov-stage-main vs .ov-qbox split
                if (el.classList.contains('ov-stage-main')) {
                    if (!isSapphireOverlay || !el.closest('.ov-rail-wrap.visible')) continue;
                }
                if (isSapphireOverlay && el.classList.contains('ov-qbox') && el.closest('.ov-stage-main')) {
                    continue;
                }
                if (isCrimsonOverlay && el.classList.contains('ov-stage-main')) {
                    continue;
                }

                // Scoreboard theme split:
                // - Crimson3D skips outer .gs-card/.ov-sb-mini-card/.ov-sb-card wrapper so .gs-plinth-body + .gs-plinth-header (cap on 2 struts) mount directly on horizontal steel shafts!
                // - Sapphire3D keeps unified .gs-card/.ov-sb-card/.ov-sb-mini-card prism plinth and skips redundant sub-boxes inside .ov-sb-card/.ov-sb-mini-card.
                if (this.theme === 'crimson3d' && el.matches('.gs-card, .ov-sb-mini-card, .ov-sb-card')) {
                    continue;
                }
                if (this.theme === 'sapphire3d' && el.matches('.gs-plinth-header, .gs-plinth-body') && el.closest('.ov-sb-card, .ov-sb-mini-card')) {
                    continue;
                }

                const st = stateOf(el);
                const eliminated = el.classList.contains('eliminated');
                const hasActive = !!el.closest('.o3d-has-active');
                const plinthWinner = el.matches('.gs-plinth-header, .gs-plinth-body') && !!el.closest('.gs-card.winner, .gs-card.gs-rank-1, .ov-sb-mini-card.winner, .ov-sb-mini-card.gs-rank-1, .ov-sb-card.winner, .ov-sb-card.gs-rank-1');
                visibleEntries.push({ el, kind, st, b, eliminated, hasActive, plinthWinner });
                layoutSigParts.push(
                    kind, st, eliminated ? 'E' : '', hasActive ? 'A' : '', plinthWinner ? 'PW' : '',
                    Math.round(b.cx), Math.round(b.cy), Math.round(b.w), Math.round(b.h)
                );
            }

            const vcnvCircles = document.querySelectorAll('.lg-answer-circle');
            const vcnvVis = [];
            const rowColCounter = new Map();
            let vcnvFlipActiveNow = false;
            for (const cEl of vcnvCircles) {
                if (!cEl.offsetWidth || !cEl.offsetHeight) continue;
                const parentOp = cEl.parentElement ? opacityOf(cEl.parentElement) : 1;
                if (parentOp < 0.05) continue;
                if (!cEl._o3dFlipStart && opacityOf(cEl) < 0.05) continue;
                const rect = cEl.getBoundingClientRect();
                if (!cEl._o3dFlipStart && (rect.width < 6 || rect.height < 6)) continue;
                let effRect = rect;
                if (cEl._o3dFlipStart > 0 && cEl._o3dBaseRect) {
                    effRect = cEl._o3dBaseRect;
                } else if (!cEl._o3dFlipStart && rect.width >= 6 && rect.height >= 6) {
                    cEl._o3dBaseRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
                }
                const rev = cEl.classList.contains('revealed-circle') || cEl.classList.contains('revealed');
                const rowEl = cEl.closest('.lg-row');
                const rowKey = rowEl ? (rowEl.id || 'row') : 'row';
                const colIdx = rowColCounter.get(rowKey) || 0;
                rowColCounter.set(rowKey, colIdx + 1);
                const rowActive = !!(rowEl && rowEl.classList.contains('active'));
                const rowWrong = !!(rowEl && rowEl.classList.contains('wrong-row'));
                const cState = rev ? 'R' : (rowWrong ? 'W' : (rowActive ? 'A' : 'U'));
                if (!cEl._o3dState) {
                    cEl._o3dState = cState;
                    cEl._o3dPrevState = cState;
                    cEl._o3dFlipStart = 0;
                } else if (cEl._o3dState !== cState) {
                    cEl._o3dPrevState = cEl._o3dState;
                    cEl._o3dState = cState;
                    cEl._o3dFlipStart = now + colIdx * 45;
                    const endAt = cEl._o3dFlipStart + 380;
                    if (!this._vcnvFlipUntil || endAt > this._vcnvFlipUntil) {
                        this._vcnvFlipUntil = endAt;
                    }
                }
                if (cEl._o3dFlipStart > 0 && now < cEl._o3dFlipStart + 420) {
                    vcnvFlipActiveNow = true;
                }
                vcnvVis.push({ cEl, b: toWorld(effRect), revealed: rev, rowActive, rowWrong, cState, colIdx });
                layoutSigParts.push(cState, Math.round(effRect.left), Math.round(effRect.top));
            }

            const vcnvFlipBucket = (vcnvFlipActiveNow && !isHidden) ? String(Math.floor(now / 16)) : 'settled';
            const layoutSig = layoutSigParts.join('|');
            const flashAgeNow = (this.theme === 'crimson3d' && this._tickFlashAt > 0) ? (now - this._tickFlashAt) : 9999;
            const flashBucket = (flashAgeNow >= 0 && flashAgeNow < 300) ? String(Math.floor(flashAgeNow / 16)) : 'off';
            const fullSig = `${layoutSig}|P:${progressBucket}|F:${flashBucket}|VF:${vcnvFlipBucket}`;
            this._syncTypographyEffects(isHidden);

            if (!ctx.force && fullSig === this._lastSig) {
                return false;
            }

            // Fast-path: only timer progress or tick flash changed while layout is identical (NOT during VCNV 3D domino flip!)
            if (!ctx.force && !vcnvFlipActiveNow && layoutSig === this._lastLayoutSig && this._timerVisuals.length > 0) {
                this._lastProgressBucket = progressBucket;
                this._lastSig = fullSig;
                this._updateTimerVisualsInPlace(progress, timerActive, now, ctx.timerSegments, !!ctx.timerIsBuzzer);
                this.renderer.render(this.scene, this.camera);
                return true;
            }

            this._lastLayoutSig = layoutSig;
            this._lastProgressBucket = progressBucket;
            this._lastSig = fullSig;

            // Keep camera rock-steady (precision broadcast framing; 3D mechanisms animate themselves)
            this.camera.position.set(0, 0, this._baseCamZ);
            this.camera.lookAt(0, 0, 0);

            const pal = PALETTES[this.theme] || PALETTES.sapphire3d;
            const mats = this._matSets[this.theme] || this._matSets.sapphire3d;
            const elimSet = this._eliminatedMats[this.theme] || this._eliminatedMats.sapphire3d;
            const style = pal.style;
            const isCrimson = this.theme === 'crimson3d';

            const root = document.getElementById('mainContainer') || document.body;
            const rr = root.getBoundingClientRect();
            const scale = (rr.width / (root.offsetWidth || 1920)) || 1;
            const crimsonActiveAnim = isCrimson && elapsed < 1580;
            const crimsonSlideT = crimsonActiveAnim ? easeOutCubic(elapsed / 520) : 1;
            const vdPkgOutroExitT = (vdPkgOutroActive && isCrimson) ? Math.max(0, Math.min(1, (vdPkgOutroElapsed - 240) / Math.max(180, vdPkgOutroDur - 240))) : 0;
            const vdPkgOutroSlideX = (vdPkgOutroActive && isCrimson) ? (vw + 160 * scale) * (vdPkgOutroExitT * vdPkgOutroExitT * vdPkgOutroExitT) : 0;
            const crimsonSlideX = (crimsonActiveAnim ? -(vw + 140 * scale) * (1 - crimsonSlideT) : 0) + vdPkgOutroSlideX;
            const crimsonSpringT = crimsonActiveAnim ? easeOutBack((elapsed - 840) / 580, 1.12) : 1;

            // Helper: draw 3D horizontal spring-loaded hinge axle (trục thép + cuộn lò xo xoắn) behind Crimson tabs & score cap
            const addCrimsonSpringAxle = (xLeft, xRight, yHinge, zHinge, spinRad) => {
                const len = Math.max(24 * scale, xRight - xLeft);
                const cx = (xLeft + xRight) * 0.5 + crimsonSlideX;
                const axleR = (this.transparent ? 4.2 : 5.2) * scale;
                const axle = new THREE.Mesh(this._unitCylGeo, mats.rod);
                axle.scale.set(axleR, len, axleR);
                axle.rotation.set(spinRad, 0, Math.PI / 2);
                axle.position.set(cx, yHinge, zHinge);
                this.hudGroup.add(axle);

                // Coiled torsion spring rings (lò xo xoắn) along the steel axle
                const coilCount = Math.max(4, Math.min(10, Math.round(len / (42 * scale))));
                for (let c = 0; c < coilCount; c++) {
                    const frac = (c + 0.5) / coilCount;
                    const sx = (xLeft + len * frac) + crimsonSlideX;
                    for (let k = -1; k <= 1; k++) {
                        const coil = new THREE.Mesh(this._unitTorusGeo, mats.collar);
                        coil.scale.set(axleR * 1.55, axleR * 1.55, axleR * 1.35);
                        coil.rotation.set(spinRad * 1.2, Math.PI / 2, 0);
                        coil.position.set(sx + k * 3.8 * scale, yHinge, zHinge);
                        this.hudGroup.add(coil);
                    }
                }
            };

            this._clearGroup();
            const collected = [];
            const boxMap = new Map();
            const qBoxMap = new Map();
            const elGroupMap = new Map();
            for (const { el, b } of timerAnchorEntries) {
                qBoxMap.set(el, b);
            }

            // Helper: add Sapphire Multi-Faceted Polychrome Armor Accents (flush 45° gold shoulder clasps + top/bottom gold inlay + cyan side vents)
            const addSapphireArmorAccents = (grp, w, h, wall, outerCut, zFront) => {
                if (w < 140 * scale || h < 54 * scale) return;
                const bSize = Math.min(72 * scale, h * 0.42, w * 0.18);
                const bThick = Math.max(9 * scale, wall * 0.48);
                const bGeo = this._getBracketGeo(bSize, bThick, 7 * scale, outerCut);
                const halfW = w * 0.5 + wall;
                const halfH = h * 0.5 + wall;
                const corners = [
                    { x: -halfW, y: halfH, rz: 0 },
                    { x: halfW, y: halfH, rz: -Math.PI / 2 },
                    { x: halfW, y: -halfH, rz: Math.PI },
                    { x: -halfW, y: -halfH, rz: Math.PI / 2 }
                ];
                for (const c of corners) {
                    const br = new THREE.Mesh(bGeo, mats.goldMetal);
                    br.position.set(c.x, c.y, zFront);
                    br.rotation.z = c.rz;
                    grp.add(br);
                }
                // 2 Vertical Cyan Neon Side Vents embedded cleanly inside the outer titanium cheeks
                const slotH = Math.max(24 * scale, Math.min(h * 0.46, 126 * scale));
                const slotW = 6 * scale;
                const slotX = w * 0.5 + wall - 2 * scale;
                for (const sx of [-slotX, slotX]) {
                    const slotMesh = new THREE.Mesh(this._unitBoxGeo, mats.neonSlot);
                    slotMesh.scale.set(slotW, slotH, 6 * scale);
                    slotMesh.position.set(sx, 0, zFront - 1 * scale);
                    grp.add(slotMesh);
                }
            };

            // Helper: add Crimson 3-Tier Stepped Mechanical Support Collar (WELDED rigidly at scale 1.0 on sliding shaft -> Phase 2 torque spin!)
            const addCrimsonFlange = (cx, cy, cz, rodR, flangeH, sideDir) => {
                const fCx = cx + crimsonSlideX;

                // Tier 1: Heavy CNC rectangular steel flange plate bolted flush to outer armor wall (scale = 1.0, ZERO zoom-in!)
                const plateW = 24 * scale;
                const plateX = fCx + sideDir * 4 * scale;
                const plateMesh = new THREE.Mesh(this._unitBoxGeo, mats.outerMetal);
                plateMesh.scale.set(plateW, flangeH, 26 * scale);
                plateMesh.position.set(plateX, cy, cz + 4 * scale);
                this.hudGroup.add(plateMesh);

                // 2 recessed dark-rimmed hex bolts squarely INSIDE the solid flange plate
                const boltOffY = flangeH * 0.30;
                for (const by of [cy + boltOffY, cy - boltOffY]) {
                    const boltRing = new THREE.Mesh(this._unitHexGeo, mats.collarDark);
                    boltRing.scale.set(7 * scale, 4 * scale, 7 * scale);
                    boltRing.rotation.x = Math.PI / 2;
                    boltRing.position.set(plateX, by, cz + 17 * scale);
                    this.hudGroup.add(boltRing);

                    const bolt = new THREE.Mesh(this._unitHexGeo, mats.rivet);
                    bolt.scale.set(4.8 * scale, 7 * scale, 4.8 * scale);
                    bolt.rotation.x = Math.PI / 2;
                    bolt.position.set(plateX, by, cz + 18.5 * scale);
                    this.hudGroup.add(bolt);
                }

                // Phase 2 (400–1180ms): Tier 2 & Tier 3 stepped collars SPIN visibly around X-axis locking onto the shaft!
                const spinAngle = (elapsed >= 400 && elapsed < 1180) ? (1 - easeOutCubic((elapsed - 400) / 760)) * Math.PI * 3.0 * sideDir : 0;
                const tier2 = new THREE.Mesh(this._unitHexGeo, mats.collar);
                tier2.scale.set(rodR * 1.62, 16 * scale, rodR * 1.62);
                tier2.rotation.set(spinAngle, 0, Math.PI / 2);
                tier2.position.set(fCx + sideDir * 19 * scale, cy, cz);
                this.hudGroup.add(tier2);

                // Tier 3: Medium stepped locking collar counter-spinning + dark groove ring gripping the horizontal steel shaft
                const tier3 = new THREE.Mesh(this._unitHexGeo, mats.outerMetal);
                tier3.scale.set(rodR * 1.34, 14 * scale, rodR * 1.34);
                tier3.rotation.set(-spinAngle * 1.35, 0, Math.PI / 2);
                tier3.position.set(fCx + sideDir * 31 * scale, cy, cz);
                this.hudGroup.add(tier3);

                const lockRing = new THREE.Mesh(this._unitTorusGeo, mats.collarDark);
                lockRing.scale.set(rodR * 1.18, rodR * 1.18, rodR * 1.18);
                lockRing.rotation.set(spinAngle, Math.PI / 2, 0);
                lockRing.position.set(fCx + sideDir * 39 * scale, cy, cz);
                this.hudGroup.add(lockRing);
            };

            // Pre-compute exact Stacked Scoreboard pivot geometry once so bars & notches/struts share 100% identical hinge pivots
            const stackListElPre = document.querySelector(this.transparent ? '#ovScoreboard .gs-stack-list' : '#globalScoreboard .gs-stack-list');
            const stackListRectPre = stackListElPre ? stackListElPre.getBoundingClientRect() : null;
            let stackLayout = null;
            if (stackListRectPre && stackListRectPre.width > 20 && stackListRectPre.height > 20) {
                const listBox = toWorld(stackListRectPre);
                const wallOff = (this.transparent ? 10 : 12) * scale;
                const pillarZ = -18 * scale;
                const isStaggeredH = !this.transparent && !!document.querySelector('#globalScoreboard .gs-stack-list.gs-stack-staggered-h');
                const railY = isStaggeredH
                    ? (listBox.top + listBox.bottom) * 0.5
                    : (listBox.bottom - wallOff - 28 * scale);
                const leftX = listBox.left - wallOff - (this.transparent ? 30 : 38) * scale;
                const rightX = listBox.right + wallOff + (this.transparent ? 22 : 28) * scale;
                stackLayout = { listBox, wallOff, pillarZ, isStaggeredH, railY, leftX, rightX };
            }

            // Compute Sapphire3D Overlay sliding shutter state BEFORE building plates/chips so 3D plates clip cleanly behind the shutter edge!
            let ovShutterActive = false;
            let ovShutterOpenFrac = 1;
            let ovShutterRowBox = null;
            if (isSapphireOverlay && !isHidden && elapsed < 1380) {
                const shutterRowEl = document.querySelector('.ov-rail-wrap.visible .ov-scores-row');
                if (shutterRowEl && shutterRowEl.offsetWidth > 20 && shutterRowEl.offsetHeight > 20) {
                    ovShutterRowBox = toWorld(shutterRowEl.getBoundingClientRect());
                    ovShutterOpenFrac = elapsed < 760 ? 0 : easeOutCubic((elapsed - 760) / 580);
                    if (ovShutterOpenFrac < 0.996) {
                        ovShutterActive = true;
                        if (this._shutterPlateClip) {
                            this._shutterPlateClip.constant = ovShutterRowBox.left + ovShutterRowBox.w * ovShutterOpenFrac;
                        }
                    }
                }
            }

            let plateOrderIdx = 0;
            for (const { el, kind, st, b, eliminated, hasActive, plinthWinner } of visibleEntries) {
                boxMap.set(el, b);
                collected.push({ el, kind, st, b });

                const isCrimsonSbBlock = isCrimson && el.matches('.gs-plinth-body, .ov-sb-name-col, .ov-sb-score-col');
                const isCrimsonSbCap = isCrimson && el.matches('.gs-plinth-header') && !el.classList.contains('ov-sb-name-col');
                const isMainChassis = el.matches(
                    '.ls-question-area, .lf-q-area, .lm-media-box, .vcnv-q, .gs-card, .gs-stack-row, .o3d-main-score-box, .lg-image-container, .ov-sb-card, .ov-sb-mini-card, .reveal-card, .ob-reveal-card, .tt-answer-entry, .vd-pkg-card'
                ) || isCrimsonSbBlock
                    || (isSapphireOverlay && el.classList.contains('ov-stage-main'))
                    || (el.classList.contains('ov-qbox') && (!isSapphireOverlay || !el.closest('.ov-stage-main')));

                const isCardFlip = el.matches('.o3d-cap-pkg, .ov-vd-pkg, .draw-lot-card');
                const isPlinthSub = el.matches('.gs-plinth-header, .gs-plinth-body') && !isCrimsonSbBlock && !isCrimsonSbCap;
                const myPlateIdx = (kind === 'plate') ? plateOrderIdx++ : 0;

                const group = new THREE.Group();
                const isCnvBuzzer = el.classList.contains('vcnv-buzzer-item');
                let zBase = -2;
                if (isCnvBuzzer) zBase = 0;
                else if (isPlinthSub) zBase = -11;
                else if (kind === 'slab') zBase = -18;
                else if (kind === 'bar') zBase = -14;
                else if (kind === 'cap') zBase = -9;
                else if (kind === 'plate') zBase = -8;
                else zBase = -4;

                let pivotOffsetY = 0;
                const isCrimsonSpringFlap = isCrimson && !isCnvBuzzer && (el.matches('.o3d-score-cap, .o3d-shared-cap') || isCrimsonSbCap || kind === 'plate' || kind === 'cap');
                if (isCrimsonSpringFlap) {
                    // Bottom-hinge pivot at the back edge of the tab/cap so the spring axle flips it upright cleanly!
                    pivotOffsetY = b.h * 0.5;
                    group.position.set(b.cx, b.bottom, zBase - 4 * scale);
                } else {
                    group.position.set(b.cx, b.cy, zBase);
                }

                // Physics-Inspired Distinct 1.5s Entrance Choreographies (Phase 1: Shaft/Frame Materialize -> Phase 2: Counter-Rotate & Spin -> Phase 3: Spring-Axle Flip Tabs & Cap)
                const isVcnvRow = el.matches('.lg-row, .lg-center-row');
                const isVcnvQBox = el.matches('.vcnv-q, #ovVcnvQBox');
                const isVdPkgCard = el.classList.contains('vd-pkg-card');
                const vdPkgCol = isVdPkgCard ? el.closest('.vd-pkg-col') : null;
                const vdPkgIdx = (vdPkgCol && vdPkgCol.parentElement) ? Math.max(0, Array.from(vdPkgCol.parentElement.children).indexOf(vdPkgCol)) : 0;
                const isRevealCard = el.matches('.reveal-card, .ob-reveal-card');
                const isTtRankCard = el.classList.contains('tt-answer-entry');
                const isAnswerTab = el.matches('.rc-name-tab, .tt-name-tab');
                const vcnvRowIdx = el.classList.contains('lg-center-row')
                    ? 0
                    : (el.id === 'lgCenterHintRow'
                        ? 5
                        : (el.id && el.id.startsWith('lgRow') ? (parseInt(el.id.replace('lgRow', ''), 10) + 1) : 1));
                if (isVdPkgCard && vdPkgOutroActive) {
                    if (isCrimson) {
                        const tFold = Math.max(0, Math.min(1, vdPkgOutroElapsed / 360));
                        const foldEase = tFold * tFold * (3 - 2 * tFold);
                        const dir = (vdPkgIdx % 2 === 0) ? 1 : -1;
                        group.position.x += crimsonSlideX;
                        group.rotation.x = dir * (Math.PI * 0.5) * foldEase;
                    } else {
                        const localOut = Math.max(0, vdPkgOutroElapsed - vdPkgIdx * 55);
                        const tOut = Math.max(0, Math.min(1, localOut / Math.max(220, vdPkgOutroDur - 110)));
                        const easeIn = tOut * tOut * tOut;
                        const s = Math.max(0.01, 1 - 0.82 * easeIn);
                        group.scale.set(s, s, 1);
                        group.position.z -= 320 * easeIn * scale;
                        group.rotation.x = (-Math.PI * 0.47) * easeIn;
                        if (tOut >= 0.98) group.visible = false;
                    }
                } else if (isVdPkgCard && elapsed < 1580) {
                    if (isCrimson) {
                        // Nhịp 1 (0 -> 440ms): các khối 10/20/30/40/60/80 GẮN SẴN nằm phẳng (±90°) trượt cùng thanh trục thép từ trái sang phải!
                        // Nhịp 2 (440ms -> 1220ms): sau khi trục vào vị trí, từng khối xoay dựng đứng lên (90° -> 0°) quanh trục!
                        const cardStartMs = 440 + vdPkgIdx * 70;
                        const dir = (vdPkgIdx % 2 === 0) ? 1 : -1;
                        group.position.x += crimsonSlideX;
                        const tRot = elapsed < cardStartMs ? 0 : easeOutBack((elapsed - cardStartMs) / 640, 0.85);
                        group.rotation.x = dir * (Math.PI * 0.5) * (1 - tRot);
                    } else {
                        const startMs = 40 + vdPkgIdx * 90;
                        if (elapsed < startMs) {
                            group.visible = false;
                        } else {
                            const tGlide = easeOutCubic((elapsed - startMs) / 400);
                            const tCh = easeOutBack((elapsed - startMs - 140) / 760, 0.82);
                            const s = 0.22 + 0.78 * tGlide;
                            group.scale.set(s, s, 1);
                            group.position.z -= 280 * (1 - tGlide) * scale;
                            group.rotation.x = (Math.PI * 0.47) * (1 - tCh);
                        }
                    }
                } else if (isVcnvQBox && vcnvQElapsed < 1050) {
                    // VCNV Question Box animates independently when Mở Câu Hỏi is pressed (without moving .lg-image-container or rows!)
                    if (isCrimson) {
                        const tSlide = easeOutCubic(vcnvQElapsed / 380);
                        const tRot = easeOutBack((vcnvQElapsed - 180) / 620, 0.82);
                        group.position.x += (-vw * 1.05) * (1 - tSlide);
                        group.rotation.x = (Math.PI * 0.5) * (1 - tRot);
                    } else {
                        const tGlide = easeOutCubic(vcnvQElapsed / 360);
                        const tCh = easeOutBack((vcnvQElapsed - 140) / 660, 0.82);
                        const s = 0.25 + 0.75 * tGlide;
                        group.scale.set(s, s, 1);
                        group.position.z -= 240 * (1 - tGlide) * scale;
                        group.rotation.x = (Math.PI * 0.47) * (1 - tCh);
                    }
                } else if (el.classList.contains('gs-stack-row')) {
                    // Wave 68: Hàn cứng vật lý tuyệt đối quanh đúng tâm nấc xoay / khớp ngàm (pivotX/Y/Z) — không bay rời khỏi nấc và không bao giờ restart thanh đã xong!
                    const isDone = el.dataset.stackDone === '1';
                    const born = Number(el.getAttribute('data-stack-born') || 0);
                    const barStart = Math.max(born, this.tokenAt + stackPillarDoneMs);
                    const barElapsed = (isHidden || isDone) ? 2000 : (now - barStart);
                    if (barElapsed >= 560 && !isDone) el.dataset.stackDone = '1';
                    if (barElapsed < 0) {
                        group.visible = false;
                    } else if (barElapsed < 560 && stackLayout) {
                        const tHinge = easeOutBack(barElapsed / 560, 0.72);
                        const pz = stackLayout.pillarZ;
                        const dz = zBase - pz;
                        if (this.transparent) {
                            const pivotX = isCrimson ? stackLayout.leftX : stackLayout.rightX;
                            const theta = (isCrimson ? Math.PI * 0.5 : -Math.PI * 0.5) * (1 - tHinge);
                            const dx = b.cx - pivotX;
                            group.position.set(
                                pivotX + dx * Math.cos(theta) + dz * Math.sin(theta),
                                b.cy,
                                pz - dx * Math.sin(theta) + dz * Math.cos(theta)
                            );
                            group.rotation.y = theta;
                        } else {
                            const pivotY = stackLayout.railY;
                            const isBelow = b.cy < pivotY;
                            const theta = (isBelow ? Math.PI * 0.5 : -Math.PI * 0.5) * (1 - tHinge);
                            const dy = b.cy - pivotY;
                            group.position.set(
                                b.cx,
                                pivotY + dy * Math.cos(theta) - dz * Math.sin(theta),
                                pz + dy * Math.sin(theta) + dz * Math.cos(theta)
                            );
                            group.rotation.x = theta;
                        }
                    }
                } else if (elapsed < 1580) {
                    if (isRevealCard) {
                        // Phase 2 (360–960ms): VCNV Reveal CNC cards physically HINGE-OPEN from the exact socket flange on the vertical pillar's spring-arm!
                        const cardSibs = el.parentElement ? Array.from(el.parentElement.children) : [];
                        const cardIdx = Math.max(0, cardSibs.indexOf(el));
                        const isLeftSide = el.dataset.side === 'left' || b.cx < 0;
                        const cStart = 360 + cardIdx * 80;
                        if (elapsed < cStart) {
                            group.visible = false;
                        } else {
                            const tHinge = easeOutBack((elapsed - cStart) / 560, 0.72);
                            const theta = (isLeftSide ? Math.PI * 0.48 : -Math.PI * 0.48) * (1 - tHinge);
                            const wallPad = 18 * scale;
                            const pivotX = isLeftSide ? (b.right + wallPad) : (b.left - wallPad);
                            const dx = b.cx - pivotX;
                            group.position.x = pivotX + dx * Math.cos(theta);
                            group.position.z = zBase - dx * Math.sin(theta);
                            group.rotation.y = theta;
                        }
                    } else if (isTtRankCard) {
                        // Phase 2 (360–980ms): Tăng Tốc Ranking CNC cards physically HINGE-OPEN from the left spring-arm socket flange!
                        const cardSibs = el.parentElement ? Array.from(el.parentElement.children) : [];
                        const cardIdx = Math.max(0, cardSibs.indexOf(el));
                        const cStart = 360 + cardIdx * 90;
                        if (elapsed < cStart) {
                            group.visible = false;
                        } else {
                            const tHinge = easeOutBack((elapsed - cStart) / 560, 0.72);
                            const theta = (-Math.PI * 0.48) * (1 - tHinge);
                            const wallPad = 18 * scale;
                            const pivotX = b.left - wallPad;
                            const dx = b.cx - pivotX;
                            group.position.x = pivotX + dx * Math.cos(theta);
                            group.position.z = zBase - dx * Math.sin(theta);
                            group.rotation.y = theta;
                        }
                    } else if (isAnswerTab) {
                        // Phase 2b (640–1160ms): Name Tab stays welded to its parent card's hinge arc, then springs upright!
                        const parentCard = el.closest('.reveal-card, .ob-reveal-card, .tt-answer-entry');
                        const cardSibs = parentCard && parentCard.parentElement ? Array.from(parentCard.parentElement.children) : [];
                        const cardIdx = parentCard ? Math.max(0, cardSibs.indexOf(parentCard)) : 0;
                        const tabStart = 640 + cardIdx * 80;
                        if (elapsed < tabStart) {
                            group.visible = false;
                        } else {
                            const tTab = easeOutBack((elapsed - tabStart) / 440, 0.88);
                            const pb = parentCard ? boxMap.get(parentCard) : null;
                            if (pb) {
                                const isVcnvTab = parentCard.matches('.reveal-card, .ob-reveal-card');
                                const isLeftSide = isVcnvTab && (parentCard.dataset.side === 'left' || pb.cx < 0);
                                const cStart = 360 + cardIdx * (isVcnvTab ? 80 : 90);
                                const tHinge = easeOutBack((elapsed - cStart) / 560, 0.72);
                                const theta = (isLeftSide ? Math.PI * 0.48 : -Math.PI * 0.48) * (1 - tHinge);
                                const wallPad = 18 * scale;
                                const pivotX = isLeftSide ? (pb.right + wallPad) : (pb.left - wallPad);
                                const dx = b.cx - pivotX;
                                group.position.x = pivotX + dx * Math.cos(theta);
                                group.position.z = zBase - dx * Math.sin(theta);
                                group.rotation.y = theta;
                            }
                            group.rotation.x = (-Math.PI * 0.5) * (1 - tTab);
                        }
                    } else if (isVcnvRow) {
                        // VCNV multi-part staggered reveal: rows 0(center), 1..4 flip open smoothly AFTER image frame starts
                        const rowStart = 280 + vcnvRowIdx * 95;
                        if (elapsed < rowStart) {
                            group.visible = false;
                        } else {
                            const tRow = easeOutBack((elapsed - rowStart) / 480, 0.72);
                            group.rotation.x = (-Math.PI * 0.46) * (1 - tRow);
                        }
                    } else if (isCrimson) {
                        // CRIMSON3D (~1.5s, ZERO ZOOM-IN / SCALE = 1.0 STRICTLY):
                        // Phase 1 (0–520ms): Entire welded shaft + folded (±90°) boxes slide horizontally from off-screen as ONE rigid mechanical unit!
                        // Phase 2 (420–1060ms): Question Box (+90°->0°) & Score Box (-90°->0°) counter-rotate around the welded steel shaft while 3-tier collars spin!
                        // Phase 3 (840–1480ms): Spring-loaded hinge axles behind the bottom edge swing Contestant Tabs & Score Cap UP from behind (-95° -> 0° with spring bounce)!
                        group.position.x += crimsonSlideX;

                        if (el.matches('.o3d-main-score-box, .ov-sb-score-col')) {
                            const tRot = easeOutBack((elapsed - 420) / 680, 0.85);
                            group.rotation.x = (-Math.PI * 0.5) * (1 - tRot);
                        } else if (isMainChassis) {
                            const tRot = easeOutBack((elapsed - 420) / 680, 0.82);
                            group.rotation.x = (Math.PI * 0.5) * (1 - tRot);
                        } else if (el.matches('.o3d-score-cap, .o3d-shared-cap') || isCrimsonSbCap) {
                            if (elapsed < 840) {
                                group.visible = false;
                            } else {
                                group.rotation.x = (-Math.PI * 0.53) * (1 - crimsonSpringT);
                            }
                        } else if (kind === 'plate') {
                            const startMs = 840 + myPlateIdx * 45;
                            if (elapsed < startMs) {
                                group.visible = false;
                            } else {
                                const tSpring = easeOutBack((elapsed - startMs) / 520, 1.12);
                                group.rotation.x = (-Math.PI * 0.53) * (1 - tSpring);
                            }
                        } else if (kind === 'cap') {
                            if (elapsed < 840) {
                                group.visible = false;
                            } else {
                                group.rotation.x = (-Math.PI * 0.53) * (1 - crimsonSpringT);
                            }
                        } else if (isCardFlip) {
                            const tFlip = easeOutCubic((elapsed - 520) / 560);
                            group.rotation.y = -Math.PI * 0.5 * (1 - tFlip);
                        }
                    } else {
                        // SAPPHIRE3D (~1.5s):
                        // Phase 1 (0–340ms): Outer titanium master frames glide forward from deep Z & expand into view
                        // Phase 2 (200–1060ms): Top Deck (-85°->0°) & Question Chassis (+85°->0°) counter-rotate into prism lock!
                        // Phase 3 (560–1500ms): Contestant cards domino-flip cascade + Center Cap lock + Bottom Timer charge!
                        if (kind === 'bar') {
                            const tGlide = easeOutCubic(elapsed / 380);
                            const tBar = easeOutBack((elapsed - 160) / 840, 0.82);
                            const s = 0.22 + 0.78 * tGlide;
                            group.scale.set(s, s, 1);
                            group.position.z -= 260 * (1 - tGlide) * scale;
                            group.rotation.x = (-Math.PI * 0.47) * (1 - tBar);
                        } else if (isMainChassis) {
                            const tGlide = easeOutCubic((elapsed - 40) / 400);
                            const tCh = easeOutBack((elapsed - 200) / 860, 0.82);
                            const s = 0.22 + 0.78 * tGlide;
                            group.scale.set(s, s, 1);
                            group.position.z -= 280 * (1 - tGlide) * scale;
                            group.rotation.x = (Math.PI * 0.47) * (1 - tCh);
                        } else if (kind === 'plate') {
                            if (isSapphireOverlay && el.closest('.ov-scores-row')) {
                                // Sapphire3D Overlay: keep plates flat & hidden behind closed shutter, then cleanly revealed left-to-right by clipping plane!
                                if (ovShutterActive && ovShutterOpenFrac <= 0.008) {
                                    group.visible = false;
                                }
                            } else {
                                // Sapphire3D Display: Contestant name/score bars flip cleanly around X-axis from bottom UP
                                const startMs = 520 + myPlateIdx * 65;
                                if (elapsed < startMs) {
                                    group.visible = false;
                                } else {
                                    const tFlipUp = easeOutBack((elapsed - startMs) / 520, 0.72);
                                    group.rotation.x = (Math.PI * 0.5) * (1 - tFlipUp);
                                }
                            }
                        } else if (kind === 'chip' && isSapphireOverlay && ovShutterActive && el.closest('.ov-scores-row')) {
                            if (ovShutterOpenFrac <= 0.008) {
                                group.visible = false;
                            }
                        } else if (kind === 'cap') {
                            if (elapsed < 580) {
                                group.visible = false;
                            } else {
                                const tCap = easeOutBack((elapsed - 600) / 560, 0.78);
                                const s = 0.01 + 0.99 * easeOutCubic((elapsed - 580) / 200);
                                group.scale.set(s, s, s);
                                group.position.z -= 84 * (1 - tCap) * scale;
                            }
                        } else if (isCardFlip) {
                            const tFlip = easeOutCubic((elapsed - 480) / 580);
                            group.rotation.y = -Math.PI * 0.5 * (1 - tFlip);
                        }
                    }
                }

                const mw = Math.max(8, b.w - (kind === 'plate' || kind === 'chip' ? 4 : 0));
                const mh = Math.max(8, b.h - (kind === 'plate' || kind === 'chip' ? 4 : 0));
                const cut = style === 'round'
                    ? Math.min(kind === 'slab' ? 20 : 13, mh * 0.42)
                    : Math.min(kind === 'slab' ? 22 : (kind === 'bar' ? 20 : 13), mh * 0.28);

                if (isMainChassis) {
                    const isPlinthWinner = (el.matches('.gs-card, .gs-stack-row, .ov-sb-card, .ov-sb-mini-card') && st === 'winner')
                        || (el.classList.contains('vd-pkg-card') && (st === 'winner' || st === 'active'))
                        || plinthWinner;
                    const isStackRow = el.matches('.gs-stack-row');
                    const isCompactOv = this.transparent || el.matches('.vcnv-q, .ov-sb-mini-card, .gs-stack-row, .reveal-card, .ob-reveal-card, .tt-answer-entry') || isCrimsonSbBlock;
                    // Wave 64: Viền CNC mảnh tinh tế riêng cho thanh xếp tầng .gs-stack-row (10px Overlay / 12px Display) để không phình dày đụng nhau
                    const wall = (isStackRow ? (this.transparent ? 10 : 12) : (isCompactOv ? 20 : 22)) * scale;
                    const outerW = mw + wall * 2;
                    const outerH = mh + wall * 2;
                    const outerCut = Math.min((isStackRow ? 12 : (isCompactOv ? 24 : 26)) * scale, outerH * 0.28);
                    const innerCut = Math.max(5 * scale, outerCut - wall * 0.45);
                    const armorMat = isPlinthWinner ? mats.goldMetal : mats.outerMetal;

                    // 1) Deep Recessed Glass Backplate sitting BEHIND the hollow 3D metallic armor wall
                    const glassGeo = this._getExtrudeGeo('chamfer', mw + 4 * scale, mh + 4 * scale, 8 * scale, 1 * scale, 1 * scale, innerCut);
                    const useActiveGlow = (hasActive || st === 'active') && el.matches('.ls-question-area, .lf-q-area, .ov-qbox, .ov-stage-main, .o3d-main-score-box');
                    const faceMat = useActiveGlow ? mats.slabFaceActive : mats.slabFace;
                    const glassMesh = new THREE.Mesh(glassGeo, [faceMat, mats.innerStepMetal]);
                    glassMesh.position.z = -12 * scale;
                    group.add(glassMesh);

                    // 2) Stepped Dark Inner Gunmetal Chamfer Lip plunging from outer armor down to glass
                    const lipThick = (isStackRow ? 4 : 7) * scale;
                    const innerLipGeo = this._getHollowFrameGeo(
                        mw + lipThick * 2, mh + lipThick * 2,
                        lipThick, lipThick,
                        (isStackRow ? 12 : 18) * scale, (isStackRow ? 1.8 : 3) * scale, (isStackRow ? 1.5 : 2.5) * scale,
                        innerCut + 3 * scale, innerCut
                    );
                    const innerLipMesh = new THREE.Mesh(innerLipGeo, mats.innerStepMetal);
                    innerLipMesh.position.z = 2 * scale;
                    group.add(innerLipMesh);

                    // 3) Thick Sculpted Hollow 3D CNC Metallic Armor Frame (45° chamfered outer + inner bevel walls!)
                    const hollowGeo = this._getHollowFrameGeo(
                        outerW, outerH,
                        wall, wall,
                        (isStackRow ? 16 : 24) * scale, (isStackRow ? 3.2 : 6.5) * scale, (isStackRow ? 2.8 : 5.5) * scale,
                        outerCut, innerCut
                    );
                    const hollowMesh = new THREE.Mesh(hollowGeo, [armorMat, mats.innerStepMetal]);
                    hollowMesh.position.z = 6 * scale;
                    group.add(hollowMesh);

                    // 4) Razor-Sharp CNC Dark Bevel Seam Lines (EdgesGeometry)
                    const edgeGeo = this._getEdgeGeo(hollowGeo, `h_${Math.round(outerW)}_${Math.round(outerH)}_${Math.round(wall)}`);
                    const edgeLines = new THREE.LineSegments(edgeGeo, mats.cncEdge);
                    edgeLines.position.z = 6.4 * scale;
                    group.add(edgeLines);

                    // 5) Theme-specific armor details (Sapphire = Multi-Faceted Polychrome; Crimson = Clean Heavy Industrial Steel, ZERO corner dots!)
                    if (!isCrimson) {
                        addSapphireArmorAccents(group, mw, mh, wall, outerCut, 10.5 * scale);

                        // Sapphire Overlay: Thanh phân tách dọc 3D CNC khớp chính xác màu viền ngoài (armorMat: vàng champagne cho Hạng 1 / titanium cho hạng thường)
                        if (isSapphireOverlay && el.matches('.ov-stage-main, .ov-sb-card')) {
                            const rightCol = el.querySelector('.ov-scores-row, .ov-sb-score-col');
                            if (rightCol) {
                                const sr = rightCol.getBoundingClientRect();
                                if (sr.width > 10) {
                                    const divWorldX = (sr.left - vw * 0.5) - b.cx;
                                    const divPillar = new THREE.Mesh(this._unitBoxGeo, armorMat);
                                    divPillar.scale.set(16 * scale, mh + 6 * scale, 24 * scale);
                                    divPillar.position.set(divWorldX, 0, 5 * scale);
                                    group.add(divPillar);
                                }
                            }
                        }
                    }

                    // Stacked Scoreboard Row (.gs-stack-row): Thanh phân tách dọc mảnh gọn giữa Tên & Điểm cùng vật liệu viền ngoài (armorMat)
                    if (el.matches('.gs-stack-row')) {
                        const scoreCol = el.querySelector('.gs-stack-score-col');
                        if (scoreCol) {
                            const sr = scoreCol.getBoundingClientRect();
                            if (sr.width > 10) {
                                const divWorldX = (sr.left - vw * 0.5) - b.cx;
                                const divPillar = new THREE.Mesh(this._unitBoxGeo, armorMat);
                                divPillar.scale.set(9 * scale, mh + 4 * scale, 16 * scale);
                                divPillar.position.set(divWorldX, 0, 5 * scale);
                                group.add(divPillar);
                            }
                        }
                    }

                    // Static Floor Reflection Glow (Display ONLY) under primary chassis & Tổng Kết plinths
                    if (!this.transparent && el.matches('.ls-question-area, .lf-q-area, .vcnv-q, .lm-media-box, .gs-card')) {
                        const glowPlane = new THREE.Mesh(this._unitPlaneGeo, mats.floorGlow);
                        glowPlane.scale.set(outerW * 1.12, Math.max(96 * scale, mh * 0.42), 1);
                        glowPlane.position.set(0, -outerH * 0.5 - 42 * scale, -18 * scale);
                        group.add(glowPlane);
                    }
                } else if (kind === 'bar' && !isCrimson) {
                    // Sapphire3D Display Top Scoreboard Deck (.ls-topbar / .lf-topbar):
                    // Enclosed Thick Hollow Titanium Armor Housing (Image 3!)
                    const bWall = 20 * scale;
                    const bOuterW = mw + bWall * 2;
                    const bOuterH = mh + bWall * 2;
                    const bCut = Math.min(24 * scale, bOuterH * 0.32);

                    const barBackGeo = this._getExtrudeGeo('chamfer', mw + 4 * scale, mh + 4 * scale, 8 * scale, 1 * scale, 1 * scale, Math.max(6, bCut - 8));
                    const barBack = new THREE.Mesh(barBackGeo, [mats.barFace, mats.innerStepMetal]);
                    barBack.position.z = -10 * scale;
                    group.add(barBack);

                    const barHollowGeo = this._getHollowFrameGeo(
                        bOuterW, bOuterH, bWall, bWall, 20 * scale, 5 * scale, 4.5 * scale, bCut, Math.max(6, bCut - 8)
                    );
                    const barHollow = new THREE.Mesh(barHollowGeo, [mats.outerMetal, mats.innerStepMetal]);
                    barHollow.position.z = 4 * scale;
                    group.add(barHollow);

                    const bEdgeGeo = this._getEdgeGeo(barHollowGeo, `hb_${Math.round(bOuterW)}_${Math.round(bOuterH)}`);
                    const bEdgeLines = new THREE.LineSegments(bEdgeGeo, mats.cncEdge);
                    bEdgeLines.position.z = 4.4 * scale;
                    group.add(bEdgeLines);

                    addSapphireArmorAccents(group, mw, mh, bWall, bCut, 8.5 * scale);
                } else {
                    const depth = (kind === 'bar' ? 24 : (kind === 'cap' ? 22 : (kind === 'plate' ? 18 : 12))) * scale;
                    const bev = (kind === 'bar' ? 5 : (kind === 'cap' ? 4.5 : 3)) * scale;
                    let faceMat;
                    if (kind === 'bar') {
                        faceMat = mats.barFace;
                    } else if (kind === 'chip') {
                        faceMat = mats.chipFace;
                    } else if (kind === 'cap' || isCrimsonSbCap) {
                        faceMat = (plinthWinner && isCrimsonSbCap)
                            ? (mats.plate.winner || mats.plate.active)
                            : ((isCrimson && el.matches('.o3d-score-cap, .o3d-shared-cap, .tt-name-tab, .rc-name-tab')) || isCrimsonSbCap
                                ? (mats.plate.active || mats.plate.normal)
                                : mats.slabFace);
                    } else if (kind === 'plate') {
                        const pSet = eliminated ? elimSet : mats.plate;
                        faceMat = pSet[st] || pSet.normal;
                    } else if (isPlinthSub) {
                        faceMat = mats.slabFace;
                    } else if (el.classList.contains('lg-row')) {
                        // Giữ thanh hàng ngang VCNV nền kính tối sang trọng để dải bóng 3D & chữ ký tự nổi bật tuyệt đối!
                        faceMat = mats.slabFace;
                    } else {
                        faceMat = (st === 'wrong' || st === 'winner')
                            ? (mats.plate[st] || mats.slabFace)
                            : mats.slabFace;
                    }
                    const rimMat = plinthWinner
                        ? mats.goldMetal
                        : ((st === 'active' || st === 'winner') ? mats.trim : mats.outerMetal);
                    const clipBehindShutter = Boolean(ovShutterActive && ovShutterOpenFrac > 0.008 && (kind === 'plate' || kind === 'chip') && el.closest('.ov-scores-row'));
                    const finalFaceMat = clipBehindShutter ? this._getShutterClippedMat(faceMat) : faceMat;
                    const finalRimMat = clipBehindShutter ? this._getShutterClippedMat(rimMat) : rimMat;
                    const geo = this._getExtrudeGeo(style, mw, mh, depth, bev, bev * 0.85, cut);
                    const mesh = new THREE.Mesh(geo, [finalFaceMat, finalRimMat]);
                    if (isCnvBuzzer) mesh.renderOrder = 30;

                    // Hàn chặt nền kính bên trong (.gs-plinth-header / .gs-plinth-body) vào chung group của khung kim loại .gs-card để chuyển động 1 khối tuyệt đối không cà giựt!
                    const parentCard = isPlinthSub ? el.closest('.gs-card, .ov-sb-card, .ov-sb-mini-card') : null;
                    const parentGrp = parentCard ? elGroupMap.get(parentCard) : null;
                    const parentBox = parentCard ? boxMap.get(parentCard) : null;
                    if (parentGrp && parentBox) {
                        mesh.position.set(b.cx - parentBox.cx, b.cy - parentBox.cy, -4 * scale);
                        parentGrp.add(mesh);
                        elGroupMap.set(el, parentGrp);
                        continue;
                    }
                    mesh.position.set(0, pivotOffsetY, pivotOffsetY ? 4 * scale : 0);
                    group.add(mesh);
                }

                elGroupMap.set(el, group);
                this.hudGroup.add(group);
            }

            // 1) Crimson3D Full Industrial Bolted Steel Rail Assembly (Images 3 & 4) + Top Cap Vertical Struts
            if (isCrimson) {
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
                        // Phase 1 (0–520ms): Full rigid welded steel shaft slides horizontally with crimsonSlideX (ZERO stretch/zoom!)
                        const rodR = (this.transparent ? 16 : 22) * scale;
                        const rodY = qb.cy;
                        const rodZ = -20 * scale;
                        const wallOff = (this.transparent ? 20 : 28) * scale;
                        const addRodSeg = (x1, x2, r = rodR, y = rodY) => {
                            const segLen = x2 - x1;
                            if (segLen < 4) return;
                            const seg = new THREE.Mesh(this._unitCylGeo, mats.rod);
                            seg.scale.set(r, segLen, r);
                            seg.rotation.z = Math.PI / 2;
                            seg.position.set((x1 + x2) * 0.5 + crimsonSlideX, y, rodZ);
                            this.hudGroup.add(seg);
                        };

                        const flangeH = (this.transparent ? 72 : 96) * scale;
                        // FULL-WIDTH 100% EDGE-TO-EDGE HORIZONTAL STEEL SHAFT on BOTH Display & Overlay (3 clean segments — ZERO poke-through!)
                        addRodSeg(-vw * 0.54, qb.left - wallOff);
                        addRodSeg(qb.right + wallOff, sb.left - wallOff);
                        addRodSeg(sb.right + wallOff, vw * 0.54);
                        // 3-Tier Stepped Mechanical Support Collars (Nấc đỡ 3 bậc) at ALL 4 box edges
                        addCrimsonFlange(qb.left - wallOff, rodY, rodZ, rodR, flangeH, -1);
                        addCrimsonFlange(qb.right + wallOff, rodY, rodZ, rodR, flangeH, +1);
                        addCrimsonFlange(sb.left - wallOff, rodY, rodZ, rodR, flangeH, -1);
                        addCrimsonFlange(sb.right + wallOff, rodY, rodZ, rodR, flangeH, +1);
                    } else if (qb && !sb) {
                        // Crimson3D Full-Width Shared Mode (Khởi Động Chung / Câu Hỏi Phụ — no right-side score box):
                        // Full 100% edge-to-edge horizontal brushed-steel shaft + 3-tier stepped collars on BOTH edges of Question Box!
                        const rodR = (this.transparent ? 16 : 22) * scale;
                        const rodY = qb.cy;
                        const rodZ = -20 * scale;
                        const wallOff = (this.transparent ? 20 : 28) * scale;
                        const addRodSeg = (x1, x2, r = rodR, y = rodY) => {
                            const segLen = x2 - x1;
                            if (segLen < 4) return;
                            const seg = new THREE.Mesh(this._unitCylGeo, mats.rod);
                            seg.scale.set(r, segLen, r);
                            seg.rotation.z = Math.PI / 2;
                            seg.position.set((x1 + x2) * 0.5 + crimsonSlideX, y, rodZ);
                            this.hudGroup.add(seg);
                        };
                        const flangeH = (this.transparent ? 72 : 96) * scale;
                        addRodSeg(-vw * 0.54, qb.left - wallOff);
                        addRodSeg(qb.right + wallOff, vw * 0.54);
                        addCrimsonFlange(qb.left - wallOff, rodY, rodZ, rodR, flangeH, -1);
                        addCrimsonFlange(qb.right + wallOff, rodY, rodZ, rodR, flangeH, +1);
                    }
                }

                // Tăng Tốc Media (#lmMediaBox): 1:1 identical 3 horizontal brushed-steel support rods on BOTH Display & Overlay
                const lmMediaEl = document.getElementById('lmMediaBox');
                const lmb = lmMediaEl && boxMap.get(lmMediaEl);
                if (lmb) {
                    const rodZ = -20 * scale;
                    const wallOff = 28 * scale;
                    const rows = [
                        { y: lmb.cy, r: 22 * scale, fh: 96 * scale, isPrimary: true },
                        { y: lmb.cy + lmb.h * 0.28, r: 12 * scale, fh: 52 * scale, isPrimary: false },
                        { y: lmb.cy - lmb.h * 0.28, r: 12 * scale, fh: 52 * scale, isPrimary: false }
                    ];
                    // Trụ chính ở giữa chạy ngay từ đầu làm trục xoay; 2 trụ bám trên/dưới bay từ mép trái/phải màn hình lao vào ngoàm chặt vào khung sau khi khung xoay xong!
                    const auxDockT = (!crimsonActiveAnim || elapsed >= 1580)
                        ? 1
                        : (elapsed < 1020 ? 0 : easeOutCubic((elapsed - 1020) / 380));
                    for (const row of rows) {
                        if (!row.isPrimary && auxDockT <= 0.01) continue;
                        const dock = row.isPrimary ? 1 : auxDockT;
                        const leftFull = Math.max(0, (lmb.left - wallOff) - (-vw * 0.54));
                        const rightFull = Math.max(0, (vw * 0.54) - (lmb.right + wallOff));
                        const leftOff = row.isPrimary ? 0 : -leftFull * (1 - dock);
                        const rightOff = row.isPrimary ? 0 : rightFull * (1 - dock);

                        if (leftFull >= 4) {
                            const lMesh = new THREE.Mesh(this._unitCylGeo, mats.rod);
                            lMesh.scale.set(row.r, leftFull, row.r);
                            lMesh.rotation.z = Math.PI / 2;
                            lMesh.position.set((-vw * 0.54 + (lmb.left - wallOff)) * 0.5 + leftOff + crimsonSlideX, row.y, rodZ);
                            this.hudGroup.add(lMesh);
                        }
                        if (rightFull >= 4) {
                            const rMesh = new THREE.Mesh(this._unitCylGeo, mats.rod);
                            rMesh.scale.set(row.r, rightFull, row.r);
                            rMesh.rotation.z = Math.PI / 2;
                            rMesh.position.set(((lmb.right + wallOff) + vw * 0.54) * 0.5 + rightOff + crimsonSlideX, row.y, rodZ);
                            this.hudGroup.add(rMesh);
                        }

                        addCrimsonFlange((lmb.left - wallOff) + leftOff, row.y, rodZ, row.r, row.fh, -1);
                        addCrimsonFlange((lmb.right + wallOff) + rightOff, row.y, rodZ, row.r, row.fh, +1);
                    }
                }

                // Crimson3D Về Đích Package Selection (.vd-pkg-card):
                // 100% edge-to-edge horizontal brushed-steel shaft + 3-tier stepped mechanical collars on BOTH edges of every card!
                const vdPkgBlocks = [];
                for (const [bEl, bb] of boxMap.entries()) {
                    if (bEl.classList.contains('vd-pkg-card')) {
                        vdPkgBlocks.push({ el: bEl, b: bb });
                    }
                }
                if (vdPkgBlocks.length > 0) {
                    vdPkgBlocks.sort((a, b) => a.b.left - b.b.left);
                    const rodZ = -20 * scale;
                    const wallOff = (this.transparent ? 20 : 28) * scale;
                    const rodR = (this.transparent ? 16 : 22) * scale;
                    const flangeH = (this.transparent ? 72 : 96) * scale;
                    const rowY = vdPkgBlocks.reduce((acc, it) => acc + it.b.cy, 0) / vdPkgBlocks.length;
                    const addVdRodSeg = (x1, x2) => {
                        const segLen = x2 - x1;
                        if (segLen < 4) return;
                        const seg = new THREE.Mesh(this._unitCylGeo, mats.rod);
                        seg.scale.set(rodR, segLen, rodR);
                        seg.rotation.z = Math.PI / 2;
                        seg.position.set((x1 + x2) * 0.5 + crimsonSlideX, rowY, rodZ);
                        this.hudGroup.add(seg);
                    };
                    addVdRodSeg(-vw * 0.54, vdPkgBlocks[0].b.left - wallOff);
                    for (let i = 0; i < vdPkgBlocks.length; i++) {
                        const cur = vdPkgBlocks[i].b;
                        addCrimsonFlange(cur.left - wallOff, rowY, rodZ, rodR, flangeH, -1);
                        addCrimsonFlange(cur.right + wallOff, rowY, rodZ, rodR, flangeH, +1);
                        if (i + 1 < vdPkgBlocks.length) {
                            addVdRodSeg(cur.right + wallOff, vdPkgBlocks[i + 1].b.left - wallOff);
                        }
                    }
                    addVdRodSeg(vdPkgBlocks[vdPkgBlocks.length - 1].b.right + wallOff, vw * 0.54);
                }

                // Crimson3D Scoreboard (Display #globalScoreboard & Overlay #ovScoreboard):
                // 100% edge-to-edge horizontal brushed-steel shaft(s) + 3-tier stepped collars + 2 vertical steel struts per name cap!
                const sbBlocks = [];
                for (const [bEl, bb] of boxMap.entries()) {
                    if (bEl.matches('.gs-plinth-body, .ov-sb-name-col, .ov-sb-score-col')) {
                        sbBlocks.push({ el: bEl, b: bb });
                    }
                }
                if (sbBlocks.length > 0) {
                    const rodZ = -20 * scale;
                    const wallOff = 20 * scale;
                    const rodR = (this.transparent ? 14 : 18) * scale;
                    const flangeH = (this.transparent ? 60 : 82) * scale;

                    // Group blocks by horizontal row (supports 1 row for 2-4 teams / sequential, 2 parallel shafts for 5-8 teams!)
                    const rowMap = new Map();
                    for (const item of sbBlocks) {
                        const rowKey = Math.round(item.b.cy / 90);
                        if (!rowMap.has(rowKey)) rowMap.set(rowKey, []);
                        rowMap.get(rowKey).push(item);
                    }
                    for (const rowItems of rowMap.values()) {
                        rowItems.sort((a, b) => a.b.left - b.b.left);
                        const rowY = rowItems.reduce((acc, it) => acc + it.b.cy, 0) / rowItems.length;
                        const addSbRodSeg = (x1, x2) => {
                            const segLen = x2 - x1;
                            if (segLen < 4) return;
                            const seg = new THREE.Mesh(this._unitCylGeo, mats.rod);
                            seg.scale.set(rodR, segLen, rodR);
                            seg.rotation.z = Math.PI / 2;
                            seg.position.set((x1 + x2) * 0.5 + crimsonSlideX, rowY, rodZ);
                            this.hudGroup.add(seg);
                        };

                        // Left outer shaft from left screen edge -> first block
                        addSbRodSeg(-vw * 0.54, rowItems[0].b.left - wallOff);
                        for (let i = 0; i < rowItems.length; i++) {
                            const cur = rowItems[i].b;
                            addCrimsonFlange(cur.left - wallOff, rowY, rodZ, rodR, flangeH, -1);
                            addCrimsonFlange(cur.right + wallOff, rowY, rodZ, rodR, flangeH, +1);
                            if (i + 1 < rowItems.length) {
                                const nxt = rowItems[i + 1].b;
                                addSbRodSeg(cur.right + wallOff, nxt.left - wallOff);
                            }
                        }
                        // Right outer shaft from last block -> right screen edge
                        addSbRodSeg(rowItems[rowItems.length - 1].b.right + wallOff, vw * 0.54);
                    }

                    // 2 vertical brushed-steel struts + spring hinge axle connecting each Crimson .gs-plinth-header (name cap) to its .gs-plinth-body
                    if (elapsed >= 820) {
                        const axleSpin = (1 - Math.min(1, crimsonSpringT)) * Math.PI * 1.4;
                        for (const item of sbBlocks) {
                            if (!item.el.classList.contains('gs-plinth-body')) continue;
                            const card = item.el.closest('.gs-card, .ov-sb-mini-card');
                            const hdrEl = card && card.querySelector('.gs-plinth-header');
                            const hb = hdrEl && boxMap.get(hdrEl);
                            if (hb) {
                                const sb = item.b;
                                const strutH = Math.max(8, (hb.bottom - sb.top) + 20 * scale);
                                const strutY = (hb.bottom + sb.top) * 0.5;
                                const strutZ = -14 * scale;
                                const strutR = (this.transparent ? 5.5 : 6.5) * scale;
                                for (const sx of [sb.cx - sb.w * 0.27, sb.cx + sb.w * 0.27]) {
                                    const strut = new THREE.Mesh(this._unitCylGeo, mats.rod);
                                    strut.scale.set(strutR, strutH, strutR);
                                    strut.position.set(sx + crimsonSlideX, strutY, strutZ);
                                    this.hudGroup.add(strut);

                                    for (const fy of [sb.top + 4 * scale, hb.bottom - 4 * scale]) {
                                        const flange = new THREE.Mesh(this._unitTorusGeo, mats.collar);
                                        flange.scale.set(strutR * 1.5, strutR * 1.5, strutR * 1.5);
                                        flange.rotation.x = Math.PI / 2;
                                        flange.position.set(sx + crimsonSlideX, fy, strutZ);
                                        this.hudGroup.add(flange);
                                    }
                                }
                                addCrimsonSpringAxle(hb.left + 12 * scale, hb.right - 12 * scale, hb.bottom, strutZ + 2 * scale, axleSpin);
                            }
                        }
                    }
                }

                // Top Cap 2 vertical steel struts + spring hinge axle connecting .o3d-score-cap to .o3d-main-score-box
                if (elapsed >= 820) {
                    const axleSpin = (1 - Math.min(1, crimsonSpringT)) * Math.PI * 1.4;
                    const capPairs = [
                        ['lsScoreCap', 'lsMainScoreBox'],
                        ['lfScoreCap', 'lfMainScoreBox'],
                        ['ovKdScoreCap', 'ovKdMainScoreBox'],
                        ['ovVdScoreCap', 'ovVdMainScoreBox']
                    ];
                    for (const [cId, sId] of capPairs) {
                        const cEl = document.getElementById(cId);
                        const sEl = document.getElementById(sId);
                        const cb = cEl && boxMap.get(cEl);
                        const sb = sEl && boxMap.get(sEl);
                        if (cb && sb) {
                            const strutH = Math.max(8, (cb.bottom - sb.top) + 18 * scale);
                            const strutY = (cb.bottom + sb.top) * 0.5;
                            const strutZ = -14 * scale;
                            const strutR = 6.5 * scale;
                            for (const sx of [sb.cx - sb.w * 0.27, sb.cx + sb.w * 0.27]) {
                                const strut = new THREE.Mesh(this._unitCylGeo, mats.rod);
                                strut.scale.set(strutR, strutH, strutR);
                                strut.position.set(sx + crimsonSlideX, strutY, strutZ);
                                this.hudGroup.add(strut);

                                for (const fy of [sb.top + 4 * scale, cb.bottom - 4 * scale]) {
                                    const flange = new THREE.Mesh(this._unitTorusGeo, mats.collar);
                                    flange.scale.set(strutR * 1.5, strutR * 1.5, strutR * 1.5);
                                    flange.rotation.x = Math.PI / 2;
                                    flange.position.set(sx + crimsonSlideX, fy, strutZ);
                                    this.hudGroup.add(flange);
                                }
                            }
                            addCrimsonSpringAxle(cb.left + 10 * scale, cb.right - 10 * scale, cb.bottom, strutZ + 2 * scale, axleSpin);
                        }
                    }

                    // Horizontal spring-loaded hinge axle behind the bottom edge of Crimson contestant name/score tabs (.ls-card / .lf-bb-card / .ov-score-chip) + inline .o3d-shared-cap
                    const plateRows = new Map();
                    for (const item of collected) {
                        if ((item.kind !== 'plate' && !item.el.classList.contains('o3d-shared-cap')) || item.el.classList.contains('vcnv-buzzer-item')) continue;
                        const rk = Math.round(item.b.bottom / 24);
                        if (!plateRows.has(rk)) plateRows.set(rk, []);
                        plateRows.get(rk).push(item.b);
                    }
                    for (const list of plateRows.values()) {
                        let minL = Infinity, maxR = -Infinity, avgBot = 0;
                        for (const pb of list) {
                            if (pb.left < minL) minL = pb.left;
                            if (pb.right > maxR) maxR = pb.right;
                            avgBot += pb.bottom;
                        }
                        avgBot /= list.length;
                        addCrimsonSpringAxle(minL + 10 * scale, maxR - 10 * scale, avgBot, -13 * scale, axleSpin);
                    }
                }
            }

            // Wave 61–63: Stacked Scoreboard (.gs-stack-row) — Kiến trúc gắn kết theo từng Theme (Đồng bộ Display & Overlay)
            // - Theme Đỏ (Crimson3D): Khớp bản lề chữ T gắn trực tiếp lên trục thép ngang của khối spotlight -> trục nấc xoay kéo dài & bật xoay 90° từ nằm phẳng dựng vuông góc lên màn hình!
            // - Theme Xanh (Sapphire3D): Thanh sống lưng lăng kính CNC Titanium + dải đèn Electric Cyan bay trượt từ mép phải màn hình vào cùng các ngàm kẹp năng lượng ôm chặt từng thanh!
            {
                const stackBlocks = [];
                for (const [bEl, bb] of boxMap.entries()) {
                    if (bEl.matches('.gs-stack-row') && !bEl.classList.contains('gs-stack-unrevealed')) {
                        const born = Number(bEl.getAttribute('data-stack-born') || 0);
                        stackBlocks.push({
                            el: bEl,
                            b: bb,
                            isWin: bEl.classList.contains('gs-rank-1') || bEl.classList.contains('winner'),
                            born
                        });
                    }
                }
                if (stackLayout) {
                    const wallOff = stackLayout.wallOff;
                    const pillarZ = stackLayout.pillarZ;

                    // Wave 67 & 68: Cố định chiều cao/chiều rộng trụ đỡ theo toàn khung .gs-stack-list và hàn cứng tay đòn/trụ nối xoay đồng bộ với từng thanh!
                    const listBox = stackLayout.listBox;
                    const minL = listBox.left;
                    const maxR = listBox.right;
                    const minBot = listBox.bottom;
                    const maxTop = listBox.top;

                    if (!this.transparent) {
                        // === DISPLAY: TRỤC NGANG ĐẶT DƯỚI Ô ĐIỂM CHÍNH (2-4 TS: 1 hàng đặt trên trục ngang; >=5 TS: đan xen Trên-Dưới quanh trục ngang) ===
                        const railY = stackLayout.railY;
                        const railZ = pillarZ;
                        const flyRaw = Math.max(0, Math.min(1, elapsed / 640));
                        const flyT = 1 - Math.pow(1 - flyRaw, 3);

                        if (isCrimson) {
                            // CRIMSON3D DISPLAY: Trục thép ngang xuyên màn hình + các nấc xoay + trụ bé nối hàn cứng xoay cùng từng thanh!
                            const railR = 13 * scale;
                            const collarR = railR * 1.65;
                            const collarW = 24 * scale;
                            const shaftMat = mats.rod;
                            const notchMat = mats.collar;

                            const railLen = vw * 1.08;
                            const railSlideX = (1 - flyT) * (-vw * 0.65);
                            const hGroup = new THREE.Group();
                            hGroup.position.set(railSlideX, railY, railZ);

                            const mainRail = new THREE.Mesh(this._unitCylGeo, shaftMat);
                            mainRail.scale.set(railR, railLen, railR);
                            mainRail.rotation.z = Math.PI / 2;
                            hGroup.add(mainRail);

                            stackBlocks.forEach((it) => {
                                const px = it.b.cx;
                                const isBelowRail = it.b.cy < railY;
                                const edgeY = isBelowRail ? (it.b.top + wallOff) : (it.b.bottom - wallOff);
                                const strutLen = Math.max(10, Math.abs(edgeY - railY));
                                const dirY = isBelowRail ? -1 : 1;
                                const ringMat = it.isWin ? mats.goldMetal : notchMat;
                                const barStart = Math.max(it.born, this.tokenAt + stackPillarDoneMs);
                                const barElapsed = (isHidden || it.el.dataset.stackDone === '1') ? 2000 : (now - barStart);
                                const tHinge = barElapsed < 0 ? 0 : (barElapsed >= 560 ? 1 : easeOutBack(barElapsed / 560, 0.72));
                                const theta = (isBelowRail ? Math.PI * 0.5 : -Math.PI * 0.5) * (1 - tHinge);

                                // Nấc xoay + trụ bé hàn cứng thành 1 cụm xoay đồng bộ với thanh tên-điểm!
                                const notch = new THREE.Group();
                                notch.position.set(px, 0, 0);
                                notch.rotation.x = theta;

                                const sleeve = new THREE.Mesh(this._unitCylGeo, shaftMat);
                                sleeve.scale.set(collarR, collarW, collarR);
                                sleeve.rotation.z = Math.PI / 2;
                                notch.add(sleeve);

                                for (const dx of [-collarW * 0.34, collarW * 0.34]) {
                                    const ring = new THREE.Mesh(this._unitTorusGeo, ringMat);
                                    ring.scale.set(collarR * 1.08, collarR * 1.08, 4.2 * scale);
                                    ring.rotation.y = Math.PI / 2;
                                    ring.position.x = dx;
                                    notch.add(ring);
                                }

                                if (barElapsed >= 0) {
                                    // Trụ bé đứng hàn thẳng lên nấc xoay — quay cùng thanh từ dưới/sau lên!
                                    const strut = new THREE.Mesh(this._unitCylGeo, shaftMat);
                                    strut.scale.set(railR * 0.68, strutLen, railR * 0.68);
                                    strut.position.set(0, dirY * (strutLen * 0.5), 0);
                                    notch.add(strut);
                                }
                                hGroup.add(notch);
                            });

                            this.hudGroup.add(hGroup);
                        } else {
                            // SAPPHIRE3D DISPLAY: Thanh sống lưng lăng kính CNC Titanium + dải đèn Cyan nằm NGANG bay từ phải vào + trụ bé năng lượng xoay đồng bộ cùng từng thanh!
                            const railH = 24 * scale;
                            const railW = Math.max(600 * scale, (maxR - minL) + 160 * scale);
                            const railCx = (minL + maxR) * 0.5;
                            const flyOffsetX = (1 - flyT) * (vw * 0.52);

                            const hSpine = new THREE.Group();
                            hSpine.position.set(railCx + flyOffsetX, railY, railZ + 4 * scale);

                            const spineGeo = this._getExtrudeGeo('chamfer', railW, railH, 16 * scale, 3.5 * scale, 3 * scale, 8 * scale);
                            const spineMesh = new THREE.Mesh(spineGeo, [mats.outerMetal, mats.innerStepMetal]);
                            hSpine.add(spineMesh);

                            const cyanStrip = new THREE.Mesh(this._unitBoxGeo, mats.cyanAccent);
                            cyanStrip.scale.set(Math.max(40, railW - 36 * scale), railH * 0.24, 5 * scale);
                            cyanStrip.position.set(0, 0, 9.5 * scale);
                            hSpine.add(cyanStrip);

                            stackBlocks.forEach((it) => {
                                const barStart = Math.max(it.born, this.tokenAt + stackPillarDoneMs);
                                const barElapsed = (isHidden || it.el.dataset.stackDone === '1') ? 2000 : (now - barStart);
                                if (barElapsed < 0) return;
                                const tHinge = barElapsed >= 560 ? 1 : easeOutBack(barElapsed / 560, 0.72);
                                const localX = it.b.cx - railCx;
                                const isBelowRail = it.b.cy < railY;
                                const theta = (isBelowRail ? Math.PI * 0.5 : -Math.PI * 0.5) * (1 - tHinge);
                                const edgeY = isBelowRail ? (it.b.top + wallOff) : (it.b.bottom - wallOff);
                                const strutLen = Math.max(12, Math.abs(edgeY - railY) + railH * 0.35);
                                const dirY = isBelowRail ? -1 : 1;
                                const claspMat = it.isWin ? mats.goldMetal : mats.outerMetal;
                                const accentMat = it.isWin ? mats.goldMetal : mats.cyanAccent;

                                // Khớp bản lề đặt đúng tâm railZ (-4*scale so với hSpine) xoay đồng bộ góc theta với thanh!
                                const hingeJoint = new THREE.Group();
                                hingeJoint.position.set(localX, 0, -4 * scale);
                                hingeJoint.rotation.x = theta;

                                const strut = new THREE.Mesh(this._unitBoxGeo, claspMat);
                                strut.scale.set(22 * scale, strutLen, 14 * scale);
                                strut.position.set(0, dirY * (strutLen * 0.5), 2 * scale);
                                hingeJoint.add(strut);

                                const glow = new THREE.Mesh(this._unitBoxGeo, accentMat);
                                glow.scale.set(4 * scale, strutLen * 0.72, 4 * scale);
                                glow.position.set(0, dirY * (strutLen * 0.5), 10 * scale);
                                hingeJoint.add(glow);

                                hSpine.add(hingeJoint);
                            });

                            this.hudGroup.add(hSpine);
                        }
                    } else if (isCrimson) {
                        // === OVERLAY CRIMSON3D: KHỚP BẢN LỀ CHỮ T + TRỤC NẤC XOAY KÉO DÀI & BẬT DỰNG 90° ===
                        const pillarR = (this.transparent ? 12 : 15) * scale;
                        const collarR = pillarR * 1.72;
                        const collarH = (this.transparent ? 24 : 30) * scale;
                        const leftX = stackLayout.leftX;
                        const shaftMat = mats.rod;
                        const notchMat = mats.collar;

                        // Tìm toạ độ trục ngang của khối spotlight (.ov-sb-score-col trên Overlay / .gs-plinth-body trên Display)
                        let spotY = this.transparent ? (minBot - 52 * scale) : (maxTop + 72 * scale);
                        for (const [bEl, bb] of boxMap.entries()) {
                            if (this.transparent && bEl.matches('.ov-sb-score-col, .ov-sb-name-col')) {
                                spotY = bb.cy;
                                break;
                            }
                            if (!this.transparent && bEl.matches('.gs-plinth-body')) {
                                spotY = bb.cy;
                                break;
                            }
                        }

                        // Overlay: trục bật dựng 90° LÊN TRÊN từ trục ngang bên dưới; Display: trục bật dựng 90° XUỐNG DƯỚI từ trục ngang của ô điểm chính phía trên!
                        const goesDown = !this.transparent && spotY > maxTop;
                        const pivotY = spotY;
                        const farEndY = goesDown ? (minBot - 28 * scale) : (maxTop + (this.transparent ? 28 : 38) * scale);
                        const armTotalH = Math.max(60, Math.abs(farEndY - pivotY));
                        const dirY = goesDown ? -1 : 1;

                        // Animation 2 giai đoạn: kéo dài (0->560ms) + bật dựng 90° từ nằm phẳng lên vuông góc màn hình (120->820ms)
                        const extRaw = Math.max(0, Math.min(1, elapsed / 560));
                        const extendT = 1 - Math.pow(1 - extRaw, 3);
                        const pitchRaw = Math.max(0, Math.min(1, (elapsed - 120) / 700));
                        const pitchT = 1 - Math.pow(1 - pitchRaw, 3);

                        // Khớp bản lề chữ T cố định ngay trên trục ngang của khối spotlight tại (leftX, pivotY)
                        const tJoint = new THREE.Group();
                        tJoint.position.set(leftX + crimsonSlideX, pivotY, pillarZ);
                        const tSleeve = new THREE.Mesh(this._unitCylGeo, notchMat);
                        tSleeve.scale.set(pillarR * 1.85, pillarR * 3.8, pillarR * 1.85);
                        tSleeve.rotation.z = Math.PI / 2;
                        tJoint.add(tSleeve);
                        for (const dx of [-pillarR * 1.65, pillarR * 1.65]) {
                            const tRing = new THREE.Mesh(this._unitTorusGeo, shaftMat);
                            tRing.scale.set(pillarR * 1.95, pillarR * 1.95, 5 * scale);
                            tRing.rotation.y = Math.PI / 2;
                            tRing.position.x = dx;
                            tJoint.add(tRing);
                        }
                        this.hudGroup.add(tJoint);

                        // Pivot bật dựng 90° (rotation.x: ±PI/2 -> 0) từ khớp bản lề chữ T
                        const hingePivot = new THREE.Group();
                        hingePivot.position.set(leftX + crimsonSlideX, pivotY, pillarZ);
                        hingePivot.rotation.x = dirY * (1 - pitchT) * (Math.PI * 0.5);

                        const armGroup = new THREE.Group();
                        armGroup.scale.set(1, 0.08 + 0.92 * extendT, 1);

                        // Trục đứng kéo dài từ khớp chữ T tới hết cột xếp tầng
                        const shaft = new THREE.Mesh(this._unitCylGeo, shaftMat);
                        shaft.scale.set(pillarR, armTotalH, pillarR);
                        shaft.position.set(0, dirY * armTotalH * 0.5, 0);
                        armGroup.add(shaft);

                        // Nắp chụp đầu trục
                        const topCap = new THREE.Mesh(this._unitCylGeo, notchMat);
                        topCap.scale.set(pillarR * 1.5, 12 * scale, pillarR * 1.5);
                        topCap.position.set(0, dirY * armTotalH, 0);
                        armGroup.add(topCap);

                        // Các nấc xoay 3 tầng + tay đòn ngang hàn cứng vào nấc — xoay đồng bộ góc theta với từng thanh .gs-stack-row!
                        stackBlocks.forEach((it) => {
                            const localY = it.b.cy - pivotY;
                            const barStart = Math.max(it.born, this.tokenAt + stackPillarDoneMs);
                            const barElapsed = (isHidden || it.el.dataset.stackDone === '1') ? 2000 : (now - barStart);
                            const tHinge = barElapsed < 0 ? 0 : (barElapsed >= 560 ? 1 : easeOutBack(barElapsed / 560, 0.72));
                            const theta = (Math.PI * 0.5) * (1 - tHinge);
                            const ringMat = it.isWin ? mats.goldMetal : notchMat;

                            const notchGroup = new THREE.Group();
                            notchGroup.position.set(0, localY, 0);
                            notchGroup.rotation.y = theta;

                            const coreCollar = new THREE.Mesh(this._unitCylGeo, shaftMat);
                            coreCollar.scale.set(collarR, collarH, collarR);
                            notchGroup.add(coreCollar);

                            for (const dy of [-collarH * 0.34, collarH * 0.34]) {
                                const ring = new THREE.Mesh(this._unitTorusGeo, ringMat);
                                ring.scale.set(collarR * 1.08, collarR * 1.08, 4.5 * scale);
                                ring.rotation.x = Math.PI / 2;
                                ring.position.y = dy;
                                notchGroup.add(ring);
                            }

                            for (let k = 0; k < 4; k++) {
                                const ang = (k * Math.PI) / 2;
                                const lug = new THREE.Mesh(this._unitBoxGeo, ringMat);
                                lug.scale.set(7 * scale, collarH * 0.56, 7 * scale);
                                lug.position.set(Math.cos(ang) * collarR * 1.06, 0, Math.sin(ang) * collarR * 1.06);
                                lug.rotation.y = -ang;
                                notchGroup.add(lug);
                            }

                            if (barElapsed >= 0) {
                                const edgeX = it.b.left - wallOff;
                                const armLen = Math.max(8, Math.abs(edgeX - leftX));
                                const arm = new THREE.Mesh(this._unitCylGeo, shaftMat);
                                arm.scale.set(pillarR * 0.72, armLen, pillarR * 0.72);
                                arm.rotation.z = Math.PI / 2;
                                arm.position.set(armLen * 0.5, 0, 0);
                                notchGroup.add(arm);
                            }
                            armGroup.add(notchGroup);
                        });

                        hingePivot.add(armGroup);
                        this.hudGroup.add(hingePivot);
                    } else {
                        // === SAPPHIRE3D: THANH SỐNG LƯNG LĂNG KÍNH CNC TITANIUM + DẢI ĐÈN CYAN BAY TỪ MÉP PHẢI VÀO ===
                        const spineW = (this.transparent ? 26 : 32) * scale;
                        const rightX = stackLayout.rightX;
                        const spanBot = minBot - (this.transparent ? 26 : 36) * scale;
                        const spanTop = maxTop + (this.transparent ? 26 : 36) * scale;
                        const spanH = Math.max(60, spanTop - spanBot);
                        const spanCy = (spanTop + spanBot) * 0.5;

                        const flyRaw = Math.max(0, Math.min(1, elapsed / 720));
                        const flyT = 1 - Math.pow(1 - flyRaw, 3);
                        const flyOffsetX = (1 - flyT) * (vw * 0.44);

                        const spineGroup = new THREE.Group();
                        spineGroup.position.set(rightX + flyOffsetX, spanCy, pillarZ + 4 * scale);

                        // Thân lăng kính Titanium vát cạnh CNC dọc suốt cột xếp tầng
                        const spineGeo = this._getExtrudeGeo('chamfer', spineW, spanH, 18 * scale, 4 * scale, 3.5 * scale, 10 * scale);
                        const spineMesh = new THREE.Mesh(spineGeo, [mats.outerMetal, mats.innerStepMetal]);
                        spineGroup.add(spineMesh);

                        // Dải đèn Electric Cyan chạy dọc lõi giữa sống lưng
                        const cyanStrip = new THREE.Mesh(this._unitBoxGeo, mats.cyanAccent);
                        cyanStrip.scale.set(spineW * 0.24, Math.max(20, spanH - 32 * scale), 6 * scale);
                        cyanStrip.position.set(0, 0, 10.5 * scale);
                        spineGroup.add(cyanStrip);

                        // Ngàm kẹp năng lượng CNC hàn cứng xoay đồng bộ góc theta với từng thanh .gs-stack-row!
                        stackBlocks.forEach((it) => {
                            const barStart = Math.max(it.born, this.tokenAt + stackPillarDoneMs);
                            const barElapsed = (isHidden || it.el.dataset.stackDone === '1') ? 2000 : (now - barStart);
                            if (barElapsed < 0) return;
                            const tHinge = barElapsed >= 560 ? 1 : easeOutBack(barElapsed / 560, 0.72);
                            const theta = (-Math.PI * 0.5) * (1 - tHinge);
                            const localY = it.b.cy - spanCy;
                            const claspMat = it.isWin ? mats.goldMetal : mats.outerMetal;
                            const accentMat = it.isWin ? mats.goldMetal : mats.cyanAccent;
                            const edgeX = it.b.right + wallOff;
                            const claspW = Math.max(12, Math.abs(rightX - edgeX) + spineW * 0.45);
                            const claspH = (this.transparent ? 26 : 32) * scale;

                            const claspJoint = new THREE.Group();
                            claspJoint.position.set(0, localY, -4 * scale);
                            claspJoint.rotation.y = theta;

                            const clasp = new THREE.Mesh(this._unitBoxGeo, claspMat);
                            clasp.scale.set(claspW, claspH, 16 * scale);
                            clasp.position.set(-claspW * 0.5, 0, 2 * scale);
                            claspJoint.add(clasp);

                            // Vạch sáng cyan/vàng trên ngàm kẹp
                            const claspGlow = new THREE.Mesh(this._unitBoxGeo, accentMat);
                            claspGlow.scale.set(claspW * 0.72, 4.5 * scale, 4 * scale);
                            claspGlow.position.set(-claspW * 0.5, 0, 11 * scale);
                            claspJoint.add(claspGlow);

                            spineGroup.add(claspJoint);
                        });

                        this.hudGroup.add(spineGroup);
                    }
                }
            }

            // 2) Fused Solid Bottom Metallic Timer Pedestal & Glowing Energy Beam — WELDED directly to its parent Question Chassis Group so they move/rotate as ONE solid CNC casting!
            for (const [tEl, tb] of qBoxMap.entries()) {
                const isCompactOv = tEl.matches('#ovKdQBox, #ovVdQBox');
                const wall = (isCompactOv ? 20 : 28) * scale;
                const cw = Math.max(96, isCompactOv ? tb.w * 0.78 : tb.w * 0.72);
                const ch = (isCompactOv ? 11 : 14) * scale;
                const pedW = cw + (isCompactOv ? 56 : 74) * scale;
                const pedH = (isCompactOv ? 24 : 30) * scale;

                const parentHost = elGroupMap.get(tEl) || (isSapphireOverlay && tEl.closest('.ov-stage-main') ? elGroupMap.get(tEl.closest('.ov-stage-main')) : null);
                const pedGroup = new THREE.Group();
                let beamLeftX, beamCy, beamZ;
                if (parentHost) {
                    const hostBox = boxMap.get(tEl) || (tEl.closest('.ov-stage-main') && boxMap.get(tEl.closest('.ov-stage-main'))) || tb;
                    pedGroup.position.set(tb.cx - hostBox.cx, (tb.bottom - wall * 0.62) - hostBox.cy, 10 * scale);
                    parentHost.add(pedGroup);
                    beamLeftX = -cw * 0.5;
                    beamCy = 0;
                    beamZ = 7.2 * scale;
                } else {
                    const cy = tb.bottom - wall * 0.62;
                    const cz = -18 + 10 * scale;
                    pedGroup.position.set(tb.cx + crimsonSlideX, cy, cz);
                    this.hudGroup.add(pedGroup);
                    beamLeftX = -cw * 0.5;
                    beamCy = 0;
                    beamZ = 7.2 * scale;
                }

                // Sculpted solid metallic trapezoid pedestal protruding cleanly below the chassis
                const pedGeo = this._getPedestalGeo(pedW, pedH, 16 * scale, (isCompactOv ? 14 : 18) * scale);
                const pedMesh = new THREE.Mesh(pedGeo, [mats.outerMetal, mats.innerStepMetal]);
                pedMesh.position.set(0, 0, 1 * scale);
                pedGroup.add(pedMesh);

                const pedEdgeGeo = this._getEdgeGeo(pedGeo, `p_${Math.round(pedW)}_${Math.round(pedH)}`);
                const pedEdges = new THREE.LineSegments(pedEdgeGeo, mats.cncEdge);
                pedEdges.position.set(0, 0, 1.4 * scale);
                pedGroup.add(pedEdges);

                // Crimson: 2 small recessed steel screws neatly seated inside the left & right flat shoulders of the metal pedestal (Image 1!)
                if (isCrimson) {
                    const screwOffX = cw * 0.5 + (isCompactOv ? 13 : 18) * scale;
                    for (const sx of [-screwOffX, screwOffX]) {
                        const scRing = new THREE.Mesh(this._unitHexGeo, mats.collarDark);
                        scRing.scale.set(4.5 * scale, 2.5 * scale, 4.5 * scale);
                        scRing.rotation.x = Math.PI / 2;
                        scRing.position.set(sx, 0, 5 * scale);
                        pedGroup.add(scRing);

                        const sc = new THREE.Mesh(this._unitHexGeo, mats.rivet);
                        sc.scale.set(3.0 * scale, 3.5 * scale, 3.0 * scale);
                        sc.rotation.x = Math.PI / 2;
                        sc.position.set(sx, 0, 5.8 * scale);
                        pedGroup.add(sc);
                    }
                }

                // Dark metallic inner channel lip & recessed dark timer track ON the metal pedestal
                const chanGeo = this._getExtrudeGeo('chamfer', cw + 10 * scale, ch + 5 * scale, 4 * scale, 1.5 * scale, 1.5 * scale, 4 * scale);
                const chanMesh = new THREE.Mesh(chanGeo, mats.innerStepMetal);
                chanMesh.position.set(0, 0, 5.2 * scale);
                pedGroup.add(chanMesh);

                const trackMesh = new THREE.Mesh(this._unitBoxGeo, mats.channelTrack);
                trackMesh.scale.set(cw, ch - 2 * scale, 3 * scale);
                trackMesh.position.set(0, 0, 6.4 * scale);
                pedGroup.add(trackMesh);

                // Glowing timer beam & flare attached directly to pedGroup so they rotate/slide in 100% lockstep!
                // Dedicated BoxGeometry per timer bar enables UV-WIPE (zero stretching on Crimson segmented ticks!)
                const beamGeo = new THREE.BoxGeometry(1, 1, 1);
                const uvAttr = beamGeo.attributes.uv;
                const baseU = new Float32Array(uvAttr.count);
                for (let ui = 0; ui < uvAttr.count; ui++) baseU[ui] = uvAttr.getX(ui);
                const beamSeg = Math.max(1, Math.min(36, Math.round(ctx.timerSegments || 10)));
                const beamMat = isCrimson ? this._getCrimsonTimerMat(beamSeg) : mats.timerBeam;
                const beamMesh = new THREE.Mesh(beamGeo, beamMat);
                beamMesh.visible = false;
                pedGroup.add(beamMesh);

                const flareSprite = new THREE.Sprite(mats.flareSprite);
                flareSprite.scale.set(44 * scale, 28 * scale, 1);
                flareSprite.visible = false;
                pedGroup.add(flareSprite);

                let tickFlashSprite = null;
                if (isCrimson) {
                    if (!this._texTickFlash) this._texTickFlash = createTickFlashTexture();
                    const tfMat = new THREE.SpriteMaterial({
                        map: this._texTickFlash,
                        transparent: true,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        depthTest: false,
                        opacity: 1
                    });
                    tickFlashSprite = new THREE.Sprite(tfMat);
                    tickFlashSprite.visible = false;
                    pedGroup.add(tickFlashSprite);
                }

                this._timerVisuals.push({
                    beamMesh,
                    beamGeo,
                    baseU,
                    flareSprite,
                    tickFlashSprite,
                    segCount: beamSeg,
                    leftX: beamLeftX,
                    cw,
                    beamH: ch - 3 * scale,
                    beamD: 3.5 * scale,
                    cy: beamCy,
                    z: beamZ,
                    scale
                });
            }
            this._updateTimerVisualsInPlace(progress, timerActive, now, ctx.timerSegments, !!ctx.timerIsBuzzer);

            // 3) VCNV True 3D High-Contrast Spheres + Left-to-Right Domino 180° Flip Color Transition
            const matForSphereState = (stCode) => {
                if (stCode === 'R') return mats.sphereRevealed;
                if (stCode === 'W') return mats.sphereWrong;
                if (stCode === 'A') return mats.sphereActive;
                return mats.sphereBase;
            };
            let vcnvSphereIdx = 0;
            for (const { cEl, b, revealed, rowActive, rowWrong, cState } of vcnvVis) {
                const r = Math.min(b.w, b.h) * 0.48;
                const enterStart = 460 + Math.min(vcnvSphereIdx, 40) * 18;
                const enterT = (isHidden || elapsed >= 1580) ? 1 : easeOutBack((elapsed - enterStart) / 360, 0.72);
                vcnvSphereIdx++;
                const sMul = Math.max(0.001, enterT);

                // Domino 180° flip transition on ANY state change (U <-> A, A -> R, A -> W, etc.)
                const flipDur = 380;
                const flipStart = cEl._o3dFlipStart || 0;
                const prevSt = cEl._o3dPrevState || cState;
                let shownState = cState;
                let flipScaleX = 1;
                let flipZPop = 0;
                let flipRotY = 0;
                if (!isHidden && flipStart > 0 && prevSt !== cState) {
                    const fElapsed = now - flipStart;
                    if (fElapsed < 0) {
                        // Đang chờ tới lượt sóng domino -> giữ nguyên màu cũ
                        shownState = prevSt;
                        if (cState === 'R' && prevSt !== 'R') {
                            cEl.style.opacity = '0';
                            cEl.style.transform = '';
                        }
                    } else if (fElapsed < flipDur) {
                        const rawT = fElapsed / flipDur;
                        // EaseInOutCubic cho cảm giác lật cơ khí mượt
                        const t = rawT < 0.5 ? (4 * rawT * rawT * rawT) : (1 - Math.pow(-2 * rawT + 2, 3) / 2);
                        flipRotY = Math.PI * t;
                        const cosAbs = Math.abs(Math.cos(flipRotY));
                        flipScaleX = Math.max(0.10, cosAbs);
                        flipZPop = Math.sin(flipRotY) * 14 * scale;
                        shownState = t < 0.5 ? prevSt : cState;
                        if (shownState === 'R') {
                            cEl.style.opacity = '1';
                            cEl.style.transform = `scaleX(${cosAbs.toFixed(3)})`;
                        } else if (cState === 'R') {
                            cEl.style.opacity = '0';
                            cEl.style.transform = '';
                        }
                    } else {
                        cEl._o3dPrevState = cState;
                        cEl._o3dFlipStart = 0;
                        if (cEl.style.opacity) cEl.style.opacity = '';
                        if (cEl.style.transform) cEl.style.transform = '';
                    }
                } else {
                    if (cEl.style.opacity) cEl.style.opacity = '';
                    if (cEl.style.transform) cEl.style.transform = '';
                }

                const spMat = matForSphereState(shownState);
                const sphere = new THREE.Mesh(this._unitSphereGeo, spMat);
                sphere.visible = enterT > 0.01;
                sphere.scale.set(r * sMul * flipScaleX, r * sMul, r * 0.88 * sMul);
                sphere.rotation.y = flipRotY;
                sphere.position.set(b.cx, b.cy, -6 * scale + flipZPop);
                this.hudGroup.add(sphere);

                if ((shownState === 'R' || shownState === 'A') && enterT > 0.6) {
                    const haloMat = shownState === 'A'
                        ? mats.goldMetal
                        : (isCrimson ? mats.goldMetal : mats.timelineGlow);
                    const halo = new THREE.Mesh(this._unitTorusGeo, haloMat);
                    halo.scale.set(r * 1.06 * sMul * flipScaleX, r * 1.06 * sMul, r * 0.45 * sMul);
                    halo.rotation.y = flipRotY;
                    halo.position.set(b.cx, b.cy, -7.5 * scale + flipZPop);
                    this.hudGroup.add(halo);
                }
            }

            // 4) VCNV Reveal Center Vertical Spine + Theme-Distinct Joints & Horizontal Arms
            const vcnvRevealCards = [];
            for (const [el, b] of boxMap.entries()) {
                if (el.matches('.reveal-card, .ob-reveal-card')) vcnvRevealCards.push({ el, b });
            }
            if (vcnvRevealCards.length > 0) {
                const spineT = easeOutCubic(elapsed / 420);
                const jointSpin = isCrimson ? easeOutCubic((elapsed - 160) / 560) * Math.PI * 1.5 : 0;
                let maxY = -Infinity, minY = Infinity;
                for (const { b } of vcnvRevealCards) {
                    if (b.cy > maxY) maxY = b.cy;
                    if (b.cy < minY) minY = b.cy;
                }
                const spineX = 0;
                const yTop = vh * 0.56;
                const yBot = -vh * 0.56;
                const fullH = Math.max(200, yTop - yBot);
                const curH = Math.max(4, fullH * spineT);
                const centerY = 0;

                // Heavy Broadcast Vertical Spine Pillar (~2.2x bolder!)
                const spineR = (isCrimson ? 22 : 20) * scale;
                const spineMesh = new THREE.Mesh(this._unitCylGeo, mats.outerMetal);
                spineMesh.scale.set(spineR, curH, spineR);
                spineMesh.position.set(spineX, centerY, -14 * scale);
                this.hudGroup.add(spineMesh);

                if (!isCrimson) {
                    // Sapphire luminous cyan energy core strip inside heavy titanium pillar
                    const coreMesh = new THREE.Mesh(this._unitBoxGeo, mats.timelineGlow);
                    coreMesh.scale.set(10 * scale, curH * 0.96, 22 * scale);
                    coreMesh.position.set(spineX, centerY, -6 * scale);
                    this.hudGroup.add(coreMesh);
                }

                // Heavy Top & Bottom Metallic End-Caps on the vertical pillar
                for (const capY of [centerY + curH * 0.5, centerY - curH * 0.5]) {
                    const endCap = new THREE.Mesh(this._unitHexGeo, isCrimson ? mats.innerStepMetal : mats.goldMetal);
                    endCap.scale.set(34 * scale, 20 * scale, 34 * scale);
                    endCap.position.set(spineX, capY, -14 * scale);
                    this.hudGroup.add(endCap);
                }

                // Heavy Joints & Horizontal Arms welded to each Left/Right VCNV Reveal card
                vcnvRevealCards.forEach(({ el, b }, idx) => {
                    const cardHalfH = Math.abs(b.cy - centerY);
                    if (cardHalfH > curH * 0.5 + 18) return;
                    const isLeft = el.dataset.side === 'left' || b.cx < 0;
                    const armStart = 260 + idx * 75;
                    const armT = (isHidden || elapsed >= 1580) ? 1 : easeOutCubic((elapsed - armStart) / 260);
                    const wallPad = 18 * scale;
                    const targetEdgeX = isLeft ? (b.right + wallPad) : (b.left - wallPad);
                    const rawLen = Math.max(14, Math.abs(targetEdgeX - spineX) - 18 * scale);
                    const curArmLen = Math.max(2, rawLen * armT);
                    const dir = isLeft ? -1 : 1;

                    // Heavy Joint on vertical pillar
                    if (isCrimson) {
                        const hexCollar = new THREE.Mesh(this._unitHexGeo, mats.outerMetal);
                        hexCollar.scale.set(38 * scale, 36 * scale, 38 * scale);
                        hexCollar.position.set(spineX, b.cy, -12 * scale);
                        hexCollar.rotation.y = jointSpin;
                        this.hudGroup.add(hexCollar);

                        const ringCollar = new THREE.Mesh(this._unitTorusGeo, mats.innerStepMetal);
                        ringCollar.scale.set(34 * scale, 34 * scale, 18 * scale);
                        ringCollar.position.set(spineX, b.cy, -12 * scale);
                        ringCollar.rotation.x = Math.PI / 2;
                        this.hudGroup.add(ringCollar);
                    } else {
                        const orb = new THREE.Mesh(this._unitSphereGeo, mats.sphereRevealed);
                        orb.scale.set(28 * scale, 28 * scale, 28 * scale);
                        orb.position.set(spineX, b.cy, -6 * scale);
                        this.hudGroup.add(orb);

                        const goldRing = new THREE.Mesh(this._unitTorusGeo, mats.goldMetal);
                        goldRing.scale.set(33 * scale, 33 * scale, 20 * scale);
                        goldRing.position.set(spineX, b.cy, -6 * scale);
                        this.hudGroup.add(goldRing);
                    }

                    // Heavy Horizontal Connecting Arm + Coiled Torsion Spring Rings welded to CNC socket flange
                    if (armT > 0.02) {
                        const armR = (isCrimson ? 13 : 11) * scale;
                        const arm = new THREE.Mesh(this._unitCylGeo, mats.outerMetal);
                        arm.scale.set(armR, curArmLen, armR);
                        arm.rotation.z = Math.PI / 2;
                        arm.position.set(spineX + dir * (18 * scale + curArmLen * 0.5), b.cy, -12 * scale);
                        this.hudGroup.add(arm);

                        // Coiled torsion spring rings wrapped around the arm (unwind synchronously with card hinge!)
                        const cStart = 360 + idx * 80;
                        const tHinge = (isHidden || elapsed >= 1580) ? 1 : (elapsed < cStart ? 0 : easeOutBack((elapsed - cStart) / 560, 0.72));
                        const coilSpin = (1 - tHinge) * Math.PI * 1.8;
                        const coilCount = Math.max(3, Math.min(5, Math.round(curArmLen / (18 * scale))));
                        for (let ci = 0; ci < coilCount; ci++) {
                            const frac = (ci + 0.5) / coilCount;
                            const coil = new THREE.Mesh(this._unitTorusGeo, isCrimson ? mats.collar : mats.goldMetal);
                            coil.scale.set(armR * 1.48, armR * 1.48, armR * 1.15);
                            coil.rotation.set(coilSpin, Math.PI / 2, 0);
                            coil.position.set(spineX + dir * (18 * scale + curArmLen * frac), b.cy, -12 * scale);
                            this.hudGroup.add(coil);
                        }

                        if (armT > 0.72) {
                            // Welded Socket Flange gripping the CNC card edge
                            const flange = new THREE.Mesh(this._unitHexGeo, isCrimson ? mats.innerStepMetal : mats.goldMetal);
                            flange.scale.set(24 * scale, 16 * scale, 24 * scale);
                            flange.rotation.z = Math.PI / 2;
                            flange.position.set(targetEdgeX - dir * 3 * scale, b.cy, -10 * scale);
                            this.hudGroup.add(flange);
                        }
                    }
                });
            }

            // 5) Tăng Tốc Vertical 3D Timeline Spine + Theme-Distinct Joints & Welded Horizontal Arms
            const ttCards = [];
            for (const [el, b] of boxMap.entries()) {
                if (el.classList.contains('tt-answer-entry')) ttCards.push(b);
            }
            if (ttCards.length > 0) {
                const spineT = easeOutCubic(elapsed / 420);
                const jointSpin = isCrimson ? easeOutCubic((elapsed - 160) / 560) * Math.PI * 1.5 : 0;
                const wrapper = document.querySelector('.tt-answer-wrapper');
                const isMultiCol = !!(wrapper && wrapper.classList.contains('multi-col'));
                const cols = new Map();
                for (const b of ttCards) {
                    const key = isMultiCol ? (b.cx < 0 ? 'L' : 'R') : 'C';
                    if (!cols.has(key)) cols.set(key, []);
                    cols.get(key).push(b);
                }
                for (const list of cols.values()) {
                    list.sort((a, b) => b.cy - a.cy);
                    const first = list[0], last = list[list.length - 1];
                    const wallPad = 18 * scale;
                    const spineX = first.left - wallPad - 64 * scale;
                    const yTop = vh * 0.56;
                    const yBot = -vh * 0.56;
                    const fullH = Math.max(200, yTop - yBot);
                    const curH = Math.max(4, fullH * spineT);

                    const spineR = (isCrimson ? 20 : 18) * scale;
                    const spine = new THREE.Mesh(this._unitCylGeo, mats.outerMetal);
                    spine.scale.set(spineR, curH, spineR);
                    spine.position.set(spineX, yTop - curH * 0.5, -14 * scale);
                    this.hudGroup.add(spine);

                    if (!isCrimson) {
                        const core = new THREE.Mesh(this._unitBoxGeo, mats.timelineGlow);
                        core.scale.set(9 * scale, curH * 0.96, 20 * scale);
                        core.position.set(spineX, yTop - curH * 0.5, -6 * scale);
                        this.hudGroup.add(core);
                    }

                    for (const capY of [yTop, yTop - curH]) {
                        const endCap = new THREE.Mesh(this._unitHexGeo, isCrimson ? mats.innerStepMetal : mats.goldMetal);
                        endCap.scale.set(30 * scale, 18 * scale, 30 * scale);
                        endCap.position.set(spineX, capY, -14 * scale);
                        this.hudGroup.add(endCap);
                    }

                    list.forEach((card, idx) => {
                        if (card.cy < yTop - curH - 18) return;
                        const armStart = 280 + idx * 85;
                        const armT = (isHidden || elapsed >= 1580) ? 1 : easeOutCubic((elapsed - armStart) / 260);
                        if (isCrimson) {
                            const hexCollar = new THREE.Mesh(this._unitHexGeo, mats.outerMetal);
                            hexCollar.scale.set(34 * scale, 32 * scale, 34 * scale);
                            hexCollar.position.set(spineX, card.cy, -12 * scale);
                            hexCollar.rotation.y = jointSpin;
                            this.hudGroup.add(hexCollar);
                        } else {
                            const node = new THREE.Mesh(this._unitSphereGeo, mats.sphereRevealed);
                            node.scale.set(26 * scale, 26 * scale, 26 * scale);
                            node.position.set(spineX, card.cy, -6 * scale);
                            this.hudGroup.add(node);

                            const ring = new THREE.Mesh(this._unitTorusGeo, mats.goldMetal);
                            ring.scale.set(31 * scale, 31 * scale, 18 * scale);
                            ring.position.set(spineX, card.cy, -6 * scale);
                            this.hudGroup.add(ring);
                        }

                        if (armT > 0.02) {
                            const targetEdgeX = card.left - wallPad;
                            const rawLen = Math.max(12, targetEdgeX - spineX - 16 * scale);
                            const curArmLen = Math.max(2, rawLen * armT);
                            const armR = (isCrimson ? 12 : 10.5) * scale;
                            const arm = new THREE.Mesh(this._unitCylGeo, mats.outerMetal);
                            arm.scale.set(armR, curArmLen, armR);
                            arm.rotation.z = Math.PI / 2;
                            arm.position.set(spineX + 16 * scale + curArmLen * 0.5, card.cy, -12 * scale);
                            this.hudGroup.add(arm);

                            // Coiled torsion spring rings wrapped around the arm (unwind synchronously with card hinge!)
                            const cStart = 360 + idx * 90;
                            const tHinge = (isHidden || elapsed >= 1580) ? 1 : (elapsed < cStart ? 0 : easeOutBack((elapsed - cStart) / 560, 0.72));
                            const coilSpin = (1 - tHinge) * Math.PI * 1.8;
                            const coilCount = Math.max(3, Math.min(5, Math.round(curArmLen / (16 * scale))));
                            for (let ci = 0; ci < coilCount; ci++) {
                                const frac = (ci + 0.5) / coilCount;
                                const coil = new THREE.Mesh(this._unitTorusGeo, isCrimson ? mats.collar : mats.goldMetal);
                                coil.scale.set(armR * 1.48, armR * 1.48, armR * 1.15);
                                coil.rotation.set(coilSpin, Math.PI / 2, 0);
                                coil.position.set(spineX + 16 * scale + curArmLen * frac, card.cy, -12 * scale);
                                this.hudGroup.add(coil);
                            }

                            if (armT > 0.72) {
                                const flange = new THREE.Mesh(this._unitHexGeo, isCrimson ? mats.innerStepMetal : mats.goldMetal);
                                flange.scale.set(22 * scale, 16 * scale, 22 * scale);
                                flange.rotation.z = Math.PI / 2;
                                flange.position.set(targetEdgeX - 3 * scale, card.cy, -10 * scale);
                                this.hudGroup.add(flange);
                            }
                        }
                    });
                }
            }

            // 5) Sapphire3D Overlay 3D Deep-Sapphire Metallic Shutter Door — WELDED INSIDE .ov-stage-main group IN FRONT of all plates & chips!
            if (ovShutterActive && ovShutterRowBox) {
                const stageMainEl = document.querySelector('.ov-rail-wrap.visible .ov-stage-main');
                const stageGroup = stageMainEl && elGroupMap.get(stageMainEl);
                const stageBox = stageMainEl && boxMap.get(stageMainEl);
                if (stageGroup && stageBox) {
                    const rb = ovShutterRowBox;
                    const doorScaleX = Math.max(0.001, 1 - ovShutterOpenFrac);
                    if (doorScaleX > 0.015) {
                        const padH = 4 * scale;
                        const padW = 4 * scale;
                        const fullW = rb.w + padW;
                        const fullH = rb.h + padH;
                        const dw = fullW * doorScaleX;
                        const localRight = (rb.right + padW * 0.5) - stageBox.cx;
                        const localCy = rb.cy - stageBox.cy;
                        const doorGeo = this._getExtrudeGeo('chamfer', fullW, fullH, 6 * scale, 1.8 * scale, 1.8 * scale, 5 * scale);
                        const doorMesh = new THREE.Mesh(doorGeo, [mats.shutter, mats.outerMetal]);
                        doorMesh.scale.x = doorScaleX;
                        doorMesh.position.set(localRight - dw * 0.5, localCy, 22 * scale);
                        doorMesh.renderOrder = 22;
                        stageGroup.add(doorMesh);

                        const edgeBar = new THREE.Mesh(this._unitCylGeo, mats.timelineGlow);
                        edgeBar.scale.set(2.8 * scale, fullH * 0.94, 2.8 * scale);
                        edgeBar.position.set(localRight - dw, localCy, 26 * scale);
                        edgeBar.renderOrder = 24;
                        stageGroup.add(edgeBar);
                    }
                }
            }

            this.items = collected;
            this._syncEntranceTextOpacity(elapsed, isHidden, isCrimson, isSapphireOverlay, vcnvQElapsed, vdPkgOutroActive, vdPkgOutroElapsed);
            this._syncTypographyEffects(isHidden);
            this.renderer.render(this.scene, this.camera);
            return true;
        }

        _syncEntranceTextOpacity(elapsed, isHidden, isCrimson, isSapphireOverlay, vcnvQElapsed = 2000, vdPkgOutroActive = false, vdPkgOutroElapsed = -1) {
            if (typeof document === 'undefined') return;
            const settled = isHidden || elapsed >= 1580;
            const fade = (startMs, durMs) => {
                if (settled) return '';
                if (elapsed < startMs) return '0';
                const t = Math.max(0, Math.min(1, (elapsed - startMs) / durMs));
                return t >= 0.99 ? '' : t.toFixed(3);
            };
            const vcnvQSettled = isHidden || vcnvQElapsed >= 720;
            const vcnvQOp = vcnvQSettled ? '' : (vcnvQElapsed < 520 ? '0' : Math.min(1, (vcnvQElapsed - 520) / 200).toFixed(3));

            const mainOp = fade(isCrimson ? 880 : 740, 220);
            const tabOp = fade(isCrimson ? 1220 : (isSapphireOverlay ? 1040 : 920), 220);

            const mainNodes = document.querySelectorAll(
                '.ls-q-text, .lf-q-text, .ov-q-text, .o3d-main-score-val, .o3d-kd-corner-timer, #lsMedia, #lfMedia, #ovKdQMedia, #ovVdQMedia, #lmImage, #lmQText, .rc-answer, .answer-text, .answer-time, .gs-score, .ov-sb-score, .gs-plinth-header .gs-name, .gs-plinth-header .name-slot, .ov-sb-name, .ov-sb-dot'
            );
            for (const el of mainNodes) {
                if (el.matches('#ovVcnvQText')) continue;
                if (el.style.opacity !== mainOp) el.style.opacity = mainOp;
            }
            const vcnvQNodes = document.querySelectorAll('.vcnv-q-text, #lgQText, #ovVcnvQText');
            for (const el of vcnvQNodes) {
                const targetOp = vcnvQSettled ? '' : vcnvQOp;
                if (el.style.opacity !== targetOp) el.style.opacity = targetOp;
            }

            const tabNodes = document.querySelectorAll(
                '.ls-card .name-slot, .ls-card .card-score, .lf-bb-card .name-slot, .lf-bb-card .lf-bb-score, ' +
                '.ov-score-chip .name-slot, .ov-score-chip .ov-chip-score, .rc-name-tab .name-slot, .tt-name-tab .name-slot'
            );
            const ovShutterWipeFrac = (isSapphireOverlay && !settled && elapsed < 1380)
                ? (elapsed < 760 ? 0 : easeOutCubic((elapsed - 760) / 580))
                : 1;
            const ovChipGrids = document.querySelectorAll('.ov-rail-wrap.visible .ov-scores-row .ov-chips-grid');
            for (const cg of ovChipGrids) {
                const targetClip = (isSapphireOverlay && ovShutterWipeFrac < 0.996)
                    ? `inset(0 ${((1 - ovShutterWipeFrac) * 100).toFixed(2)}% 0 0)`
                    : '';
                if (cg.style.clipPath !== targetClip) cg.style.clipPath = targetClip;
            }
            for (const el of tabNodes) {
                const isOvChip = isSapphireOverlay && el.closest('.ov-scores-row');
                const effTabOp = isOvChip
                    ? (ovShutterWipeFrac <= 0.008 ? '0' : '')
                    : tabOp;
                if (el.style.opacity !== effTabOp) el.style.opacity = effTabOp;
            }

            // Đồng bộ opacity cho các thành phần VCNV theo đúng thứ tự mở từng hàng (0: Top CNV -> 1..5: Hàng ngang 1..5)
            const topCnvOp = fade(520, 200);
            const topCnvNodes = document.querySelectorAll('#lgCenterLabel, #lgCenterAnswer');
            for (const el of topCnvNodes) {
                if (el.style.opacity !== topCnvOp) el.style.opacity = topCnvOp;
            }
            const vcnvRowEls = document.querySelectorAll('#layoutGrid .lg-row');
            for (const rowEl of vcnvRowEls) {
                const rIdx = rowEl.id === 'lgCenterHintRow'
                    ? 5
                    : (rowEl.id && rowEl.id.startsWith('lgRow') ? (parseInt(rowEl.id.replace('lgRow', ''), 10) + 1) : 1);
                const rowTextOp = fade(280 + rIdx * 95 + 240, 180);
                const children = rowEl.querySelectorAll('.lg-hint, .lg-answer');
                for (const ch of children) {
                    if (ch.style.opacity !== rowTextOp) ch.style.opacity = rowTextOp;
                }
            }

            // Wave 66 & 67: Đồng bộ opacity chữ bên trong từng thanh xếp tầng (.gs-stack-row) — ẩn hoàn toàn thanh chưa mở và cho đến khi trụ đỡ vào xong + thanh xoay mở xong!
            const stackRows = document.querySelectorAll('.gs-stack-row');
            if (stackRows.length > 0) {
                const nowMs = performance.now();
                const pillarDone = !this.transparent ? 680 : (isCrimson ? 840 : 740);
                for (const row of stackRows) {
                    const isUnrev = row.classList.contains('gs-stack-unrevealed');
                    const isDone = row.dataset.stackDone === '1';
                    const born = Number(row.getAttribute('data-stack-born') || 0);
                    const barStart = Math.max(born, this.tokenAt + pillarDone);
                    const barElapsed = isUnrev ? -1 : ((isHidden || isDone) ? 2000 : (nowMs - barStart));
                    let rowOp = '';
                    if (barElapsed < 240) rowOp = '0';
                    else if (barElapsed < 480) rowOp = Math.max(0, Math.min(1, (barElapsed - 240) / 240)).toFixed(3);
                    const txtNodes = row.querySelectorAll('.gs-stack-name, .gs-stack-score');
                    for (const tn of txtNodes) {
                        if (tn.style.opacity !== rowOp) tn.style.opacity = rowOp;
                    }
                }
            }

            // Đồng bộ opacity & chuyển động In/Out chữ số + dải ô chọn gói Về Đích (.vd-pkg-card / .vd-pkg-dots / .vd-pkg-breakdown / .o27-mode1-cells)
            // Mở đầu: chữ chỉ hiện sau khi khối xoay xong (860ms); lưới câu hỏi (Mode 1, 2, 3) trượt nhẹ lên & hiện cùng lúc (960ms);
            // Kết thúc: lưới câu hỏi & chữ ẩn mượt gọn trước khi khối 3D gập!
            const vdPkgTextNodes = document.querySelectorAll('.vd-pkg-num, .vd-pkg-unit, #vdPkgTitle');
            const vdPkgDotNodes = document.querySelectorAll('.vd-pkg-dots, .vd-pkg-breakdown, .o27-mode1-cells');
            const vdPkgOutOp = vdPkgOutroActive
                ? String(Math.max(0, 1 - Math.max(0, vdPkgOutroElapsed - 60) / 220).toFixed(3))
                : null;
            const vdPkgNumOp = vdPkgOutOp !== null ? vdPkgOutOp : fade(860, 240);
            const vdPkgDotsOp = vdPkgOutOp !== null ? vdPkgOutOp : fade(960, 240);
            const dotsOpVal = vdPkgDotsOp === '' ? 1 : (parseFloat(vdPkgDotsOp) || 0);
            const dotsShiftY = ((1 - dotsOpVal) * 16).toFixed(2);
            const dotsScale = (0.955 + 0.045 * dotsOpVal).toFixed(4);
            const dotsTf = dotsOpVal >= 0.999 ? '' : `translateY(${dotsShiftY}px) scale(${dotsScale})`;
            for (const el of vdPkgTextNodes) {
                if (el.style.opacity !== vdPkgNumOp) el.style.opacity = vdPkgNumOp;
            }
            for (const el of vdPkgDotNodes) {
                if (el.style.opacity !== vdPkgDotsOp) el.style.opacity = vdPkgDotsOp;
                if (el.style.transform !== dotsTf) el.style.transform = dotsTf;
            }

            // Keep .o3d-score-cap & .o3d-center-cap at opacity:1 so their 3D meshes render cleanly,
            // while concealing ONLY their text/pill children until their 3D spring-hinge / flip completes!
            const capHidden = !settled && (elapsed < (isCrimson ? 1220 : 920));
            const capNodes = document.querySelectorAll('.o3d-score-cap, .o3d-center-cap, .o3d-shared-cap, .ov-vd-pkgs');
            for (const el of capNodes) {
                el.classList.toggle('o3d-cap-text-hidden', capHidden);
            }
        }

        _syncTypographyEffects(isHidden) {
            // Question auto-fit is owned exclusively by o27_bridge.js (setQuestionAutoFit)
            // so Display/Overlay never fight over two font-size ceilings after grading or buzzing!
            if (isHidden) return;
            const sIds = ['lsMainScoreVal', 'lfMainScoreVal', 'ovKdMainScoreVal', 'ovVdMainScoreVal'];
            for (const id of sIds) {
                const el = document.getElementById(id);
                if (!el) continue;
                const val = el.textContent || '';
                if (val && el._o3dLastVal !== undefined && el._o3dLastVal !== val) {
                    el.classList.remove('o3d-score-pop');
                    void el.offsetWidth;
                    el.classList.add('o3d-score-pop');
                }
                el._o3dLastVal = val;
            }
        }

        dispose() {
            this.enableDomReplacement(false);
            if (this._styleEl && this._styleEl.parentNode) {
                try { this._styleEl.parentNode.removeChild(this._styleEl); } catch (_) {}
                this._styleEl = null;
            }
            for (const g of this._geoCache.values()) { try { g.dispose(); } catch (_) {} }
            this._geoCache.clear();

            for (const g of [this._unitSphereGeo, this._unitCylGeo, this._unitHexGeo, this._unitTorusGeo, this._unitPlaneGeo, this._unitBoxGeo, this._bgGeo]) {
                if (g) { try { g.dispose(); } catch (_) {} }
            }

            const disposeTexMap = (obj) => {
                if (!obj) return;
                for (const v of Object.values(obj)) {
                    if (v && typeof v.dispose === 'function') {
                        try { v.dispose(); } catch (_) {}
                    } else if (v && typeof v === 'object') {
                        disposeTexMap(v);
                    }
                }
            };
            disposeTexMap(this._bgTextures);
            disposeTexMap(this._envMaps);
            disposeTexMap(this._texBrushed);
            disposeTexMap(this._texGlass);
            disposeTexMap(this._texGlassActiveGlow);
            disposeTexMap(this._texPlate);
            disposeTexMap(this._texFloorGlow);
            disposeTexMap(this._texFlare);
            disposeTexMap(this._texTimerBeam);
            disposeTexMap(this._matSets);
            disposeTexMap(this._eliminatedMats);
            if (this.bgMat) { try { this.bgMat.dispose(); } catch (_) {} }

            this._bgTextures = {};
            this._envMaps = {};
            this._texBrushed = {};
            this._texGlass = {};
            this._texGlassActiveGlow = {};
            this._texPlate = {};
            this._texFloorGlow = {};
            this._texFlare = {};
            this._texTimerBeam = {};
            this._matSets = {};
            this._eliminatedMats = {};
            this._timerVisuals = [];
            this.available = false;

            try { if (this.renderer) this.renderer.dispose(); } catch (_) {}
            this.renderer = null;
            this.gl = null;
        }
    }

    global.Olympia3DScene = Olympia3DScene;
})(window);
