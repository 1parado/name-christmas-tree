// 圣诞颂歌《We Wish You a Merry Christmas》：全部用 WebAudio 现场合成，不带任何音频素材
let ctx = null;
let master = null;
let timer = null;
let live = [];
let nextAt = 0;
let idx = 0;
let lastAt = 0;

const BEAT = 0.4; // 3/4 拍，约 150 BPM
const LOOKAHEAD = 0.25;

// [MIDI 音高, 拍数]；0 表示休止
const ENDING = [
  // Good tidings for Christmas and a happy new year
  [74, 1], [76, 1], [74, 1], [72, 1], [79, 1], [79, 1], [81, 1], [81, 1], [81, 1], [74, 1], [71, 1], [72, 3],
];
const MELODY = [
  // We wish you a merry Christmas
  [67, 1], [72, 1], [72, 1], [74, 1], [72, 0.5], [71, 0.5], [69, 1], [69, 2], [69, 1],
  // We wish you a merry Christmas
  [74, 1], [74, 1], [76, 1], [74, 1], [72, 0.5], [71, 0.5], [67, 1], [67, 2], [67, 1],
  // We wish you a merry Christmas and a happy new year
  [76, 1], [76, 1], [77, 1], [76, 1], [74, 0.5], [72, 0.5], [69, 1], [69, 2],
  [67, 1], [67, 1], [69, 1], [74, 1], [71, 1], [72, 2],
  // Good tidings we bring to you and your kin
  [67, 1], [72, 1], [72, 1], [72, 1], [71, 1], [71, 1], [72, 1], [71, 1], [69, 1], [67, 2], [0, 1],
  ...ENDING,
  [0, 1],
];

// 点灯时的点缀音：C 大三和弦，越高的灯珠音越高
const SPARK = [72, 76, 79, 84, 88, 91];

const hz = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

// 必须在用户手势里调用，浏览器才允许出声
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.5;
    // 一点延迟回声，让铃音有空间感
    const delay = ctx.createDelay(0.5);
    delay.delayTime.value = 0.16;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    master.connect(ctx.destination);
    master.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    wet.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function bell(freq, when, gain = 0.2, dur = 1.6) {
  for (const [mul, amp] of [[1, 1], [2, 0.42], [3.01, 0.2], [4.2, 0.1]]) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq * mul;
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(gain * amp, when + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur / (0.6 + mul * 0.4));
    osc.connect(g);
    g.connect(master);
    osc.onended = () => {
      live = live.filter((o) => o !== osc);
    };
    live.push(osc);
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }
}

function stop() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  for (const osc of live) {
    try {
      osc.stop();
    } catch {}
  }
  live = [];
}

function tick() {
  const now = ctx.currentTime;
  if (nextAt < now - 0.05) nextAt = now + 0.05; // 页面被切到后台后回来，别补播一大串
  while (nextAt < now + LOOKAHEAD) {
    const [midi, beats] = MELODY[idx];
    if (midi) bell(hz(midi), nextAt, 0.15, 2);
    nextAt += beats * BEAT;
    idx = (idx + 1) % MELODY.length;
  }
}

// 从头播放整首颂歌，循环
export function start() {
  if (!ctx) return;
  stop();
  idx = 0;
  nextAt = ctx.currentTime + 0.12;
  tick();
  timer = setInterval(tick, 60);
}

// h 是灯珠在树上的相对高度（0..1）
export function chime(h) {
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  if (now - lastAt < 0.08) return;
  lastAt = now;
  bell(hz(SPARK[Math.min(SPARK.length - 1, Math.floor(h * SPARK.length))]), now, 0.07, 1.4);
}

// 全部点亮：收尾乐句 + 一个 C 大三和弦
export function finale() {
  if (!ctx || ctx.state !== 'running') return;
  stop();
  let at = ctx.currentTime + 0.2;
  ENDING.forEach(([midi, beats], i) => {
    bell(hz(midi), at, 0.17, 2.2);
    if (i === ENDING.length - 1) {
      [72, 76, 79, 84].forEach((c, k) => bell(hz(c), at + 0.2 + k * 0.09, 0.12, 2.6));
    }
    at += beats * BEAT;
  });
}
