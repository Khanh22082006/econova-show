/**
 * tools/bake_o27_webm.js
 * Captures the EXACT authentic Olympia3DScene (#olympia3dCanvas) for BOTH themes (`sapphire3d` & `crimson3d`)
 * across Display LED and Transparent OBS Overlay:
 *  1. Real multi-frame animated 3D Intro WebM clips (`*_intro.webm`, 20fps genuine 3D fly-in/unfold!)
 *  2. Clean neutral loop WebM clips (`idle`, `package` with ZERO dots baked, `question_2t..6t` with uniform score widths)
 *  3. 160 pixel-exact pure-3D alpha WebP sprites (`active` & `buzzed` for 2..6 teams)
 *  4. Pixel-exact recessed 3D bottom timer trough coordinates (`timers`) measured directly from WebGL diff!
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
    score: 245 // Uniform 3-digit score during bake (plus CSS fixed width!)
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
      currentIndex: -1,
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
    // Neutral package (all 3 cards clean, ZERO dots rendered during bake!)
    base.pendingPackage = { mode: 2, package: [] };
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
      '-y', '-loop', '1', '-framerate', '20', '-i', tmpPng, '-t', '1.5',
      '-c:v', 'libvpx-vp9', '-pix_fmt', alpha ? 'yuva420p' : 'yuv420p',
      '-b:v', '0', '-crf', '22', '-auto-alt-ref', '0', '-an', outPath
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

function encodeFramesToWebM(frameBuffers, outPath, alpha, fps = 20) {
  return new Promise((resolve, reject) => {
    const tmpDir = outPath + '_frames';
    fs.mkdirSync(tmpDir, { recursive: true });
    frameBuffers.forEach((buf, i) => {
      fs.writeFileSync(path.join(tmpDir, `f_${String(i).padStart(3, '0')}.png`), buf);
    });
    const args = [
      '-y', '-framerate', String(fps), '-i', path.join(tmpDir, 'f_%03d.png'),
      '-c:v', 'libvpx-vp9', '-pix_fmt', alpha ? 'yuva420p' : 'yuv420p',
      '-b:v', '0', '-crf', '26', '-auto-alt-ref', '0', '-an', outPath
    ];
    const ff = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', d => { err += d.toString(); });
    ff.on('close', code => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg frames exited ${code}: ${err.slice(-300)}`));
    });
  });
}

async function captureReal3DIntro(page, outPath, alpha, frameCount = 18, stepMs = 70) {
  await page.evaluate(() => {
    window.O27Stage.setBakeCanvasOnly(true);
    window.O27Stage.triggerEntrance();
  });
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    await page.evaluate(() => window.O27Stage.forceRenderNow());
    const buf = await page.screenshot({ omitBackground: alpha });
    frames.push(buf);
    await new Promise(r => setTimeout(r, stepMs));
  }
  // Ensure final frame is settled crisp
  await page.evaluate(() => {
    window.O27Stage.skipEntranceSettled();
    window.O27Stage.forceRenderNow();
  });
  await new Promise(r => setTimeout(r, 60));
  frames.push(await page.screenshot({ omitBackground: alpha }));
  await encodeFramesToWebM(frames, outPath, alpha, 20);
  return fs.statSync(outPath).size;
}

async function measureTimerRectByDiff(page, emptyB64, fullB64, vw, vh) {
  return page.evaluate(async ({ emptyB64, fullB64, vw, vh }) => {
    const loadImg = b64 => new Promise((res, rej) => {
      const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b64;
    });
    const [i0, i1] = await Promise.all([loadImg(emptyB64), loadImg(fullB64)]);
    const c0 = document.createElement('canvas'); c0.width = vw; c0.height = vh;
    const x0 = c0.getContext('2d'); x0.drawImage(i0, 0, 0);
    const d0 = x0.getImageData(0, 0, vw, vh).data;

    const c1 = document.createElement('canvas'); c1.width = vw; c1.height = vh;
    const x1 = c1.getContext('2d'); x1.drawImage(i1, 0, 0);
    const d1 = x1.getImageData(0, 0, vw, vh).data;

    // Scan bottom half (y >= vh * 0.55) where the recessed timer trough lives
    const yStart = Math.floor(vh * 0.55);
    let minX = vw, minY = vh, maxX = -1, maxY = -1;
    // Use high diff threshold (>= 50) to capture the solid glowing beam core (excluding wide soft flare halo!)
    for (let y = yStart; y < vh; y++) {
      for (let x = 0; x < vw; x++) {
        const k = (y * vw + x) * 4;
        const diff = Math.max(Math.abs(d1[k] - d0[k]), Math.abs(d1[k + 1] - d0[k + 1]), Math.abs(d1[k + 2] - d0[k + 2]));
        if (diff >= 55) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) return null;
    // Trim right-side flare overhang slightly (flare is centered on right tip, extends ~10px past beam right)
    const trimRight = Math.min(10, Math.round((maxX - minX) * 0.015));
    const bx0 = minX;
    const bx1 = maxX - trimRight;
    // Measure tight beam height using central 50% X span (immune to flare orb vertical bulge!)
    const midX0 = Math.floor(bx0 + (bx1 - bx0) * 0.2);
    const midX1 = Math.floor(bx0 + (bx1 - bx0) * 0.75);
    let bMinY = vh, bMaxY = -1;
    for (let y = minY; y <= maxY; y++) {
      for (let x = midX0; x <= midX1; x++) {
        const k = (y * vw + x) * 4;
        const diff = Math.max(Math.abs(d1[k] - d0[k]), Math.abs(d1[k + 1] - d0[k + 1]), Math.abs(d1[k + 2] - d0[k + 2]));
        if (diff >= 55) {
          if (y < bMinY) bMinY = y;
          if (y > bMaxY) bMaxY = y;
        }
      }
    }
    if (bMaxY < bMinY) { bMinY = minY; bMaxY = maxY; }
    return {
      x: Number((bx0 / vw).toFixed(6)),
      y: Number((bMinY / vh).toFixed(6)),
      w: Number(((bx1 - bx0 + 1) / vw).toFixed(6)),
      h: Number(((bMaxY - bMinY + 1) / vh).toFixed(6))
    };
  }, { emptyB64, fullB64, vw, vh });
}

async function extractDiffSpriteWebP(page, baseB64, stateB64, rw, rh, rx0, ry0, vw, vh) {
  return page.evaluate(async ({ baseB64, stateB64, rw, rh, rx0, ry0, vw, vh }) => {
    const loadImg = b64 => new Promise((res, rej) => {
      const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'data:image/png;base64,' + b64;
    });
    const [baseImg, stateImg] = await Promise.all([loadImg(baseB64), loadImg(stateB64)]);
    const c0 = document.createElement('canvas'); c0.width = rw; c0.height = rh;
    const x0 = c0.getContext('2d'); x0.drawImage(baseImg, rx0, ry0, rw, rh, 0, 0, rw, rh);
    const d0 = x0.getImageData(0, 0, rw, rh).data;

    const c1 = document.createElement('canvas'); c1.width = rw; c1.height = rh;
    const x1 = c1.getContext('2d'); x1.drawImage(stateImg, 0, 0, rw, rh);
    const d1 = x1.getImageData(0, 0, rw, rh).data;

    const out = x1.createImageData(rw, rh);
    const od = out.data;
    let minX = rw, minY = rh, maxX = -1, maxY = -1;

    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        const i = (y * rw + x) * 4;
        const diff = Math.max(Math.abs(d1[i] - d0[i]), Math.abs(d1[i + 1] - d0[i + 1]), Math.abs(d1[i + 2] - d0[i + 2]), Math.abs(d1[i + 3] - d0[i + 3]));
        if (diff >= 10) {
          od[i] = d1[i]; od[i + 1] = d1[i + 1]; od[i + 2] = d1[i + 2]; od[i + 3] = d1[i + 3];
          if (d1[i + 3] > 0) {
            if (x < minX) minX = x; if (y < minY) minY = y;
            if (x > maxX) maxX = x; if (y > maxY) maxY = y;
          }
        } else if (diff >= 5) {
          const alpha = Math.round(d1[i + 3] * ((diff - 4) / 6));
          od[i] = d1[i]; od[i + 1] = d1[i + 1]; od[i + 2] = d1[i + 2]; od[i + 3] = alpha;
          if (alpha > 0) {
            if (x < minX) minX = x; if (y < minY) minY = y;
            if (x > maxX) maxX = x; if (y > maxY) maxY = y;
          }
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    x1.putImageData(out, 0, 0);
    const cw = maxX - minX + 1, ch = maxY - minY + 1;
    const crop = document.createElement('canvas'); crop.width = cw; crop.height = ch;
    crop.getContext('2d').drawImage(c1, minX, minY, cw, ch, 0, 0, cw, ch);
    return {
      b64: crop.toDataURL('image/webp', 0.94).split(',')[1],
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
  let manifest = { sprites: {}, timers: {}, intros: {} };
  if (fs.existsSync(manifestPath)) {
    const loaded = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (loaded && loaded.sprites) manifest = loaded;
  }

  const argMode = (process.argv.find(a => a.startsWith('--mode=')) || '').split('=')[1] || '';
  const argTheme = (process.argv.find(a => a.startsWith('--theme=')) || '').split('=')[1] || '';
  const argPart = (process.argv.find(a => a.startsWith('--part=')) || '').split('=')[1] || 'all';
  const modesToRun = argMode ? [argMode] : ['display', 'overlay'];
  const themesToRun = argTheme ? THEMES.filter(t => t.o27 === argTheme) : THEMES;
  const runBase = argPart === 'all' || argPart === '1';
  const teamCountsToRun = argPart === '1' ? [2, 3] : (argPart === '2' ? [4, 5, 6] : TEAM_COUNTS);

  try {
    for (const mode of modesToRun) {
      const alpha = mode === 'overlay';
      for (const th of themesToRun) {
        const browser = await puppeteer.launch(launchOpts);
        try {
          const p = await browser.newPage();
          p.on('pageerror', e => console.error(`[${mode}/${th.o27} pageerror]`, e.message));
          await p.setViewport({ width: VW, height: VH, deviceScaleFactor: 1 });
          await p.goto(`http://127.0.0.1:${port}/o27/stage.html?mode=${mode}&bake=1`, { waitUntil: 'domcontentloaded' });
          await p.waitForFunction(() => Boolean(window.O27Stage), { timeout: 10000 });

          // 1. Idle (display only)
          if (runBase && mode === 'display') {
            const st = makeSampleState(th.theme, 'idle', 4, { bakeNeutral: true });
            await p.evaluate(s => { window.O27Stage.setBakeCanvasOnly(false); window.O27Stage.applyState(s); }, st);
            await new Promise(r => setTimeout(r, 1500));
            await p.evaluate(() => { window.O27Stage.forceRenderNow(); window.O27Stage.setBakeCanvasOnly(true); });
            await new Promise(r => setTimeout(r, 50));
            const png = await p.screenshot({ omitBackground: false });
            const out = path.join(OUT_DIR, `${th.o27}_display_idle.webm`);
            await encodePngToWebM(png, out, false);
            console.log(`✅ WebM ${th.o27}_display_idle.webm -> ${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
          }

          // 2. Package Selection (ZERO dots baked + REAL multi-frame 3D fly-in intro!)
          if (runBase) {
            const st = makeSampleState(th.theme, 'package', 4, { bakeNeutral: true });
            await p.evaluate(s => { window.O27Stage.setBakeCanvasOnly(false); window.O27Stage.applyState(s); }, st);
            await new Promise(r => setTimeout(r, 200));
            const introOut = path.join(OUT_DIR, `${th.o27}_${mode}_package_intro.webm`);
            const introSz = await captureReal3DIntro(p, introOut, alpha, 16, 65);
            manifest.intros[`${th.o27}_${mode}_package`] = true;
            console.log(`🎬 Intro ${th.o27}_${mode}_package_intro.webm -> ${(introSz / 1024).toFixed(1)} KB`);

            const png = await p.screenshot({ omitBackground: alpha });
            const out = path.join(OUT_DIR, `${th.o27}_${mode}_package.webm`);
            await encodePngToWebM(png, out, alpha);
            console.log(`✅ WebM ${th.o27}_${mode}_package.webm (ZERO dots) -> ${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
          }

          // 3. Question layouts for 2..6 teams + Real 3D Intro + Uniform 3D sprites + Pixel-exact Timer Rect!
          let timerMeasured = Boolean(manifest.timers[`${th.o27}_${mode}`]);
          for (const tc of teamCountsToRun) {
            const neutralSt = makeSampleState(th.theme, 'question', tc, { bakeNeutral: true });
            await p.evaluate(s => { window.O27Stage.setBakeCanvasOnly(false); window.O27Stage.applyState(s); }, neutralSt);
            await new Promise(r => setTimeout(r, 200));

            // Record genuine multi-frame 3D fly-in intro!
            const introOut = path.join(OUT_DIR, `${th.o27}_${mode}_question_${tc}t_intro.webm`);
            const introSz = await captureReal3DIntro(p, introOut, alpha, 16, 65);
            manifest.intros[`${th.o27}_${mode}_question_${tc}t`] = true;

            const plateRects = await p.evaluate(() => window.O27Stage.getPlateRects());
            const basePng = await p.screenshot({ omitBackground: alpha });
            const baseB64 = basePng.toString('base64');
            const out = path.join(OUT_DIR, `${th.o27}_${mode}_question_${tc}t.webm`);
            await encodePngToWebM(basePng, out, alpha);
            console.log(`✅ WebM ${th.o27}_${mode}_question_${tc}t.webm (${(fs.statSync(out).size / 1024).toFixed(1)} KB) + intro (${(introSz / 1024).toFixed(1)} KB)`);

            // Measure EXACT pixel-perfect recessed timer channel ONCE per (theme, mode)!
            if (!timerMeasured) {
              await p.evaluate(() => window.O27Stage.setBakeTimerProgress(1.0));
              await new Promise(r => setTimeout(r, 80));
              const fullPng = await p.screenshot({ omitBackground: alpha });
              const tRect = await measureTimerRectByDiff(p, baseB64, fullPng.toString('base64'), VW, VH);
              await p.evaluate(() => window.O27Stage.setBakeTimerProgress(0));
              if (tRect) {
                manifest.timers[`${th.o27}_${mode}`] = tRect;
                console.log(`   ⏱ Measured exact 3D timer trough ${th.o27}_${mode}: ${JSON.stringify(tRect)}`);
              }
              timerMeasured = true;
            }

            // Per-slot uniform-width pure-3D sprites (active & buzzed)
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
                await p.evaluate(s => {
                  window.O27Stage.setBakeCanvasOnly(false);
                  window.O27Stage.applyState(s);
                  window.O27Stage.skipEntranceSettled();
                  window.O27Stage.forceRenderNow();
                }, slotSt);
                await new Promise(r => setTimeout(r, 80));
                await p.evaluate(() => {
                  window.O27Stage.forceRenderNow();
                  window.O27Stage.setBakeCanvasOnly(true);
                });
                await new Promise(r => setTimeout(r, 30));

                const stPng = await p.screenshot({ omitBackground: alpha, clip: { x: rx0, y: ry0, width: rw, height: rh } });
                const res = await extractDiffSpriteWebP(p, baseB64, stPng.toString('base64'), rw, rh, rx0, ry0, VW, VH);
                if (res && res.b64) {
                  const key = `${th.o27}_${mode}_${tc}t_s${sIdx}_${stateName}`;
                  fs.writeFileSync(path.join(SPRITE_DIR, `${key}.webp`), Buffer.from(res.b64, 'base64'));
                  manifest.sprites[key] = res.rect;
                }
              }
            }
          }
          await p.close();
        } finally {
          await browser.close();
        }
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
      }
    }
    console.log('\n🎬 BATCH DONE! Manifest updated with intros, uniform 3D sprites & exact timer troughs!');
  } finally {
    server.close();
  }
})().catch(e => {
  console.error('❌ Baker failed:', e);
  process.exit(1);
});
