const buckets = new Map();

export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key) || [];
  const fresh = bucket.filter((at) => now - at < windowMs);
  if (fresh.length >= limit) {
    buckets.set(key, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(key, fresh);
  if (buckets.size > 500) {
    const first = buckets.keys().next().value;
    buckets.delete(first);
  }
  return true;
}

export function clientKey(request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim()
    || request.headers.get('x-real-ip')
    || 'local';
}
