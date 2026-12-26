import fs from "fs";
import { randomUUID } from "node:crypto";
import os from "os";
import path from "path";
import { pathname } from "./progress.js";
import { field } from "./output.js";

const DATA_DIR = path.join(os.homedir(), ".local", "share", "anime-tui");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");

function cleanTitle(title) {
  return title.replace(/\s*\[(?:Tập|Episode|Ep)\s*[^\]]+\]\s*$/i, "").trim();
}

function episodeNumber(ep) {
  if (!ep) return 0;

  const match = ep.match(/\d+/);
  return match ? Number(match[0]) : 0;
}

export function loadHistory() {
  try {
    const history = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    return history.map(item => {
      if (typeof item.url !== "string" || !item.url) throw new Error("Missing series URL");
      return { ...item, title: cleanTitle(item.title), completed: item.completed ?? false };
    });
  } catch (cause) {
    if (cause.code === "ENOENT") return [];
    throw new Error(`Cannot read ${HISTORY_FILE}: ${cause.message}. History was preserved.`, { cause });
  }
}

export function saveHistory(history) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // Preserve symlinks used by dotfile managers when replacing the file.
  const link = fs.lstatSync(HISTORY_FILE, { throwIfNoEntry: false })?.isSymbolicLink();
  const file = link ? fs.realpathSync(HISTORY_FILE) : HISTORY_FILE;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(history, null, 2), { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function addHistory({ title, url, poster, latestEpisode }) {
  if (!title || !url) throw new Error("History requires a title and series URL");
  const history = loadHistory();
  const key = pathname(url);
  let item = history.find(entry => pathname(entry.url) === key);
  if (!item) {
    item = { completed: false };
    history.push(item);
  }
  item.url = url;
  item.title = cleanTitle(title);
  item.poster = poster || item.poster || "";
  if (latestEpisode && episodeNumber(latestEpisode) >= episodeNumber(item.latestEpisode)) {
    item.latestEpisode = latestEpisode;
  }
  item.updated = Date.now();

  history.sort((a, b) =>
    episodeNumber(b.latestEpisode) - episodeNumber(a.latestEpisode) || b.updated - a.updated);
  saveHistory(history);
  return item.latestEpisode;
}

export function setCompleted(url, completed = true) {
  const history = loadHistory();
  const key = pathname(url);
  const idx = history.findIndex((anime) => pathname(anime.url) === key);
  if (idx === -1) return false;
  history[idx].completed = completed;
  history[idx].updated = Date.now();
  saveHistory(history);
  return true;
}

export function printHistory(completedOnly = false) {
  const history = loadHistory();

  const items = history.filter((h) => (completedOnly ? h.completed : !h.completed));

  for (const anime of items) {
    const label = anime.latestEpisode ? `${anime.title} [${anime.latestEpisode}]` : anime.title;
    console.log([label, anime.url, anime.poster].map(field).join("\t"));
  }
}
