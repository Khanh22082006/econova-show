import * as THREE from '../vendor/three.module.min.js';

/**
 * ECONOVA V4 — Real-Time 3D PBR Broadcast Studio Engine (Three.js)
 * - Authentic studio PMREM reflections, beveled extruded 3D geometry, Fresnel crystal shaders,
 *   volumetric stage beams (LED mode), transparent alpha compositing (OBS & WebM Alpha bake mode),
 *   and deterministic timeline seeking for VP9 Alpha baking.
 */

const DESIGN_W = 1920;
const DESIGN_H = 1080;
const CAM_FOV = 32;
const CAM_Z = 16.5;
const WORLD_H = 2 * CAM_Z * Math.tan(THREE.MathUtils.degToRad(CAM_FOV / 2)); // ~9.4628
const WORLD_W = WORLD_H * (DESIGN_W / DESIGN_H); // ~16.8228

function pxToX(px) { return ((px / DESIGN_W) - 0.5) * WORLD_W; }
function pxToY(py) { return (0.5 - (py / DESIGN_H)) * WORLD_H; }
function pxToW(pw) { return (pw / DESIGN_W) * WORLD_W; }
function pxToH(ph) { return (ph / DESIGN_H) * WORLD_H; }

function createChamferRectShape(w, h, cut = 0.28) {
    const hw = w / 2, hh = h / 2;
    const c = Math.min(cut, hw * 0.4, hh * 0.4);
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

function createSlantedLeftPanelShape(w, h, slant = 0.48, cut = 0.22) {
    const hw = w / 2, hh = h / 2;
    const s = new THREE.Shape();
    s.moveTo(-hw + cut, -hh);
    s.lineTo(hw - slant, -hh);
    s.lineTo(hw, hh);
    s.lineTo(-hw + cut, hh);
    s.lineTo(-hw, hh - cut);
    s.lineTo(-hw, -hh + cut);
    s.closePath();
    return s;
}

function createSlantedRightPrismShape(w, h, slant = 0.48, cut = 0.24) {
    const hw = w / 2, hh = h / 2;
    const s = new THREE.Shape();
    s.moveTo(-hw, -hh);
    s.lineTo(hw - cut, -hh);
    s.lineTo(hw, -hh + cut);
    s.lineTo(hw, hh - cut);
    s.lineTo(hw - cut, hh);
    s.lineTo(-hw + slant, hh);
    s.closePath();
    return s;
}

function createChevronWingShape(width, height, thickness, dir = 1) {
    // dir = 1: points right (>); dir = -1: points left (<)
    const hh = height / 2;
    const s = new THREE.Shape();
    if (dir === 1) {
        s.moveTo(0, hh);
        s.lineTo(thickness, hh);
        s.lineTo(width, 0);
        s.lineTo(thickness, -hh);
        s.lineTo(0, -hh);
        s.lineTo(width - thickness, 0);
        s.closePath();
    } else {
        s.moveTo(0, hh);
        s.lineTo(-thickness, hh);
        s.lineTo(-width, 0);
        s.lineTo(-thickness, -hh);
        s.lineTo(0, -hh);
        s.lineTo(-(width - thickness), 0);
        s.closePath();
    }
    return s;
}

function createStarShape(outerR, innerR, points = 8) {
    const s = new THREE.Shape();
    for (let i = 0; i < points * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) s.moveTo(x, y);
        else s.lineTo(x, y);
    }
    s.closePath();
    return s;
}

function buildStudioEnvironment(renderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x020817);

    const addLightPanel = (color, intensity, w, h, pos, rot) => {
        const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        mesh.position.set(...pos);
        if (rot) mesh.rotation.set(...rot);
        envScene.add(mesh);
    };

    // Overhead studio softboxes (cool ice + pure white key)
    addLightPanel(0xe0f2fe, 3.8, 16, 2.5, [0, 9, 2], [Math.PI / 2, 0, 0]);
    addLightPanel(0x38bdf8, 4.5, 18, 1.4, [0, 8.5, -5], [Math.PI / 2.4, 0, 0]);
    // Side rim strips for bevel reflections
    addLightPanel(0x7dd3fc, 3.6, 12, 3.2, [-12, 2, 3], [0, Math.PI / 2.2, 0]);
    addLightPanel(0x2563eb, 3.2, 12, 3.2, [12, 2, 3], [0, -Math.PI / 2.2, 0]);
    // Warm subtle studio counter-fill for titanium metallic depth
    addLightPanel(0xfef3c7, 1.4, 8, 2.0, [5, -6, 8], [-Math.PI / 3, 0, 0]);
    // Front sheen bar
    addLightPanel(0xbae6fd, 2.4, 14, 0.9, [0, 3.5, 12], [0, Math.PI, 0]);

    const envRT = pmrem.fromScene(envScene, 0.04);
    pmrem.dispose();
    return envRT.texture;
}

function createSoftHaloMaterial(hexColor, opacity = 0.65) {
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
            uColor: { value: new THREE.Color(hexColor) },
            uOpacity: { value: opacity },
            uTime: { value: 0 }
        },
        vertexShader: `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            uniform vec3 uColor;
            uniform float uOpacity;
            varying vec2 vUv;
            void main() {
                float d = length(vUv - 0.5) * 2.0;
                float glow = pow(max(0.0, 1.0 - d), 2.4);
                gl_FragColor = vec4(uColor, glow * uOpacity);
            }
        `
    });
}

