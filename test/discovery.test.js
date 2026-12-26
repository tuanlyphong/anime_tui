import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);

// Each subprocess gets a real, isolated disk cache and fresh module state.
async function isolated(t, code, env = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), "anime-discovery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await exec(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    ${code}
  `], { env: { ...process.env, HOME: home, ...env }, timeout: 10000 });
}

test("disk cache expires and rejects legacy entries without timestamps", async (t) => {
  await isolated(t, `
    import * as cache from "./lib/cache.js";
    import fs from "node:fs/promises";
    import crypto from "node:crypto";
    let now = Date.now();
    Date.now = () => now;
    await cache.put("fresh", ["value"]);
    assert.deepEqual(await cache.get("fresh", 1000), ["value"]);
    now += 1001;
    assert.equal(await cache.get("fresh", 1000), null);
    const key = crypto.createHash("sha1").update("legacy").digest("hex");
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/json/" + key, "[]");
    assert.equal(await cache.get("legacy"), null);
  `);
});

test("search rejects challenge responses without poisoning later results", async (t) => {
  await isolated(t, `
    import { client } from "./lib/http.js";
    import { search } from "./lib/search.js";
    const challenge = async () => ({data: "<html><title>Just a moment...</title></html>"});
    client.post = challenge;
    client.get = challenge;
    await assert.rejects(search("kimi"), /search.*response|challenge/i);
    client.post = async () => ({data: '<li><a class="ss-title" href="/anime">Kimi</a></li>'});
    client.get = async () => ({data: '<li class="TPostMv"><article class="TPost"><a href="/anime"><h2 class="Title">Kimi</h2></a></article></li><li class="TPostMv"><article class="TPost"><a href="/anime-2"><h2 class="Title">Kimi 2</h2></a></article></li><div class="wp-pagenavi"><span class="pages">Trang 1 của 1</span></div>'});
    assert.deepEqual(await search("kimi"), [
      {title:"Kimi", url:"/anime", poster:""},
      {title:"Kimi 2", url:"/anime-2", poster:""},
    ]);
    client.post = async () => { throw new Error("offline"); };
    client.get = async () => { throw new Error("offline"); };
    assert.equal((await search(" KIMI "))[0].title, "Kimi");
  `);
});

test("search and episode cache keys cannot collide", async (t) => {
  await isolated(t, `
    import * as cache from "./lib/cache.js";
    import { client } from "./lib/http.js";
    import { search } from "./lib/search.js";
    await cache.put("episodes:/phim/kimi", [{title:"05", url:"/episode"}]);
    client.post = async () => ({data:'<li class="ss-bottom"><a id="suggest-all">Search</a></li>'});
    client.get = async () => ({data:'<div class="movie-list-noresult">Kết quả không tìm thấy!</div>'});
    assert.deepEqual(await search("episodes:/phim/kimi"), []);
  `);
});

test("valid empty searches remain empty instead of reporting a challenge", async (t) => {
  await isolated(t, `
    import { client } from "./lib/http.js";
    import { search } from "./lib/search.js";
    client.post = async () => ({data:'<li class="ss-bottom"><a id="suggest-all">Search</a></li>'});
    client.get = async () => ({data:'<div class="movie-list-noresult">Kết quả không tìm thấy!</div>'});
    assert.deepEqual(await search("missing"), []);
  `);
});

test("an unwritable cache does not prevent a successful search", async (t) => {
  await isolated(t, `
    import fs from "node:fs/promises";
    await fs.writeFile(process.env.HOME + "/.cache", "not a directory");
    const { client } = await import("./lib/http.js");
    const { search } = await import("./lib/search.js");
    client.post = async () => ({data: '<li><a class="ss-title" href="/anime">Kimi</a></li>'});
    client.get = async () => ({data: '<div class="movie-list-noresult">Kết quả không tìm thấy!</div>'});
    assert.equal((await search("kimi"))[0].title, "Kimi");
  `);
});

test("search merges suggestion entries with every fetched result page", async (t) => {
  await isolated(t, `
    import { client } from "./lib/http.js";
    import { search } from "./lib/search.js";
    const page = (start, count, pages) =>
      '<ul>' + Array.from({length: count}, (_, index) =>
        '<li class="TPostMv"><article class="TPost"><a href="/anime-' + (start + index) +
        '"><h2 class="Title">Anime ' + (start + index) + '</h2></a></article></li>'
      ).join("") + '</ul>' +
      (pages ? '<div class="wp-pagenavi"><span class="pages">Trang 1 của ' + pages + '</span></div>' : "");
    client.post = async () => ({data:'<li><a class="ss-title" href="/suggestion">Suggested</a></li>'});
    const calls = [];
    client.get = async (path) => {
      calls.push(path);
      return {data: path.endsWith("/trang-2.html") ? page(7, 2) : page(0, 7, 2)};
    };
    const results = await search("many");
    assert.equal(results.length, 10);
    assert.equal(results[0].title, "Suggested");
    assert.deepEqual(calls, ["/tim-kiem/many/", "/tim-kiem/many/trang-2.html"]);
  `);
});

test("search stops at the configured result page limit", async (t) => {
  await isolated(t, `
    import { client } from "./lib/http.js";
    import { search, MAX_SEARCH_PAGES } from "./lib/search.js";
    assert.equal(MAX_SEARCH_PAGES, 2);
    client.post = async () => ({data:'<li class="ss-bottom"><a id="suggest-all">Search</a></li>'});
    const calls = [];
    client.get = async (path) => {
      calls.push(path);
      return {data: '<li class="TPostMv"><article class="TPost"><a href="' + path +
        '"><h2 class="Title">Result</h2></a></article></li>' +
        '<div class="wp-pagenavi"><span class="pages">Trang 1 của 7</span></div>'};
    };
    assert.equal((await search("many")).length, 2);
    assert.equal(calls.length, 2);
  `, { ANIME_TUI_SEARCH_PAGES: "2" });
});

test("search decodes titles and keeps page order when page three arrives first", async t => {
  await isolated(t, `
    import { client } from "./lib/http.js";
    import { search } from "./lib/search.js";
    client.post = async () => ({data: '<li><a class="ss-title" href="/a">A &amp; B</a></li>'});
    client.get = async path => {
      const page = Number(path.match(/trang-(\\d+)/)?.[1] || 1);
      if (page === 2) await new Promise(resolve => setTimeout(resolve, 30));
      return {data: '<li class="TPostMv"><article><a href="/p' + page +
        '"><h2 class="Title">Page ' + page + '</h2></a></article></li>' +
        '<div class="wp-pagenavi"><span class="pages">Trang 1 của 3</span></div>'};
    };
    assert.deepEqual((await search('pages')).map(row => row.title), ['A & B', 'Page 1', 'Page 2', 'Page 3']);
  `);
});

test("ordinary episode and HDX responses need no browser, including an episode URL with a query", async t => {
  await isolated(t, `
    import { chromium } from "playwright";
    import { client } from "./lib/http.js";
    import { episodes } from "./lib/episodes.js";
    import { streams } from "./lib/streams.js";
    import fs from "node:fs/promises";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://live.example",updated:Date.now()}));
    chromium.launch = async () => { throw new Error("unnecessary browser launch"); };
    client.get = async path => {
      assert.equal(path, "/phim/a/xem-phim.html");
      return { url:"https://live.example" + path, data:
        '<li class="episode"><a title="Tập 24" href="tap-24-112459.html" data-id="112459" data-hash="x" data-source="1">24</a></li>' };
    };
    const rows = await episodes("https://old.example/phim/a/");
    assert.deepEqual(rows, [{title:"24", name:"Tập 24", url:"https://live.example/phim/a/tap-24-112459.html", id:"112459", hash:"x", source:"1"}]);
    client.post = async (path, body) => {
      assert.equal(path, "/ajax/player");
      if (body.get("backup")) {
        assert.equal(body.get("episodeId"), "112459");
        return {data:JSON.stringify({success:1,html:'<button class="btn3dsv" data-href="a&amp;b" data-play="p" data-id="i">HDX(ADS)</button>'})};
      }
      assert.deepEqual(Object.fromEntries(body), {link:"a&b",play:"p",id:"i",backuplinks:"1"});
      return {data:JSON.stringify({link:"https://abyssplayer.com/video"})};
    };
    assert.equal(await streams(rows[0].url + "?t=1"), "https://abyssplayer.com/video");
  `, { ANIME_TUI_PROXY: "", PLAYWRIGHT_PROXY_SERVER: "" });
});

test("HTTP cookie challenge is retried with the session cookie", async (t) => {
  await isolated(t, `
    import { createServer } from "node:http";
    import { client } from "./lib/http.js";
    let calls = 0;
    const server = createServer((req, res) => {
      calls++;
      if (!req.headers.cookie) {
        res.writeHead(403, {"Set-Cookie":"session=1; Path=/", "Content-Type":"text/html"});
        res.end('<script>window.location.href = "/";</script>');
        return;
      }
      res.writeHead(200, {"Content-Type":"text/html"});
      res.end("ok");
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      assert.equal((await client.get("http://127.0.0.1:" + server.address().port + "/")).data, "ok");
      assert.equal(calls, 2);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  `);
});

test("HTTP errors include status instead of becoming successful search bodies", async (t) => {
  await isolated(t, `
    import { createServer } from "node:http";
    import { client } from "./lib/http.js";
    const server = createServer((req,res) => { res.writeHead(403); res.end("blocked"); });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = "http://127.0.0.1:" + server.address().port;
    try {
      await assert.rejects(client.post(url, new URLSearchParams()), /HTTP 403/);
      await assert.rejects(client.get(url), /HTTP 403/);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  `);
});

test("HTTP timeout covers a stalled response body", async (t) => {
  await isolated(t, `
    import { createServer } from "node:http";
    import { client } from "./lib/http.js";
    const server = createServer((req,res) => {
      res.writeHead(200); res.write("partial");
      setTimeout(() => res.end("late"), 300).unref();
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      await assert.rejects(client.get("http://127.0.0.1:" + server.address().port), /timed out/i);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  `, { ANIME_TUI_REQUEST_TIMEOUT_MS: "50" });
});

test("domain discovery accepts a completed redirect even if its landing page is protected", async (t) => {
  await isolated(t, `
    const response = new Response(null, {status:403});
    Object.defineProperties(response, {
      url:{value:"https://live.example/"}, redirected:{value:true},
    });
    globalThis.fetch = async () => response;
    const { getLiveDomain } = await import("./lib/http.js");
    assert.equal(await getLiveDomain(), "https://live.example");
    globalThis.fetch = async () => {throw new Error("offline");};
    const reloaded = await import("./lib/http.js?reload");
    assert.equal(await reloaded.getLiveDomain(), "https://live.example");
  `);
});

test("live domain cache expires in memory and re-resolves", async (t) => {
  await isolated(t, `
    let now = Date.now();
    Date.now = () => now;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      const response = new Response(null, {status:403});
      Object.defineProperties(response, {
        url:{value:"https://live" + calls + ".example/"},
        redirected:{value:true},
      });
      return response;
    };
    const { getLiveDomain } = await import("./lib/http.js");
    assert.deepEqual(await Promise.all([getLiveDomain(), getLiveDomain()]), ["https://live1.example", "https://live1.example"]);
    assert.equal(await getLiveDomain(), "https://live1.example");
    assert.equal(calls, 1);
    now += 61 * 60 * 1000;
    assert.equal(await getLiveDomain(), "https://live2.example");
    assert.equal(calls, 2);
  `);
});

test("HTTP client re-resolves the live domain when a request fails", async (t) => {
  await isolated(t, `
    import fs from "node:fs/promises";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://dead.example", updated:Date.now()}));
    const visited = [];
    globalThis.fetch = async (url) => {
      visited.push(String(url));
      if (String(url).startsWith("https://dead.example/")) {
        const error = new TypeError("fetch failed");
        error.cause = Object.assign(new Error("getaddrinfo ENOTFOUND dead.example"),
          {code:"ENOTFOUND"});
        throw error;
      }
      if (String(url) === "https://animevietsub.fan") {
        const response = new Response(null, {status:403});
        Object.defineProperties(response, {
          url:{value:"https://live.example/"}, redirected:{value:true},
        });
        return response;
      }
      return new Response("<html>ok</html>", {status:200});
    };
    const { client } = await import("./lib/http.js");
    const { data } = await client.get("/tim-kiem/kimi/");
    assert.equal(data, "<html>ok</html>");
    assert.deepEqual(visited, [
      "https://dead.example/tim-kiem/kimi/",
      "https://animevietsub.fan",
      "https://live.example/tim-kiem/kimi/",
    ]);
  `);
});

// A configured browser proxy must never be bypassed by direct discovery.
function inBrowser(t, code, env) {
  return isolated(t, `
    const playerResponse = ({body}, link) => body.backup
      ? {success:1, html:'<button class="btn3dsv" data-href="a" data-play="b" data-id="c">HDX</button>'}
      : {link};
    ${code}
  `, { ANIME_TUI_PROXY: "http://proxy.invalid", ...env });
}

test("episode discovery refreshes a rotated domain after navigation fails", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://dead.example", updated:Date.now()}));
    const visited = [];
    let resolved = false;
    globalThis.fetch = async (url) => {
      if (String(url) !== "https://animevietsub.fan") throw new Error("unexpected fetch " + url);
      const response = new Response(null, {status:403});
      Object.defineProperties(response, {
        url:{value:"https://live.example/"}, redirected:{value:true},
      });
      resolved = true;
      return response;
    };
    const row = {title:"05", name:"Tập 05", url:"https://live.example/tap-05-123.html"};
    chromium.launch = async () => ({
      newPage: async () => ({
        route:async()=>{},
        goto:async(url)=>{
          visited.push(url);
          if (!resolved) throw new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at " + url);
          return {ok:()=>true, status:()=>200};
        },
        waitForSelector:async()=>{}, evaluate:async()=>[row],
      }),
      close:async()=>{},
    });
    const { episodes } = await import("./lib/episodes.js");
    assert.deepEqual(await episodes("https://old.example/phim/kimi/"), [row]);
    assert.deepEqual(visited, [
      "https://dead.example/phim/kimi/xem-phim.html",
      "https://live.example/phim/kimi/xem-phim.html",
    ]);
  `);
});

test("episode discovery uses the resolved live domain", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://live.example", updated:Date.now()}));
    let visited;
    chromium.launch = async () => ({
      newPage: async () => ({route:async()=>{}, goto:async(url)=>{visited=url; return {ok:()=>true,status:()=>200};},
        waitForSelector:async()=>{}, evaluate:async()=>[]}),
      close:async()=>{},
    });
    const { episodes } = await import("./lib/episodes.js");
    await episodes("https://dead.example/phim/kimi/");
    assert.equal(visited, "https://live.example/phim/kimi/xem-phim.html");
  `);
});

test("stream discovery refreshes a rotated domain after navigation fails", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://dead.example", updated:Date.now()}));
    globalThis.document = {querySelector:()=>null, body:{innerText:"Episode"}, title:"Episode"};
    const visited = [];
    let resolved = false, closed = false;
    globalThis.fetch = async (url) => {
      if (String(url) !== "https://animevietsub.fan") throw new Error("unexpected fetch " + url);
      const response = new Response(null, {status:403});
      Object.defineProperties(response, {
        url:{value:"https://live.example/"}, redirected:{value:true},
      });
      resolved = true;
      return response;
    };
    chromium.launch = async () => ({
      newPage: async () => ({
        route:async()=>{},
        goto:async(url)=>{
          visited.push(url);
          if (!resolved) throw new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at " + url);
        },
        waitForFunction:async()=>{},
        evaluate:async(fn,arg)=>arg ? playerResponse(arg, "https://abyssplayer.com/resolved") : false,
      }),
      close:async()=>{closed = true;},
    });
    const { streams } = await import("./lib/streams.js");
    assert.equal(await streams("/phim/kimi/tap-06-124.html"), "https://abyssplayer.com/resolved");
    assert.deepEqual(visited, [
      "https://dead.example/phim/kimi/tap-06-124.html",
      "https://live.example/phim/kimi/tap-06-124.html",
    ]);
    assert.equal(closed, true);
  `);
});

