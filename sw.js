// FlexBreak's service worker: keeps a copy of the app so it opens quickly, even without internet.
// The page always comes from the internet when it can (so a newly published version shows up),
// and from the saved copy when it can't. Your data isn't here: it stays in the browser's storage.

const CACHE = "flexbreak";
/** Other sites whose files FlexBreak uses: its fonts, and the camera's pose tracker (whose files are versioned). */
const SAVED_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net", "storage.googleapis.com"];
/** Files that aren't named in the page but belong to the app. */
const APP_FILES = ["manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png"];
/**
 * Saved files are found by address alone. Some servers add a "Vary" header that would
 * otherwise make a saved file look like a mismatch for the page's own request.
 */
const BY_ADDRESS = { ignoreVary: true };

/** The built files (scripts and styles under assets/) that a page uses. */
function assetsIn(html) {
  return [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].map((match) => match[1]);
}

/** The Google Fonts style sheets a page uses. */
function fontSheetsIn(html) {
  return [...html.matchAll(/href="(https:\/\/fonts\.googleapis\.com\/[^"]+)"/g)].map((match) => match[1].replaceAll("&amp;", "&"));
}

/** The font files a Google Fonts style sheet points to. */
function fontFilesIn(css) {
  return [...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((match) => match[1]);
}

/** Saves a file unless it's already saved; fails if it can't be fetched. */
async function saveFile(cache, url) {
  if (await cache.match(url, BY_ADDRESS)) return;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Couldn't save ${url}`);
  await cache.put(url, response);
}

/**
 * Saves the page with everything it uses: its scripts and styles, the app's icons,
 * and its fonts. The page is saved last, so a saved page always has its files.
 * Built files an older version used are dropped.
 */
async function saveApp(pageResponse) {
  const cache = await caches.open(CACHE);
  const html = await pageResponse.clone().text();
  const assets = assetsIn(html);
  for (const url of [...assets, ...APP_FILES]) await saveFile(cache, url);
  // Fonts make it look right but aren't essential, so a failure here doesn't stop the rest.
  for (const sheet of fontSheetsIn(html)) {
    try {
      await saveFile(cache, sheet);
      const css = await (await cache.match(sheet, BY_ADDRESS)).text();
      for (const font of fontFilesIn(css)) await saveFile(cache, font);
    } catch {
      // Offline, FlexBreak falls back to the computer's own fonts.
    }
  }
  await cache.put("./", pageResponse);

  const current = new Set(assets.map((url) => new URL(url, self.registration.scope).href));
  for (const request of await cache.keys()) {
    if (request.url.includes("/assets/") && !request.url.includes("vision_bundle") && !current.has(request.url)) {
      await cache.delete(request);
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    fetch("./", { cache: "no-store" })
      .then((response) => (response.ok ? saveApp(response) : undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/**
 * The page: from the internet if possible (saving it), otherwise the saved copy.
 * "no-cache" checks with the server every time, so a newly published version shows
 * up right away instead of after the browser's own copy expires (up to 10 minutes).
 */
async function page(event) {
  try {
    const response = await fetch(new Request(event.request.url, { cache: "no-cache", credentials: "same-origin" }));
    if (response.ok) event.waitUntil(saveApp(response.clone()));
    return response;
  } catch {
    return (await caches.match("./", BY_ADDRESS)) ?? Response.error();
  }
}

/** Other files: the saved copy if there is one, otherwise from the internet (and saved for next time). */
async function savedFirst(request) {
  const saved = await caches.match(request, BY_ADDRESS);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok || response.type === "opaque") {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.mode === "navigate") {
    event.respondWith(page(event));
    return;
  }
  const url = new URL(request.url);
  if (url.origin === self.location.origin || SAVED_HOSTS.includes(url.hostname)) {
    event.respondWith(savedFirst(request));
  }
});
