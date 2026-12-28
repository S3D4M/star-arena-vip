import { getHub } from '../../../lib/hub.js';
import { clientKey, rateLimit } from '../../../lib/rate-limit.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!rateLimit('round:' + clientKey(request), 30, 60_000)) {
    return Response.json({ ok: false, error: 'محاولات كثيرة' }, { status: 429 });
  }
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const hub = getHub();
  if (body.action === 'reset') hub.resetArena(Date.now());
  return Response.json({ ok: true, show: hub.showState(), snapshot: hub.snapshot() });
}

export async function GET() {
  const hub = getHub();
  hub.tick();
  return Response.json({ ok: true, show: hub.showState() });
}
