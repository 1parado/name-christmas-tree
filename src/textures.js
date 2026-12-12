import * as THREE from 'three';
import { mulberry32, TAU } from './util.js';

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// 名字字形图集：白字黑底，红色通道即覆盖率
export function makeGlyphAtlas(chars) {
  const cols = 4;
  const rows = Math.max(1, Math.ceil(chars.length / cols));
  const S = 256;
  const cv = makeCanvas(cols * S, rows * S);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  chars.forEach((ch, i) => {
    const isCJK = /[\u2E80-\u9FFF\uF900-\uFAFF]/.test(ch);
    const family = isCJK
      ? '"Ma Shan Zheng", "KaiTi", "STKaiti", "SimSun", serif'
      : '"Cinzel", "Times New Roman", serif';
    ctx.font = `${isCJK ? 400 : 700} ${isCJK ? 196 : 184}px ${family}`;
    const m = ctx.measureText(ch);
    const yOff = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillStyle = '#fff';
    ctx.fillText(ch, (i % cols) * S + S / 2, Math.floor(i / cols) * S + S / 2 + yOff);
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  return { tex, cols, rows };
}

export function makeGlowTexture() {
  const S = 256;
  const cv = makeCanvas(S, S);
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.16, 'rgba(255,238,205,0.72)');
  g.addColorStop(0.45, 'rgba(255,196,115,0.2)');
  g.addColorStop(1, 'rgba(255,170,80,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makeFlareTexture() {
  const S = 512;
  const cv = makeCanvas(S, S);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,244,220,0.85)');
  g.addColorStop(0.1, 'rgba(255,214,150,0.3)');
  g.addColorStop(0.45, 'rgba(255,180,90,0.05)');
  g.addColorStop(1, 'rgba(255,160,60,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  // 十字星芒：两条细光带加柔边，两端渐隐
  ctx.shadowColor = 'rgba(255,226,176,0.9)';
  ctx.shadowBlur = 22;
  const streak = (horizontal) => {
    const grad = horizontal ? ctx.createLinearGradient(0, 0, S, 0) : ctx.createLinearGradient(0, 0, 0, S);
    grad.addColorStop(0, 'rgba(255,226,176,0)');
    grad.addColorStop(0.5, 'rgba(255,244,220,0.9)');
    grad.addColorStop(1, 'rgba(255,226,176,0)');
    ctx.fillStyle = grad;
    if (horizontal) ctx.fillRect(0, S / 2 - 1.5, S, 3);
    else ctx.fillRect(S / 2 - 1.5, 0, 3, S);
  };
  streak(true);
  streak(false);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makeGroundAlpha() {
  const S = 512;
  const cv = makeCanvas(S, S);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, '#fff');
  g.addColorStop(0.3, '#e2e2e2');
  g.addColorStop(0.62, '#6a6a6a');
  g.addColorStop(0.86, '#161616');
  g.addColorStop(1, '#000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  return new THREE.CanvasTexture(cv);
}

export function makeSnowGroundTexture() {
  const S = 512;
  const cv = makeCanvas(S, S);
  const ctx = cv.getContext('2d');
  const rng = mulberry32(99);
  ctx.fillStyle = '#c6d3e8';
  ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 150; i++) {
    const x = rng() * S;
    const y = rng() * S;
    const r = 30 + rng() * 90;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rng() > 0.5 ? 'rgba(255,255,255,0.22)' : 'rgba(110,130,170,0.2)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  return tex;
}
