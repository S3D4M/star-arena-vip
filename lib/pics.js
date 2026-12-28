import { isValidUsername, prioritizePicUrls } from './normalize.js';

const ALLOWED_HOST = [
  /(^|\.)tiktok\.com$/i,
  /(^|\.)tiktokcdn\.com$/i,
  /(^|\.)tiktokcdn-us\.com$/i,
  /(^|\.)tiktokcdn-eu\.com$/i,
  /(^|\.)tiktokv\.com$/i,
  /(^|\.)byteoversea\.com$/i,
  /(^|\.)ibyteimg\.com$/i,
  /(^|\.)ibytedtos\.com$/i,
  /(^|\.)byteimg\.com$/i,
  /(^|\.)musical\.ly$/i,
  /(^|\.)ttwstatic\.com$/i
];

const PIC_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  Referer: 'https://www.tiktok.com/',
  Origin: 'https://www.tiktok.com',
  Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8'
};

const PAGE_HEADERS = {
  'User-Agent': PIC_HEADERS['User-Agent'],
  Referer: 'https://www.tiktok.com/',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
};

const USER_PIC_LIMIT = 800;
const BYTE_CACHE_LIMIT = 800;
const FETCH_TIMEOUT_MS = 5000;
const PROFILE_TIMEOUT_MS = 6000;
const PROFILE_TTL_MS = 10 * 60 * 1000;
const PROFILE_FAIL_TTL_MS = 20 * 1000;
const MAX_IMAGE_BYTES = 2_000_000;

export function isAllowedPicUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return ALLOWED_HOST.some((rule) => rule.test(url.hostname));
  } catch {
    return false;
  }
}

function createLru(limit) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > limit) map.delete(map.keys().next().value);
    },
    delete(key) { map.delete(key); },
    clear() { map.clear(); },
    get size() { return map.size; }
  };
}

const userPics = createLru(USER_PIC_LIMIT);
const byteCache = createLru(BYTE_CACHE_LIMIT);
const profileCache = new Map();
const inflight = new Map();

let fetchImpl = globalThis.fetch.bind(globalThis);

export function setPicFetch(fn) {
  fetchImpl = typeof fn === 'function' ? fn : globalThis.fetch.bind(globalThis);
}

export function resetPicStore() {
  userPics.clear();
  byteCache.clear();
  profileCache.clear();
  inflight.clear();
}

function recordFor(id) {
  return userPics.get(String(id)) || null;
}

function picPathKey(url) {
  try {
    const parsed = new URL(url);
    return parsed.origin + parsed.pathname;
  } catch {
    return String(url || '');
  }
}

function mergeUrlLists(previous, incoming) {
  return prioritizePicUrls([...(incoming || []), ...(previous || [])]).filter(isAllowedPicUrl);
}

export function rememberPics(event) {
  if (!event || event.id == null) return null;
  const id = String(event.id);
  const prev = recordFor(id) || { urls: [], uniqueId: '', version: 0, hadPic: false, simulated: false };
  const incoming = [];
  if (Array.isArray(event.pics)) {
    for (const pic of event.pics) if (isAllowedPicUrl(pic)) incoming.push(pic);
  }
  if (typeof event.pic === 'string' && isAllowedPicUrl(event.pic)) incoming.unshift(event.pic);
  const urls = mergeUrlLists(prev.urls, incoming);
  const uniqueId = isValidUsername(event.username) ? String(event.username) : prev.uniqueId;
  const urlsChanged = urls.join('\n') !== prev.urls.join('\n');
  const gainedPics = !prev.urls.length && urls.length > 0;
  const pathChanged = prev.urls[0] && urls[0] && picPathKey(prev.urls[0]) !== picPathKey(urls[0]);
  const next = {
    urls,
    uniqueId,
    version: urlsChanged ? prev.version + 1 : prev.version || (urls.length || uniqueId ? 1 : 0),
    hadPic: prev.hadPic || urls.length > 0,
    simulated: event.simulated === true || prev.simulated === true
  };
  userPics.set(id, next);
  if (pathChanged) byteCache.delete(id);
  if (!process.env.NODE_TEST_CONTEXT && uniqueId && !urls.length && !next.simulated) {
    fetchAllowedPic(id).catch(() => {});
  }
  return { ...next, gainedPics, urlsChanged };
}

export function picsFor(id) {
  return recordFor(id)?.urls || [];
}

export function uniqueIdFor(id) {
  return recordFor(id)?.uniqueId || '';
}

export function picVersionFor(id) {
  return recordFor(id)?.version || 0;
}

function sniffImageType(buf) {
  if (!buf || buf.length < 12) return '';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return 'image/webp';
  }
  return '';
}

