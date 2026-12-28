export const WELCOME_QUEUE_MAX = 4;
export const WELCOME_MS = 2500;
export const WELCOME_GAP_MS = 180;
export const WELCOME_REPEAT_MS = 20000;

export function createWelcomeQueue({ max = WELCOME_QUEUE_MAX, repeatMs = WELCOME_REPEAT_MS } = {}) {
  const queue = [];
  const lastShown = new Map();

  function prune(at) {
    for (const [id, seenAt] of lastShown) {
      if (at - seenAt > repeatMs * 3) lastShown.delete(id);
    }
  }

  return {
    enqueue(item, at = Date.now()) {
      if (!item) return queue.length;
      const id = item.id != null ? String(item.id) : '';
      if (id) {
        const prev = lastShown.get(id);
        if (prev != null && at - prev < repeatMs) return queue.length;
        if (queue.some((entry) => String(entry.id) === id)) return queue.length;
      }
      queue.push(item);
      while (queue.length > max) queue.shift();
      prune(at);
      return queue.length;
    },
    next(at = Date.now()) {
      const item = queue.shift() || null;
      if (item && item.id != null) lastShown.set(String(item.id), at);
      return item;
    },
    get size() { return queue.length; },
    peek() { return queue[0] || null; },
    clear() {
      queue.length = 0;
      lastShown.clear();
    }
  };
}
