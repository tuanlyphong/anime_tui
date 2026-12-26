import { parse } from "node-html-parser";
import { withPage, proxyUrl } from "./browser.js";
import { client, getLiveDomain, REQUEST_TIMEOUT_MS } from "./http.js";
import { pathname } from "./progress.js";

const headers = {
  "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
  "X-Requested-With": "XMLHttpRequest",
};

async function resolveHdx(episodeId, post) {
  const servers = await post({ episodeId, backup: "1" });
  if (!servers?.success || !servers.html) throw new Error("failed to load backup servers");
  const hdx = parse(servers.html).querySelectorAll(".btn3dsv").find(button => button.text.includes("HDX"));
  if (!hdx) throw new Error("HDX server not found");
  const { link } = await post({
    link: hdx.getAttribute("data-href"),
    play: hdx.getAttribute("data-play"),
    id: hdx.getAttribute("data-id"),
    backuplinks: "1",
  });
  if (typeof link !== "string" || !/^https?:\/\//i.test(link) || !URL.canParse(link) || /[\r\n\t]/.test(link)) {
    throw new Error("failed to load stream: video link missing or invalid");
  }
  return link;
}

// Redirects can replace the document even after the initial navigation succeeds.
async function evaluate(page, callback, argument) {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.waitForFunction(() => document.body !== null && document.readyState !== "loading",
        null, { timeout: 30000 });
      return await page.evaluate(callback, argument);
    } catch (error) {
      if (attempt === 2 || !/Execution context was destroyed|Stream document not ready|TypeError: Failed to fetch/.test(error.message)) throw error;
      await page.waitForLoadState("domcontentloaded", { timeout: 30000 });
    }
  }
}

async function browserPost({ body, headers, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch("/ajax/player", {
      method: "POST", headers, body: new URLSearchParams(body), signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Stream API returned HTTP ${response.status}. Check site availability and proxy/VPN settings.`);
    }
    return await response.json();
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Stream API request timed out after ${timeoutMs} ms. Try again or check your connection.`);
    if (error instanceof SyntaxError) throw new Error("Unexpected stream API response: the site may be showing a security challenge. Try again later.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function streams(epUrl) {
  const path = pathname(epUrl);
  const episodeId = path.match(/-(\d+)\.html$/)?.[1];
  if (!episodeId) throw new Error("episodeId not found");

  if (!proxyUrl) {
    const referer = await getLiveDomain() + path;
    try {
      return await resolveHdx(episodeId, async body => {
        const { data } = await client.post("/ajax/player", new URLSearchParams(body), {
          headers: { ...headers, Referer: referer },
        });
        return JSON.parse(data);
      });
    } catch {
      // Some origins only return a usable player response inside the episode page.
    }
  }

  return withPage(path, async page => {
    const challenge = await evaluate(page, () => {
      if (!document.body) throw new Error("Stream document not ready");
      return !!document.querySelector("#challenge-running, #challenge-form, .cf-browser-verification, [data-ray]") ||
        document.body.innerText.includes("Đang Kiểm Tra Bảo Mật") || document.title.includes("Kiểm Tra Bảo Mật");
    });
    if (challenge) throw new Error("Cloudflare challenge detected. Check site availability and proxy/VPN settings.");
    return resolveHdx(episodeId, body => evaluate(page, browserPost, { body, headers, timeoutMs: REQUEST_TIMEOUT_MS }));
  });
}
