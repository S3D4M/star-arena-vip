import { getHub } from '../../../lib/hub.js';
import { getTikTokSession } from '../../../lib/tiktok-session.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const session = getTikTokSession();
  const hub = getHub();
  hub.tick();
  return Response.json({
    ...session.publicState(),
    seq: hub.seq,
    snapshot: hub.snapshot()
  });
}
