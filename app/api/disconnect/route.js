import { getTikTokSession } from '../../../lib/tiktok-session.js';
import { clientKey, rateLimit } from '../../../lib/rate-limit.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!rateLimit('disconnect:' + clientKey(request), 20, 60_000)) {
    return Response.json({ ok: false, error: 'محاولات كثيرة' }, { status: 429 });
  }
  const state = await getTikTokSession().disconnect(true);
  return Response.json(state);
}
