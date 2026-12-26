import * as cache from "./cache.js";
import { client } from "./http.js";
import { withPage, proxyUrl } from "./browser.js";
import { pathname } from "./progress.js";

const EPISODE_CACHE_TTL = 5 * 60 * 1000;

// Also executed in the browser when the site builds the list with JavaScript.
function episodeRows(root = document, base = document.baseURI) {
  return [...root.querySelectorAll("li.episode a[href]")].map(a => ({
    title: a.textContent.trim(),
    name: a.getAttribute("title") || "",
    url: new URL(a.getAttribute("href"), base).href,
    id: a.getAttribute("data-id") ?? undefined,
    hash: a.getAttribute("data-hash") ?? undefined,
    source: a.getAttribute("data-source") ?? undefined,
  }));
}

export async function episodes(animeUrl) {
  const path = pathname(animeUrl);
  const key = `episodes:${path}`;
  const cached = await cache.get(key, EPISODE_CACHE_TTL);
  if (Array.isArray(cached) && cached.length) return cached;

  const watch = `${path}/xem-phim.html`;
  let rows;
  if (!proxyUrl) {
    const page = await client.get(watch).catch(() => null);
    if (page?.data) {
      const { parse } = await import("node-html-parser");
      rows = episodeRows(parse(page.data), page.url);
    }
  }
  if (!rows?.length) {
    rows = await withPage(watch, async (page, response) => {
      try {
        await page.waitForSelector("li.episode a", { timeout: 15000 });
      } catch (error) {
        if (response && !response.ok()) {
          throw new Error(`Episode page returned HTTP ${response.status()} and no episode list appeared. Check site availability and proxy/VPN settings.`, { cause: error });
        }
        throw error;
      }
      return page.evaluate(episodeRows);
    });
  }
  if (rows.length) await cache.put(key, rows);
  return rows;
}
