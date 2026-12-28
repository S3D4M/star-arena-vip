(() => {
  let ctx = null;
  let enabled = false;
  let unlocked = false;

  function context() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    return ctx;
  }

  async function unlock() {
    const audio = context();
    if (!audio) return false;
    try {
      if (audio.state === 'suspended') await audio.resume();
      const buffer = audio.createBuffer(1, 1, 22050);
      const src = audio.createBufferSource();
      src.buffer = buffer;
      src.connect(audio.destination);
      src.start(0);
      unlocked = audio.state === 'running';
    } catch {
      unlocked = false;
    }
    return unlocked;
  }

  function envGain(audio, t0, dur, vol) {
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    gain.connect(audio.destination);
    return gain;
  }

  function tone(freq, delay, dur, type, vol, slideTo) {
    const audio = context();
    if (!audio || !enabled || !unlocked) return;
    const t0 = audio.currentTime + delay;
    const osc = audio.createOscillator();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), t0 + dur);
    osc.connect(envGain(audio, t0, dur, vol || 0.08));
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function noise(delay, dur, vol, hpFreq) {
    const audio = context();
    if (!audio || !enabled || !unlocked) return;
    const t0 = audio.currentTime + delay;
    const length = Math.max(1, Math.floor(audio.sampleRate * dur));
    const buffer = audio.createBuffer(1, length, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const src = audio.createBufferSource();
    src.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = hpFreq || 800;
    src.connect(filter);
    filter.connect(envGain(audio, t0, dur, vol || 0.05));
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  const cues = {
    tap: () => tone(660, 0, 0.07, 'triangle', 0.05),
    like: () => { tone(1320, 0, 0.05, 'sine', 0.07); tone(1760, 0.03, 0.06, 'triangle', 0.04); },
    chat: () => { tone(880, 0, 0.07, 'sine', 0.045); tone(1174, 0.05, 0.09, 'sine', 0.035); },
    emote: () => { tone(988, 0, 0.06, 'triangle', 0.04); tone(1318, 0.04, 0.08, 'sine', 0.03); },
    question: () => { tone(740, 0, 0.08, 'sine', 0.04); tone(988, 0.06, 0.1, 'triangle', 0.035); },
    join: () => { tone(523, 0, 0.1, 'sine', 0.06); tone(784, 0.07, 0.14, 'sine', 0.05); },
    follow: () => { tone(659, 0, 0.1, 'triangle', 0.06); tone(880, 0.08, 0.12, 'triangle', 0.055); tone(1174, 0.16, 0.16, 'sine', 0.045); },
    share: () => { tone(587, 0, 0.09, 'sine', 0.055); tone(784, 0.07, 0.1, 'sine', 0.05); tone(988, 0.14, 0.14, 'triangle', 0.045); },
    subscribe: () => { tone(440, 0, 0.1, 'sine', 0.06); tone(659, 0.08, 0.12, 'sine', 0.055); tone(880, 0.16, 0.16, 'triangle', 0.05); },
    gift: () => cues.giftSmall(),
    giftSmall: () => { tone(987, 0, 0.08, 'sine', 0.06); tone(1318, 0.05, 0.1, 'triangle', 0.05); tone(1760, 0.1, 0.12, 'sine', 0.04); },
    giftMedium: () => { noise(0, 0.18, 0.05, 400); tone(220, 0, 0.16, 'sawtooth', 0.04, 880); tone(1480, 0.08, 0.12, 'sine', 0.05); },
    freeze: () => { noise(0, 0.22, 0.045, 1800); tone(1860, 0, 0.18, 'sine', 0.05, 920); tone(2400, 0.06, 0.16, 'triangle', 0.035); },
    double: () => { tone(330, 0, 0.12, 'sawtooth', 0.045, 990); tone(660, 0.08, 0.14, 'triangle', 0.06); tone(1320, 0.16, 0.16, 'sine', 0.05); },
    giftBig: () => {
      tone(196, 0, 0.18, 'sawtooth', 0.05);
      tone(247, 0.08, 0.18, 'sawtooth', 0.05);
      tone(330, 0.16, 0.22, 'triangle', 0.06);
      tone(392, 0.26, 0.24, 'triangle', 0.06);
      tone(523, 0.38, 0.32, 'sine', 0.07);
      tone(784, 0.5, 0.36, 'sine', 0.05);
    },
    vip: () => cues.giftBig(),
    envelope: () => cues.giftMedium(),
    lead: () => { tone(523, 0, 0.1, 'square', 0.035); tone(784, 0.08, 0.12, 'triangle', 0.06); tone(1046, 0.18, 0.22, 'sine', 0.07); },
    fever: () => { tone(220, 0, 0.16, 'sawtooth', 0.04, 440); tone(440, 0.1, 0.16, 'triangle', 0.06); tone(880, 0.2, 0.2, 'sine', 0.06); tone(1174, 0.32, 0.22, 'sine', 0.05); },
    finale: () => { tone(740, 0, 0.08, 'square', 0.04); tone(740, 0.12, 0.08, 'square', 0.045); },
    tick: () => tone(920, 0, 0.05, 'square', 0.035),
    tickHot: () => { tone(1100, 0, 0.06, 'square', 0.05); tone(1460, 0.04, 0.07, 'triangle', 0.04); },
    winner: () => {
      [523, 659, 784, 1046, 1318].forEach((freq, i) => tone(freq, i * 0.09, 0.22, 'triangle', 0.07));
      tone(1568, 0.48, 0.4, 'sine', 0.05);
    },
    round: () => { tone(392, 0, 0.12, 'sine', 0.05); tone(523, 0.1, 0.16, 'sine', 0.05); }
  };

  window.ArenaAudio = {
    unlock,
    setEnabled(value) { enabled = !!value; },
    isEnabled() { return enabled; },
    cue(type) { if (enabled && unlocked) (cues[type] || cues.chat)(); },
    setMood() {}
  };

  const unlockOnce = () => { unlock(); };
  window.addEventListener('pointerdown', unlockOnce, { passive: true });
  window.addEventListener('touchend', unlockOnce, { passive: true });
  window.addEventListener('keydown', unlockOnce);
})();