function createBeamShaderMaterial(hexColor, opacity = 0.24) {
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
            uColor: { value: new THREE.Color(hexColor) },
            uOpacity: { value: opacity },
            uTime: { value: 0 }
        },
        vertexShader: `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: `
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            varying vec2 vUv;
            void main() {
                float horiz = pow(sin(vUv.x * 3.14159265), 2.2);
                float vert = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.05, vUv.y);
                float shimmer = 0.85 + 0.15 * sin(vUv.y * 8.0 - uTime * 1.6);
                gl_FragColor = vec4(uColor, horiz * vert * uOpacity * shimmer);
            }
        `
    });
}

export class EconovaV4Realtime3D {
    constructor(canvas, options = {}) {
        this.canvas = canvas;
        this.isOverlay = Boolean(options.isOverlay);
        this.bakeMode = Boolean(options.bakeMode);
        this.disposed = false;
        this.running = false;
        this.rafId = null;

        this.clockTime = 0;
        this.lastFrameMs = performance.now();

        // Logical broadcast states
        this.mode = 'idle'; // 'idle' | 'grid' | 'transition' | 'question' | 'hidden'
        this.transitionProgress = 0;
        this.transitionActive = false;
        this.transitionStartTime = 0;
        this.transitionDuration = 1.45;
        this.questionRevealAlpha = 0;
        this.hopeStarActive = false;
        this.timerProgress = 0; // 0..1
        this.timerUrgency = 0;  // 0=ice, 0.5=amber, 1=ruby
        this.cameraShake = 0;

        // Active event FX timers
        this.fxCorrectT = -1;
        this.fxWrongT = -1;
        this.fxBuzzT = -1;

        this._initRenderer();
        this._initLights();
        this._buildMaterials();
        if (!this.isOverlay) {
            this._buildIdleStage();
        }
        this._buildSelectionGrid3D();
        this._buildQuestionMonolith3D();
        this._buildWingStinger3D();
        this._buildEventFX3D();
        this._buildParticles3D();

        this.resize(options.width || DESIGN_W, options.height || DESIGN_H);
    }

    _initRenderer() {
        this.renderer = new THREE.WebGLRenderer({
            canvas: this.canvas,
            alpha: true,
            antialias: true,
            powerPreference: 'high-performance',
            preserveDrawingBuffer: this.bakeMode
        });
        this.renderer.setPixelRatio(this.bakeMode ? 1 : Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.18;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.setClearColor(0x000000, 0);

        this.scene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(CAM_FOV, DESIGN_W / DESIGN_H, 0.1, 120);
        this.camera.position.set(0, 0.12, CAM_Z);
        this.camera.lookAt(0, 0, 0);

        this.envMap = buildStudioEnvironment(this.renderer);
        this.scene.environment = this.envMap;
    }

    _initLights() {
        const amb = new THREE.AmbientLight(0x93c5fd, 0.55);
        this.scene.add(amb);

        const key = new THREE.DirectionalLight(0xe0f2fe, 2.1);
        key.position.set(4.5, 9.0, 10.5);
        this.scene.add(key);

        const rimLeft = new THREE.DirectionalLight(0x38bdf8, 2.4);
        rimLeft.position.set(-11, 3, -4);
        this.scene.add(rimLeft);

        const rimRight = new THREE.DirectionalLight(0x60a5fa, 2.0);
        rimRight.position.set(11, -2, -3);
        this.scene.add(rimRight);

        this.sweepLight = new THREE.PointLight(0xbae6fd, 6.5, 16, 1.4);
        this.sweepLight.position.set(0, -1.2, 3.2);
        this.scene.add(this.sweepLight);

        this.accentLight = new THREE.PointLight(0x38bdf8, 4.0, 14, 1.5);
        this.accentLight.position.set(5.2, -1.8, 2.4);
        this.scene.add(this.accentLight);
    }

    _buildMaterials() {
        this.matObsidianGlass = new THREE.MeshPhysicalMaterial({
            color: 0x05122b,
            metalness: 0.25,
            roughness: 0.12,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            reflectivity: 1.0,
            envMapIntensity: 1.65,
            transparent: true,
            opacity: 0.94
        });

        this.matDeepSapphire = new THREE.MeshPhysicalMaterial({
            color: 0x0c2d6b,
            emissive: 0x082050,
            emissiveIntensity: 0.55,
            metalness: 0.62,
            roughness: 0.16,
            clearcoat: 1.0,
            clearcoatRoughness: 0.08,
            envMapIntensity: 1.9
        });

        this.matTitaniumIce = new THREE.MeshPhysicalMaterial({
            color: 0xbae6fd,
            emissive: 0x0ea5e9,
            emissiveIntensity: 0.35,
            metalness: 0.92,
            roughness: 0.14,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            envMapIntensity: 2.2
        });

        this.matIceCrystal = new THREE.MeshPhysicalMaterial({
            color: 0x7dd3fc,
            emissive: 0x38bdf8,
            emissiveIntensity: 0.52,
            metalness: 0.72,
            roughness: 0.12,
            clearcoat: 1.0,
            clearcoatRoughness: 0.05,
            envMapIntensity: 2.1
        });

        this.matGoldMetal = new THREE.MeshPhysicalMaterial({
            color: 0xfde68a,
            emissive: 0xd97706,
            emissiveIntensity: 0.55,
            metalness: 0.95,
            roughness: 0.14,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            envMapIntensity: 2.3
        });

        this.matNeonCyan = new THREE.MeshBasicMaterial({
            color: 0x67e8f9
        });

        this.matTimerFill = new THREE.MeshBasicMaterial({
            color: 0x38bdf8
        });
    }

    _buildIdleStage() {
        this.idleGroup = new THREE.Group();
        this.scene.add(this.idleGroup);

        // 1. Deep royal studio backdrop dome plane
        const bgMat = new THREE.ShaderMaterial({
            depthWrite: false,
            uniforms: {
                uTime: { value: 0 }
            },
            vertexShader: `
                varying vec2 vUv;
                void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
            `,
            fragmentShader: `
                uniform float uTime;
                varying vec2 vUv;
                void main() {
                    vec2 c = vUv - vec2(0.5, 0.56);
                    float r = length(c * vec2(1.4, 1.0));
                    vec3 deep = vec3(0.012, 0.032, 0.092);
                    vec3 mid = vec3(0.032, 0.11, 0.27);
                    vec3 glow = vec3(0.09, 0.34, 0.62);
                    float pulse = 0.92 + 0.08 * sin(uTime * 1.1);
                    vec3 col = mix(mid, deep, smoothstep(0.0, 0.92, r));
                    col += glow * exp(-r * r * 5.2) * 0.55 * pulse;
                    // Horizon sheen
                    float horiz = exp(-pow((vUv.y - 0.24) * 9.0, 2.0));
                    col += vec3(0.14, 0.45, 0.85) * horiz * 0.22;
                    gl_FragColor = vec4(col, 1.0);
                }
            `
        });
        this.idleBgMat = bgMat;
        const bgPlane = new THREE.Mesh(new THREE.PlaneGeometry(36, 22), bgMat);
        bgPlane.position.set(0, 0, -14);
        this.idleGroup.add(bgPlane);

        // 2. Reflective studio floor + 3D concentric glowing rings
        const floorGeo = new THREE.PlaneGeometry(34, 24);
        const floorMat = new THREE.MeshPhysicalMaterial({
            color: 0x040d21,
            metalness: 0.78,
            roughness: 0.18,
            clearcoat: 0.9,
            clearcoatRoughness: 0.12,
            envMapIntensity: 1.5
        });
        const floor = new THREE.Mesh(floorGeo, floorMat);
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(0, -3.55, -2.5);
        this.idleGroup.add(floor);

        // Concentric studio rings on the floor
        this.floorRings = [];
        [2.6, 4.1, 5.8, 7.6].forEach((radius, idx) => {
            const ringGeo = new THREE.TorusGeometry(radius, idx === 0 ? 0.035 : 0.02, 12, 96);
            const ringMat = new THREE.MeshBasicMaterial({
                color: idx % 2 === 0 ? 0x38bdf8 : 0x60a5fa,
                transparent: true,
                opacity: idx === 0 ? 0.65 : 0.34 - idx * 0.05
            });
            const ring = new THREE.Mesh(ringGeo, ringMat);
            ring.rotation.x = Math.PI / 2;
            ring.position.set(0, -3.52, -2.2);
            this.idleGroup.add(ring);
            this.floorRings.push(ring);
        });

        // 3. Volumetric sweeping studio light beams
        this.stageBeams = [];
        const beamConfigs = [
            { x: -5.8, rotZ: -0.28, col: 0x38bdf8, op: 0.20 },
            { x: -2.4, rotZ: -0.10, col: 0x7dd3fc, op: 0.16 },
            { x: 2.4, rotZ: 0.10, col: 0x7dd3fc, op: 0.16 },
            { x: 5.8, rotZ: 0.28, col: 0x2563eb, op: 0.20 }
        ];
        beamConfigs.forEach(cfg => {
            const bMat = createBeamShaderMaterial(cfg.col, cfg.op);
            const bMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 14.5), bMat);
            bMesh.position.set(cfg.x, 1.8, -6.5);
            bMesh.rotation.z = cfg.rotZ;
            this.idleGroup.add(bMesh);
            this.stageBeams.push({ mesh: bMesh, mat: bMat, baseRot: cfg.rotZ });
        });

        // 4. Centerpiece 3D Emblem (Beveled Crystal Pedestal + Gyro Rings + Official Owl & ECONOVA)
        this.emblemGroup = new THREE.Group();
        this.emblemGroup.position.set(0, 0.35, -1.2);
        this.idleGroup.add(this.emblemGroup);

        // Backdrop soft halo
        this.emblemHalo = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 7.2), createSoftHaloMaterial(0x38bdf8, 0.42));
        this.emblemHalo.position.z = -0.8;
        this.emblemGroup.add(this.emblemHalo);

        // Outer & inner 3D gyroscopic beveled rings
        this.gyroRing1 = new THREE.Mesh(new THREE.TorusGeometry(2.75, 0.055, 16, 96), this.matTitaniumIce);
        this.gyroRing1.rotation.x = 0.25;
        this.emblemGroup.add(this.gyroRing1);

        this.gyroRing2 = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.035, 12, 84), this.matIceCrystal);
        this.gyroRing2.rotation.y = 0.4;
        this.emblemGroup.add(this.gyroRing2);

        // Floating crystal shards orbiting emblem
        this.orbitShards = [];
        const shardGeo = new THREE.OctahedronGeometry(0.14, 0);
        for (let i = 0; i < 12; i++) {
            const m = new THREE.Mesh(shardGeo, i % 3 === 0 ? this.matTitaniumIce : this.matIceCrystal);
            const a = (i / 12) * Math.PI * 2;
            const r = 3.1 + (i % 3) * 0.42;
            m.position.set(Math.cos(a) * r, Math.sin(a) * r * 0.52, (i % 2 === 0 ? 0.6 : -0.6));
            m.scale.set(0.7, 1.5, 0.7);
            this.emblemGroup.add(m);
            this.orbitShards.push({ mesh: m, angle: a, radius: r, speed: 0.25 + (i % 4) * 0.08, yOff: m.position.y });
        }

        // Load official Owl & ECONOVA wordmark textures on crisp 3D planes
        const texLoader = new THREE.TextureLoader();
        const owlTex = texLoader.load('/assets/logo-owl.png');
        owlTex.colorSpace = THREE.SRGBColorSpace;
        const owlMat = new THREE.MeshBasicMaterial({ map: owlTex, transparent: true, depthWrite: false });
        this.owlMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 2.55), owlMat);
        this.owlMesh.position.set(0, 0.55, 0.35);
        this.emblemGroup.add(this.owlMesh);

        const textTex = texLoader.load('/assets/logo-text.png');
        textTex.colorSpace = THREE.SRGBColorSpace;
        const textMat = new THREE.MeshBasicMaterial({ map: textTex, transparent: true, depthWrite: false });
        this.wordmarkMesh = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 0.92), textMat);
        this.wordmarkMesh.position.set(0, -1.25, 0.55);
        this.emblemGroup.add(this.wordmarkMesh);
    }

    _buildSelectionGrid3D() {
        this.gridGroup = new THREE.Group();
        this.gridGroup.visible = false;
        this.scene.add(this.gridGroup);

        // Main wide beveled sapphire-obsidian crystal board matching x: 170..1750, y: 215..865
        const boardW = pxToW(1560);
        const boardH = pxToH(630);
        const boardCenterY = pxToY(540);

        const frameShape = createChamferRectShape(boardW, boardH, 0.38);
        const coreGeo = new THREE.ExtrudeGeometry(frameShape, {
            depth: 0.28,
            bevelEnabled: true,
            bevelThickness: 0.06,
            bevelSize: 0.05,
            bevelSegments: 4
        });
        coreGeo.center();
        this.gridCoreMesh = new THREE.Mesh(coreGeo, this.matObsidianGlass);
        this.gridCoreMesh.position.set(0, boardCenterY, -0.35);
        this.gridGroup.add(this.gridCoreMesh);

        // Outer metallic bevel border (hollowed shape)
        const outerBezelShape = createChamferRectShape(boardW + 0.16, boardH + 0.16, 0.42);
        const holePath = createChamferRectShape(boardW - 0.10, boardH - 0.10, 0.34);
        outerBezelShape.holes.push(holePath);
        const bezelGeo = new THREE.ExtrudeGeometry(outerBezelShape, {
            depth: 0.36,
            bevelEnabled: true,
            bevelThickness: 0.045,
            bevelSize: 0.035,
            bevelSegments: 3
        });
        bezelGeo.center();
        this.gridBezelMesh = new THREE.Mesh(bezelGeo, this.matTitaniumIce);
        this.gridBezelMesh.position.set(0, boardCenterY, -0.25);
        this.gridGroup.add(this.gridBezelMesh);

        // Three beveled 3D pillar accent headers inside the grid (10 / 20 / 40)
        const colW = boardW / 3 - 0.32;
        [-1, 0, 1].forEach(idx => {
            const barShape = createChamferRectShape(colW, 0.12, 0.04);
            const barGeo = new THREE.ExtrudeGeometry(barShape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2 });
            barGeo.center();
            const bar = new THREE.Mesh(barGeo, this.matIceCrystal);
            bar.position.set(idx * (boardW / 3 - 0.06), boardCenterY + boardH / 2 - 0.42, 0.02);
            this.gridGroup.add(bar);
        });

        // Subtle studio halo behind grid
        const gridHalo = new THREE.Mesh(new THREE.PlaneGeometry(boardW * 1.12, boardH * 1.2), createSoftHaloMaterial(0x0ea5e9, 0.25));
        gridHalo.position.set(0, boardCenterY, -0.95);
        this.gridGroup.add(gridHalo);
    }

    _buildQuestionMonolith3D() {
        this.questionGroup = new THREE.Group();
        this.questionGroup.visible = false;
        this.scene.add(this.questionGroup);

        // Broadcast Lower-Center 16:9 coordinates:
        // Total monolith width: 1580px (x: 170..1750), height: 396px (y: 572..968, center y = 770)
        // Left Question Slab: 1272px wide (x: 170..1442, center x = 806)
        // Right Points Prism: 292px wide (x: 1458..1750, center x = 1604)
        const centerY = pxToY(770);
        const monoH = pxToH(396);
        const leftW = pxToW(1276);
        const leftX = pxToX(808);
        const rightW = pxToW(294);
        const rightX = pxToX(1603);

        // 1. Left Main Sapphire-Obsidian Question Monolith (slanted right edge)
        const leftShape = createSlantedLeftPanelShape(leftW, monoH, 0.56, 0.28);
        const leftGeo = new THREE.ExtrudeGeometry(leftShape, {
            depth: 0.36,
            bevelEnabled: true,
            bevelThickness: 0.065,
            bevelSize: 0.05,
            bevelSegments: 4
        });
        leftGeo.center();
        this.qLeftCore = new THREE.Mesh(leftGeo, this.matObsidianGlass);
        this.qLeftCore.position.set(leftX, centerY, -0.32);
        this.questionGroup.add(this.qLeftCore);

        // Metallic beveled frame around left monolith
        const leftFrameOuter = createSlantedLeftPanelShape(leftW + 0.14, monoH + 0.14, 0.56, 0.30);
        const leftFrameHole = createSlantedLeftPanelShape(leftW - 0.08, monoH - 0.08, 0.56, 0.25);
        leftFrameOuter.holes.push(leftFrameHole);
        const leftFrameGeo = new THREE.ExtrudeGeometry(leftFrameOuter, {
            depth: 0.44,
            bevelEnabled: true,
            bevelThickness: 0.04,
            bevelSize: 0.03,
            bevelSegments: 3
        });
        leftFrameGeo.center();
        this.qLeftBezel = new THREE.Mesh(leftFrameGeo, this.matTitaniumIce);
        this.qLeftBezel.position.set(leftX, centerY, -0.22);
        this.questionGroup.add(this.qLeftBezel);

        // Top Team Header metallic divider bar inside Left Monolith
        const topBarY = pxToY(650);
        const dividerGeo = new THREE.BoxGeometry(leftW - 0.55, 0.035, 0.14);
        const divider = new THREE.Mesh(dividerGeo, this.matIceCrystal);
        divider.position.set(leftX - 0.06, topBarY, 0.02);
        this.questionGroup.add(divider);

        // 2. Right Faceted Points Monolith (slanted left edge matching the diagonal cut!)
        const rightShape = createSlantedRightPrismShape(rightW, monoH, 0.56, 0.28);
        const rightGeo = new THREE.ExtrudeGeometry(rightShape, {
            depth: 0.40,
            bevelEnabled: true,
            bevelThickness: 0.07,
            bevelSize: 0.055,
            bevelSegments: 4
        });
        rightGeo.center();
        this.qRightCore = new THREE.Mesh(rightGeo, this.matDeepSapphire);
        this.qRightCore.position.set(rightX, centerY, -0.30);
        this.questionGroup.add(this.qRightCore);

        const rightFrameOuter = createSlantedRightPrismShape(rightW + 0.14, monoH + 0.14, 0.56, 0.30);
        const rightFrameHole = createSlantedRightPrismShape(rightW - 0.08, monoH - 0.08, 0.56, 0.25);
        rightFrameOuter.holes.push(rightFrameHole);
        const rightFrameGeo = new THREE.ExtrudeGeometry(rightFrameOuter, {
            depth: 0.48,
            bevelEnabled: true,
            bevelThickness: 0.04,
            bevelSize: 0.03,
            bevelSegments: 3
        });
        rightFrameGeo.center();
        this.qRightBezel = new THREE.Mesh(rightFrameGeo, this.matTitaniumIce);
        this.qRightBezel.position.set(rightX, centerY, -0.20);
        this.questionGroup.add(this.qRightBezel);

        // 3. Static flanking 3D crystal accent wings (left & right of Question Monolith)
        const flankInnerH = monoH * 0.92;
        const flankOuterH = flankInnerH * 0.75; // Exact 3/4 outer-to-inner proportion
        const flankInnerGeoL = new THREE.ExtrudeGeometry(createChevronWingShape(0.62, flankInnerH, 0.20, -1), { depth: 0.24, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.025, bevelSegments: 3 });
        flankInnerGeoL.center();
        const flankOuterGeoL = new THREE.ExtrudeGeometry(createChevronWingShape(0.62 * 0.75, flankOuterH, 0.20 * 0.75, -1), { depth: 0.20, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 3 });
        flankOuterGeoL.center();
        const flankInnerGeoR = new THREE.ExtrudeGeometry(createChevronWingShape(0.62, flankInnerH, 0.20, 1), { depth: 0.24, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.025, bevelSegments: 3 });
        flankInnerGeoR.center();
        const flankOuterGeoR = new THREE.ExtrudeGeometry(createChevronWingShape(0.62 * 0.75, flankOuterH, 0.20 * 0.75, 1), { depth: 0.20, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 3 });
        flankOuterGeoR.center();

        this.flankLeftInner = new THREE.Mesh(flankInnerGeoL, this.matDeepSapphire);
        this.flankLeftInner.position.set(pxToX(126), centerY, -0.18);
        this.flankLeftOuter = new THREE.Mesh(flankOuterGeoL, this.matIceCrystal);
        this.flankLeftOuter.position.set(pxToX(88), centerY, -0.32);

        this.flankRightInner = new THREE.Mesh(flankInnerGeoR, this.matDeepSapphire);
        this.flankRightInner.position.set(pxToX(1794), centerY, -0.18);
        this.flankRightOuter = new THREE.Mesh(flankOuterGeoR, this.matIceCrystal);
        this.flankRightOuter.position.set(pxToX(1832), centerY, -0.32);

        this.questionGroup.add(this.flankLeftInner, this.flankLeftOuter, this.flankRightInner, this.flankRightOuter);

        // 4. 3D Reactive Energy Timer Bar along bottom edge of Left Monolith
        const timerY = pxToY(954);
        this.timerTrackW = leftW - 0.80;
        this.timerStartX = leftX - this.timerTrackW / 2 - 0.14;

        const trackMesh = new THREE.Mesh(
            new THREE.BoxGeometry(this.timerTrackW, 0.075, 0.12),
            new THREE.MeshBasicMaterial({ color: 0x0f2547, transparent: true, opacity: 0.85 })
        );
        trackMesh.position.set(leftX - 0.14, timerY, 0.04);
        this.questionGroup.add(trackMesh);

        this.timerFillMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.09, 0.16), this.matTimerFill);
        this.timerFillMesh.position.set(this.timerStartX, timerY, 0.08);
        this.timerFillMesh.scale.x = 0.0001;
        this.questionGroup.add(this.timerFillMesh);

        this.timerSpark = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 0.65), createSoftHaloMaterial(0x7dd3fc, 0.95));
        this.timerSpark.position.set(this.timerStartX, timerY, 0.18);
        this.timerSpark.visible = false;
        this.questionGroup.add(this.timerSpark);

        // 5. Soft broadcast glow behind monolith
        this.qBackHalo = new THREE.Mesh(new THREE.PlaneGeometry(16.2, 5.2), createSoftHaloMaterial(0x0ea5e9, 0.28));
        this.qBackHalo.position.set(0, centerY, -1.05);
        this.questionGroup.add(this.qBackHalo);
    }

    _buildWingStinger3D() {
        this.stingerGroup = new THREE.Group();
        this.stingerGroup.visible = false;
        this.scene.add(this.stingerGroup);

        const innerH = 5.4;
        const outerH = innerH * 0.75; // Strict 3/4 ratio
        const innerW = 1.65;
        const outerW = innerW * 0.75;

        const geoInL = new THREE.ExtrudeGeometry(createChevronWingShape(innerW, innerH, 0.56, -1), { depth: 0.34, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 4 });
        geoInL.center();
        const geoOutL = new THREE.ExtrudeGeometry(createChevronWingShape(outerW, outerH, 0.42, -1), { depth: 0.26, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 3 });
        geoOutL.center();
        const geoInR = new THREE.ExtrudeGeometry(createChevronWingShape(innerW, innerH, 0.56, 1), { depth: 0.34, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.04, bevelSegments: 4 });
        geoInR.center();
        const geoOutR = new THREE.ExtrudeGeometry(createChevronWingShape(outerW, outerH, 0.42, 1), { depth: 0.26, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 3 });
        geoOutR.center();

        this.stingerLeftInner = new THREE.Mesh(geoInL, this.matDeepSapphire);
        this.stingerLeftOuter = new THREE.Mesh(geoOutL, this.matIceCrystal);
        this.stingerRightInner = new THREE.Mesh(geoInR, this.matDeepSapphire);
        this.stingerRightOuter = new THREE.Mesh(geoOutR, this.matIceCrystal);

        this.stingerFlashMat = createSoftHaloMaterial(0x7dd3fc, 0.0);
        this.stingerFlash = new THREE.Mesh(new THREE.PlaneGeometry(11.0, 7.5), this.stingerFlashMat);
        this.stingerFlash.position.set(0, 0, 1.2);

        this.stingerGroup.add(
            this.stingerLeftInner, this.stingerLeftOuter,
            this.stingerRightInner, this.stingerRightOuter,
            this.stingerFlash
        );
    }

    _buildEventFX3D() {
        // 1. Hope Star 3D Orbital Golden Rings + 8-point 3D Gold Crystal Star (crowns above Points Monolith, zero text overlap!)
        this.hopeStarGroup = new THREE.Group();
        this.hopeStarGroup.position.set(pxToX(1603), pxToY(515), 0.78);
        this.hopeStarGroup.visible = false;
        this.scene.add(this.hopeStarGroup);

        const starGeo = new THREE.ExtrudeGeometry(createStarShape(0.42, 0.17, 8), {
            depth: 0.14,
            bevelEnabled: true,
            bevelThickness: 0.035,
            bevelSize: 0.025,
            bevelSegments: 3
        });
        starGeo.center();
        this.hopeStarMesh = new THREE.Mesh(starGeo, this.matGoldMetal);
        this.hopeStarGroup.add(this.hopeStarMesh);

        this.hopeRingA = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.028, 14, 72), this.matGoldMetal);
        this.hopeRingB = new THREE.Mesh(new THREE.TorusGeometry(0.90, 0.020, 12, 72), this.matGoldMetal);
        this.hopeRingA.rotation.x = 0.8;
        this.hopeRingB.rotation.y = 0.9;
        this.hopeStarGroup.add(this.hopeRingA, this.hopeRingB);

        this.hopeHalo = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), createSoftHaloMaterial(0xfbbf24, 0.62));
        this.hopeHalo.position.z = -0.15;
        this.hopeStarGroup.add(this.hopeHalo);

        // 2. Correct FX: Emerald Crystal Burst + Expanding Shockwave Ring
        this.correctGroup = new THREE.Group();
        this.correctGroup.position.set(0, pxToY(760), 0.95);
        this.correctGroup.visible = false;
        this.scene.add(this.correctGroup);

        this.correctRingMat = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
        this.correctRing = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.05, 64), this.correctRingMat);
        this.correctGroup.add(this.correctRing);

        this.correctHaloMat = createSoftHaloMaterial(0x10b981, 0.8);
        this.correctHalo = new THREE.Mesh(new THREE.PlaneGeometry(10, 5), this.correctHaloMat);
        this.correctGroup.add(this.correctHalo);

        this.correctShards = [];
        const cShardGeo = new THREE.OctahedronGeometry(0.16, 0);
        const matEmerald = new THREE.MeshPhysicalMaterial({ color: 0x34d399, emissive: 0x059669, emissiveIntensity: 0.7, metalness: 0.6, roughness: 0.15, clearcoat: 1.0, transparent: true, opacity: 1.0 });
        for (let i = 0; i < 42; i++) {
            const m = new THREE.Mesh(cShardGeo, i % 3 === 0 ? this.matGoldMetal.clone() : matEmerald.clone());
            m.material.transparent = true;
            const ang = (i / 42) * Math.PI * 2 + (i % 5) * 0.17;
            const spd = 2.8 + (i % 7) * 0.75;
            const yBias = ((i % 9) - 4) * 0.35;
            this.correctGroup.add(m);
            this.correctShards.push({ mesh: m, vx: Math.cos(ang) * spd * 1.4, vy: Math.sin(ang) * spd * 0.75 + yBias, vz: ((i % 5) - 2) * 0.6, rx: (i % 3 + 1) * 2.2, ry: (i % 4 + 1) * 1.8 });
        }

        // 3. Wrong FX: Ruby Hex Shock Rings + Flash
        this.wrongGroup = new THREE.Group();
        this.wrongGroup.position.set(0, pxToY(760), 0.98);
        this.wrongGroup.visible = false;
        this.scene.add(this.wrongGroup);

        this.wrongRingMat1 = new THREE.MeshBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
        this.wrongRing1 = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.18, 6), this.wrongRingMat1);
        this.wrongRingMat2 = new THREE.MeshBasicMaterial({ color: 0xfb7185, transparent: true, opacity: 0.65, side: THREE.DoubleSide });
        this.wrongRing2 = new THREE.Mesh(new THREE.RingGeometry(1.4, 1.56, 6), this.wrongRingMat2);
        this.wrongHaloMat = createSoftHaloMaterial(0xf43f5e, 0.78);
        this.wrongHalo = new THREE.Mesh(new THREE.PlaneGeometry(12, 5.2), this.wrongHaloMat);
        this.wrongGroup.add(this.wrongRing1, this.wrongRing2, this.wrongHalo);

        // 4. Buzz FX: Electric Cyan Shockwave
        this.buzzGroup = new THREE.Group();
        this.buzzGroup.position.set(0, pxToY(610), 1.05);
        this.buzzGroup.visible = false;
        this.scene.add(this.buzzGroup);
        this.buzzRingMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95, side: THREE.DoubleSide });
        this.buzzRing = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.62, 64), this.buzzRingMat);
        this.buzzGroup.add(this.buzzRing);
    }

    _buildParticles3D() {
        const count = this.isOverlay ? 65 : 150;
        const positions = new Float32Array(count * 3);
        const seeds = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            positions[i * 3] = (Math.random() - 0.5) * 18.0;
            positions[i * 3 + 1] = (Math.random() - 0.5) * 9.5;
            positions[i * 3 + 2] = (Math.random() - 0.5) * 6.0 - 1.5;
            seeds[i] = Math.random() * Math.PI * 2;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

        this.particleMat = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            uniforms: {
                uTime: { value: 0 },
                uColor: { value: new THREE.Color(0x7dd3fc) },
                uOpacity: { value: this.isOverlay ? 0.32 : 0.65 }
            },
            vertexShader: `
                attribute float aSeed;
                uniform float uTime;
                varying float vAlpha;
                void main() {
                    vec3 p = position;
                    p.y += sin(uTime * 0.6 + aSeed) * 0.35;
                    p.x += cos(uTime * 0.4 + aSeed * 1.3) * 0.25;
                    vAlpha = 0.45 + 0.55 * sin(uTime * 1.8 + aSeed * 3.0);
                    vec4 mv = modelViewMatrix * vec4(p, 1.0);
                    gl_PointSize = clamp(24.0 / -mv.z, 2.0, 9.0);
                    gl_Position = projectionMatrix * mv;
                }
            `,
            fragmentShader: `
                uniform vec3 uColor;
                uniform float uOpacity;
                varying float vAlpha;
                void main() {
                    float d = length(gl_PointCoord - 0.5) * 2.0;
                    float s = pow(max(0.0, 1.0 - d), 2.5);
                    gl_FragColor = vec4(uColor, s * vAlpha * uOpacity);
                }
            `
        });
        this.particles = new THREE.Points(geo, this.particleMat);
        this.scene.add(this.particles);
    }

    resize(w, h) {
        if (!this.renderer || this.disposed) return;
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
    }

    setMode(mode) {
        this.mode = mode;
        if (mode !== 'transition') {
            this.transitionActive = false;
            this.gridGroup.scale.set(1, 1, 1);
            this.questionGroup.position.z = 0;
            this.questionGroup.scale.set(1, 1, 1);
        }
        if (this.idleGroup) this.idleGroup.visible = (!this.isOverlay && mode !== 'hidden');
        if (this.emblemGroup) this.emblemGroup.visible = (!this.isOverlay && mode === 'idle');
        this.gridGroup.visible = (mode === 'grid' || mode === 'transition');
        this.questionGroup.visible = (mode === 'question' || mode === 'transition');
        this.stingerGroup.visible = (mode === 'transition');
        if (this.particles) this.particles.visible = (mode !== 'hidden');
    }

    triggerTransition(durationSec = 1.45) {
        this.transitionDuration = durationSec;
        this.transitionStartTime = performance.now();
        this.transitionActive = true;
        this.setMode('transition');
    }

    setHopeStar(active) {
        this.hopeStarActive = Boolean(active);
        this.hopeStarGroup.visible = this.hopeStarActive && this.mode !== 'hidden';
    }

    setTimerState(progress01, remainingSec) {
        this.timerProgress = THREE.MathUtils.clamp(progress01 || 0, 0, 1);
        if (this.timerProgress <= 0) {
            this.timerUrgency = 0;
        } else if (remainingSec <= 5 && remainingSec > 0) {
            this.timerUrgency = 1;
        } else if (this.timerProgress >= 0.65) {
            this.timerUrgency = 0.5;
        } else {
            this.timerUrgency = 0;
        }
    }

    triggerFX(type) {
        if (type === 'correct') {
            this.fxCorrectT = 0;
            this.correctGroup.visible = true;
        } else if (type === 'wrong') {
            this.fxWrongT = 0;
            this.cameraShake = 1.0;
            this.wrongGroup.visible = true;
        } else if (type === 'buzzed') {
            this.fxBuzzT = 0;
            this.buzzGroup.visible = true;
        }
    }

    _applyTransitionProgress(p) {
        const clamped = THREE.MathUtils.clamp(p, 0, 1);
        // Phase 1 (0..0.46): Wings sweep inward from sides to center, closing grid
        // Phase 2 (0.46..0.54): Center studio flare burst
        // Phase 3 (0.54..1.0): Wings sweep back outward revealing Question Monolith emerging forward
        let closeFactor = 0;
        if (clamped < 0.48) {
            const t = clamped / 0.48;
            closeFactor = t * t * (3 - 2 * t);
            this.gridGroup.visible = true;
            this.gridGroup.scale.set(Math.max(0.01, 1 - closeFactor * 0.92), 1, 1);
            this.questionGroup.visible = false;
        } else {
            const t = (clamped - 0.48) / 0.52;
            const openEase = 1 - Math.pow(1 - t, 3);
            closeFactor = 1 - openEase;
            this.gridGroup.visible = false;
            this.gridGroup.scale.set(1, 1, 1);
            this.questionGroup.visible = true;
            this.questionGroup.position.z = -2.4 * (1 - openEase);
            this.questionGroup.scale.set(0.18 + 0.82 * openEase, 0.88 + 0.12 * openEase, 1);
        }

        const innerX = THREE.MathUtils.lerp(7.9, 0.52, closeFactor);
        const outerX = THREE.MathUtils.lerp(9.1, 1.35, closeFactor);
        this.stingerLeftInner.position.set(-innerX, 0, 0.95);
        this.stingerLeftOuter.position.set(-outerX, 0, 0.65);
        this.stingerRightInner.position.set(innerX, 0, 0.95);
        this.stingerRightOuter.position.set(outerX, 0, 0.65);

        const flashPeak = Math.exp(-Math.pow((clamped - 0.48) * 11.0, 2));
        this.stingerFlashMat.uniforms.uOpacity.value = flashPeak * 0.95;
        this.stingerFlash.scale.set(0.6 + flashPeak * 0.8, 0.6 + flashPeak * 0.6, 1);
    }

    _updateFX(dt, forceT = null) {
        // Correct FX (duration 1.8s)
        if (this.fxCorrectT >= 0 || forceT?.correct !== undefined) {
            const t = forceT?.correct !== undefined ? forceT.correct : (this.fxCorrectT += dt);
            const dur = 1.8;
            if (t >= dur && forceT?.correct === undefined) {
                this.fxCorrectT = -1;
                this.correctGroup.visible = false;
            } else {
                const p = THREE.MathUtils.clamp(t / dur, 0, 1);
                const ease = 1 - Math.pow(1 - p, 3);
                this.correctGroup.visible = true;
                this.correctRing.scale.setScalar(0.5 + ease * 6.5);
                this.correctRingMat.opacity = Math.max(0, (1 - p) * 0.9);
                this.correctHaloMat.uniforms.uOpacity.value = Math.sin(p * Math.PI) * 0.85;
                this.correctShards.forEach(s => {
                    s.mesh.position.set(s.vx * ease * 1.4, s.vy * ease * 1.3 - p * p * 1.1, s.vz * ease);
                    s.mesh.rotation.set(t * s.rx, t * s.ry, t * 1.5);
                    s.mesh.scale.setScalar(Math.max(0.01, (1 - p * 0.85) * 1.15));
                    s.mesh.material.opacity = Math.max(0, 1 - Math.pow(p, 1.8));
                });
            }
        }

        // Wrong FX (duration 1.5s)
        if (this.fxWrongT >= 0 || forceT?.wrong !== undefined) {
            const t = forceT?.wrong !== undefined ? forceT.wrong : (this.fxWrongT += dt);
            const dur = 1.5;
            if (t >= dur && forceT?.wrong === undefined) {
                this.fxWrongT = -1;
                this.wrongGroup.visible = false;
            } else {
                const p = THREE.MathUtils.clamp(t / dur, 0, 1);
                const ease = 1 - Math.pow(1 - p, 2.5);
                this.wrongGroup.visible = true;
                this.wrongRing1.scale.setScalar(0.7 + ease * 4.8);
                this.wrongRing1.rotation.z = p * 0.8;
                this.wrongRingMat1.opacity = Math.max(0, (1 - p) * 0.92);
                this.wrongRing2.scale.setScalar(0.6 + ease * 6.2);
                this.wrongRing2.rotation.z = -p * 0.6;
                this.wrongRingMat2.opacity = Math.max(0, (1 - p) * 0.65);
                this.wrongHaloMat.uniforms.uOpacity.value = Math.sin(p * Math.PI) * 0.82;
            }
        }

        // Buzz FX (duration 1.0s)
        if (this.fxBuzzT >= 0) {
            this.fxBuzzT += dt;
            const p = this.fxBuzzT / 1.0;
            if (p >= 1) {
                this.fxBuzzT = -1;
                this.buzzGroup.visible = false;
            } else {
                this.buzzGroup.visible = true;
                this.buzzRing.scale.setScalar(0.4 + p * 7.5);
                this.buzzRingMat.opacity = Math.max(0, (1 - p) * 0.9);
            }
        }
    }

    _stepScene(t, dt, bakeOverrides = null) {
        // Traveling studio specular light
        this.sweepLight.position.x = Math.sin(t * 0.9) * 7.5;
        this.sweepLight.position.y = -0.8 + Math.cos(t * 0.7) * 1.4;

        // Subtle broadcast camera float + recoil shake
        let camX = Math.sin(t * 0.35) * 0.14;
        let camY = 0.12 + Math.cos(t * 0.28) * 0.06;
        if (this.cameraShake > 0.001) {
            camX += Math.sin(t * 68) * 0.18 * this.cameraShake;
            camY += Math.cos(t * 54) * 0.12 * this.cameraShake;
            this.cameraShake = Math.max(0, this.cameraShake - dt * 2.4);
        }
        this.camera.position.set(camX, camY, CAM_Z);
        this.camera.lookAt(0, 0, 0);

        if (this.particleMat) this.particleMat.uniforms.uTime.value = t;

        // Idle Stage animation
        if (this.idleGroup && this.idleGroup.visible) {
            if (this.idleBgMat) this.idleBgMat.uniforms.uTime.value = t;
            this.stageBeams.forEach((b, i) => {
                b.mat.uniforms.uTime.value = t;
                b.mesh.rotation.z = b.baseRot + Math.sin(t * 0.45 + i * 1.4) * 0.09;
            });
            this.floorRings.forEach((r, i) => {
                r.rotation.z = t * (i % 2 === 0 ? 0.15 : -0.12);
            });
            if (this.emblemGroup && this.emblemGroup.visible) {
                this.emblemGroup.position.y = 0.35 + Math.sin(t * 1.05) * 0.14;
                this.emblemGroup.rotation.y = Math.sin(t * 0.55) * 0.14;
                this.gyroRing1.rotation.z = t * 0.45;
                this.gyroRing1.rotation.x = 0.28 + Math.sin(t * 0.7) * 0.12;
                this.gyroRing2.rotation.z = -t * 0.62;
                this.gyroRing2.rotation.y = 0.42 + Math.cos(t * 0.8) * 0.18;
                this.orbitShards.forEach(s => {
                    const a = s.angle + t * s.speed;
                    s.mesh.position.x = Math.cos(a) * s.radius;
                    s.mesh.position.y = Math.sin(a) * s.radius * 0.48;
                    s.mesh.rotation.x = t * 1.4;
                    s.mesh.rotation.y = t * 1.1;
                });
            }
        }

        // Grid breathing parallax
        if (this.gridGroup.visible && !this.transitionActive) {
            this.gridGroup.rotation.x = Math.sin(t * 0.7) * 0.015;
            this.gridGroup.rotation.y = Math.cos(t * 0.5) * 0.02;
        }

        // Question Monolith breathing + reactive timer
        if (this.questionGroup.visible) {
            if (!this.transitionActive) {
                this.questionGroup.position.z = 0;
                this.questionGroup.scale.set(1, 1, 1);
            }
            this.questionGroup.rotation.x = Math.sin(t * 0.65) * 0.012;
            this.questionGroup.rotation.y = Math.cos(t * 0.45) * 0.014;

            // Update 3D Timer Bar
            const p = this.timerProgress;
            if (p > 0.001) {
                const w = Math.max(0.01, this.timerTrackW * p);
                this.timerFillMesh.scale.x = w;
                this.timerFillMesh.position.x = this.timerStartX + w / 2;
                this.timerSpark.visible = true;
                this.timerSpark.position.x = this.timerStartX + w;

                if (this.timerUrgency >= 0.9) {
                    const pulse = 0.75 + 0.25 * Math.sin(t * 14);
                    this.matTimerFill.color.setRGB(0.96 * pulse, 0.24 * pulse, 0.37 * pulse);
                    this.accentLight.color.setHex(0xf43f5e);
                    this.accentLight.intensity = 6.0 * pulse;
                } else if (this.timerUrgency >= 0.4) {
                    this.matTimerFill.color.setHex(0xfbbf24);
                    this.accentLight.color.setHex(0xf59e0b);
                    this.accentLight.intensity = 4.8;
                } else {
                    this.matTimerFill.color.setHex(0x38bdf8);
                    this.accentLight.color.setHex(0x38bdf8);
                    this.accentLight.intensity = 4.0;
                }
            } else {
                this.timerFillMesh.scale.x = 0.0001;
                this.timerSpark.visible = false;
                this.accentLight.color.setHex(0x38bdf8);
                this.accentLight.intensity = 3.5;
            }
        }

        // Transition animation (real wall-clock ms so 3D never lags behind HUD on low-end GPUs)
        if (this.transitionActive) {
            const p = (performance.now() - this.transitionStartTime) / (this.transitionDuration * 1000);
            if (p >= 1.0) {
                this.transitionActive = false;
                this.setMode('question');
            } else {
                this._applyTransitionProgress(p);
            }
        }

        // Hope Star 3D Orbital Rings
        if (this.hopeStarGroup.visible) {
            this.hopeStarMesh.rotation.y = t * 2.1;
            this.hopeStarMesh.rotation.z = Math.sin(t * 1.4) * 0.16;
            this.hopeRingA.rotation.z = t * 1.8;
            this.hopeRingA.rotation.x = 0.8 + Math.sin(t * 1.2) * 0.25;
            this.hopeRingB.rotation.z = -t * 1.4;
            this.hopeRingB.rotation.y = 0.9 + Math.cos(t * 1.1) * 0.25;
        }

        this._updateFX(dt, bakeOverrides);
        this.renderer.render(this.scene, this.camera);
    }

    /**
     * Deterministic frame seeker used by tools/bake_v4_webm.js to export seamless WebM VP9 Alpha clips
     */
    seekBake(sceneName, progress01) {
        const p = THREE.MathUtils.clamp(progress01, 0, 1);
        const loopT = p * Math.PI * 2;
        this.transitionActive = false;
        this.fxCorrectT = -1;
        this.fxWrongT = -1;
        this.fxBuzzT = -1;
        this.cameraShake = 0;
        this.correctGroup.visible = false;
        this.wrongGroup.visible = false;
        this.buzzGroup.visible = false;
        this.hopeStarGroup.visible = false;
        this.setTimerState(0, 0);

        if (sceneName === 'stage_idle') {
            this.setMode('idle');
            if (this.particles) this.particles.visible = true;
            this._stepScene(loopT, 0.016);
        } else if (sceneName === 'grid_loop') {
            this.setMode('grid');
            if (this.idleGroup) this.idleGroup.visible = false;
            if (this.particles) this.particles.visible = false;
            this._stepScene(loopT, 0.016);
        } else if (sceneName === 'transition_lock') {
            this.setMode('transition');
            if (this.idleGroup) this.idleGroup.visible = false;
            if (this.particles) this.particles.visible = false;
            this.gridGroup.visible = false;
            this.questionGroup.visible = false;
            this._applyTransitionProgress(p);
            this.gridGroup.visible = false;
            this.questionGroup.visible = false;
            this.stingerGroup.visible = true;
            this.renderer.render(this.scene, this.camera);
        } else if (sceneName === 'question_loop') {
            this.setMode('question');
            if (this.idleGroup) this.idleGroup.visible = false;
            if (this.particles) this.particles.visible = false;
            this.questionGroup.position.z = 0;
            this.questionGroup.scale.set(1, 1, 1);
            this._stepScene(loopT, 0.016);
        } else if (sceneName === 'fx_correct') {
            this.setMode('hidden');
            this._stepScene(p * 1.8, 0.016, { correct: p * 1.8 });
        } else if (sceneName === 'fx_wrong') {
            this.setMode('hidden');
            this._stepScene(p * 1.5, 0.016, { wrong: p * 1.5 });
        } else if (sceneName === 'fx_hopestar') {
            this.setMode('hidden');
            this.hopeStarGroup.visible = true;
            this._stepScene(loopT, 0.016);
        }
    }

    start() {
        if (this.running || this.disposed) return;
        this.running = true;
        this.lastFrameMs = performance.now();
        const tick = (now) => {
            if (!this.running || this.disposed) return;
            const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
            this.lastFrameMs = now;
            this.clockTime += dt;
            this._stepScene(this.clockTime, dt);
            this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
    }

    stop() {
        this.running = false;
        if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
        }
    }

    dispose() {
        this.stop();
        this.disposed = true;
        if (this.envMap) this.envMap.dispose();
        if (this.renderer) this.renderer.dispose();
    }
}