test("episode cache survives module reloads, ignores old domains, and expires", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://live.example", updated:Date.now()}));
    let now = Date.now();
    Date.now = () => now;
    const row = {title:"05", name:"Tập 05", url:"https://live.example/tap-05-123.html", id:"123"};
    chromium.launch = async () => ({
      newPage: async () => ({route: async () => {}, goto: async () => ({ok:()=>true, status:()=>200}),
        waitForSelector: async () => {}, evaluate: async () => [row]}),
      close: async () => {},
    });
    const { episodes } = await import("./lib/episodes.js");
    assert.deepEqual(await episodes("https://old.example/phim/kimi/"), [row]);
    chromium.launch = async () => { throw new Error("browser offline"); };
    const reloaded = await import("./lib/episodes.js?reload");
    assert.deepEqual(await reloaded.episodes("https://new.example/phim/kimi/"), [row]);
    now += 6 * 60 * 1000;
    await assert.rejects(reloaded.episodes("/phim/kimi/"), /browser offline/);
  `);
});

test("failed episode navigation reports HTTP status and closes the browser", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://live.example", updated:Date.now()}));
    let closed = false;
    chromium.launch = async () => ({
      newPage: async () => ({route: async () => {},
        goto: async () => ({ok:()=>false, status:()=>403}),
        waitForSelector: async () => { throw new Error("selector timeout"); }}),
      close: async () => { closed = true; },
    });
    const { episodes } = await import("./lib/episodes.js");
    await assert.rejects(episodes("/phim/blocked/"), /HTTP 403/);
    assert.equal(closed, true);
  `);
});

