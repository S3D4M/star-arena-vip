(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const slotsEl = $('slots');
  const feed = $('feed');
  const players = new Map();
  const scoreDeltas = new Map();
  let eventTotal = 0;
  let soundEnabled = false;
  let source = null;
  let pollTimer = null;
  let lastSeq = 0;
  let reconnectTimer = null;
  let renderQueued = false;
  const seenSeq = new Set();
  let show = {
    open: true,
    phase: 'open',
    likeProgress: 0,
    likeGoal: 1000,
    fever: false,
    feverUntil: 0,
    frozenId: null,
    doubleId: null
  };
  let bannerTimer = null;
  const WELCOME_QUEUE_MAX = 4;
  const WELCOME_MS = 2500;
  const WELCOME_GAP_MS = 180;
  const WELCOME_REPEAT_MS = 20000;
  const welcomeQueue = [];
  const welcomeSeen = new Map();
  let welcomeBusy = false;
  let welcomeTimer = null;
  let welcomeOutTimer = null;
  let welcomeNextTimer = null;
  let lastResetBannerAt = 0;
  let localMediumFlip = 0;
  const DEFAULT_USERNAME = 'prnk911';
  const LEGACY_USERNAME = 'prank911';
  const USERNAME_STORAGE_KEY = 'star-arena-username';
  const AUTO_RETRY_MS = 12000;
  let autoConnectPaused = false;
  let liveConnected = false;
  let autoRetryTimer = null;
  let canvas = null;
  let ctx = null;
  const particles = [];
  let raf = 0;

  const clean = (value, max = 120) => String(value == null ? '' : value).slice(0, max);
  const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function pictureUrls(user) {
    const out = [];
    const push = (value) => {
      if (typeof value === 'string' && value && !out.includes(value)) out.push(value);
    };
    const remote = [];
    if (user && typeof user.pic === 'string' && /^https:\/\//i.test(user.pic)) remote.push(user.pic);
    if (user && Array.isArray(user.pics)) user.pics.forEach((pic) => { if (/^https:\/\//i.test(pic) && !remote.includes(pic)) remote.push(pic); });
    const canProxy = user && user.id != null && !(user.simulated && !remote.length);
    if (canProxy) {
      const ver = Number(user.picVer) || 0;
      const base = '/api/pic/' + encodeURIComponent(String(user.id));
      push(base + (ver ? '?v=' + ver : ''));
    }
    remote.forEach(push);
    return out;
  }

  function proxyRetryUrl(user) {
    if (!user || user.id == null) return '';
    const ver = Number(user.picVer) || 0;
    return '/api/pic/' + encodeURIComponent(String(user.id)) + '?retry=1' + (ver ? '&v=' + ver : '');
  }

  function makeAvatar(host, user) {
    const urls = pictureUrls(user);
    const letter = Array.from(clean(user?.name || user?.username || '؟', 40).trim())[0] || '؟';
    const picKey = urls.join('|');
    const existing = host.querySelector('img');
    if (existing && existing.dataset.picKey === picKey && (existing.dataset.picState === 'ok' || existing.dataset.picState === 'loading')) return;
    if (host.dataset.picKey === picKey && host.dataset.picState === 'ok' && existing) return;
    if (host.dataset.picKey !== picKey) host.dataset.picRetries = '0';
    host.dataset.picKey = picKey;
    host.dataset.picState = urls.length ? 'loading' : 'letter';
    host.textContent = letter;
    if (!urls.length) return;
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'eager';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.dataset.picKey = picKey;
    img.dataset.picState = 'loading';
    let step = 0;
    let retriedProxy = false;
    let retryTimer = 0;
    let chainRetries = Number(host.dataset.picRetries || 0);
    const showLetter = () => {
      if (host.contains(img)) img.remove();
      if (!host.querySelector('img')) host.textContent = letter;
      host.dataset.picState = 'letter';
    };
    const tryNext = () => {
      step += 1;
      if (step < urls.length) {
        img.src = urls[step];
        return;
      }
      img.dataset.picState = 'retry';
      showLetter();
      clearTimeout(retryTimer);
      if (chainRetries >= 2) return;
      host.dataset.picRetries = String(chainRetries + 1);
      retryTimer = setTimeout(() => {
        if (!host.isConnected) return;
        host.dataset.picKey = '';
        makeAvatar(host, user);
      }, 1400 + chainRetries * 1600);
    };
    img.onload = () => {
      if (!host.isConnected || host.dataset.picKey !== picKey) return;
      img.dataset.picState = 'ok';
      host.dataset.picState = 'ok';
      host.dataset.picRetries = '0';
      clearTimeout(retryTimer);
      host.textContent = '';
      host.appendChild(img);
    };
    img.onerror = () => {
      const current = img.getAttribute('src') || '';
      if (!retriedProxy && current.indexOf('/api/pic/') === 0) {
        retriedProxy = true;
        setTimeout(() => {
          if (host.dataset.picKey !== picKey) return;
          img.src = proxyRetryUrl(user) || urls[0];
        }, 380);
        return;
      }
      tryNext();
    };
    img.src = urls[0];
  }

  function ranked() {
    return [...players.values()]
      .sort((a, b) => (Number(b.points) || 0) - (Number(a.points) || 0) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  function cue(name) {
    if (soundEnabled) window.ArenaAudio?.cue(name);
  }

  function resizeCanvas() {
    canvas = $('fxCanvas');
    if (!canvas) return;
    const rect = $('app').getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    ctx = canvas.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function spawnCanvas(kind, count) {
    if (!ctx || reducedMotion()) return;
    const rect = $('app').getBoundingClientRect();
    const colors = {
      like: ['#ff8fbe', '#ffd0e4', '#ffe7a2'],
      gift: ['#ffd76e', '#fff1b8', '#f6ce72'],
      ice: ['#d8f4ff', '#9ad8ff', '#ffffff'],
      vip: ['#ffe7a0', '#ff8fbe', '#9ad8ff', '#ffffff'],
      fever: ['#ff7a4a', '#ffd76e', '#ff4d6d'],
      welcome: ['#ffe7a0', '#b8ffe6', '#ffffff']
    };
    const palette = colors[kind] || colors.gift;
    for (let i = 0; i < count; i++) {
      particles.push({
        x: rect.width * (0.2 + Math.random() * 0.6),
        y: kind === 'like' ? rect.height * 0.55 : rect.height * (0.25 + Math.random() * 0.35),
        vx: (Math.random() - 0.5) * (kind === 'vip' ? 4.2 : 2.2),
        vy: kind === 'like' ? -(1.4 + Math.random() * 2.2) : (Math.random() - 0.7) * 3.4,
        life: 1,
        decay: 0.012 + Math.random() * 0.016,
        size: kind === 'like' ? 7 + Math.random() * 6 : 2 + Math.random() * 3.5,
        color: palette[i % palette.length],
        heart: kind === 'like' && i % 2 === 0
      });
    }
    if (!raf) raf = requestAnimationFrame(drawParticles);
  }

  function drawParticles() {
    raf = 0;
    if (!ctx || !canvas) return;
    const rect = $('app').getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.heart ? -0.01 : 0.04;
      p.life -= p.decay;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      if (p.heart) {
        ctx.font = Math.round(p.size + 6) + 'px sans-serif';
        ctx.fillText('♥', p.x, p.y);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    if (particles.length) raf = requestAnimationFrame(drawParticles);
  }

  function floatMark(userId, className, text) {
    const layer = $('fxLayer');
    const card = userId ? slotsEl.querySelector('[data-user-id="' + CSS.escape(String(userId)) + '"]') : null;
    const host = card || $('leaderHero');
    if (!layer || !host) return;
    const rect = host.getBoundingClientRect();
    const app = $('app').getBoundingClientRect();
    const mark = document.createElement('span');
    mark.className = className;
    mark.textContent = text;
    mark.style.left = (rect.left - app.left + rect.width / 2) + 'px';
    mark.style.top = (rect.top - app.top + 10) + 'px';
    mark.style.setProperty('--dx', ((Math.random() * 24) - 12) + 'px');
    layer.appendChild(mark);
    setTimeout(() => mark.remove(), 1100);
  }

  function pulseCard(userId, className) {
    const card = userId ? slotsEl.querySelector('[data-user-id="' + CSS.escape(String(userId)) + '"]') : null;
    if (!card) return;
    card.classList.remove(className);
    void card.offsetWidth;
    card.classList.add(className);
    setTimeout(() => card.classList.remove(className), 1100);
  }

  function showBanner(text, kind) {
    const banner = $('showBanner');
    banner.textContent = text;
    banner.className = 'show-banner on' + (kind ? ' ' + kind : '');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { banner.className = 'show-banner'; }, 2600);
  }

  function flash(kind) {
    const veil = $(kind);
    if (!veil) return;
    veil.classList.remove('on');
    void veil.offsetWidth;
    veil.classList.add('on');
    setTimeout(() => veil.classList.remove('on'), kind === 'flashVeil' ? 560 : 1400);
  }

  function giftTier(event) {
    if (event.tier) return event.tier;
    const diamonds = Math.max(0, Number(event.diamonds) || 0);
    const count = Math.max(1, Number(event.count) || 1);
    const value = event.t === 'envelope' ? diamonds : diamonds * count;
    if (value >= 100) return 'big';
    if (value >= 10) return 'medium';
    return 'small';
  }

  function applyShow(next) {
    if (!next) return;
    show = { ...show, ...next };
    const goal = Math.max(1, Number(show.likeGoal) || 1000);
    const progress = Math.max(0, Number(show.likeProgress) || 0);
    const pct = Math.min(100, (progress / goal) * 100);
    $('likeGoalFill').style.width = pct + '%';
    $('likeGoalText').textContent = progress.toLocaleString('ar') + ' / ' + goal.toLocaleString('ar');
    $('likeGoalBar').setAttribute('aria-valuemax', String(goal));
    $('likeGoalBar').setAttribute('aria-valuenow', String(progress));
    $('likeGoalLabel').textContent = show.fever ? 'وضع الحمى ×٢' : 'هدف الإعجابات';
    $('app').classList.toggle('fever-on', !!show.fever);
    $('openTag').textContent = 'بث مفتوح';
    $('freezeVeil').classList.toggle('on', !!show.frozenId);
  }

  function enqueueWelcome(event) {
    if (!event) return;
    const id = event.id != null ? String(event.id) : '';
    const at = Date.now();
    if (id) {
      const prev = welcomeSeen.get(id);
      if (prev != null && at - prev < WELCOME_REPEAT_MS) return;
      if (welcomeQueue.some((entry) => String(entry.id) === id)) return;
    }
    welcomeQueue.push(event);
    while (welcomeQueue.length > WELCOME_QUEUE_MAX) welcomeQueue.shift();
    pumpWelcome();
  }

  function hideWelcome() {
    const toast = $('welcomeToast');
    if (!toast) return;
    toast.classList.remove('in');
    toast.classList.add('out');
    clearTimeout(welcomeOutTimer);
    welcomeOutTimer = setTimeout(() => {
      toast.classList.remove('on', 'out');
      toast.hidden = true;
    }, 420);
  }

  function showWelcome(event) {
    const toast = $('welcomeToast');
    if (!toast) return;
    const name = clean(event.name || event.username || 'نجم', 28);
    makeAvatar($('welcomeAvatar'), event);
    $('welcomeTitle').textContent = 'أهلاً بك يا ' + name + ' ✨';
    toast.hidden = false;
    toast.classList.remove('out');
    toast.classList.add('on', 'in');
    cue('welcome');
    spawnCanvas('welcome', 10);
    if (event.id != null) welcomeSeen.set(String(event.id), Date.now());
  }

  function pumpWelcome() {
    if (welcomeBusy || !welcomeQueue.length) return;
    welcomeBusy = true;
    const event = welcomeQueue.shift();
    showWelcome(event);
    clearTimeout(welcomeTimer);
    clearTimeout(welcomeNextTimer);
    welcomeTimer = setTimeout(() => { hideWelcome(); }, Math.max(1600, WELCOME_MS - 420));
    welcomeNextTimer = setTimeout(() => {
      welcomeBusy = false;
      pumpWelcome();
    }, WELCOME_MS + WELCOME_GAP_MS);
  }

  function announceReset() {
    const at = Date.now();
    if (at - lastResetBannerAt < 900) return;
    lastResetBannerAt = at;
    cue('reset');
    showBanner('تم تصفير الساحة', 'vip');
  }

  function renderLeader(list) {
    const host = $('leaderHero');
    const leader = list[0] || null;
    host.replaceChildren();
    const crown = document.createElement('span');
    crown.className = 'leader-crown';
    crown.textContent = '👑';
    const av = document.createElement('div');
    av.className = 'leader-avatar';
    if (leader) makeAvatar(av, leader); else av.textContent = '★';
    const copy = document.createElement('div');
    copy.className = 'leader-copy';
    copy.innerHTML = '<div class="leader-label"></div><div class="leader-name"></div><div class="leader-handle"></div>';
    copy.children[0].textContent = leader ? 'المتصدر الآن' : 'بانتظار المتصدر';
    copy.children[1].textContent = leader ? clean(leader.name || leader.username, 45) : 'أول من يجمع نقاط يتصدر هنا';
    copy.children[2].textContent = leader && leader.username ? '@' + clean(leader.username, 40) : '—';
    const pts = document.createElement('div');
    pts.className = 'leader-points';
    const strong = document.createElement('strong');
    strong.textContent = (leader ? Number(leader.points) || 0 : 0).toLocaleString('ar');
    const unit = document.createElement('span');
    unit.textContent = 'نقطة';
    pts.append(strong, unit);
    host.append(crown, av, copy, pts);
  }

  function renderRanking(list) {
    const root = $('rankList');
    root.replaceChildren();
    const top = list.slice(0, 3);
    if (!top.length) {
      const empty = document.createElement('span');
      empty.className = 'rank-item rank-empty';
      empty.textContent = 'بانتظار أول نقاط…';
      root.appendChild(empty);
      return;
    }
    top.forEach((user, index) => {
      const el = document.createElement('span');
      el.className = 'rank-item rank-place-' + (index + 1);
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = ['🥇', '🥈', '🥉'][index];
      const name = document.createElement('span');
      name.className = 'rank-name';
      name.textContent = clean(user.name || user.username, 14) || 'مشارك';
      const pts = document.createElement('span');
      pts.className = 'pts';
      pts.textContent = (Number(user.points) || 0).toLocaleString('ar') + ' نقطة';
      el.append(num, name, pts);
      root.appendChild(el);
    });
  }

  function render() {
    const list = ranked();
    const visible = list.slice(0, 8);
    renderLeader(visible);
    renderRanking(visible);
    slotsEl.replaceChildren();
    let occupied = 0;
    for (let i = 0; i < 8; i++) {
      const user = visible[i];
      const card = document.createElement('article');
      card.className = 'slot';
      const num = document.createElement('span');
      num.className = 'slot-index';
      num.textContent = String(i + 1).padStart(2, '0');
      card.appendChild(num);
      if (!user) {
        card.classList.add('empty-slot');
        const badge = document.createElement('span');
        badge.className = 'slot-badge';
        badge.textContent = 'متاح';
        const av = document.createElement('div');
        av.className = 'avatar';
        av.textContent = '＋';
        const label = document.createElement('div');
        label.className = 'slot-name';
        label.textContent = 'مقعد شاغر';
        const hint = document.createElement('div');
        hint.className = 'slot-empty';
        hint.textContent = 'بانتظار نجم';
        card.append(badge, av, label, hint);
      } else {
        occupied += 1;
        card.dataset.userId = String(user.id);
        card.classList.add(user.status === 'participating' ? 'status-participating' : 'status-new');
        if (show.frozenId && String(show.frozenId) === String(user.id)) card.classList.add('is-frozen');
        if (show.doubleId && String(show.doubleId) === String(user.id)) card.classList.add('double-aura');
        const badge = document.createElement('span');
        badge.className = 'slot-badge';
        if (i === 0 && (Number(user.points) || 0) > 0) {
          card.classList.add('is-leader');
          badge.textContent = '👑 متصدر';
        } else badge.textContent = user.status === 'participating' ? 'يشارك' : 'جديد';
        const av = document.createElement('div');
        av.className = 'avatar';
        makeAvatar(av, user);
        const label = document.createElement('div');
        label.className = 'slot-name';
        label.textContent = clean(user.name || user.username, 45) || 'مشارك';
        const handle = document.createElement('div');
        handle.className = 'slot-handle';
        handle.textContent = user.username ? '@' + clean(user.username, 40) : '—';
        const pts = document.createElement('div');
        pts.className = 'slot-pts';
        const score = Math.max(0, Number(user.points) || 0);
        pts.innerHTML = '<span class="slot-pts-icon">✦</span><strong class="slot-pts-value"></strong><span class="slot-pts-unit">نقطة</span>';
        pts.querySelector('.slot-pts-value').textContent = score.toLocaleString('ar');
        pts.style.direction = 'ltr';
        const delta = scoreDeltas.get(String(user.id));
        if (delta) {
          scoreDeltas.delete(String(user.id));
          const floatEl = document.createElement('span');
          floatEl.className = 'score-delta';
          floatEl.textContent = '+' + delta.toLocaleString('ar');
          card.appendChild(floatEl);
          setTimeout(() => floatEl.remove(), 1200);
        }
        card.append(badge, av, label, handle, pts);
      }
      slotsEl.appendChild(card);
    }
    $('slotCount').textContent = occupied.toLocaleString('ar');
    $('waitingCount').textContent = Math.max(0, list.length - 8).toLocaleString('ar') + ' بانتظار الدور';
    $('participants').textContent = occupied ? 'نجوم الساحة' : 'المشاركون';
    $('stageMessage').textContent = show.fever ? 'وضع الحمى · النقاط ×٢' : (occupied ? 'الساحة تنبض بمشاركة النجوم' : 'المنافسة على وشك أن تبدأ');
  }

  function detailFor(event) {
    if (event.t === 'join') return 'انضمّ إلى الساحة';
    if (event.t === 'chat') return 'علّق: ' + clean(event.text || '', 180);
    if (event.t === 'emote') return clean(event.text || 'أرسل ملصق', 180);
    if (event.t === 'question') return 'سأل: ' + clean(event.text || '', 180);
    if (event.t === 'gift') return 'أرسل ' + clean(event.gift || 'هدية', 45) + ' ×' + (Number(event.count) || 1).toLocaleString('ar') + ' · ' + (Number(event.diamonds) || 0).toLocaleString('ar') + ' ماسة';
    if (event.t === 'like') return 'إعجابات وصلت ×' + (Number(event.count) || 1).toLocaleString('ar');
    if (event.t === 'follow') return 'بدأ بمتابعة الحساب';
    if (event.t === 'share') return 'شارك البث';
    if (event.t === 'subscribe') return clean(event.text || 'اشترك في الحساب', 180);
    if (event.t === 'envelope') return 'أرسل صندوق كنز · ' + (Number(event.diamonds) || 0).toLocaleString('ar') + ' ماسة';
    if (event.t === 'lead') return 'انتزع الصدارة';
    if (event.t === 'fever') return 'وضع الحمى بدأ';
    if (event.t === 'arena_reset') return 'تم تصفير الساحة';
    return event.t;
  }

  function addFeed(event) {
    feed.querySelector('.feed-empty')?.remove();
    const row = document.createElement('article');
    row.className = 'event event-' + event.t;
    const av = document.createElement('div');
    av.className = 'avatar small';
    makeAvatar(av, event);
    const main = document.createElement('div');
    main.className = 'event-main';
    const line = document.createElement('div');
    line.className = 'event-line';
    const name = document.createElement('span');
    name.className = 'event-name';
    name.textContent = clean(event.name || event.username || 'الساحة', 60);
    const time = document.createElement('time');
    time.className = 'event-time';
    time.textContent = new Intl.DateTimeFormat('ar', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date());
    const text = document.createElement('div');
    text.className = 'event-detail';
    text.textContent = (event.simulated ? 'اختبار — ' : '') + detailFor(event);
    line.append(name, time);
    main.append(line, text);
    row.append(av, main);
    feed.prepend(row);
    eventTotal += 1;
    $('eventCount').textContent = eventTotal.toLocaleString('ar') + ' حدث';
    while (feed.children.length > 36) feed.lastElementChild.remove();
    $('tickerMain').textContent = (event.simulated ? 'اختبار · ' : '') + clean(event.name || event.username || 'الساحة', 40) + ' · ' + detailFor(event);
    $('tickerSub').textContent = event.username ? '@' + clean(event.username, 40) : 'أحدث تفاعل في الساحة';
    if ($('tickerAvatar')) makeAvatar($('tickerAvatar'), event);
    const cheer = {
      join: 'وصل نجم جديد للساحة',
      chat: 'تعليق جديد في الساحة',
      like: 'إعجابات وصلت الصدارة',
      gift: 'هدية وصلت الساحة',
      follow: 'متابعة جديدة',
      share: 'مشاركة وصلت الصدارة',
      subscribe: 'اشتراك جديد',
      envelope: 'صندوق كنز في الساحة',
      emote: 'ملصق جديد',
      question: 'سؤال من الجمهور',
      lead: 'الصدارة تغيّرت',
      fever: 'وضع الحمى · النقاط مضاعفة',
      arena_reset: 'الساحة صُفّرت'
    };
    if (cheer[event.t]) $('cheerText').textContent = cheer[event.t];
  }

  function playEventFx(event) {
    const id = event.id;
    if (event.t === 'like') {
      cue('like');
      pulseCard(id, 'like-spark');
      floatMark(id, 'fx-heart', '♥');
      floatMark(id, 'fx-spark', '✦');
      spawnCanvas('like', 10);
      return;
    }
    if (event.t === 'chat' || event.t === 'emote' || event.t === 'question') {
      cue(event.t === 'chat' ? 'chat' : event.t);
      pulseCard(id, 'chat-pulse');
      floatMark(id, 'fx-speech', '💬');
      return;
    }
    if (event.t === 'follow' || event.t === 'share' || event.t === 'subscribe') {
      cue(event.t);
      pulseCard(id, event.t === 'share' ? 'share-burst' : 'follow-burst');
      floatMark(id, 'fx-badge', event.t === 'share' ? '↗' : '★');
      spawnCanvas('gift', 8);
      return;
    }
    if (event.t === 'join') {
      pulseCard(id, 'follow-burst');
      enqueueWelcome(event);
      return;
    }
    if (event.t === 'gift' || event.t === 'envelope') {
      const tier = giftTier(event);
      if (tier === 'big') {
        cue('giftBig');
        pulseCard(id, 'gift-big');
        flash('flashVeil');
        flash('spotlightVeil');
        showBanner('هدية VIP · ' + clean(event.name || event.username || 'نجم', 24), 'vip');
        spawnCanvas('vip', 42);
      } else if (tier === 'medium') {
        const freeze = event.effect === 'freeze' || (!event.effect && localMediumFlip % 2 === 1);
        cue(freeze ? 'freeze' : 'double');
        pulseCard(id, 'gift-medium');
        if (freeze) {
          flash('freezeVeil');
          showBanner('تجميد المتصدر', 'lead');
          spawnCanvas('ice', 22);
        } else {
          showBanner('هالة ذهبية ×٢', 'vip');
          spawnCanvas('gift', 18);
        }
      } else {
        cue('giftSmall');
        pulseCard(id, 'gift-small');
        floatMark(id, 'fx-spark', '✦');
        spawnCanvas('gift', 12);
      }
    }
  }

  function admit(event) {
    if (!event || event.id == null) return;
    const id = String(event.id);
    const prev = players.get(id) || {
      id,
      username: event.username || '',
      name: event.name || event.username || 'مشاهد',
      pic: '',
      pics: [],
      picVer: 0,
      simulated: event.simulated === true,
      points: 0,
      status: 'new',
      createdAt: Date.now()
    };
    if (event.username) prev.username = event.username;
    if (event.name) prev.name = event.name;
    if (event.pic) prev.pic = event.pic;
    if (Array.isArray(event.pics) && event.pics.length) prev.pics = event.pics;
    if (event.picVer != null) prev.picVer = Number(event.picVer) || prev.picVer || 0;
    if (event.simulated === true) prev.simulated = true;
    else if (event.simulated === false) prev.simulated = false;
    const old = Number(prev.points) || 0;
    if (event.totalPoints != null && Number.isFinite(Number(event.totalPoints))) prev.points = Number(event.totalPoints);
    if (prev.points > old) scoreDeltas.set(id, (scoreDeltas.get(id) || 0) + (prev.points - old));
    if (event.t !== 'join') prev.status = 'participating';
    prev.updatedAt = Date.now();
    players.set(id, prev);
    if (players.size > 200) {
      const drop = ranked().at(-1);
      if (drop) players.delete(String(drop.id));
    }
  }

  function applySnapshot(snap) {
    if (!snap) return;
    players.clear();
    for (const player of snap.players || []) players.set(String(player.id), { ...player });
    if (snap.status) applyStatus(snap.status);
    if (snap.viewers != null) setViewers(snap.viewers);
    if (snap.username) {
      $('brandSub').textContent = 'سباق الصدارة · @' + snap.username;
      if (!$('usernameInput').value) $('usernameInput').value = snap.username;
    }
    if (snap.seq) lastSeq = Math.max(lastSeq, Number(snap.seq) || 0);
    if (snap.show) applyShow(snap.show);
    scheduleRender();
  }

  function applyStatus(status) {
    const live = status.live === true;
    liveConnected = live;
    $('liveState').dataset.live = live ? 'true' : 'false';
    if (live) $('liveState').textContent = 'متصل';
    else if (autoConnectPaused || status.paused) $('liveState').textContent = 'غير متصل';
    else if (/بانتظار|إعادة المحاولة|جارٍ الاتصال|انتظار|تعذّر الاتصال/.test(status.message || '')) $('liveState').textContent = 'انتظار البث';
    else $('liveState').textContent = 'غير متصل';
    $('setupStatus').textContent = status.message || (live ? 'متصل' : 'غير متصل');
    if (status.username) $('brandSub').textContent = 'سباق الصدارة · @' + status.username;
  }

  function setViewers(n) {
    const value = Number(n);
    if (!Number.isFinite(value) || value < 0) return;
    $('viewerCount').textContent = 'مشاهدون ' + value.toLocaleString('ar');
  }

  function processEvent(event) {
    if (!event || !event.t) return;
    if (event.seq) {
      if (seenSeq.has(event.seq)) return;
      seenSeq.add(event.seq);
      if (seenSeq.size > 300) seenSeq.delete(seenSeq.values().next().value);
      lastSeq = Math.max(lastSeq, Number(event.seq) || 0);
    }
    if (event.show) applyShow(event.show);
    if (event.t === 'snapshot') { applySnapshot(event); return; }
    if (event.t === 'status') { applyStatus(event); return; }
    if (event.t === 'viewers' || event.t === 'roomUser') { setViewers(event.n ?? event.totalUser ?? event.total); return; }
    if (event.t === 'lead') {
      admit(event);
      addFeed(event);
      cue('lead');
      showBanner('الصدارة انتقلت إلى ' + clean(event.name || event.username || 'نجم', 24), 'lead');
      $('leaderHero').classList.remove('leader-changed');
      void $('leaderHero').offsetWidth;
      $('leaderHero').classList.add('leader-changed');
      spawnCanvas('gift', 16);
      scheduleRender();
      return;
    }
    if (event.t === 'fever') {
      addFeed(event);
      cue('fever');
      showBanner('وضع الحمى · النقاط ×٢', 'fever');
      spawnCanvas('fever', 28);
      applyShow({ fever: true, feverUntil: event.feverUntil, likeProgress: event.likeProgress, likeGoal: event.likeGoal });
      return;
    }
    if (event.t === 'arena_reset') {
      players.forEach((player) => {
        player.points = 0;
        player.status = 'new';
      });
      scoreDeltas.clear();
      addFeed(event);
      announceReset();
      scheduleRender();
      return;
    }
    if (!['join', 'chat', 'like', 'gift', 'follow', 'share', 'subscribe', 'emote', 'envelope', 'question'].includes(event.t)) return;
    admit(event);
    addFeed(event);
    scheduleRender();
    requestAnimationFrame(() => playEventFx(event));
  }

  function stopStreams() {
    if (source) { try { source.close(); } catch {} source = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      try {
        const response = await fetch('/api/events?since=' + lastSeq, { cache: 'no-store' });
        const data = await response.json();
        if (data.snapshot) applySnapshot(data.snapshot);
        for (const event of data.events || []) processEvent(event);
      } catch {
        $('liveState').textContent = 'إعادة الاتصال…';
      }
    }, 1200);
  }

  function connectStream() {
    stopStreams();
    if (!window.EventSource) { startPolling(); return; }
    try {
      source = new EventSource('/api/stream');
    } catch {
      startPolling();
      return;
    }
    source.onmessage = (message) => {
      try { processEvent(JSON.parse(message.data)); } catch {}
    };
    source.onerror = () => {
      $('liveState').dataset.live = 'false';
      if ($('liveState').textContent === 'متصل بالبث') $('liveState').textContent = 'إعادة الاتصال…';
      stopStreams();
      startPolling();
      reconnectTimer = setTimeout(connectStream, 2500);
    };
  }

  async function refreshStatus() {
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      const data = await response.json();
      if (data.snapshot) applySnapshot(data.snapshot);
      if (data.live) liveConnected = true;
      if (data.username && !$('usernameInput').value) $('usernameInput').value = data.username;
    } catch {}
  }

  function clientCleanUsername(value) {
    return String(value || '')
      .trim()
      .replace(/^@+/, '')
      .replace(/^https?:\/\/(www\.)?tiktok\.com\/@/i, '')
      .replace(/\/live.*$/i, '')
      .replace(/[/?#].*$/, '')
      .slice(0, 64);
  }

  function clientValidUsername(value) {
    return /^[A-Za-z0-9._]{2,64}$/.test(clientCleanUsername(value));
  }

  function migrateClientUsername(value) {
    const cleaned = clientCleanUsername(value);
    if (cleaned.toLowerCase() === LEGACY_USERNAME) return DEFAULT_USERNAME;
    return cleaned;
  }

  function readSavedUsername() {
    try {
      const raw = localStorage.getItem(USERNAME_STORAGE_KEY) || '';
      const migrated = migrateClientUsername(raw);
      if (migrated && migrated !== clientCleanUsername(raw)) {
        localStorage.setItem(USERNAME_STORAGE_KEY, migrated);
      }
      return migrated;
    } catch {
      return '';
    }
  }

  function persistUsername(username) {
    try { localStorage.setItem(USERNAME_STORAGE_KEY, username); } catch {}
  }

  function resolvePageUsername() {
    const query = migrateClientUsername(new URLSearchParams(window.location.search).get('user') || '');
    if (clientValidUsername(query)) return query;
    readSavedUsername();
    return DEFAULT_USERNAME;
  }

  function stopAutoRetry() {
    if (autoRetryTimer) {
      clearInterval(autoRetryTimer);
      autoRetryTimer = null;
    }
  }

  function startAutoRetry() {
    if (autoRetryTimer || autoConnectPaused) return;
    autoRetryTimer = setInterval(() => {
      if (autoConnectPaused || liveConnected) return;
      connectLive({ fromAuto: true });
    }, AUTO_RETRY_MS);
  }

  async function connectLive(options) {
    const fromAuto = !!(options && options.fromAuto);
    if (!fromAuto) autoConnectPaused = false;
    if (autoConnectPaused) return;
    const typed = migrateClientUsername($('usernameInput').value);
    const username = clientValidUsername(typed) ? typed : resolvePageUsername();
    $('usernameInput').value = username;
    persistUsername(username);
    if (!fromAuto) $('setupStatus').textContent = 'جارٍ الاتصال…';
    else if (!$('setupStatus').textContent || $('setupStatus').textContent === 'غير متصل') {
      $('setupStatus').textContent = 'جارٍ الاتصال ببث @' + username + '…';
    }
    try {
      const response = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username })
      });
      const data = await response.json();
      liveConnected = data.live === true;
      $('setupStatus').textContent = data.message || data.error || 'تم إرسال طلب الاتصال';
      if (data.username) $('brandSub').textContent = 'سباق الصدارة · @' + data.username;
      if (liveConnected) $('liveState').textContent = 'متصل';
      else if (!autoConnectPaused) $('liveState').textContent = 'انتظار البث';
      if (!autoConnectPaused) startAutoRetry();
    } catch {
      $('setupStatus').textContent = 'تعذّر طلب الاتصال — إعادة المحاولة تلقائياً';
      $('liveState').textContent = 'انتظار البث';
      if (!autoConnectPaused) startAutoRetry();
    }
  }

  async function disconnectLive() {
    autoConnectPaused = true;
    liveConnected = false;
    stopAutoRetry();
    try {
      const response = await fetch('/api/disconnect', { method: 'POST' });
      const data = await response.json();
      $('setupStatus').textContent = data.message || 'تم القطع';
      $('liveState').dataset.live = 'false';
      $('liveState').textContent = 'غير متصل';
    } catch {
      $('setupStatus').textContent = 'تعذّر قطع الاتصال';
    }
  }

  async function resetArena() {
    players.forEach((player) => { player.points = 0; player.status = 'new'; });
    scoreDeltas.clear();
    announceReset();
    scheduleRender();
    try {
      const response = await fetch('/api/round', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset' })
      });
      const data = await response.json();
      if (data.snapshot) applySnapshot(data.snapshot);
      else if (data.show) applyShow(data.show);
      players.forEach((player) => { player.points = 0; player.status = 'new'; });
      scoreDeltas.clear();
      scheduleRender();
    } catch {
      $('setupStatus').textContent = 'تعذّر تصفير الساحة';
    }
  }

  const samples = {
    join: { t: 'join', id: 'test-join', username: 'join_star', name: 'نجم الانضمام' },
    chat: { t: 'chat', id: 'test-chat', username: 'chat_star', name: 'نجم التعليق', text: 'تعليق تجريبي' },
    like: { t: 'like', id: 'test-like', username: 'like_star', name: 'نجم الإعجاب', count: 5, likeCount: 5, totalLikeCount: 800 },
    gift: { t: 'gift', id: 'test-gift', username: 'gift_star', name: 'نجم الهدية', gift: 'وردة', giftName: 'وردة', count: 1, diamonds: 1, diamondCount: 1, giftType: 1, repeatEnd: 1, repeatCount: 1 },
    giftSmall: { t: 'gift', id: 'test-gift-s', username: 'gift_small', name: 'هدية صغيرة', gift: 'وردة', count: 1, diamonds: 1 },
    giftMedium: { t: 'gift', id: 'test-gift-m', username: 'gift_medium', name: 'هدية متوسطة', gift: 'أسد', count: 1, diamonds: 25 },
    giftBig: { t: 'gift', id: 'test-gift-b', username: 'gift_big', name: 'هدية كبيرة', gift: 'أسطورة', count: 1, diamonds: 150 },
    follow: { t: 'follow', id: 'test-follow', username: 'follow_star', name: 'نجم المتابعة' },
    share: { t: 'share', id: 'test-share', username: 'share_star', name: 'نجم المشاركة' },
    subscribe: { t: 'subscribe', id: 'test-sub', username: 'sub_star', name: 'نجم الاشتراك', text: 'اشتراك · 1 شهر' },
    emote: { t: 'emote', id: 'test-emote', username: 'emote_star', name: 'نجم الملصق', text: 'أرسل ملصق' },
    envelope: { t: 'envelope', id: 'test-box', username: 'box_star', name: 'نجم الصندوق', diamonds: 15 },
    question: { t: 'question', id: 'test-q', username: 'q_star', name: 'نجم السؤال', text: 'من المتصدر؟' },
    viewers: { t: 'viewers', n: 128 },
    fever: { t: 'fever', likeProgress: 0, likeGoal: 1250, feverUntil: Date.now() + 20000 }
  };

  function localPoints(kind, sample) {
    if (kind === 'like') return 5;
    if (kind === 'gift' || kind === 'giftSmall') return 1;
    if (kind === 'giftMedium') return 25;
    if (kind === 'giftBig') return 150;
    if (kind === 'follow') return 2;
    if (kind === 'share') return 3;
    if (kind === 'subscribe') return 8;
    if (kind === 'envelope') return 15;
    if (kind === 'join' || kind === 'viewers' || kind === 'fever') return 0;
    return 1;
  }

  function runLocalSample(kind) {
    const sample = { ...samples[kind], simulated: true };
    if (kind === 'join') sample.id = 'test-join-' + Date.now();
    if (kind === 'like') {
      show.likeProgress += 5;
      if (show.likeProgress >= show.likeGoal) {
        show.likeProgress = 0;
        show.likeGoal = Math.min(3000, show.likeGoal + 250);
        processEvent({ t: 'fever', simulated: true, likeProgress: 0, likeGoal: show.likeGoal, feverUntil: Date.now() + 20000 });
      }
      applyShow(show);
    }
    if (kind === 'giftMedium' || kind === 'envelope') {
      localMediumFlip += 1;
      const leader = ranked()[0];
      if (leader && String(leader.id) !== String(sample.id) && localMediumFlip % 2 === 1) {
        sample.effect = 'freeze';
        sample.tier = 'medium';
        show.frozenId = String(leader.id);
        applyShow(show);
        setTimeout(() => { show.frozenId = null; applyShow(show); scheduleRender(); }, 10000);
      } else {
        sample.effect = 'double';
        sample.tier = 'medium';
        show.doubleId = String(sample.id);
        applyShow(show);
        setTimeout(() => { show.doubleId = null; applyShow(show); scheduleRender(); }, 15000);
      }
    }
    if (kind === 'giftBig') sample.tier = 'big';
    if (kind === 'gift' || kind === 'giftSmall') sample.tier = 'small';
    if (kind !== 'viewers' && kind !== 'fever' && sample.id) {
      const prev = players.get(String(sample.id));
      const add = localPoints(kind, sample);
      const mult = (show.fever ? 2 : 1) * (show.doubleId && String(show.doubleId) === String(sample.id) ? 2 : 1);
      const frozen = show.frozenId && String(show.frozenId) === String(sample.id);
      sample.totalPoints = (prev ? Number(prev.points) || 0 : 0) + (frozen ? 0 : add * Math.min(4, mult));
    }
    processEvent(sample);
  }

  const grid = $('testGrid');
  [
    ['join', 'انضمام'], ['chat', 'تعليق'], ['like', 'إعجاب'], ['giftSmall', 'هدية صغيرة'],
    ['giftMedium', 'هدية متوسطة'], ['giftBig', 'هدية كبيرة'], ['follow', 'متابعة'], ['share', 'مشاركة'],
    ['subscribe', 'اشتراك'], ['emote', 'ملصق'], ['envelope', 'صندوق'], ['question', 'سؤال'],
    ['viewers', 'مشاهدون'], ['fever', 'حمى'], ['all', 'الكل']
  ].forEach(([kind, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      if (kind === 'all') Object.keys(samples).forEach((key, index) => setTimeout(() => runLocalSample(key), index * 180));
      else runLocalSample(kind);
    });
    grid.appendChild(button);
  });

  function updateSound() {
    $('soundCard').classList.toggle('sound-enabled', soundEnabled);
    $('soundBtn').textContent = soundEnabled ? 'تشغيل' : 'إيقاف';
    $('soundBtn').setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
    $('soundBtn').setAttribute('aria-label', soundEnabled ? 'إيقاف المؤثرات الصوتية' : 'تشغيل المؤثرات الصوتية');
    $('soundLabel').textContent = soundEnabled ? 'الصوت يعمل' : 'الصوت مغلق';
    window.ArenaAudio?.setEnabled(soundEnabled);
  }

  async function unlockAudio() {
    try { await window.ArenaAudio?.unlock(); } catch {}
  }

  $('soundBtn').addEventListener('click', async () => {
    await unlockAudio();
    soundEnabled = !soundEnabled;
    updateSound();
    if (soundEnabled) window.ArenaAudio?.cue('tap');
  });

  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('touchend', unlockAudio, { passive: true });

  $('setupFab').addEventListener('click', () => $('setupPanel').classList.add('open'));
  $('closeSetupBtn').addEventListener('click', () => $('setupPanel').classList.remove('open'));
  $('setupPanel').addEventListener('click', (event) => { if (event.target === $('setupPanel')) $('setupPanel').classList.remove('open'); });
  $('connectBtn').addEventListener('click', connectLive);
  $('disconnectBtn').addEventListener('click', disconnectLive);
  $('usernameInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') connectLive(); });
  $('resetArenaBtn').addEventListener('click', resetArena);

  const pageUsername = resolvePageUsername();
  $('usernameInput').value = pageUsername;
  persistUsername(pageUsername);
  window.addEventListener('pageshow', () => {
    const migrated = migrateClientUsername($('usernameInput').value);
    if (clientValidUsername(migrated)) {
      $('usernameInput').value = migrated;
      persistUsername(migrated);
    }
  });

  $('fsBtn').addEventListener('click', async () => {
    const root = document.documentElement;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (root.requestFullscreen) await root.requestFullscreen();
      else $('setupPanel').classList.add('open');
    } catch {
      $('setupPanel').classList.add('open');
    }
  });

  window.addEventListener('resize', resizeCanvas);
  document.addEventListener('gesturestart', (event) => event.preventDefault());
  resizeCanvas();
  applyShow(show);
  render();
  updateSound();
  connectStream();
  refreshStatus();
  connectLive({ fromAuto: true });
})();
