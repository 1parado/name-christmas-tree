import * as THREE from 'three';
import { Stage } from './stage.js';
import { LiquidGlass } from './glass.js';
import { HoloTree, THEMES } from './tree.js';
import { makeGlowTexture, makeFlareTexture } from './textures.js';
import { unlock, start, chime, finale } from './audio.js';
import { clamp, seg, easeInOutCubic } from './util.js';

const $ = (id) => document.getElementById(id);
const canvas = $('stage');
const entry = $('entry');
const capsule = $('capsule');
const input = $('nameInput');
const lightBtn = $('lightBtn');
const measure = $('measure');
const result = $('result');
const greetName = $('greetName');
const hint = $('hint');
const themeBox = $('themes');
const againBtn = $('againBtn');
const saveBtn = $('saveBtn');
const note = $('note');
const noteCard = $('noteCard');

const stage = new Stage(canvas);
const glass = new LiquidGlass(stage.glassPass);
const textures = { glow: makeGlowTexture(), flare: makeFlareTexture() };
const baseWorld = new THREE.Vector3(0, 0.12, 0);

let tree = null;
let phase = 'input'; // input | show | light | result | leave
let phaseStart = 0;
let time = 0;
let last = performance.now();
let frameDt = 0.016;
let capsuleW = 320;
let capsuleTarget = 320;
let spin = 0;
let spinVel = 0;
let dragging = false;
let lastX = 0;
let theme = 'classic';
let lastTouch = 0;
let autoK = -1;
let resultAt = 0;
let sceneShown = false;
let openGift = null;
let pressGift = null;
let pressX = 0;
let pressY = 0;
let noteW = 0;
let noteH = 0;

const finePointer = window.matchMedia('(pointer: fine)').matches;

function syncCapsuleWidth() {
  measure.textContent = input.value || input.placeholder;
  const textW = measure.getBoundingClientRect().width;
  const max = Math.min(560, window.innerWidth - 32);
  capsuleTarget = clamp(textW + 108, Math.min(300, max), max);
}

const fontsReady = (name) =>
  Promise.all([
    document.fonts.load('400 100px "Ma Shan Zheng"', name),
    document.fonts.load('700 100px "Cinzel"', 'ABC'),
    document.fonts.load('400 40px "Great Vibes"', 'Merry Christmas'),
  ]).catch(() => {});

// 趁用户还在输入名字，先把树的着色器编译掉，免得第一次提交时卡住半秒
function prewarm() {
  const warm = new HoloTree({ name: 'A', textures, theme: 'classic' });
  warm.setPointScale(stage.pointScale, stage.size.pr);
  const parts = [...warm.group.children];
  // 合成器画在离屏缓冲里，着色器变体跟着缓冲走，这里也得挂一个离屏目标再编译
  const target = new THREE.WebGLRenderTarget(4, 4);
  let i = 0;
  const step = () => {
    const part = parts[i++];
    stage.scene.add(part);
    stage.renderer.setRenderTarget(target);
    stage.renderer.compile(stage.scene, stage.camera);
    stage.renderer.setRenderTarget(null);
    stage.scene.remove(part);
    if (i < parts.length) requestAnimationFrame(step);
    else target.dispose();
  };
  requestAnimationFrame(step);
}

async function submit() {
  if (phase !== 'input') return;
  const name = input.value.trim().slice(0, 12);
  if (!name) {
    capsule.classList.remove('is-shake');
    void capsule.offsetWidth;
    capsule.classList.add('is-shake');
    input.focus();
    return;
  }
  unlock();
  start();
  entry.classList.add('is-hidden');
  input.blur();
  await fontsReady(name);
  if (phase !== 'input') return;
  tree = new HoloTree({ name, textures, theme });
  tree.setPointScale(stage.pointScale, stage.size.pr);
  stage.addTree(tree);
  greetName.textContent = name;
  phase = 'show';
  phaseStart = time;
  spin = 0;
  autoK = -1;
  glass.launch();
}

function leave() {
  if (phase !== 'result') return;
  phase = 'leave';
  phaseStart = time;
  result.classList.remove('is-shown');
  canvas.classList.remove('is-gift');
  hideNote();
}

function hideNote() {
  if (openGift && tree) tree.closeGifts();
  openGift = null;
  note.classList.remove('is-shown');
}