test("episode discovery lets a browser challenge finish after an initial 403", async (t) => {
  await inBrowser(t, `
    import fs from "node:fs/promises";
    import { chromium } from "playwright";
    await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
    await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
      JSON.stringify({origin:"https://live.example", updated:Date.now()}));
    const row = {title:"05", name:"Tập 05", url:"https://live.example/tap-05-123.html"};
    chromium.launch = async () => ({
      newPage: async () => ({route:async()=>{}, goto:async()=>({ok:()=>false,status:()=>403}),
        waitForSelector:async()=>{}, evaluate:async()=>[row]}),
      close:async()=>{},
    });
    const { episodes } = await import("./lib/episodes.js");
    assert.deepEqual(await episodes("/phim/kimi/"), [row]);
  `);
});

// Execute the real browser callback; replace only the external browser/network.
const streamBrowser = `
  import fs from "node:fs/promises";
  import { chromium } from "playwright";
  await fs.mkdir(process.env.HOME + "/.cache/anime-tui", {recursive:true});
  await fs.writeFile(process.env.HOME + "/.cache/anime-tui/live-domain.json",
    JSON.stringify({origin:"https://anime.example", updated:Date.now()}));
  globalThis.document = {querySelector:()=>null, body:{innerText:"Episode"}, title:"Episode"};
  let closed = false;
  chromium.launch = async () => ({
    newPage: async () => ({route:async()=>{}, goto:async()=>({ok:()=>true, status:()=>200}),
      waitForFunction:async()=>{}, evaluate:async(fn,arg)=>fn(arg)}),
    close:async()=>{closed=true;},
  });
  const { streams } = await import("./lib/streams.js");
`;

