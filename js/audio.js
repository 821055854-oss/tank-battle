/* 坦克大战 —— Web Audio 合成音效与背景音乐
 * 所有声音实时合成，无外部资源；符合自动播放策略（首次交互后启动）。
 */
(function (global) {
  'use strict';

  const AudioSys = {
    ctx: null,
    master: null,
    musicGain: null,
    muted: false,
    musicTimer: null,
    musicStep: 0,

    init() {
      if (this.ctx) return;
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = 0.35;
      this.musicGain.connect(this.master);
    },

    resume() {
      this.init();
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },

    setMuted(m) {
      this.muted = m;
      if (this.master) this.master.gain.value = m ? 0 : 0.5;
    },

    toggleMuted() {
      this.setMuted(!this.muted);
      return this.muted;
    },

    /* ---- 基础发声 helpers ---- */
    tone(freq, dur, type, vol, slideTo, when) {
      if (!this.ctx || this.muted) return;
      const t0 = this.ctx.currentTime + (when || 0);
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type || 'square';
      o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(vol || 0.2, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      o.connect(g); g.connect(this.master);
      o.start(t0); o.stop(t0 + dur + 0.02);
    },

    noise(dur, vol, filterFreq, when) {
      if (!this.ctx || this.muted) return;
      const t0 = this.ctx.currentTime + (when || 0);
      const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = filterFreq || 1200;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol || 0.3, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start(t0);
    },

    /* ---- 游戏音效 ---- */
    shoot(powered) {
      this.tone(powered ? 320 : 220, 0.09, 'square', 0.12, powered ? 90 : 60);
    },
    hitWall() { this.noise(0.06, 0.15, 900); },
    hitTank() { this.noise(0.12, 0.25, 700); this.tone(140, 0.1, 'sawtooth', 0.1, 60); },
    explosion(big) {
      this.noise(big ? 0.7 : 0.4, big ? 0.55 : 0.35, big ? 500 : 800);
      this.tone(big ? 90 : 120, big ? 0.5 : 0.3, 'sawtooth', 0.18, 30);
    },
    powerup() {
      const notes = [523, 659, 784, 1047];
      for (let i = 0; i < notes.length; i++) this.tone(notes[i], 0.1, 'square', 0.14, null, i * 0.07);
    },
    life() { this.tone(660, 0.12, 'triangle', 0.2); this.tone(880, 0.2, 'triangle', 0.2, null, 0.12); },
    baseDestroyed() {
      this.noise(1.2, 0.6, 400);
      this.tone(80, 1.0, 'sawtooth', 0.25, 25);
    },
    freeze() { this.tone(1200, 0.25, 'sine', 0.15, 300); },
    shieldOn() { this.tone(400, 0.15, 'sine', 0.15, 800); },
    levelClear() {
      const seq = [392, 523, 659, 784, 1047];
      for (let i = 0; i < seq.length; i++) this.tone(seq[i], 0.14, 'square', 0.15, null, i * 0.1);
    },
    gameOver() {
      const seq = [330, 262, 208, 165];
      for (let i = 0; i < seq.length; i++) this.tone(seq[i], 0.3, 'sawtooth', 0.16, null, i * 0.22);
    },
    uiMove() { this.tone(600, 0.05, 'square', 0.08); },
    uiSelect() { this.tone(880, 0.08, 'square', 0.12); },

    /* ---- 简易背景乐：循环低音 + 鼓点 ---- */
    startMusic() {
      if (!this.ctx || this.musicTimer) return;
      const bassLine = [110, 110, 131, 110, 98, 98, 147, 131];
      this.musicStep = 0;
      this.musicTimer = setInterval(() => {
        if (this.muted) return;
        const step = this.musicStep++;
        const f = bassLine[step % bassLine.length];
        const o = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.22, this.ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.22);
        o.connect(g); g.connect(this.musicGain);
        o.start(); o.stop(this.ctx.currentTime + 0.24);
        if (step % 2 === 0) { // 简易鼓点
          const len = Math.floor(this.ctx.sampleRate * 0.05);
          const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
          const d = buf.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
          const src = this.ctx.createBufferSource(); src.buffer = buf;
          const g2 = this.ctx.createGain(); g2.gain.value = 0.12;
          src.connect(g2); g2.connect(this.musicGain);
          src.start();
        }
      }, 240);
    },

    stopMusic() {
      if (this.musicTimer) { clearInterval(this.musicTimer); this.musicTimer = null; }
    }
  };

  global.AudioSys = AudioSys;
})(window);
