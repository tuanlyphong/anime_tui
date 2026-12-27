import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, symlink, rm } from 'node:fs/promises';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';

const browserPath = process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : chromium.executablePath());

test('real browser waits for body and recovers when navigation interrupts stream API',
  { skip: !existsSync(browserPath) }, async t => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'stream-navigation-'));
    let posts = 0;
    let signalFirstPost;
    const firstPost = new Promise(resolve => { signalFirstPost = resolve; });
    const server = createServer(async (req, res) => {
      if (req.url === '/ajax/player') {
        let body = '';
        for await (const chunk of req) body += chunk;
        if (req.headers['user-agent'] === 'Mozilla/5.0') {
          res.end(''); // Trigger the real browser fallback.
          return;
        }
        posts++;
        if (posts === 1) {
          // Leave the request pending until navigation interrupts it.
          signalFirstPost();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body.includes('backup=1') ? {
          success: true, html: '<button class="btn3dsv" data-href="x" data-play="y" data-id="z">HDX</button>',
        } : { link: 'https://abyssplayer.com/next' }));
      } else if (req.url === '/status') {
        await firstPost;
        res.end();
      } else {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<html><body>Episode<script>
          ${req.url === '/ready' ? '' : `fetch('/status').then(() => location.href='/ready');`}
        </script></body></html>`);
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); await rm(home, { recursive: true, force: true }); });
    await mkdir(path.join(home, '.cache/anime-tui'), { recursive: true });
    await writeFile(path.join(home, '.cache/anime-tui/live-domain.json'), JSON.stringify({
      origin: `http://127.0.0.1:${server.address().port}`, updated: Date.now(),
    }));
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { chromium } from 'playwright';
      const launch = chromium.launch.bind(chromium);
      chromium.launch = async options => {
        const browser = await launch(options), newPage = browser.newPage.bind(browser);
        browser.newPage = async () => {
          const page = await newPage(), goto = page.goto.bind(page);
          page.goto = async (...args) => {
            const result = await goto(...args);
            await page.evaluate(() => {
              const body = document.body; body.remove();
              setTimeout(() => document.documentElement.append(body), 250);
            });
            return result;
          };
          return page;
        };
        return browser;
      };
      const { streams } = await import('./lib/streams.js');
      console.log(await streams('/tap-06-124.html'));
    `], { env: { ...process.env, HOME: home, PLAYWRIGHT_EXECUTABLE_PATH: browserPath }, timeout: 20000 });
    assert.equal(stdout.trim(), 'https://abyssplayer.com/next');
    assert.equal(posts, 3, 'interrupted backup request must restart before resolving the link');
  });

test('empty HDX resumes in the DU iframe; a missing player or failed video preserves progress', {
  skip: spawnSync('python3', ['-I', '-c', 'from PySide6.QtWebEngineCore import QWebEngineFrame']).status !== 0 ||
    spawnSync('mpv', ['--version']).status !== 0 || spawnSync('ffmpeg', ['-version']).status !== 0,
}, async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'anime-du-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const exec = promisify(execFile);
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=160x90:rate=10', '-t', '6',
    '-c:v', 'libvpx', '-g', '10', 'video.webm'], { cwd: home });
  await symlink(path.resolve('test/fixtures/fake-java.js'), path.join(home, 'java'));
  let blocked = 'frame', playedAt, pauseLayout;
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('http://du.test/')) req.url = req.url.slice('http://du.test'.length);
    if (req.url === '/tap-01-34182.html') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<video src="/unrelated.webm"></video>
        <div id="links-backup"><a class="btn3dsv active">HDX</a>
        <a class="btn3dsv" onclick="document.querySelector('.active').classList.remove('active');
          this.classList.add('active');document.querySelector('iframe').src='/player/episode'">DU</a></div>
        <div id="media-player"><iframe></iframe></div>`);
    } else if (req.url === '/player/episode') {
      if (blocked === 'frame') return res.writeHead(403, { 'Content-Type': 'text/html' }).end('<div id="challenge-stage">Forbidden</div>');
      res.setHeader('Content-Type', 'text/html');
      res.end(`<video src="/video.webm?private"></video><div class="jw-controlbar">Controls</div>
        <script>
          document.querySelector('video').onseeked = function () {
            this.pause();
            const ad = document.createElement('div');
            ad.id = 'avs-pause-ad';
            ad.style.display = 'flex';
            document.body.append(ad);
            const layout = [ad, this, document.querySelector('.jw-controlbar')].map(el => el.offsetWidth > 0);
            fetch('/seek/' + this.currentTime, { headers: { 'X-Pause-Layout': layout.join(',') } });
          };
        </script>`);
    } else if (req.url === '/video.webm?private') {
      if (blocked === 'segment') return res.writeHead(403).end();
      const video = await readFile(path.join(home, 'video.webm'));
      res.setHeader('Content-Type', 'video/webm');
      if (req.headers.range === 'bytes=0-') {
        res.writeHead(206, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes 0-${video.length - 1}/${video.length}`,
          'Content-Length': video.length });
      }
      res.end(video);
    } else if (req.url.startsWith('/seek/')) {
      playedAt = Number(req.url.slice(6));
      pauseLayout = req.headers['x-pause-layout'];
      res.end();
    } else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  await mkdir(path.join(home, '.cache/anime-tui'), { recursive: true });
  await writeFile(path.join(home, '.cache/anime-tui/live-domain.json'), JSON.stringify({ origin, updated: Date.now() }));
  const state = path.join(home, '.local/share/anime-tui/playback-state.json');
  await exec(process.execPath, ['--input-type=module', '-e', `import { saveProgress } from './lib/progress.js';
    await saveProgress('/series', '/tap-01-34182.html', {positionSeconds:3, durationSeconds:6})`], { env: { ...process.env, HOME: home } });
  const before = await readFile(state, 'utf8');
  const play = (stream, proxy = '') => exec(process.execPath, ['anime.js', 'play-episode', stream,
    '/series', '/tap-01-34182.html', 'Tập 01', '--jar', 'fixture.jar', '--player-arg', '--no-config',
    '--player-arg', '--ao=null', '--player-arg', '--vo=null'], {
    env: { ...process.env, PATH: `${home}:${process.env.PATH}`, HOME: home, TMPDIR: home,
      FAKE_JAVA_MODE: 'http-down', QT_QPA_PLATFORM: 'offscreen', QTWEBENGINE_CHROMIUM_FLAGS: '--disable-gpu',
      ANIME_TUI_PROXY: proxy, PLAYWRIGHT_PROXY_SERVER: '' },
    timeout: 15000,
  });
  await assert.rejects(play('du:'), error => error.stdout.trim() === 'failed' && /DU:.*verification/.test(error.stderr));
  assert.equal(await readFile(state, 'utf8'), before);
  blocked = null;
  const { stdout, stderr } = await play('https://abyssplayer.com/id');
  assert.equal(stdout.trim(), 'finished');
  assert.doesNotMatch(stderr, /private/);
  assert.match(stderr, /Trying DU/);
  assert.ok(playedAt >= 3 && playedAt < 4, `expected resume at 3s, got ${playedAt}`);
  assert.equal(pauseLayout, 'false,true,true', 'hide the dynamic pause ad and keep the video and controls visible');
  assert.equal(JSON.parse(await readFile(state, 'utf8')).anime['/series'].episodes['34182'].state, 'watched');
  blocked = 'segment';
  await writeFile(state, before);
  await assert.rejects(play('du:'), error => error.stdout.trim() === 'failed' &&
    /DU:.*video/.test(error.stderr) && !/private/.test(error.stderr));
  assert.equal(await readFile(state, 'utf8'), before);
  blocked = null;
  await writeFile(path.join(home, '.cache/anime-tui/live-domain.json'), JSON.stringify({ origin: 'http://du.test', updated: Date.now() }));
  const stopping = play('du:', origin);
  stopping.child.stderr.on('data', data => {
    if (data.includes('Tập 01 playing')) stopping.child.kill('SIGTERM');
  });
  assert.equal((await stopping).stdout.trim(), 'stopped');
  const saved = JSON.parse(await readFile(state, 'utf8')).anime['/series'].episodes['34182'];
  assert.equal(saved.state, 'unfinished');
  assert.ok(saved.positionSeconds >= 3 && saved.positionSeconds < 6);
});
