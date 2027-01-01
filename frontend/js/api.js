const DEFAULT_BASE_URL = "https://stockpilot-backend-bvq9.onrender.com";
const BASE_URL = (
  window.STOCKPILOT_API_URL ||
  localStorage.getItem("STOCKPILOT_API_URL") ||
  DEFAULT_BASE_URL
).replace(/\/$/, "");

let activeRequests = 0;
const responseCache = new Map();
const CACHE_TTL = 60 * 1000;

function getAuthToken() {
  return localStorage.getItem("STOCKPILOT_AUTH_TOKEN") || "";
}

function getSelectedOutletId() {
  return localStorage.getItem("STOCKPILOT_SELECTED_OUTLET_ID") || "";
}

function clearAuthState() {
  localStorage.removeItem("STOCKPILOT_AUTH_TOKEN");
  localStorage.removeItem("STOCKPILOT_AUTH_USER");
  localStorage.removeItem("STOCKPILOT_SELECTED_OUTLET_ID");
  if (typeof handleAuthExpired === "function") {
    handleAuthExpired();
  }
}

let cacheGeneration = 0;
function cacheKeyFor(method, url) {
  return JSON.stringify([getAuthToken(), getSelectedOutletId(), method, url]);
}

function clearApiCache() {
  cacheGeneration++;
  responseCache.clear();
}

function clearCachedResponse(url, method = "GET") {
  responseCache.delete(cacheKeyFor(method, url));
}

function clearCachedResponsesByPrefix(prefix, method = "GET") {
  const keyPrefix = cacheKeyFor(method, prefix).slice(0, -2);
  Array.from(responseCache.keys()).forEach(key => {
    if (key.startsWith(keyPrefix)) {
      responseCache.delete(key);
    }
  });
}

// Coalesce simultaneous identical reads only. A write invalidates the generation,
// and verification requests must always reach the server independently.
const pendingReads = new Map();
async function apiCall(url, method = "GET", body = null, headers = {}, apiOptions = {}) {
  const shareRead = apiOptions.cache === true || url.startsWith("/party/profile?") ||
    url.startsWith("/party/ledger?") || url.startsWith("/retail-bills/next-number?");
  if (method !== "GET" || !shareRead || Object.keys(headers).length) {
    return requestApi(url, method, body, headers, apiOptions);
  }
  const key = cacheGeneration + ":" + (apiOptions.cache === true) + ":" + cacheKeyFor(method, url);
  if (pendingReads.has(key)) return pendingReads.get(key);
  const pending = requestApi(url, method, body, headers, apiOptions);
  pendingReads.set(key, pending);
  try {
    return await pending;
  } finally {
    pendingReads.delete(key);
  }
}

async function requestApi(url, method, body, headers, apiOptions) {
    const shouldShowLoader = !apiOptions.backgroundShare && (apiOptions.loader === true || method !== "GET");
    const useCache = apiOptions.cache === true && method === "GET";
    const cacheKey = cacheKeyFor(method, url);
    const generation = cacheGeneration;

    if (useCache) {
      const cached = responseCache.get(cacheKey);
      if (cached && Date.now() - cached.time < CACHE_TTL) {
        return cached.data;
      }
    }

    if (shouldShowLoader) showLoading(requestMessage(method, url));

    const options = {
      method: method,
      headers: { ...headers },
    };

    try {
      const authToken = getAuthToken();
      if (authToken) {
        options.headers["X-Auth-Token"] = authToken;
      }

      const selectedOutletId = getSelectedOutletId();
      if (selectedOutletId) {
        options.headers["X-Outlet-Id"] = selectedOutletId;
      }

      if (body) {
        options.body = body;
      }

      // Bound interactive reads through body consumption, including stalled
      // connections. Never replay writes or put a deadline on large exports.
      const interactive = method === "GET" && (
        (url.startsWith("/party/ledger?") && url.includes("&page_size=")) ||
        ["/party/profile?", "/party/search?", "/retail-bills/next-number?",
         "/retail-bills?"].some(prefix => url.startsWith(prefix))
      );
      const res = interactive && typeof AbortController !== "undefined"
        ? await interactiveRead(BASE_URL + url, options)
        : await fetchWithRetry(BASE_URL + url, options);

      if (res.status === 401) {
        let errorMessage = "AUTH_REQUIRED";
        try {
          const payload = await res.clone().json();
          const authDetail = payload?.error || payload?.detail;
          if (authDetail) errorMessage = String(authDetail);
        } catch (e) {
          // ignore parse issues and fall back to generic auth error
        }
        if (authToken === getAuthToken()) clearAuthState();
        throw new Error(errorMessage || "AUTH_REQUIRED");
      }

      if (res.status === 422) {
        const detail = (await res.json()).detail;
        return { error: typeof detail === "string" ? detail : "Check the required fields and try again" };
      }
      if (!res.ok) {
        throw new Error(`API error: ${res.status}`);
      }

      const data = await res.json();

      if (data && data.error) {
        console.warn("API returned an error:", data.error);
      }

      if (method !== "GET" && !data?.error) clearApiCache();
      if (useCache && !data?.error && generation === cacheGeneration) {
        responseCache.set(cacheKey, { data, time: Date.now() });
      }

      return data;
    } finally {
      if (shouldShowLoader) hideLoading();
    }
  }

