import { getHub } from '../../../lib/hub.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const hub = getHub();
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let heartbeat = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };
      hub.tick();
      send(hub.snapshot());
      unsubscribe = hub.subscribe(send);
      heartbeat = setInterval(() => {
        try {
          hub.tick();
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch { /* closed */ }
      }, 1000);
    },
    cancel() {
      unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
    }
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    }
  });
}