for (const stage of ['challenge', 'stream']) {
  test(`stream resolution recovers from navigation during ${stage} evaluation`, async t => {
    await inBrowser(t, `${streamBrowser}
      let interrupted = false, waits = 0;
      chromium.launch = async () => ({
        newPage: async () => ({route:async()=>{}, goto:async()=>{},
          waitForFunction:async()=>{}, waitForLoadState:async()=>{waits++;},
          evaluate:async(fn,arg)=>{
            if (!interrupted && ${JSON.stringify(stage)} === (arg ? 'stream' : 'challenge')) {
              interrupted=true;
              throw new Error('page.evaluate: Execution context was destroyed, most likely because of a navigation');
            }
            return arg ? playerResponse(arg,'https://abyssplayer.com/resolved') : false;
          }}), close:async()=>{closed=true;}
      });
      assert.equal(await streams('/phim/kimi/tap-06-124.html'),'https://abyssplayer.com/resolved');
      assert.equal(waits,1);
      assert.equal(closed,true);
    `);
  });
}

test('persistent stream navigation fails after bounded attempts and closes browser', async t => {
  await inBrowser(t, `${streamBrowser}
    let calls=0;
    chromium.launch=async()=>({newPage:async()=>({route:async()=>{},goto:async()=>{},
      waitForFunction:async()=>{}, waitForLoadState:async()=>{}, evaluate:async()=>{calls++;throw new Error('Execution context was destroyed');}}),
      close:async()=>{closed=true;}});
    await assert.rejects(streams('/phim/kimi/tap-06-124.html'),/Execution context was destroyed/);
    assert.equal(calls,3);assert.equal(closed,true);
  `);
});

