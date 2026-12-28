import { getHub } from '../../../lib/hub.js';
import { getTikTokSession } from '../../../lib/tiktok-session.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = getTikTokSession().publicState();
  const hub = getHub();
  return Response.json({ ok: true, ...session, seq: hub.seq });
}
