// http.js
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const GATEWAY_URL = "https://animevietsub.fan";
const HEADERS = { "User-Agent": "Mozilla/5.0" };
// The site's bot filter answers the first cookieless request with a small
// JavaScript redirect and a session cookie. Keep cookies per host so a single
// retry can pass the challenge.
const cookies = new Map();
const DOMAIN_CACHE = path.join(
  os.homedir(),
  ".cache",
  "anime-tui",
  "live-domain.json",
);
const DOMAIN_CACHE_TTL = 60 * 60 * 1000;
const configuredTimeout = Number(process.env.ANIME_TUI_REQUEST_TIMEOUT_MS);
export const REQUEST_TIMEOUT_MS = Number.isSafeInteger(configuredTimeout) &&
  configuredTimeout > 0 && configuredTimeout <= 2147483647 ? configuredTimeout : 15000;

function storeCookies(url, headers) {
  const entries = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  if (!entries.length) return;
  const host = new URL(url).hostname;
  let jar = cookies.get(host);
  if (!jar) cookies.set(host, (jar = new Map()));
  for (const entry of entries) {
    const pair = entry.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    jar.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
  }
}

function cookieHeader(url) {
  const jar = cookies.get(new URL(url).hostname);
  if (!jar?.size) return "";
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

// A session cookie and one retry are enough to get past the site's small
// JavaScript redirect challenge.
function isChallenge(data) {
  return data.length < 4096 && /window\.location(?:\.href)?\s*=/.test(data);
}

async function request(url, { discoverOrigin = false, ...options } = {}) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const send = () => {
    const headers = { ...HEADERS, ...options.headers };
    const cookie = cookieHeader(url);
    if (cookie && !headers.Cookie) headers.Cookie = cookie;
    return fetch(url, { ...options, headers, signal });
  };

  try {
    let res = await send();
    storeCookies(url, res.headers);

    let consumed = false;
    if (res.status === 403) {
      const data = await res.text();
      consumed = true;
      if (isChallenge(data) && cookieHeader(url)) {
        res = await send();
        consumed = false;
        storeCookies(url, res.headers);
      }
    }

    // Domain discovery only needs the redirect destination. Its landing page
    // can require a browser even when the site's search API accepts plain HTTP.
    if (!res.ok && !(discoverOrigin && res.redirected)) {
      if (!consumed) await res.body?.cancel();
      throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}. Check site availability and proxy/VPN settings.`);
    }
    // Consume the body inside the timeout/error boundary too.
    return { data: await res.text(), url: res.url };
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Request to ${new URL(url).hostname} timed out after ${REQUEST_TIMEOUT_MS} ms. Try again or check your connection.`, { cause: error });
    }
    throw error;
  }
}

// The resolved origin is cached in memory and on disk, but both copies expire
// because the site rotates through domains frequently. A failed request also
// forces a refresh so a domain that dies mid-session recovers immediately.
let ACTIVE_DOMAIN = null;
let ACTIVE_DOMAIN_UPDATED = 0;

const DOMAIN_ERROR_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);

// DNS and connection failures mean the cached origin is gone, not that the
// site rejected the request. Browser errors carry the net:: prefix instead.
export function isStaleDomainError(error) {
  const message = String(error?.message ?? error);
  if (
    /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_(?:REFUSED|RESET|TIMED_OUT|CLOSED)|ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED/.test(
      message,
    )
  ) {
    return true;
  }
  let current = error;
  for (let depth = 0; current && depth < 5; depth++, current = current.cause) {
    if (DOMAIN_ERROR_CODES.has(current.code)) return true;
  }
  return false;
}

async function readDomainCache() {
  try {
    const cached = JSON.parse(await fs.readFile(DOMAIN_CACHE, "utf8"));
    if (
      typeof cached?.origin === "string" &&
      Number.isFinite(cached.updated)
    ) {
      return cached;
    }
  } catch {
    // Missing or invalid cache: resolve the gateway below.
  }
  return null;
}

async function storeDomain(origin) {
  ACTIVE_DOMAIN = origin;
  ACTIVE_DOMAIN_UPDATED = Date.now();
  try {
    await fs.mkdir(path.dirname(DOMAIN_CACHE), { recursive: true });
    await fs.writeFile(
      DOMAIN_CACHE,
      JSON.stringify({ origin: ACTIVE_DOMAIN, updated: ACTIVE_DOMAIN_UPDATED }),
    );
  } catch {
    // The in-memory value is still usable when the disk cache is unwritable.
  }
  return ACTIVE_DOMAIN;
}

async function resolveLiveDomain() {
  // A HEAD request is faster because it doesn't download the page body.
  // fetch() automatically follows redirects by default, and the final URL is
  // the current live origin.
  const res = await request(GATEWAY_URL, {
    method: "HEAD",
    discoverOrigin: true,
  });
  return new URL(res.url).origin;
}

// Suggestions and the full search page start together on a cold cache.
let lookup;
export function getLiveDomain() {
  return lookup ??= lookupDomain().finally(() => { lookup = undefined; });
}

async function lookupDomain() {
  const now = Date.now();
  if (ACTIVE_DOMAIN && now - ACTIVE_DOMAIN_UPDATED < DOMAIN_CACHE_TTL) {
    return ACTIVE_DOMAIN;
  }

  const cached = await readDomainCache();
  if (cached && now - cached.updated < DOMAIN_CACHE_TTL) {
    ACTIVE_DOMAIN = cached.origin;
    ACTIVE_DOMAIN_UPDATED = cached.updated;
    return ACTIVE_DOMAIN;
  }

  try {
    return await storeDomain(await resolveLiveDomain());
  } catch (err) {
    console.error("[Auto-Config] Failed to resolve gateway.", err);
    // Prefer the last known origin over a hardcoded mirror: even an expired
    // cache was reachable recently and may outlive another fixed domain.
    if (cached?.origin) {
      ACTIVE_DOMAIN = cached.origin;
      ACTIVE_DOMAIN_UPDATED = cached.updated;
      return ACTIVE_DOMAIN;
    }
    throw new Error(
      "Failed to resolve the live anime site. The gateway may be down; try again later.",
      { cause: err },
    );
  }
}

// Force a fresh lookup, bypassing both the memory and disk caches.
export async function refreshLiveDomain() {
  return storeDomain(await resolveLiveDomain());
}

function domainUrl(origin, path) {
  return `${origin}${path.startsWith("/") ? "" : "/"}${path}`;
}

// Retry once on a new origin when the cached domain stops resolving. This
// keeps long-running sessions working across domain rotations.
async function withLiveDomain(path, send) {
  if (path.startsWith("http")) return send(path);

  const origin = await getLiveDomain();
  try {
    return await send(domainUrl(origin, path));
  } catch (error) {
    if (!isStaleDomainError(error)) throw error;
    const fresh = await refreshLiveDomain().catch(() => null);
    if (!fresh) throw error;
    return await send(domainUrl(fresh, path));
  }
}

// HTTP client for making requests to the anime API
export const client = {
  async get(path, opts = {}) {
    return withLiveDomain(path, (url) => request(url, opts));
  },

  async post(path, body, opts = {}) {
    return withLiveDomain(path, (url) =>
      request(url, {
        method: "POST",
        headers: { ...HEADERS, ...(opts.headers ?? {}) },
        body,
      }),
    );
  },
};