test("stream API rejects HTTP errors with actionable status", async (t) => {
  await inBrowser(t, `${streamBrowser}
    globalThis.fetch = async () => new Response("blocked", {status:403});
    await assert.rejects(streams("/phim/kimi/tap-05-123.html"), /HTTP 403/);
    assert.equal(closed, true);
  `);
});

test('stream resolution waits for a document body before evaluating the challenge', async t => {
  await inBrowser(t, `${streamBrowser}
    document.body=null;
    chromium.launch=async()=>({newPage:async()=>({route:async()=>{},goto:async()=>{},
      waitForFunction:async()=>{document.body={innerText:'Episode'};},
      evaluate:async(fn,arg)=>arg?playerResponse(arg,'https://abyssplayer.com/ready'):fn(arg)}),
      close:async()=>{closed=true;}});
    assert.equal(await streams('/phim/kimi/tap-06-124.html'),'https://abyssplayer.com/ready');
    assert.equal(closed,true);
  `);
});

test("stream API timeout cancels a stalled request and closes the browser", async (t) => {
  await inBrowser(t, `${streamBrowser}
    globalThis.fetch = async (url,options) => new Promise((resolve,reject) => {
      const timer = setTimeout(() => resolve(new Response('{}')), 300);
      options.signal?.addEventListener("abort", () => {clearTimeout(timer); reject(options.signal.reason);});
    });
    await assert.rejects(streams("/phim/kimi/tap-05-123.html"), /timed out/i);
    assert.equal(closed, true);
  `, { ANIME_TUI_REQUEST_TIMEOUT_MS: "50" });
});
