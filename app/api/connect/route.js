import { getTikTokSession } from '../../../lib/tiktok-session.js';
import { clientKey, rateLimit } from '../../../lib/rate-limit.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!rateLimit('connect:' + clientKey(request), 12, 60_000)) {
    return Response.json({ ok: false, error: 'محاولات كثيرة، انتظر قليلاً' }, { status: 429 });
  }
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  try {
    const state = await getTikTokSession().connect(body.username || '');
    return Response.json(state);
  } catch (error) {
    return Response.json({ ok: false, error: error.message || 'تعذّر الاتصال' }, { status: error.status || 500 });
  }
}
