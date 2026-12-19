/**
 * tools/bake_o27_webm.js
 * Captures the EXACT authentic Olympia3DScene (#olympia3dCanvas) for BOTH themes
 * (`sapphire3d` & `crimson3d`) across Display LED and Transparent OBS Overlay:
 *  1. Base WebM clips: idle, package, and neutral question layouts for 2, 3, 4, 5, and 6 teams (`2t`..`6t`).
 *  2. Pixel-exact 3D alpha WebP plate sprites for EVERY team slot (`s0..s(tc-1)`) in BOTH `active` & `buzzed`
 *     states, extracted directly from Three.js via RGBA diff so Web renders 100% pure 3D with ZERO 2D CSS shapes!
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('../src/node_modules/puppeteer');

const PUBLIC_DIR = path.join(__dirname, '..', 'src', 'public');
const OUT_DIR = path.join(PUBLIC_DIR, 'o27', 'media');
const SPRITE_DIR = path.join(OUT_DIR, 'sprites');
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(SPRITE_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
  '.json': 'application/json; charset=utf-8'
};

const TEAM_COUNTS = [2, 3, 4, 5, 6];
const THEMES = [
  { theme: 'o27_sapphire', o27: 'sapphire3d' },
  { theme: 'o27_crimson', o27: 'crimson3d' }
];

function makeSampleState(themeId, stageKind, teamCount = 4, opts = {}) {
  const teams = Array.from({ length: teamCount }, (_, i) => ({
    id: i + 1,
    name: `Đội ${i + 1}`,
    score: 120 - i * 10
  }));
  const bakeNeutral = Boolean(opts.bakeNeutral);
  const mainTeamId = bakeNeutral ? null : (opts.mainTeamId ?? null);
  const buzzedTeam = opts.buzzedTeam ?? null;

  const base = {
    activeRound: 2,
    bakeNeutral,
    isGridVisibleOnOverlay: stageKind === 'package',
    showOverallScoreboard: false,
    showQRCode: false,
    isVideoPlaying: false,
    buzzedTeam,
    turnOrder: bakeNeutral ? [] : teams.map(t => t.id),
    teams,
    settings: {
      theme: themeId,
      v4EngineMode: 'realtime3d',
      questionSelectionMode: 2,
      questionsPerTeam: 3
    },
    questionCount: { '10': 12, '20': 12, '40': 12 },
    playedQuestions: { '10': [], '20': [], '40': [] }
  };

  if (stageKind === 'question') {
    base.lockedPackage = {
      mode: 2,
      mainTeamId,
      questions: [{ points: 10, idx: 0 }, { points: 20, idx: 1 }, { points: 40, idx: 2 }],
      currentIndex: 0,
      lockedAt: Date.now() - 10000
    };
    base.currentQuestion = {
      active: true,
      isHidden: false,
      points: 10,
      mainTeamId,
      isHopeStar: false,
      text: 'Sample question text for 3D layout geometry calculation.'
    };
  } else if (stageKind === 'package') {
    base.pendingPackage = {
      mode: 2,
      package: [{ points: 10, idx: 0 }, { points: 20, idx: 1 }, { points: 40, idx: 2 }]
    };
    base.currentQuestion = { active: false, isHidden: true };
  } else {
    base.currentQuestion = { active: false, isHidden: true };
  }
  return base;
}

function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.join(PUBLIC_DIR, safePath);
      if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function encodePngToWebM(pngBuffer, outPath, alpha) {
  return new Promise((resolve, reject) => {
    const tmpPng = outPath + '.tmp.png';
    fs.writeFileSync(tmpPng, pngBuffer);
    const args = [
      '-y',
      '-loop', '1',
      '-framerate', '30',
      '-i', tmpPng,
      '-t', '2',
      '-c:v', 'libvpx-vp9',
      '-pix_fmt', alpha ? 'yuva420p' : 'yuv420p',
      '-b:v', '0',
      '-crf', '22',
      '-auto-alt-ref', '0',
      '-an',
      outPath
    ];
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', d => { err += d.toString(); });
    ff.on('close', code => {
      try { fs.unlinkSync(tmpPng); } catch {}
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-300)}`));
    });
  });
}

async function extractDiffSpriteWebP(page, baseB64, stateB64, rw, rh, rx0, ry0, vw, vh) {
  return page.evaluate(async ({ baseB64, stateB64, rw, rh, rx0, ry0, vw, vh }) => {
    function loadImg(b64) {
      return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = 'data:image/png;base64,' + b64;
      });
    }
    const [baseImg, stateImg] = await Promise.all([loadImg(baseB64), loadImg(stateB64)]);

    const c0 = document.createElement('canvas');
    c0.width = rw; c0.height = rh;
    const x0 = c0.getContext('2d');
    x0.drawImage(baseImg, rx0, ry0, rw, rh, 0, 0, rw, rh);
    const d0 = x0.getImageData(0, 0, rw, rh).data;

    const c1 = document.createElement('canvas');
    c1.width = rw; c1.height = rh;
    const x1 = c1.getContext('2d');
    x1.drawImage(stateImg, 0, 0, rw, rh);
    const d1 = x1.getImageData(0, 0, rw, rh).data;

    const out = x1.createImageData(rw, rh);
    const od = out.data;
    let minX = rw, minY = rh, maxX = -1, maxY = -1;

    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = (y * rw + x) * 4;
        const dr = Math.abs(d1[i] - d0[i]);
        const dg = Math.abs(d1[i + 1] - d0[i + 1]);
        const db = Math.abs(d1[i + 2] - d0[i + 2]);
        const da = Math.abs(d1[i + 3] - d0[i + 3]);
        const diff = Math.max(dr, dg, db, da);
        if (diff >= 10) {
          od[i] = d1[i];
          od[i + 1] = d1[i + 1];
          od[i + 2] = d1[i + 2];
          od[i + 3] = d1[i + 3];
          if (d1[i + 3] > 0) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        } else if (diff >= 5) {
          const blend = (diff - 4) / 6;
          const alpha = Math.round(d1[i + 3] * blend);
          od[i] = d1[i];
          od[i + 1] = d1[i + 1];
          od[i + 2] = d1[i + 2];
          od[i + 3] = alpha;
          if (alpha > 0) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
    }

    if (maxX < minX || maxY < minY) return null;

    x1.putImageData(out, 0, 0);
    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const crop = document.createElement('canvas');
    crop.width = cw;
    crop.height = ch;
    crop.getContext('2d').drawImage(c1, minX, minY, cw, ch, 0, 0, cw, ch);

    const dataUrl = crop.toDataURL('image/webp', 0.94);
    return {
      b64: dataUrl.split(',')[1],
      rect: {
        x: Number(((rx0 + minX) / vw).toFixed(6)),
        y: Number(((ry0 + minY) / vh).toFixed(6)),
        w: Number((cw / vw).toFixed(6)),
        h: Number((ch / vh).toFixed(6))
      }
    };
  }, { baseB64, stateB64, rw, rh, rx0, ry0, vw, vh });
}

(async () => {
  const { server, port } = await startStaticServer();
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const launchOpts = {
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-webgl', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
  };
  if (fs.existsSync(edgePath)) launchOpts.executablePath = edgePath;

  const VW = 1280, VH = 720;
  const manifestPath = path.join(SPRITE_DIR, 'manifest.json');
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
  let totalSpriteBytes = 0;
  let totalSpriteCount = 0;
  let totalWebmBytes = 0;
  let totalWebmCount = 0;

  const argMode = (process.argv.find(a => a.startsWith('--mode=')) || '').split('=')[1] || '';
  const argTheme = (process.argv.find(a => a.startsWith('--theme=')) || '').split('=')[1] || '';
  const modesToRun = argMode ? [argMode] : ['display', 'overlay'];
  const themesToRun = argTheme ? THEMES.filter(t => t.o27 === argTheme) : THEMES;

  // Clean obsolete 4-team-only question files if present
  for (const t of THEMES) {
    for (const m of ['display', 'overlay']) {
      const oldF = path.join(OUT_DIR, `${t.o27}_${m}_question.webm`);
      if (fs.existsSync(oldF)) fs.unlinkSync(oldF);
    }
  }

  try {
    for (const mode of modesToRun) {
      const alpha = mode === 'overlay';
      for (const th of themesToRun) {
        // Fresh Edge browser process per (mode, theme) so SwiftShader GPU heap stays 100% clean!
        const browser = await puppeteer.launch(launchOpts);
        try {
          const p = await browser.newPage();
          p.on('pageerror', e => console.error(`[${mode}/${th.o27} pageerror]`, e.message));
          await p.setViewport({ width: VW, height: VH, deviceScaleFactor: 1 });
          await p.goto(`http://127.0.0.1:${port}/o27/stage.html?mode=${mode}&bake=1`, { waitUntil: 'domcontentloaded' });
          await p.waitForFunction(() => Boolean(window.O27Stage), { timeout: 10000 });

          // 1. Idle (display only) + Package (display & overlay)
          const baseStages = mode === 'display' ? ['idle', 'package'] : ['package'];
          for (const stage of baseStages) {
            const st = makeSampleState(th.theme, stage, 4, { bakeNeutral: true });
            await p.evaluate((s) => {
              window.O27Stage.setBakeCanvasOnly(false);
              window.O27Stage.applyState(s);
            }, st);
            await new Promise(r => setTimeout(r, 1750));
            await p.evaluate(() => window.O27Stage.forceRenderNow());
            await new Promise(r => setTimeout(r, 120));
            await p.evaluate(() => window.O27Stage.setBakeCanvasOnly(true));
            await new Promise(r => setTimeout(r, 50));

            const pngBuf = await p.screenshot({ omitBackground: alpha });
            const fileName = `${th.o27}_${mode}_${stage}.webm`;
            const outPath = path.join(OUT_DIR, fileName);
            await encodePngToWebM(pngBuf, outPath, alpha);
            const sz = fs.statSync(outPath).size;
            totalWebmBytes += sz;
            totalWebmCount++;
            console.log(`✅ WebM ${fileName} -> ${(sz / 1024).toFixed(1)} KB`);
          }

          // 2. Question layouts for 2, 3, 4, 5, 6 teams + exact 3D active/buzzed sprites per slot!
          for (const tc of TEAM_COUNTS) {
            // 2a. Neutral base (ALL teams normal 3D)
            const neutralSt = makeSampleState(th.theme, 'question', tc, { bakeNeutral: true });
            await p.evaluate((s) => {
              window.O27Stage.setBakeCanvasOnly(false);
              window.O27Stage.applyState(s);
            }, neutralSt);
            await new Promise(r => setTimeout(r, 1750));
            await p.evaluate(() => window.O27Stage.forceRenderNow());
            await new Promise(r => setTimeout(r, 120));
            const plateRects = await p.evaluate(() => window.O27Stage.getPlateRects());
            await p.evaluate(() => window.O27Stage.setBakeCanvasOnly(true));
            await new Promise(r => setTimeout(r, 50));

            const basePng = await p.screenshot({ omitBackground: alpha });
            const baseB64 = basePng.toString('base64');
            const fileName = `${th.o27}_${mode}_question_${tc}t.webm`;
            const outPath = path.join(OUT_DIR, fileName);
            await encodePngToWebM(basePng, outPath, alpha);
            const sz = fs.statSync(outPath).size;
            totalWebmBytes += sz;
            totalWebmCount++;
            console.log(`✅ WebM ${fileName} -> ${(sz / 1024).toFixed(1)} KB (${plateRects.length} slots)`);

            // 2b. Per-slot Active & Buzzed true 3D sprites (cropped clip screenshot = 10x faster!)
            for (let sIdx = 0; sIdx < tc; sIdx++) {
              const rect = plateRects[sIdx];
              if (!rect) continue;
              const pad = 12;
              const rx0 = Math.max(0, Math.floor(rect.x - pad));
              const ry0 = Math.max(0, Math.floor(rect.y - pad));
              const rx1 = Math.min(VW, Math.ceil(rect.x + rect.w + pad));
              const ry1 = Math.min(VH, Math.ceil(rect.y + rect.h + pad));
              const rw = Math.max(1, rx1 - rx0);
              const rh = Math.max(1, ry1 - ry0);

              for (const stateName of ['active', 'buzzed']) {
                const slotOpts = stateName === 'active'
                  ? { bakeNeutral: false, mainTeamId: sIdx + 1, buzzedTeam: null }
                  : { bakeNeutral: true, mainTeamId: null, buzzedTeam: sIdx + 1 };
                const slotSt = makeSampleState(th.theme, 'question', tc, slotOpts);
                await p.evaluate((s) => {
                  window.O27Stage.setBakeCanvasOnly(false);
                  window.O27Stage.applyState(s);
                  window.O27Stage.forceRenderNow();
                }, slotSt);
                await new Promise(r => setTimeout(r, 90));
                await p.evaluate(() => {
                  window.O27Stage.forceRenderNow();
                  window.O27Stage.setBakeCanvasOnly(true);
                });
                await new Promise(r => setTimeout(r, 30));

                const stPng = await p.screenshot({
                  omitBackground: alpha,
                  clip: { x: rx0, y: ry0, width: rw, height: rh }
                });
                const res = await extractDiffSpriteWebP(p, baseB64, stPng.toString('base64'), rw, rh, rx0, ry0, VW, VH);
                if (res && res.b64) {
                  const key = `${th.o27}_${mode}_${tc}t_s${sIdx}_${stateName}`;
                  const spPath = path.join(SPRITE_DIR, `${key}.webp`);
                  const buf = Buffer.from(res.b64, 'base64');
                  fs.writeFileSync(spPath, buf);
                  manifest[key] = res.rect;
                  totalSpriteBytes += buf.length;
                  totalSpriteCount++;
                }
              }
            }
            console.log(`   ✨ Baked ${tc * 2} pure-3D sprites for ${th.o27} ${mode} ${tc}t`);
          }

          await p.close();
        } finally {
          await browser.close();
        }
        fs.writeFileSync(path.join(SPRITE_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
      }
    }

    console.log(`\n🎬 DONE! Baked ${totalWebmCount} WebMs (${(totalWebmBytes / 1024).toFixed(1)} KB) + ${totalSpriteCount} pure-3D WebP sprites (${(totalSpriteBytes / 1024).toFixed(1)} KB)!`);
  } finally {
    server.close();
  }
})().catch(e => {
  console.error('❌ Baker failed:', e);
  process.exit(1);
});
