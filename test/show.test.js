import test from 'node:test';
import assert from 'node:assert/strict';
import { getHub, giftTier, giftValue } from '../lib/hub.js';

function user(id, name) {
  return { id, displayId: name, nickname: name, avatarThumb: { urlList: ['https://p16.tiktokcdn.com/p.jpeg'] } };
}

test('gift tiers escalate by diamond value', () => {
  assert.equal(giftTier(giftValue({ diamonds: 1, count: 1 })), 'small');
  assert.equal(giftTier(giftValue({ diamonds: 25, count: 1 })), 'medium');
  assert.equal(giftTier(giftValue({ diamonds: 50, count: 2 })), 'big');
  assert.equal(giftTier(giftValue({ diamonds: 150, count: 1 })), 'big');
});

test('medium gifts freeze the leader or grant a double, big gifts mark VIP', () => {
  const hub = getHub();
  hub.resetBoard();
  hub.ingest({ type: 'chat', user: user('1', 'leader'), content: 'هلا' });
  const seen = [];
  const stop = hub.subscribe((event) => seen.push(event));

  const freeze = hub.ingest({
    type: 'gift',
    user: user('2', 'challenger'),
    giftId: '10',
    repeatCount: 1,
    repeatEnd: 1,
    gift: { type: 0, name: 'أسد', diamondCount: 25 }
  });
  assert.equal(freeze.tier, 'medium');
  assert.equal(freeze.effect, 'freeze');
  assert.equal(hub.showState().frozenId, '1');

  const frozenChat = hub.ingest({ type: 'chat', user: user('1', 'leader'), content: 'بعد التجميد' });
  assert.equal(frozenChat.gained, 0);

  const doubled = hub.ingest({
    type: 'gift',
    user: user('3', 'double'),
    giftId: '11',
    repeatCount: 1,
    repeatEnd: 1,
    gift: { type: 0, name: 'تاج', diamondCount: 40 }
  });
  assert.equal(doubled.effect, 'double');
  assert.equal(hub.showState().doubleId, '3');

  const big = hub.ingest({
    type: 'gift',
    user: user('4', 'vip'),
    giftId: '12',
    repeatCount: 1,
    repeatEnd: 1,
    gift: { type: 0, name: 'أسطورة', diamondCount: 150 }
  });
  assert.equal(big.tier, 'big');
  assert.equal(big.effect, 'vip');
  stop();
});

test('community likes trigger fever and double the next points', () => {
  const hub = getHub();
  hub.resetBoard();
  const seen = [];
  const stop = hub.subscribe((event) => seen.push(event.t));
  hub.ingest({ type: 'like', user: user('8', 'liker'), count: 1000, total: 5000 });
  assert.ok(seen.includes('fever'));
  assert.equal(hub.showState().fever, true);
  const chat = hub.ingest({ type: 'chat', user: user('8', 'liker'), content: 'حمى' });
  assert.equal(chat.gained, 2);
  stop();
});

test('overtake emits a lead event when first place changes', () => {
  const hub = getHub();
  hub.resetBoard();
  hub.ingest({ type: 'follow', user: user('21', 'first') });
  const seen = [];
  const stop = hub.subscribe((event) => { if (event.t === 'lead') seen.push(event); });
  hub.ingest({ type: 'share', user: user('22', 'second') });
  hub.ingest({ type: 'subscribe', user: user('22', 'second') });
  stop();
  assert.equal(seen.length, 1);
  assert.equal(String(seen[0].id), '22');
});

test('arena stays open and keeps scores until a manual reset', () => {
  const hub = getHub();
  hub.resetBoard();
  hub.ingest({ type: 'subscribe', user: user('31', 'champ') });
  const seen = [];
  const stop = hub.subscribe((event) => seen.push(event.t));
  const later = Date.now() + 10 * 60 * 1000;
  hub.tick(later);
  assert.equal(hub.showState().open, true);
  assert.equal(hub.showState().phase, 'open');
  assert.equal(hub.showState().endsAt, undefined);
  assert.equal(hub.showState().round, undefined);
  assert.equal(seen.includes('finale'), false);
  assert.equal(seen.includes('round_end'), false);
  assert.equal(seen.includes('round_start'), false);
  assert.equal(hub.snapshot().players.find((player) => player.id === '31').points, 8);
  hub.resetArena();
  assert.ok(seen.includes('arena_reset'));
  assert.equal(hub.snapshot().players.find((player) => player.id === '31').points, 0);
  assert.equal(hub.showState().open, true);
  stop();
});
