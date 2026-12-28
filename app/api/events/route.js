import { getHub } from '../../../lib/hub.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const hub = getHub();
  hub.tick();
  const url = new URL(request.url);
  const since = Number(url.searchParams.get('since') || 0);
  const snap = hub.snapshot();
  const events = snap.recent.filter((event) => Number(event.seq) > since);
  return Response.json({ ok: true, seq: hub.seq, events, snapshot: since ? undefined : snap });
}
