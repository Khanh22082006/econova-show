/**
 * tools/bake_v4_webm.js
 * Renders all 7 Econova Theme V4 WebM VP9 Alpha (`yuva420p`) clips directly
 * from the exact Three.js 3D PBR Broadcast Studio scene using headless Edge/Chromium + ffmpeg.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const puppeteer = require('../src/node_modules/puppeteer');

const PUBLIC_DIR = path.join(__dirname, '..', 'src', 'public');
const OUT_DIR = path.join(PUBLIC_DIR, 'v4', 'media');
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm'
};

const CLIPS = [
  { name: 'stage_idle',      file: 'v4_stage_idle.webm',      fps: 30, frames: 120, alpha: false, crf: 26 },
  { name: 'grid_loop',       file: 'v4_grid_loop.webm',       fps: 30, frames: 90,  alpha: true,  crf: 26 },
  { name: 'transition_lock', file: 'v4_transition_lock.webm', fps: 30, frames: 44,  alpha: true,  crf: 24 },
  { name: 'question_loop',   file: 'v4_question_loop.webm',   fps: 30, frames: 120, alpha: true,  crf: 25 },
  { name: 'fx_correct',      file: 'v4_fx_correct.webm',      fps: 30, frames: 54,  alpha: true,  crf: 25 },
  { name: 'fx_wrong',        file: 'v4_fx_wrong.webm',        fps: 30, frames: 45,  alpha: true,  crf: 25 },
  { name: 'fx_hopestar',     file: 'v4_fx_hopestar.webm',     fps: 30, frames: 90,  alpha: true,  crf: 25 }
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
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function encodeWebM(outPath, fps, alpha, crf) {
  const args = [
    '-y',
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-framerate', String(fps),
    '-i', '-',
    '-c:v', 'libvpx-vp9',
    '-pix_fmt', alpha ? 'yuva420p' : 'yuv420p',
    '-b:v', '0',
    '-crf', String(crf),
    '-deadline', 'good',
    '-cpu-used', '3',
    '-auto-alt-ref', '0',
    '-an',
    outPath
  ];
  return spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
}

(async () => {
  const { server, port } = await startStaticServer();
  const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const launchOpts = {
    headless: 'new',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-webgl',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist'
    ]
  };
  if (fs.existsSync(edgePath)) launchOpts.executablePath = edgePath;

  const browser = await puppeteer.launch(launchOpts);
  try {
    let sharedAlphaPage = null;
    for (const clip of CLIPS) {
      const outPath = path.join(OUT_DIR, clip.file);
      if (process.argv.includes('--skip-existing') && fs.existsSync(outPath) && fs.statSync(outPath).size > 20000) {
        console.log(`⏭️ Skipping existing ${clip.file} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB)`);
        continue;
      }

      let page;
      let closeAfter = false;
      if (clip.alpha) {
        if (!sharedAlphaPage) {
          sharedAlphaPage = await browser.newPage();
          await sharedAlphaPage.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
          await sharedAlphaPage.goto(`http://127.0.0.1:${port}/v4/baker.html?alpha=1`, { waitUntil: 'networkidle0' });
          await sharedAlphaPage.waitForFunction(() => window.__v4Ready === true, { timeout: 10000 });
        }
        page = sharedAlphaPage;
      } else {
        page = await browser.newPage();
        closeAfter = true;
        await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
        await page.goto(`http://127.0.0.1:${port}/v4/baker.html?alpha=0`, { waitUntil: 'networkidle0' });
        await page.waitForFunction(() => window.__v4Ready === true, { timeout: 10000 });
      }

      const ff = encodeWebM(outPath, clip.fps, clip.alpha, clip.crf);
      let ffErr = '';
      ff.stderr.on('data', d => { ffErr += d.toString(); });

      const t0 = Date.now();
      for (let i = 0; i < clip.frames; i++) {
        // Seamless loop uses i / frames; one-shot uses i / (frames - 1)
        const isOneShot = clip.name === 'transition_lock' || clip.name === 'fx_correct' || clip.name === 'fx_wrong';
        const progress = isOneShot ? (i / Math.max(1, clip.frames - 1)) : (i / clip.frames);
        const dataUrl = await page.evaluate((sName, p) => window.__v4SeekAndCapture(sName, p), clip.name, progress);
        const base64 = dataUrl.slice('data:image/png;base64,'.length);
        const buf = Buffer.from(base64, 'base64');
        if (!ff.stdin.write(buf)) {
          await new Promise(res => ff.stdin.once('drain', res));
        }
      }
      ff.stdin.end();
      await new Promise((resolve, reject) => {
        ff.on('close', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${ffErr.slice(-400)}`)));
      });

      const sz = fs.statSync(outPath).size;
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`✅ Baked ${clip.file} (${clip.frames}f, ${clip.alpha ? 'yuva420p ALPHA' : 'yuv420p'}) -> ${(sz / 1024).toFixed(1)} KB in ${elapsed}s`);
      if (closeAfter) {
        await page.evaluate(() => { if (window.__v4Engine) window.__v4Engine.dispose(); });
        await page.close();
      }
    }
    if (sharedAlphaPage) {
      await sharedAlphaPage.evaluate(() => { if (window.__v4Engine) window.__v4Engine.dispose(); });
      await sharedAlphaPage.close();
    }
    console.log('\n🎬 ALL 7 ECONOVA V4 WEBM ALPHA CLIPS BAKED SUCCESSFULLY!');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => {
  console.error('❌ Baker failed:', err);
  process.exit(1);
});
