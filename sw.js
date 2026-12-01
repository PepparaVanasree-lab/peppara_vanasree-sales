// sw.js
// Relative app-shell paths resolve from the Service Worker's registration scope,
// including GitHub Pages deployments with a repository subpath.

const CACHE_PREFIX = "vanasree-eco-shop-";
const CACHE_NAME = `${CACHE_PREFIX}v2`;

const APP_SHELL_FILES = [
  "./index.html",
  "./style.css",
  "./app.js",
  "./data.js",
  "./inventory.js",
  "./sales.js",
  "./cashbook.js",
  "./pdf.js",
  "./manifest.json",
  "./logo.png"
];

const FIREBASE_SDK_URLS = [
  "https://www.gstatic.com/firebasejs/9.22.0/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/9.22.0/firebase-database-compat.js"
];

const APP_SHELL_URLS = APP_SHELL_FILES.map((path) => {
  return new URL(path, self.registration.scope).href;
});

const APP_SHELL_URL_SET = new Set(APP_SHELL_URLS);
const FIREBASE_SDK_URL_SET = new Set(FIREBASE_SDK_URLS);
const OFFLINE_HTML_URL = new URL(
  "./index.html",
  self.registration.scope
).href;


function isFirebaseBackendRequest(url) {
  const host = url.hostname.toLowerCase();

  return (
    host === "firebaseio.com" ||
    host.endsWith(".firebaseio.com") ||
    host === "firebasedatabase.app" ||
    host.endsWith(".firebasedatabase.app") ||
    host === "firebaseapp.com" ||
    host.endsWith(".firebaseapp.com") ||
    host === "googleapis.com" ||
    host.endsWith(".googleapis.com")
  );
}


function isWithinAppScope(url) {
  const scopeUrl = new URL(self.registration.scope);
  const scopePath = scopeUrl.pathname.endsWith("/")
    ? scopeUrl.pathname
    : `${scopeUrl.pathname}/`;

  return (
    url.origin === scopeUrl.origin &&
    url.pathname.startsWith(scopePath)
  );
}


function isAppShellRequest(url) {
  const normalizedUrl = new URL(url.href);
  normalizedUrl.search = "";
  normalizedUrl.hash = "";

  return APP_SHELL_URL_SET.has(normalizedUrl.href);
}


async function cacheFirebaseSdkFiles(cache) {
  // These are static JavaScript SDK files only, not Firebase API/database calls.
  // They are fetched as no-cors scripts and stored as opaque responses when needed.
  await Promise.all(
    FIREBASE_SDK_URLS.map(async (url) => {
      try {
        const request = new Request(url, {
          method: "GET",
          mode: "no-cors",
          credentials: "omit",
          cache: "reload"
        });

        const response = await fetch(request);

        if (response.type === "opaque" || response.ok) {
          await cache.put(request, response.clone());
        }
      } catch (error) {
        // Do not fail the whole app-shell installation if the CDN is unavailable.
        console.warn("Could not pre-cache Firebase SDK file:", url, error);
      }
    })
  );
}


async function removeObsoleteCaches() {
  const cacheNames = await caches.keys();

  await Promise.all(
    cacheNames
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name))
  );


  const currentCache = await caches.open(CACHE_NAME);
  const keepUrls = new Set([
    ...APP_SHELL_URLS,
    ...FIREBASE_SDK_URLS
  ]);

  const requests = await currentCache.keys();

  await Promise.all(
    requests.map((request) => {
      if (keepUrls.has(request.url)) {
        return Promise.resolve(false);
      }

      return currentCache.delete(request);
    })
  );
}


async function findCachedAppShellResponse(cache, request) {
  const exactMatch = await cache.match(request);
  if (exactMatch) {
    return exactMatch;
  }

  const baseUrl = new URL(request.url);
  baseUrl.search = "";
  baseUrl.hash = "";

  return cache.match(baseUrl.href);
}


async function networkFirstAppShell(request) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);

    if (response && response.ok && response.status !== 206) {
      try {
        await cache.put(request, response.clone());
      } catch (cacheError) {
        console.warn("Could not update app-shell cache:", cacheError);
      }

      return response;
    }

    const cachedResponse = await findCachedAppShellResponse(cache, request);
    if (cachedResponse) {
      return cachedResponse;
    }

    if (request.mode === "navigate") {
      const offlinePage = await cache.match(OFFLINE_HTML_URL);
      if (offlinePage) {
        return offlinePage;
      }
    }

    return response;
  } catch (error) {
    const cachedResponse = await findCachedAppShellResponse(cache, request);
    if (cachedResponse) {
      return cachedResponse;
    }

    if (request.mode === "navigate") {
      const offlinePage = await cache.match(OFFLINE_HTML_URL);
      if (offlinePage) {
        return offlinePage;
      }
    }

    return new Response("This app resource is unavailable offline.", {
      status: 503,
      statusText: "Service Unavailable",
      headers: {
        "Content-Type": "text/plain; charset=utf-8"
      }
    });
  }
}


async function networkFirstFirebaseSdk(request) {
  const cache = await caches.open(CACHE_NAME);
  const cachedResponse = await cache.match(request);

  try {
    const response = await fetch(request);

    if (response.type === "opaque" || response.ok) {
      try {
        await cache.put(request, response.clone());
      } catch (cacheError) {
        console.warn("Could not update Firebase SDK cache:", cacheError);
      }

      return response;
    }

    return cachedResponse || response;
  } catch (error) {
    if (cachedResponse) {
      return cachedResponse;
    }

    // No cached SDK file is available. Let the script request fail normally.
    return Response.error();
  }
}


self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      const appShellRequests = APP_SHELL_URLS.map((url) => {
        return new Request(url, { cache: "reload" });
      });

      await cache.addAll(appShellRequests);
      await cacheFirebaseSdkFiles(cache);

      await self.skipWaiting();
    })()
  );
});


self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await removeObsoleteCaches();
      await self.clients.claim();
    })()
  );
});


self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);

  // Never intercept Firebase Realtime Database or Firebase API requests.
  if (isFirebaseBackendRequest(url)) {
    return;
  }

  // Only these exact Firebase CDN SDK files are eligible for caching.
  if (FIREBASE_SDK_URL_SET.has(url.href)) {
    event.respondWith(networkFirstFirebaseSdk(request));
    return;
  }

  // Leave all other cross-origin requests untouched, including Google Fonts.
  if (url.origin !== self.location.origin) {
    return;
  }

  if (!isWithinAppScope(url)) {
    return;
  }

  if (request.mode === "navigate" || isAppShellRequest(url)) {
    event.respondWith(networkFirstAppShell(request));
  }
});