/**
 * tools/bake_o27_webm.js
 * Captures the EXACT authentic Olympia3DScene (#olympia3dCanvas) for BOTH themes
 * (`sapphire3d` & `crimson3d`) across Display LED and Transparent OBS Overlay,
 * encoding ultra-crisp lightweight VP9 WebM (yuva420p Alpha for Overlay, yuv420p for Display)!
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('../src/node_modules/puppeteer');

const PUBLIC_DIR = path.join(__dirname, '..', 'src', 'public');
const OUT_DIR = path.join(PUBLIC_DIR, 'o27', 'media');
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm'
};

function makeSampleState(themeId, stageKind) {
  const base = {
    activeRound: 2,
    isGridVisibleOnOverlay: stageKind === 'package',
    showOverallScoreboard: false,
    showQRCode: false,
    isVideoPlaying: false,
    buzzedTeam: null,
    turnOrder: [1, 2, 3, 4],
    teams: [
      { id: 1, name: 'Đội 1', score: 120 },
      { id: 2, name: 'Đội 2', score: 90 },
      { id: 3, name: 'Đội 3', score: 80 },
      { id: 4, name: 'Đội 4', score: 60 }
    ],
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
      mainTeamId: 1,
      questions: [{ points: 10, idx: 0 }, { points: 20, idx: 1 }, { points: 40, idx: 2 }],
      currentIndex: 0,
      lockedAt: Date.now() - 10000
    };
    base.currentQuestion = {
      active: true,
      isHidden: false,
      points: 10,
      mainTeamId: 1,
      isHopeStar: false,
      text: 'Sample question text for layout bounding box calculation.'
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

const JOBS = [
  { theme: 'o27_sapphire', o27: 'sapphire3d', mode: 'display', stage: 'idle',     alpha: false },
  { theme: 'o27_sapphire', o27: 'sapphire3d', mode: 'display', stage: 'package',  alpha: false },
  { theme: 'o27_sapphire', o27: 'sapphire3d', mode: 'display', stage: 'question', alpha: false },
  { theme: 'o27_sapphire', o27: 'sapphire3d', mode: 'overlay', stage: 'package',  alpha: true  },
  { theme: 'o27_sapphire', o27: 'sapphire3d', mode: 'overlay', stage: 'question', alpha: true  },
  { theme: 'o27_crimson',  o27: 'crimson3d',  mode: 'display', stage: 'idle',     alpha: false },
  { theme: 'o27_crimson',  o27: 'crimson3d',  mode: 'display', stage: 'package',  alpha: false },
  { theme: 'o27_crimson',  o27: 'crimson3d',  mode: 'display', stage: 'question', alpha: false },
  { theme: 'o27_crimson',  o27: 'crimson3d',  mode: 'overlay', stage: 'package',  alpha: true  },
  { theme: 'o27_crimson',  o27: 'crimson3d',  mode: 'overlay', stage: 'question', alpha: true  }
];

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
    // Crisp 2-second 30fps loopable VP9 WebM (tiny file size, instant decode, genuine yuva420p alpha!)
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

(async () => {
  const { server, port } = await startStaticServer();
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const launchOpts = {
    headless: 'new',
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-webgl', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
  };
  if (fs.existsSync(edgePath)) launchOpts.executablePath = edgePath;

  const browser = await puppeteer.launch(launchOpts);
  try {
    for (const mode of ['display', 'overlay']) {
      const modeJobs = JOBS.filter(j => j.mode === mode);
      const p = await browser.newPage();
      p.on('pageerror', e => console.error(`[${mode} pageerror]`, e.message));
      await p.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
      await p.goto(`http://127.0.0.1:${port}/o27/stage.html?mode=${mode}&bake=1`, { waitUntil: 'domcontentloaded' });
      await p.waitForFunction(() => Boolean(window.O27Stage), { timeout: 10000 });

      for (const job of modeJobs) {
        const state = makeSampleState(job.theme, job.stage);
        await p.evaluate((st) => {
          window.O27Stage.setBakeCanvasOnly(false);
          window.O27Stage.applyState(st);
        }, state);
        // Wait for Olympia3DScene entrance animation to settle (1.7s -> settled!)
        await new Promise(r => setTimeout(r, 1750));
        await p.evaluate(() => window.O27Stage.forceRenderNow());
        await new Promise(r => setTimeout(r, 120));
        // Now hide DOM text/pills WITHOUT re-rendering WebGL canvas so we capture PURE 3D WebGL pixels!
        await p.evaluate(() => window.O27Stage.setBakeCanvasOnly(true));
        await new Promise(r => setTimeout(r, 60));

        const pngBuf = await p.screenshot({ omitBackground: job.alpha });
        const fileName = `${job.o27}_${job.mode}_${job.stage}.webm`;
        const outPath = path.join(OUT_DIR, fileName);
        await encodePngToWebM(pngBuf, outPath, job.alpha);
        const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
        console.log(`✅ Baked ${fileName} (${job.alpha ? 'yuva420p ALPHA' : 'yuv420p'}) -> ${kb} KB`);
      }

      await p.close();
    }

    console.log('\n🎬 ALL 10 AUTHENTIC OLYMPIA 27 WEBM ALPHA CLIPS BAKED SUCCESSFULLY!');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(e => {
  console.error('❌ Baker failed:', e);
  process.exit(1);
});
