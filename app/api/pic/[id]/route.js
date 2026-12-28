import { fetchAllowedPic } from '../../../../lib/pics.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request, context) {
  const params = await context.params;
  const id = decodeURIComponent(params.id || '');
  if (!id || id.length > 80) return new Response('bad id', { status: 400 });
  const pic = await fetchAllowedPic(id);
  if (!pic) return new Response('no pic', { status: 404 });
  return new Response(pic.buf, {
    headers: {
      'Content-Type': pic.type,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}