function showNote(it) {
  noteCard.textContent = it.note;
  noteW = noteCard.offsetWidth;
  noteH = noteCard.offsetHeight;
  note.classList.add('is-shown');
}

function openGiftAt(it) {
  if (tree.toggleGift(it)) {
    openGift = it;
    showNote(it);
    chime(0.45);
  } else {
    hideNote();
  }
}

function save() {
  if (!tree) return;
  stage.render();
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const s = out.height / 900;
  ctx.font = `${Math.round(52 * s)}px "Great Vibes", "Ma Shan Zheng", cursive`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(255,190,110,0.65)';
  ctx.shadowBlur = 22 * s;
  ctx.fillStyle = '#fff4dc';
  ctx.fillText(`Merry Christmas, ${tree.name}`, out.width / 2, out.height - 96 * s);
  out.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `圣诞树-${tree.name}.png`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, 'image/png');
}

// 指针划过树身时点亮附近的灯珠
function brush(x, y) {
  if (phase !== 'light') return;
  const r = Math.max(46, stage.size.h * 0.075);
  const lit = tree.lightNear(x, y, r, stage.camera, stage.size);
  if (!lit.length) return;
  lastTouch = time;
  hint.classList.remove('is-shown');
  chime(lit[0]);
}

function frame(now) {
  frameDt = Math.min((now - last) / 1000, 0.25);
  last = now;
  time += frameDt;
  const t = time - phaseStart;

  if (Math.abs(capsuleW - capsuleTarget) > 0.05) {
    capsuleW += (capsuleTarget - capsuleW) * (1 - Math.exp(-frameDt * 12));
    capsule.style.setProperty('--w', capsuleW.toFixed(2) + 'px');
  }

  if (tree && (phase === 'show' || phase === 'light' || phase === 'result')) {
    tree.time = t;
    stage.view.mix = easeInOutCubic(seg(t, 0.05, 1.5));
    if (phase === 'show' && t > tree.readyAt) {
      phase = 'light';
      lastTouch = time;
      hint.classList.add('is-shown');
      canvas.classList.add('is-lighting');
    }
    if (phase === 'light') {
      // 玩家停手三秒，剩下的由下往上替玩家点完
      if (autoK < 0 && time - lastTouch > 3) autoK = 0;
      if (autoK >= 0) {
        autoK = Math.min(1, autoK + frameDt / 1.4);
        if (tree.autoLight(autoK)) chime(tree.progress);
      }
      if (tree.allLit) {
        phase = 'result';
        resultAt = time + 1.1;
        tree.celebrate();
        finale();
        hint.classList.remove('is-shown');
        canvas.classList.remove('is-lighting');
      }
    }
    if (phase === 'result' && time > resultAt) result.classList.add('is-shown');
  } else if (phase === 'leave') {
    const k = 1 - easeInOutCubic(seg(t, 0, 0.9));
    tree.fade = k;
    tree.time = 99;
    stage.view.mix = k;
    if (t > 0.95) {
      stage.removeTree(tree);
      tree.dispose();
      tree = null;
      phase = 'input';
      phaseStart = time;
      input.value = '';
      syncCapsuleWidth();
      entry.classList.remove('is-hidden');
      glass.show();
      if (finePointer) input.focus();
    }
  }

  if (tree) {
    if (!dragging) {
      spin += spinVel * frameDt;
      spinVel *= Math.exp(-frameDt * 3.2);
      if (!openGift && phase !== 'leave' && t > 3.3) spin += 0.2 * frameDt;
    }
    tree.group.rotation.y = spin;
    tree.update(time);
  }

  stage.update(time);
  if (openGift) {
    if (!noteW) {
      noteW = noteCard.offsetWidth;
      noteH = noteCard.offsetHeight;
    }
    const p = tree.giftScreen(openGift, stage.camera, stage.size);
    const x = clamp(p.x - noteW / 2, 10, Math.max(10, stage.size.w - noteW - 10));
    const y = clamp(p.y - p.r - 22 - noteH, 10, Math.max(10, stage.size.h - noteH - 10));
    note.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
  glass.setRect(capsule.getBoundingClientRect());
  glass.update(frameDt, time, stage.size, stage.project(baseWorld));
  stage.render();
  if (!sceneShown) {
    sceneShown = true;
    canvas.classList.add('is-ready');
  }
  requestAnimationFrame(frame);
}

function layout() {
  stage.reserve = result.getBoundingClientRect().height + 16;
  stage.resize();
  noteW = 0;
}

lightBtn.addEventListener('click', submit);
input.addEventListener('keydown', (e) => {
  // 输入法选字时的回车只是上屏，不算提交
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  submit();
});
input.addEventListener('input', () => {
  syncCapsuleWidth();
  // 边打字边把用到的字形下载好，提交时就不用等字体
  if (input.value.trim()) fontsReady(input.value);
});
// 浏览器只让在用户手势里创建音频，第一次按键就建好，提交那一刻就不会卡
window.addEventListener('pointerdown', unlock, { once: true });
window.addEventListener('keydown', unlock, { once: true });
againBtn.addEventListener('click', leave);
saveBtn.addEventListener('click', save);
note.addEventListener('click', hideNote);
window.addEventListener('resize', layout);
window.addEventListener('pointermove', (e) => glass.setPointer(e.clientX, e.clientY));

for (const [key, th] of Object.entries(THEMES)) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch' + (key === theme ? ' is-on' : '');
  b.dataset.theme = key;
  b.title = th.label;
  b.setAttribute('aria-label', `配色：${th.label}`);
  b.style.setProperty('--c1', th.swatch[0]);
  b.style.setProperty('--c2', th.swatch[1]);
  b.style.setProperty('--c3', th.swatch[2]);
  b.addEventListener('click', () => {
    theme = key;
    if (tree) tree.setTheme(key);
    for (const s of themeBox.children) s.classList.toggle('is-on', s === b);
  });
  themeBox.appendChild(b);
}