async function fetchWithTimeout(url, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      headers,
      redirect: 'follow',
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function downloadImage(url) {
  if (!isAllowedPicUrl(url)) return null;
  try {
    const response = await fetchWithTimeout(url, PIC_HEADERS, FETCH_TIMEOUT_MS);
    if (!response || !response.ok) return null;
    const finalUrl = response.url || url;
    if (finalUrl && !isAllowedPicUrl(finalUrl) && !isAllowedPicUrl(url)) return null;
    if (finalUrl && /^https?:\/\//i.test(finalUrl) && !isAllowedPicUrl(finalUrl)) return null;
    const buf = Buffer.from(await response.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
    const headerType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const sniffed = sniffImageType(buf);
    const type = headerType.startsWith('image/') ? headerType : sniffed;
    if (!type || !type.startsWith('image/')) return null;
    if (!sniffed && !headerType.startsWith('image/')) return null;
    return { buf, type: sniffed || type };
  } catch {
    return null;
  }
}

function decodeJsonUrl(value) {
  return String(value || '')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&');
}

export function extractProfileAvatarUrls(html) {
  const text = String(html || '');
  const found = [];
  const patterns = [
    /"avatar(?:Thumb|Medium|Larger|Large|Jpg)"\s*:\s*"(https?:[^"]+)"/gi,
    /"avatar(?:Thumb|Medium|Larger|Large|Jpg)"\s*:\s*\{\s*"urlList"\s*:\s*\[(.*?)\]/gis
  ];
  for (const match of text.matchAll(patterns[0])) found.push(decodeJsonUrl(match[1]));
  for (const match of text.matchAll(patterns[1])) {
    const chunk = match[1] || '';
    for (const urlMatch of chunk.matchAll(/"(https?:[^"]+)"/g)) found.push(decodeJsonUrl(urlMatch[1]));
  }
  const script = text.match(/<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/i);
  if (script) {
    try {
      const data = JSON.parse(script[1]);
      const user = data?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user || {};
      for (const key of ['avatarJpg', 'avatarMedium', 'avatarThumb', 'avatarLarger', 'avatarLarge']) {
        if (typeof user[key] === 'string') found.push(user[key]);
        else if (user[key]) {
          const nested = [];
          if (Array.isArray(user[key].urlList)) nested.push(...user[key].urlList);
          if (Array.isArray(user[key].url)) nested.push(...user[key].url);
          found.push(...nested);
        }
      }
    } catch { /* keep regex hits */ }
  }
  return prioritizePicUrls(found).filter(isAllowedPicUrl);
}

async function lookupProfilePics(uniqueId) {
  if (!isValidUsername(uniqueId)) return [];
  const key = uniqueId.toLowerCase();
  const cached = profileCache.get(key);
  const now = Date.now();
  if (cached && now - cached.at < (cached.urls.length ? PROFILE_TTL_MS : PROFILE_FAIL_TTL_MS)) {
    return cached.urls;
  }
  try {
    const response = await fetchWithTimeout(
      'https://www.tiktok.com/@' + encodeURIComponent(uniqueId),
      PAGE_HEADERS,
      PROFILE_TIMEOUT_MS
    );
    if (!response || !response.ok) {
      profileCache.set(key, { at: now, urls: [] });
      return [];
    }
    const html = await response.text();
    const urls = extractProfileAvatarUrls(html);
    profileCache.set(key, { at: now, urls });
    if (profileCache.size > 500) {
      const first = profileCache.keys().next().value;
      profileCache.delete(first);
    }
    return urls;
  } catch {
    profileCache.set(key, { at: now, urls: [] });
    return [];
  }
}

async function fetchAllowedPicUncached(id) {
  const record = recordFor(id) || { urls: [], uniqueId: '', version: 0 };
  const tried = new Set();
  const queue = [...record.urls];

  const attempt = async (urls) => {
    for (const url of urls) {
      if (!url || tried.has(url)) continue;
      tried.add(url);
      const pic = await downloadImage(url);
      if (pic) return pic;
    }
    return null;
  };

  let pic = await attempt(queue);
  if (pic) return pic;

  if (record.uniqueId && !record.simulated) {
    const profileUrls = await lookupProfilePics(record.uniqueId);
    if (profileUrls.length) {
      rememberPics({ id, username: record.uniqueId, pics: profileUrls, pic: profileUrls[0] });
      pic = await attempt(profileUrls);
      if (pic) return pic;
    }
  }
  return null;
}

export async function fetchAllowedPic(id) {
  const key = String(id || '');
  if (!key) return null;
  const cached = byteCache.get(key);
  if (cached) return cached;
  if (inflight.has(key)) return inflight.get(key);
  const pending = fetchAllowedPicUncached(key)
    .then((pic) => {
      if (pic) byteCache.set(key, pic);
      return pic;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, pending);
  return pending;
}

export function cachedPicCount() {
  return byteCache.size;
}
