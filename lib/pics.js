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

export function isAllowedPicUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    return ALLOWED_HOST.some((rule) => rule.test(url.hostname));
  } catch {
    return false;
  }
}

const userPics = new Map();

export function rememberPics(event) {
  if (!event || event.id == null) return;
  const urls = [];
  if (Array.isArray(event.pics)) {
    for (const pic of event.pics) if (isAllowedPicUrl(pic)) urls.push(pic);
  }
  if (typeof event.pic === 'string' && isAllowedPicUrl(event.pic)) urls.unshift(event.pic);
  const uniq = [...new Set(urls)].slice(0, 6);
  if (uniq.length) userPics.set(String(event.id), uniq);
  if (userPics.size > 400) {
    const first = userPics.keys().next().value;
    userPics.delete(first);
  }
}

export function picsFor(id) {
  return userPics.get(String(id)) || [];
}

export async function fetchAllowedPic(id) {
  const urls = picsFor(id);
  if (!urls.length) return null;
  const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  for (const url of urls) {
    if (!isAllowedPicUrl(url)) continue;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': ua, Referer: 'https://www.tiktok.com/', Accept: 'image/*,*/*' },
        redirect: 'follow'
      });
      if (!response.ok) continue;
      const finalUrl = response.url || url;
      if (!isAllowedPicUrl(finalUrl)) continue;
      const buf = Buffer.from(await response.arrayBuffer());
      if (!buf.length || buf.length > 2_000_000) continue;
      const type = (response.headers.get('content-type') || '').split(';')[0].trim() || 'image/jpeg';
      if (!type.startsWith('image/')) continue;
      return { buf, type };
    } catch {
      /* try next URL */
    }
  }
  return null;
}
