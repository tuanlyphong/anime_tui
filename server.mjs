// anime_tui Android-backend: engine -> HTTP API
//
// Reuses the core engine modules (lib/search.js, lib/episodes.js,
// lib/streams.js, lib/history.js) so desktop and Android share one feature
// surface and one history file shape. Runs on the desktop/server; Android is a
// thin client that speaks this API and keeps history.json (the chezmoi-managed
// file) as its single source of truth for history.
//
// Config (env, defaults in parens):
//   PORT (8787), HOST (0.0.0.0), JSON_BODY_SIZE (100kb)
//
// Routes:
//   GET  /api/health                     -> { ok: true, now }
//   GET  /api/search?q=<query>           -> [{ title, url, poster }]
//   GET  /api/episodes/:animeUrl         -> [{ title, name, url, id, hash, source }]
//   GET  /api/stream/:episodeUrl         -> { link }            (chromium-resolved)
//   GET  /api/history                    -> history array
//   POST /api/history                    -> body { entries: [...] } merges upserts
//   POST /api/history/:url               -> { completed: bool } merges one entry
//   GET  /api/playback/:anime/:episode   -> { position, duration } (saved progress)

import http from "node:http";
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const root = fileURLToPath(import.meta.url);
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const JSON_BODY_SIZE = Number(process.env.JSON_BODY_SIZE || 100 * 1024);

// --- engine reuse (interfaces as published by the core modules) -------------
import { search as engineSearch } from "./lib/search.js";
import { episodes as engineEpisodes } from "./lib/episodes.js";
import { streams as engineStreams } from "./lib/streams.js";
import { loadHistory, saveHistory, addHistory, setCompleted } from "./lib/history.js";



// --- helpers ---------------------------------------------------------------
function noCache(res) {
  res.setHeader("Cache-Control", "no-store");
}

function invalidBody(res, status, message) {
  return json(res, status, { error: message });
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function pathname(req) {
  const p = new URL(req.url, `http://${HOST}:${PORT}`);
  return p.pathname;
}

// --- history: merge client entries into the same file chezmoi tracks ---------
async function applyHistoryEntries(entries) {
  const existing = loadHistory();
  const pending = Promise.resolve();

  for (const entry of entries) {
    if (!entry?.url) continue;
    const next = { title: entry.title ?? "", url: entry.url, poster: entry.poster ?? "",
      latestEpisode: entry.latestEpisode ?? "", completed: !!entry.completed };
    pending = pending.then(() => addHistory(next));
    // Mirror completed flags that the Android client explicitly set.
    if (entry.completed !== undefined && (entry.completed === true || entry.completed === false)) {
      pending = pending.then(() => setCompleted(entry.url, entry.completed));
    }
  }

  await pending;
  // Replace file with merged, client-authoritative snapshot (same shape as
  // local build's history.json), so the two sides converge.
  const merged = loadHistory();
  await saveHistory(merged);
  return merged;
}

function error(res, code, message) {
  json(res, code, { error: message });
}

// --- router ----------------------------------------------------------------
function handle(req, res) {
  const path = pathname(req);

  if (path === "/api/health") {
    return json(res, 200, { ok: true, now: Date.now(), port: PORT });
  }

  if (path === "/api/search") {
    const q = new URL(req.url, `http://${HOST}:${PORT}`).searchParams.get("q");
    if (q === null || !q.trim()) return json(res, 200, []);
    return engineSearch(q.trim()).then(
      (list) => json(res, 200, Array.isArray(list) ? list : []),
      (err) => error(res, 502, String(err && err.message || err)),
    );
  }

  if (path === "/api/history") {
    if (req.method === "GET") return json(res, 200, loadHistory());
    // Apply a client-authoritative merge.
    if (req.method === "POST") {
      try {
        const body = JSON.parse(readBody(req, JSON_BODY_SIZE));
        const entries = Array.isArray(body?.entries) ? body.entries : [];
        return applyHistoryEntries(entries).then(
          (list) => json(res, 200, list),
          (err) => error(res, 500, String(err && err.message || err)),
        );
      } catch (err) {
        return invalidBody(res, 400, "expected { entries: [...] }");
      }
    }
  }

  if (path === "/api/history/:url") {
    if (req.method === "POST") {
      const url = decodeURIComponent(path.split("/").pop() || "");
      let body;
      try { body = JSON.parse(readBody(req, JSON_BODY_SIZE)); } catch { return invalidBody(res, 400, "expected a JSON body"); }
      const completed = body?.completed;
      if (completed === undefined) return invalidBody(res, 400, "expected { completed: true|false }");
      return setCompleted(url, completed).then(
        () => json(res, 200, { url, completed }),
        (err) => error(res, 500, String(err && err.message || err)),
      );
    }
  }

  if (path === "/api/episodes") {
    const animeUrl = new URL(req.url, `http://${HOST}:${PORT}`).pathname
      .replace(/^\/api\/episodes\//, "");
    if (!animeUrl) return invalidBody(res, 400, "path :animeUrl is required");
    return engineEpisodes(animeUrl).then(
      (list) => json(res, 200, Array.isArray(list) ? list : []),
      (err) => error(res, 502, String(err && err.message || err)),
    );
  }

  if (path === "/api/stream") {
    const episodeUrl = new URL(req.url, `http://${HOST}:${PORT}`).pathname
      .replace(/^\/api\/stream\//, "");
    if (!episodeUrl) return invalidBody(res, 400, "path :episodeUrl is required");
    return engineStreams(episodeUrl).then(
      (link) => json(res, 200, { link }),
      (err) => error(res, 502, String(err && err.message || err)),
    );
  }

  if (path === "/api/playback") {
    const p = new URL(req.url, `http://${HOST}:${PORT}`);
    const anime = p.searchParams.get("anime");
    const episode = p.searchParams.get("episode");
    if (!anime || !episode) return invalidBody(res, 400, "query: anime&episode");
    const prog = join(root, "..", "playback-state.json");
    try {
      const raw = readFileSync(prog, "utf8");
      return json(res, 200, JSON.parse(raw));
    } catch {
      return json(res, 200, { state: "inactive", positionSeconds: 0, durationSeconds: 0 });
    }
  }

  if (path === "/api") {
    return json(res, 200, {
      ok: true,
      service: "anime_tui-backend",
      version: "1.0.0",
      port: PORT,
      api: {
        search: "GET /api/search?q=<query>",
        episodes: "GET /api/episodes/<anime>",
        stream: "GET /api/stream/<episode>",
        history: "GET/POST /api/history",
        history_url: "POST /api/history/:url",
      },
    });
  }

  return json(res, 404, { error: "not found", path });
}

// --- boot ------------------------------------------------------------------
const server = http.createServer(handle);

server.listen(PORT, HOST, () => {
  console.log(`[anime-tui-backend] listening on http://${HOST}:${PORT}`);
  console.log(`[anime-tui-backend] history.json -> ${join(process.env.HOME || "", ".local/share/anime-tui/history.json")}`);
});

server.on("error", (err) => {
  console.error(`[anime-tui-backend] FATAL: ${err.message}`);
  process.exit(1);
});