async function optionalApiCall(url, fallback, method = "GET", body = null, options = {}) {
  try {
    return await apiCall(url, method, body, {}, { loader: false, cache: method === "GET", ...options });
  } catch (e) {
    console.warn(`Optional API unavailable: ${url}`, e);
    return fallback;
  }
}

async function interactiveRead(url, options) {
  options.priority = url.includes("/party/search?") ? "low" : "high";
  const deadlines = [3200, 5000];
  for (const [attempt, timeout] of deadlines.entries()) {
    const last = attempt === deadlines.length - 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (response.ok) {
        const data = await response.json();
        return { ok: true, status: response.status, json: async () => data };
      }
      if (response.status < 500 || last) return response;
    } catch (error) {
      if (last) throw error;
    } finally {
      clearTimeout(timer);
    }
    await wait(120);
  }
}

async function fetchWithRetry(url, options, attempts = 2) {
  if (!["GET", "HEAD"].includes(options.method || "GET")) return fetch(url, options);
  let lastError;

  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, options);
      if (response.ok || response.status < 500 || attempt === attempts) {
        return response;
      }
    } catch (e) {
      lastError = e;
      if (attempt === attempts) throw e;
    }

    await wait(1200 * (attempt + 1));
  }

  throw lastError || new Error("Network request failed");
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function showLoading(message = "Processing...") {
  activeRequests += 1;
  const loader = document.getElementById("globalLoader");
  const text = document.getElementById("loaderText");

  if (text) text.innerText = message;
  if (loader) {
    loader.classList.add("show");
    loader.setAttribute("aria-hidden", "false");
  }
}

function hideLoading() {
  activeRequests = Math.max(0, activeRequests - 1);
  if (activeRequests > 0) return;

  const loader = document.getElementById("globalLoader");
  if (loader) {
    loader.classList.remove("show");
    loader.setAttribute("aria-hidden", "true");
  }
}

async function withLoading(message, callback) {
  showLoading(message);
  try {
    return await callback();
  } finally {
    hideLoading();
  }
}

function getCachedResponse(url, method = "GET") {
  const cached = responseCache.get(cacheKeyFor(method, url));
  if (!cached || Date.now() - cached.time >= CACHE_TTL) return null;
  return cached.data;
}

function clearOperationalCaches() {
  clearCachedResponsesByPrefix("/dashboard?date=");
  clearCachedResponsesByPrefix("/inventory/by-item?date=");
  clearCachedResponsesByPrefix("/analytics/trend?");
  clearCachedResponsesByPrefix("/analytics/summary?");
  clearCachedResponsesByPrefix("/analytics/leakage?");
  clearCachedResponsesByPrefix("/analytics/item-volume?");
  clearCachedResponsesByPrefix("/analytics/payment-modes?");
  clearCachedResponsesByPrefix("/daily-sheet?");
}

function requestMessage(method, url) {
  if (method === "POST") return "Processing...";
  if (url.includes("analytics")) return "Loading analytics...";
  if (url.includes("dashboard")) return "Loading dashboard...";
  if (url.includes("ledger") || url.includes("party")) return "Loading ledger...";
  if (url.includes("reports")) return "Preparing report...";
  return "Loading...";
}