canvas.addEventListener('pointerdown', (e) => {
  if (phase === 'input' || phase === 'leave') return;
  unlock();
  canvas.setPointerCapture(e.pointerId);
  // 先看是不是按在礼物上：是的话不进入拖拽，抬手才算点开
  const g = phase === 'result' ? tree.pickGift(e.clientX, e.clientY, stage.camera, stage.size) : null;
  if (g) {
    pressGift = g;
    pressX = e.clientX;
    pressY = e.clientY;
    return;
  }
  dragging = true;
  lastX = e.clientX;
  spinVel = 0;
  canvas.classList.add('is-dragging');
  brush(e.clientX, e.clientY);
});
canvas.addEventListener('pointermove', (e) => {
  brush(e.clientX, e.clientY);
  if (pressGift) {
    // 按在礼物上又拖开了，就当作在转树
    if (Math.hypot(e.clientX - pressX, e.clientY - pressY) > 8) {
      pressGift = null;
      dragging = true;
      lastX = e.clientX;
      spinVel = 0;
      canvas.classList.add('is-dragging');
    }
    return;
  }
  if (!dragging) {
    const g = phase === 'result' ? tree.pickGift(e.clientX, e.clientY, stage.camera, stage.size) : null;
    canvas.classList.toggle('is-gift', !!g);
    return;
  }
  const dx = e.clientX - lastX;
  lastX = e.clientX;
  spin += dx * 0.008;
  spinVel = spinVel * 0.5 + ((dx * 0.008) / Math.max(frameDt, 1 / 120)) * 0.5;
});
const endDrag = () => {
  dragging = false;
  canvas.classList.remove('is-dragging');
};
canvas.addEventListener('pointerup', () => {
  if (pressGift) {
    const it = pressGift;
    pressGift = null;
    openGiftAt(it);
  }
  endDrag();
});
canvas.addEventListener('pointercancel', () => {
  pressGift = null;
  endDrag();
});
canvas.addEventListener(
  'wheel',
  (e) => {
    if (phase !== 'result') return;
    e.preventDefault();
    stage.view.zoom = clamp(stage.view.zoom + e.deltaY * 0.0012, 0.62, 1.35);
  },
  { passive: false }
);

syncCapsuleWidth();
capsuleW = capsuleTarget;
capsule.style.setProperty('--w', capsuleW.toFixed(2) + 'px');
glass.setRect(capsule.getBoundingClientRect());
glass.show();
fontsReady('Merry Christmas ABC').then(layout);
document.fonts.ready.then(layout);
if (finePointer) input.focus();
requestAnimationFrame(frame);
setTimeout(prewarm, 400);
