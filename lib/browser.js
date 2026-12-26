import { existsSync } from "node:fs";
import { getLiveDomain, refreshLiveDomain, isStaleDomainError } from "./http.js";

const blocked = new Set(["image", "stylesheet", "font", "media", "ping", "websocket"]);
export const proxyUrl = process.env.ANIME_TUI_PROXY || process.env.PLAYWRIGHT_PROXY_SERVER;

function proxyConfig() {
  if (!proxyUrl) return undefined;
  try {
    const u = new URL(proxyUrl);
    return { server: `${u.protocol}//${u.host}`, username: u.username || undefined, password: u.password || undefined };
  } catch {
    return { server: proxyUrl };
  }
}

export async function withPage(path, read) {
  const { chromium } = await import("playwright");
  let origin = await getLiveDomain();
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
      (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
    proxy: proxyConfig(),
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => blocked.has(route.request().resourceType()) ? route.abort() : route.continue());
    let response, refreshed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        response = await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 30000 });
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        if (!refreshed && isStaleDomainError(error)) {
          refreshed = true;
          origin = await refreshLiveDomain().catch(() => origin);
        }
      }
    }
    return await read(page, response);
  } finally {
    await browser.close();
  }
}
