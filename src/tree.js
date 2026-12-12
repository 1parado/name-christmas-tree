import * as THREE from 'three';
import { mulberry32, hashString, lerp, seg, easeInOutCubic, easeOutCubic, TAU } from './util.js';
import { makeGlyphAtlas } from './textures.js';

// 分层裙摆的冷杉：每层最底一行最宽，往上收窄，再向外扩出下一层
export const TREE = { ROWS: 12, TIERS: 4, Y0: 0.95, DY: 0.36, R0: 1.85, R1: 0.5, CELL: 0.46, STAR_Y: 5.33 };
const { ROWS, TIERS, Y0, DY, R0, R1, CELL, STAR_Y } = TREE;
const TOP_Y = Y0 + (ROWS - 1) * DY;
const TIER_ROWS = ROWS / TIERS;
const tierBottom = (t) => lerp(R0, R1, t / (TIERS - 1));
const rowRadius = (j) => {
  const t = Math.min(TIERS - 1, Math.max(0, Math.floor(j / TIER_ROWS)));
  const r = j - t * TIER_ROWS;
  return lerp(tierBottom(t), tierBottom(t) * 0.6, r / (TIER_ROWS - 1));
};
const rowY = (j) => Y0 + j * DY;
const glyphScale = (R) => lerp(0.56, 1.0, Math.min(1, R / R0));

// 行与行之间用平滑插值，得到星光粒子贴着走的树面
const surfaceRadius = (t) => {
  const f = Math.min(0.999, Math.max(0, t)) * (ROWS - 1);
  const j = Math.floor(f);
  const k = f - j;
  const s = k * k * (3 - 2 * k);
  return lerp(rowRadius(j), rowRadius(Math.min(ROWS - 1, j + 1)), s);
};

const GLYPH_VERT = /* glsl */ `
  attribute vec4 aArc;
  attribute vec2 aCell;
  attribute vec2 aInfo;
  uniform float uCurl;
  uniform float uCell;
  uniform float uR0;
  uniform vec2 uGrid;
  varying vec2 vUv;
  varying float vRow;
  varying float vRand;
  varying float vFacing;
  varying float vWorldY;
  void main() {
    // uCurl: 0 = 平面的名字树，1 = 卷成圆锥；aArc.w 标记背面的那一圈
    float R = mix(600.0, aArc.y, uCurl);
    float ph = aArc.x / R + aArc.w * 3.14159265;
    vec3 c = vec3(R * sin(ph), aArc.z, R * cos(ph) - R + aArc.y * uCurl);
    vec3 tangent = vec3(cos(ph), 0.0, -sin(ph));
    float size = uCell * mix(0.56, 1.0, clamp(aArc.y / uR0, 0.0, 1.0));
    size *= mix(1.0, smoothstep(0.2, 1.0, uCurl), aArc.w);
    vec3 wp = c + tangent * position.x * size + vec3(0.0, position.y * size, 0.0);
    vec4 world = modelMatrix * vec4(wp, 1.0);
    vec3 n = normalize(mat3(modelMatrix) * vec3(sin(ph), 0.0, cos(ph)));
    vFacing = dot(n, normalize(cameraPosition - world.xyz));
    vWorldY = world.y;
    vRow = aInfo.x;
    vRand = aInfo.y;
    vUv = (aCell + uv) / uGrid;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const GLYPH_FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uTime;
  uniform float uReveal;
  uniform float uHolo;
  uniform float uFade;
  uniform float uRows;
  uniform float uScanY;
  uniform float uScanK;
  uniform float uGlow;
  uniform float uMirror;
  uniform vec3 uColA;
  uniform vec3 uColB;
  uniform vec3 uColC;
  varying vec2 vUv;
  varying float vRow;
  varying float vRand;
  varying float vFacing;
  varying float vWorldY;
  void main() {
    float a = texture2D(uAtlas, vUv).r;
    if (a < 0.01) discard;
    float prog = uReveal * (uRows + 3.0) - (vRow + 2.0);
    float gate = smoothstep(0.0, 0.1, prog);
    float edge = (1.0 - smoothstep(0.0, 0.55, prog)) * gate;
    float scan = 0.72 + 0.28 * sin(vWorldY * 64.0 - uTime * 5.0);
    float flick = 0.92 + 0.08 * sin(uTime * 31.0 + vRand * 50.0);
    float face = mix(0.14, 1.0, smoothstep(-0.15, 0.45, vFacing));
    vec3 flatCol = mix(uColA, uColB, 0.55) * 0.6;
    vec3 holoCol = mix(uColA, uColB, smoothstep(0.9, 4.4, vWorldY));
    holoCol = mix(holoCol, uColC, smoothstep(4.2, 5.5, vWorldY) * 0.55) * 1.15;
    vec3 col = mix(flatCol, holoCol * scan * flick, uHolo) * face;
    col += vec3(1.0, 0.96, 0.82) * edge * 0.9;
    float sd = (vWorldY - uScanY) / 0.3;
    col += mix(uColB, vec3(1.0), 0.5) * exp(-sd * sd) * uScanK * 1.4;
    // 倒影：整体压暗，并随离地深度衰减
    col *= uGlow * mix(1.0, exp(min(vWorldY, 0.0) * 1.15) * 0.46, uMirror);
    gl_FragColor = vec4(col * uFade, a * gate);
  }
`;

const BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uK;
  uniform vec3 uBeamCol;
  varying vec2 vUv;
  void main() {
    float h = vUv.y;
    float a = pow(clamp(1.0 - h, 0.0, 1.0), 1.7) * 0.3 + 0.03;
    a *= smoothstep(1.0, 0.5, h);
    float scan = 0.72 + 0.28 * sin(h * 70.0 - uTime * 10.0);
    gl_FragColor = vec4(uBeamCol * a * scan * uK, 1.0);
  }
`;

const DUST_VERT = /* glsl */ `
  attribute vec3 aSeed;
  uniform float uTime;
  uniform float uScale;
  uniform float uK;
  varying float vA;
  float cone(float y) {
    return y < ${Y0.toFixed(2)} ? mix(0.15, ${R0.toFixed(2)}, y / ${Y0.toFixed(2)})
                               : mix(${R0.toFixed(2)}, ${R1.toFixed(2)}, clamp((y - ${Y0.toFixed(2)}) / ${(TOP_Y - Y0).toFixed(2)}, 0.0, 1.0));
  }
  void main() {
    float h = fract(aSeed.y * 7.0 + uTime * (0.05 + aSeed.y * 0.08));
    float y = h * 4.7;
    float a = aSeed.x * 6.2831853 + uTime * 0.25;
    float r = cone(y) * (0.25 + 0.75 * fract(aSeed.x * 13.0));
    vec4 mv = modelViewMatrix * vec4(cos(a) * r, y, sin(a) * r, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSeed.z * uScale / -mv.z;
    vA = sin(h * 3.14159265) * uK;
  }
`;

const DUST_FRAG = /* glsl */ `
  uniform vec3 uBeamCol;
  varying float vA;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d) * vA;
    gl_FragColor = vec4(mix(uBeamCol, vec3(1.0), 0.45) * a, a);
  }
`;

const ORN_VERT = /* glsl */ `
  attribute float aPal;
  attribute float aLit;
  attribute vec2 aInfo;
  uniform float uPop;
  uniform float uScale;
  uniform float uTime;
  uniform float uMirror;
  uniform vec3 uOrnPal[3];
  varying vec3 vColor;
  varying float vK;
  varying float vTw;
  varying float vLit;
  void main() {
    float k = clamp((uPop * 1.5 - aInfo.x) / 0.3, 0.0, 1.0);
    k = k * (2.0 - k);
    float on = step(0.001, aLit);
    float tw = sin(uTime * (2.2 + aInfo.x * 3.0) + aInfo.x * 40.0);
    float flash = exp(-max(uTime - aLit, 0.0) * 5.0) * on;
    vTw = mix(1.0, 0.72 + 0.28 * tw, on);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * world;
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aInfo.y * uScale / -mv.z * k * (1.0 + (0.18 * tw + flash * 0.9) * on);
    vColor = uOrnPal[int(aPal + 0.5)];
    vK = k * mix(1.0, exp(min(world.y, 0.0) * 1.15) * 0.55, uMirror);
    vLit = aLit;
  }
`;

const ORN_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uFade;
  varying vec3 vColor;
  varying float vK;
  varying float vTw;
  varying float vLit;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float d = length(q);
    float a = smoothstep(0.5, 0.05, d);
    float core = smoothstep(0.16, 0.0, d);
    // 十字星芒：让挂件像真的灯珠而不是圆点
    float glint = max(smoothstep(0.5, 0.0, abs(q.x)) * smoothstep(0.04, 0.0, abs(q.y)),
                      smoothstep(0.5, 0.0, abs(q.y)) * smoothstep(0.04, 0.0, abs(q.x)));
    float on = step(0.001, vLit);
    float flash = exp(-max(uTime - vLit, 0.0) * 5.0) * on;
    // 没点亮的灯珠只是暗沉的玻璃球，点亮后才有芯、星芒和余晖
    vec3 off = mix(vec3(0.5, 0.56, 0.68), vColor, 0.3) * a * 0.26;
    vec3 lit = vColor * ((a * 0.45 + core + glint * 0.7) * vTw + flash * 1.5 * (a + glint));
    gl_FragColor = vec4(mix(off, lit, on) * uFade * vK, max(a, glint) * vK);
  }
`;

// 星光粒子：树身云、流动的金色螺旋、飘散的光尘、地面光环
const STARLIGHT_VERT = /* glsl */ `
  attribute vec4 aArc;
  attribute vec4 aSeed;
  attribute float aPal;
  attribute float aSize;
  attribute float aKind;
  uniform float uTime;
  uniform float uCurl;
  uniform float uHolo;
  uniform float uReveal;
  uniform float uFade;
  uniform float uScale;
  uniform float uPr;
  uniform float uRows;
  uniform float uY0;
  uniform float uDY;
  uniform float uHeight;
  uniform float uMirror;
  uniform float uGlow;
  uniform float uRowR[${ROWS}];
  uniform vec3 uPal[5];
  varying vec3 vColor;
  varying float vOpacity;
  varying float vGlint;

  const float TAU = 6.28318530718;

  float surfaceR(float t) {
    float f = clamp(t, 0.0, 0.999) * ${(ROWS - 1).toFixed(1)};
    float i = floor(f);
    float k = f - i;
    k = k * k * (3.0 - 2.0 * k);
    int a = int(i);
    int b = min(a + 1, ${ROWS - 1});
    return mix(uRowR[a], uRowR[b], k);
  }

  void main() {
    vec3 pos;
    float opacity = 1.0;
    float shimmer = 0.76 + 0.24 * sin(uTime * (0.5 + aSeed.x * 0.6) + aSeed.y * TAU);

    if (aKind < 0.5) {
      // 树身星光：和字形一起卷成圆锥
      float R = mix(600.0, aArc.y, uCurl);
      float ph = aArc.x / R + aArc.w * 3.14159265;
      pos = vec3(R * sin(ph), aArc.z, R * cos(ph) - R + aArc.y * uCurl);
      pos += vec3(sin(uTime * 0.3 + aSeed.x * 40.0), sin(uTime * 0.24 + aSeed.x * 30.0), cos(uTime * 0.26 + aSeed.y * 35.0)) * 0.03;
      vec3 n = normalize(mat3(modelMatrix) * vec3(sin(ph), 0.0, cos(ph)));
      vec4 world = modelMatrix * vec4(pos, 1.0);
      float facing = dot(n, normalize(cameraPosition - world.xyz));
      opacity = (0.36 + aSeed.z * 0.46) * mix(0.3, 1.0, smoothstep(-0.15, 0.45, facing));
      float row = (aArc.z - uY0) / uDY;
      opacity *= smoothstep(0.0, 0.1, uReveal * (uRows + 3.0) - (row + 2.0));
    } else if (aKind < 1.5) {
      // 沿圆锥螺旋持续流动的金色花环
      float t = fract(aSeed.z + max(uTime - 5.0, 0.0) * 0.018);
      float angle = t * TAU * 4.15 + 0.25;
      float spread = (aSeed.y - 0.5) * 0.07;
      float r = surfaceR(t) * 1.045 + spread;
      pos = vec3(cos(angle) * r, uY0 + t * uHeight + spread, sin(angle) * r);
      opacity = 0.62 * smoothstep(0.0, 0.025, t) * (1.0 - smoothstep(0.96, 1.0, t)) * uHolo;
    } else if (aKind < 2.5) {
      // 从树面往外飘散的光尘
      float life = fract(uTime * 0.055 + aSeed.z);
      float r = length(position.xz) + life * (0.5 + aSeed.x * 1.1);
      float a = atan(position.z, position.x) + life * 0.25;
      pos = vec3(cos(a) * r, position.y + life * 0.5, sin(a) * r);
      opacity = sin(life * 3.14159265) * 0.42 * uHolo;
    } else {
      // 地面缓慢旋转的光环
      float a = uTime * 0.025;
      pos = vec3(position.x * cos(a) - position.z * sin(a), position.y + sin(uTime * 0.35 + aSeed.x * 20.0) * 0.025, position.x * sin(a) + position.z * cos(a));
      opacity = 0.3 * uHolo;
    }

    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.1), 1.0, 26.0 * uPr);
    float wy = (modelMatrix * vec4(pos, 1.0)).y;
    vOpacity = opacity * uFade * uGlow * smoothstep(1.2, 3.5, -mv.z)
             * mix(1.0, exp(min(wy, 0.0) * 1.15) * 0.46, uMirror);
    vColor = uPal[int(aPal + 0.5)] * shimmer;
    vGlint = aSeed.w > 0.975 ? 1.0 : 0.0;
  }
`;

const STARLIGHT_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vOpacity;
  varying float vGlint;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = dot(p, p);
    if (d > 0.25) discard;
    float core = exp(-d * 35.0);
    float halo = exp(-d * 9.0) * 0.15;
    float rays = (exp(-abs(p.x) * 65.0) + exp(-abs(p.y) * 65.0)) * exp(-d * 13.0) * 0.14 * vGlint;
    gl_FragColor = vec4(vColor, (core + halo + rays) * vOpacity);
  }
`;

const STAR_VERT = /* glsl */ `
  varying vec3 vN;
  varying float vY;
  void main() {
    vN = normalize(mat3(modelMatrix) * normal);
    vec4 w = modelMatrix * vec4(position, 1.0);
    vY = w.y;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const STAR_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOn;
  uniform vec3 uStarCol;
  varying vec3 vN;
  varying float vY;
  void main() {
    float l = 0.45 + 0.55 * abs(dot(normalize(vN), normalize(vec3(0.35, 0.6, 0.72))));
    float scan = 0.8 + 0.2 * sin(vY * 90.0 - uTime * 6.0);
    gl_FragColor = vec4(uStarCol * l * scan * 1.2, uOn);
  }
`;

function starGeometry(outer, inner, depth) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? inner : outer;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const pos = [];
  for (let i = 0; i < 10; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % 10];
    pos.push(0, 0, depth, x0, y0, 0, x1, y1, 0);
    pos.push(0, 0, -depth, x1, y1, 0, x0, y0, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

const GIFT_VERT = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec3 aHalf;
  attribute vec3 aColor;
  attribute float aLid;
  uniform float uOpen;
  uniform float uLift;
  uniform float uLidY;
  varying vec3 vColor;
  varying vec3 vLocal;
  varying vec3 vHalf;
  varying vec3 vN;
  varying vec3 vView;
  varying float vLid;
  void main() {
    vColor = aColor;
    vLocal = position;
    vHalf = aHalf;
    vLid = aLid;
    vec3 p = position + aOffset;
    vec3 n = normal;
    if (aLid > 0.5) {
      // 盒盖连同蝴蝶结绕自身中心掀开，再整体抬起
      float a = uOpen * 0.5;
      float c = cos(a);
      float s = sin(a);
      vec3 pivot = vec3(0.0, uLidY, 0.0);
      vec3 q = p - pivot;
      p = pivot + vec3(q.x * c - q.y * s, q.x * s + q.y * c, q.z);
      p.y += uOpen * uLift;
      n = vec3(n.x * c - n.y * s, n.x * s + n.y * c, n.z);
    }
    vN = normalize(mat3(modelMatrix) * n);
    vec4 w = modelMatrix * vec4(p, 1.0);
    vView = cameraPosition - w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const GIFT_FRAG = /* glsl */ `
  uniform float uK;
  uniform float uFade;
  uniform float uOpen;
  varying vec3 vColor;
  varying vec3 vLocal;
  varying vec3 vHalf;
  varying vec3 vN;
  varying vec3 vView;
  varying float vLid;
  void main() {
    // 盒面上离棱边越近越亮：三个分量里第二大的那个接近 1 就是棱
    vec3 q = abs(vLocal) / vHalf;
    float mx = max(q.x, max(q.y, q.z));
    float mn = min(q.x, min(q.y, q.z));
    float edge = smoothstep(0.82, 0.985, q.x + q.y + q.z - mx - mn);
    vec3 n = normalize(vN);
    float lit = 0.55 + 0.45 * clamp(dot(n, normalize(vec3(0.35, 0.5, 0.8))), 0.0, 1.0);
    float rim = pow(clamp(1.0 - abs(dot(n, normalize(vView))), 0.0, 1.0), 2.0);
    vec3 col = vColor * (lit * 0.5 + edge * 0.55 + rim * 0.3);
    // 盒盖掀开后，朝上的盒口透出暖光
    float mouth = (1.0 - vLid) * step(0.9, vLocal.y / vHalf.y) * smoothstep(0.5, 1.0, n.y);
    col = mix(col, vec3(1.0, 0.86, 0.5) * 1.5, mouth * uOpen);
    gl_FragColor = vec4(col, 0.94 * uK * uFade);
  }
`;

const GIFT_STYLES = [
  { body: [0.78, 0.1, 0.14], ribbon: [1.0, 0.8, 0.42] },
  { body: [0.85, 0.5, 0.12], ribbon: [1.0, 0.94, 0.84] },
  { body: [0.1, 0.62, 0.42], ribbon: [1.0, 0.8, 0.42] },
  { body: [0.16, 0.36, 0.8], ribbon: [1.0, 0.9, 0.78] },
];

// 每个礼物里藏的一张纸条，地面五个、树上八个各不相同
const GIFT_NOTES = [
  '愿你圣诞快乐，平安喜乐。',
  '愿这个冬天，有人陪你一起看雪。',
  '愿你新的一年，万事胜意。',
  '愿你被温柔以待，也被爱意包围。',
  '愿你的心愿，都能如约而至。',
  '愿你眼里有光，心中有爱。',
  '愿你岁岁常欢愉，年年皆胜意。',
  '愿你把每个平凡的日子，都过成节日。',
  '愿你有人可依，有梦可追。',
  '愿你平安健康，笑容常在。',
  '愿你收到的每份礼物，都恰逢其时。',
  '愿今年的遗憾，都是明年惊喜的铺垫。',
  '愿星光和灯火，都为你亮起。',
];

const lidHeight = (h) => Math.min(0.1, h * 0.3);

// 礼物：盒身 + 盒盖 + 十字丝带 + 蝴蝶结，合成一个网格，棱边由着色器按局部坐标勾出
function giftGeometry(w, h, d, body, ribbon) {
  const lidH = lidHeight(h);
  const rw = Math.max(0.032, Math.min(w, d) * 0.17);
  const parts = [];
  const box = (bw, bh, bd, x, y, z, color, lid = 0) =>
    parts.push({
      geo: new THREE.BoxGeometry(bw, bh, bd),
      half: [bw / 2, bh / 2, bd / 2],
      off: [x, y, z],
      color,
      lid,
    });
  box(w, h - lidH, d, 0, (h - lidH) / 2, 0, body);
  box(w + 0.045, lidH, d + 0.045, 0, h - lidH / 2, 0, body, 1);
  // 十字丝带按盒身和盒盖各一段，掀开盒盖时上半截跟着走
  for (const [bw, bd] of [
    [rw, d + 0.06],
    [w + 0.06, rw],
  ]) {
    box(bw, h - lidH, bd, 0, (h - lidH) / 2, 0, ribbon);
    box(bw, lidH + 0.016, bd, 0, h - lidH / 2 + 0.008, 0, ribbon, 1);
  }
  for (const dir of [-1, 1]) {
    const loop = new THREE.TorusGeometry(rw * 1.2, rw * 0.34, 8, 20);
    loop.scale(1.3, 0.85, 1);
    loop.rotateZ(dir * 0.55);
    parts.push({
      geo: loop,
      half: [99, 99, 99],
      off: [dir * rw * 1.3, h + rw * 0.78, 0],
      color: ribbon,
      lid: 1,
    });
  }
  parts.push({
    geo: new THREE.SphereGeometry(rw * 0.52, 10, 8),
    half: [99, 99, 99],
    off: [0, h + rw * 0.32, 0],
    color: ribbon,
    lid: 1,
  });

  let count = 0;
  let indexCount = 0;
  for (const p of parts) {
    count += p.geo.getAttribute('position').count;
    indexCount += p.geo.getIndex().count;
  }
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const offset = new Float32Array(count * 3);
  const half = new Float32Array(count * 3);
  const color = new Float32Array(count * 3);
  const lid = new Float32Array(count);
  const index = new Uint16Array(indexCount);
  let vo = 0;
  let io = 0;
  for (const p of parts) {
    const pos = p.geo.getAttribute('position');
    const nor = p.geo.getAttribute('normal');
    const idx = p.geo.getIndex();
    for (let i = 0; i < pos.count; i++) {
      const k = (vo + i) * 3;
      position[k] = pos.getX(i);
      position[k + 1] = pos.getY(i);
      position[k + 2] = pos.getZ(i);
      normal[k] = nor.getX(i);
      normal[k + 1] = nor.getY(i);
      normal[k + 2] = nor.getZ(i);
      offset.set(p.off, k);
      half.set(p.half, k);
      color.set(p.color, k);
      lid[vo + i] = p.lid;
    }
    for (let i = 0; i < idx.count; i++) index[io + i] = idx.getX(i) + vo;
    vo += pos.count;
    io += idx.count;
    p.geo.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  g.setAttribute('aOffset', new THREE.BufferAttribute(offset, 3));
  g.setAttribute('aHalf', new THREE.BufferAttribute(half, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
  g.setAttribute('aLid', new THREE.BufferAttribute(lid, 1));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

const BURST_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aLife;
  uniform float uScale;
  varying vec3 vColor;
  varying float vLife;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aLife > 0.0 ? aSize * uScale / max(-mv.z, 0.1) * (0.4 + 0.6 * aLife) : 0.0;
    vColor = aColor;
    vLife = aLife;
  }
`;

const BURST_FRAG = /* glsl */ `
  varying vec3 vColor;
  varying float vLife;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = dot(p, p);
    if (d > 0.25) discard;
    float core = exp(-d * 26.0);
    float rays = (exp(-abs(p.x) * 60.0) + exp(-abs(p.y) * 60.0)) * exp(-d * 10.0) * 0.5;
    float a = (core + rays) * vLife;
    gl_FragColor = vec4(vColor * a, a);
  }
`;

const srgb = (hex) => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((n) => {
    const c = n / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
};

// 三套配色：字形渐变、星光五色、灯珠三色、树顶星、光锥与地面光
export const THEMES = {
  classic: {
    label: '经典绿金',
    swatch: ['#16a36c', '#7ff0c4', '#ffd98a'],
    glyph: [[0.06, 0.7, 0.44], [0.5, 1.0, 0.72], [1.0, 0.86, 0.5]],
    pal: ['#fff1db', '#e9bd78', '#ffe2a4', '#9ff5d0', '#7b7e83'],
    orn: [[1.0, 0.8, 0.4], [1.0, 0.94, 0.82], [1.0, 0.3, 0.36]],
    star: [1.0, 0.82, 0.42],
    beam: [0.22, 0.95, 0.62],
    glow: 0x2fe39a,
    ring: 0x8ff7cf,
    starGlow: 0xffd9a0,
    flare: 0xffe2b0,
  },
  ice: {
    label: '冰雪蓝',
    swatch: ['#2a6fe0', '#9fdcff', '#f4fbff'],
    glyph: [[0.06, 0.36, 0.92], [0.52, 0.88, 1.0], [1.0, 0.97, 0.94]],
    pal: ['#eef7ff', '#86c8ff', '#d4ecff', '#a9ecff', '#6f7d92'],
    orn: [[0.55, 0.84, 1.0], [1.0, 1.0, 1.0], [0.3, 0.66, 1.0]],
    star: [0.88, 0.96, 1.0],
    beam: [0.3, 0.72, 1.0],
    glow: 0x4aa8ff,
    ring: 0xbfe4ff,
    starGlow: 0xd6ecff,
    flare: 0xeaf6ff,
  },
  rose: {
    label: '暖粉',
    swatch: ['#e0467a', '#ffb3c8', '#ffe2b0'],
    glyph: [[0.9, 0.2, 0.46], [1.0, 0.7, 0.8], [1.0, 0.9, 0.66]],
    pal: ['#fff1f3', '#ff9db6', '#ffd8ae', '#ffc2d6', '#8b7b86'],
    orn: [[1.0, 0.78, 0.5], [1.0, 0.95, 0.92], [1.0, 0.42, 0.6]],
    star: [1.0, 0.78, 0.6],
    beam: [1.0, 0.42, 0.62],
    glow: 0xff6f9c,
    ring: 0xffd0de,
    starGlow: 0xffd2c0,
    flare: 0xffe6d8,
  },
};
for (const th of Object.values(THEMES)) {
  th.v = {
    glyph: th.glyph.map((c) => new THREE.Vector3(...c)),
    pal: th.pal.map((h) => new THREE.Vector3(...srgb(h))),
    orn: th.orn.map((c) => new THREE.Vector3(...c)),
    star: new THREE.Vector3(...th.star),
    beam: new THREE.Vector3(...th.beam),
    glow: new THREE.Color(th.glow),
    ring: new THREE.Color(th.ring),
    starGlow: new THREE.Color(th.starGlow),
    flare: new THREE.Color(th.flare),
  };
}

export class HoloTree {
  constructor({ name, textures, theme = 'classic' }) {
    this.name = name;
    this.textures = textures;
    this.rng = mulberry32(hashString(name));
    this.group = new THREE.Group();
    this.theme = THEMES[theme] ? theme : 'classic';
    const th = THEMES[this.theme].v;
    this.uniforms = {
      uTime: { value: 0 },
      uFade: { value: 1 },
      uReveal: { value: 0 },
      uHolo: { value: 0 },
      uCurl: { value: 0 },
      uScanY: { value: -1 },
      uScanK: { value: 0 },
      uScale: { value: 1 },
      uPr: { value: 1 },
      uGlow: { value: 0.74 },
      uMirror: { value: 0 },
      uY0: { value: Y0 },
      uDY: { value: DY },
      uHeight: { value: TOP_Y - Y0 },
      uRowR: { value: Array.from({ length: ROWS }, (_, j) => rowRadius(j)) },
      uColA: { value: th.glyph[0].clone() },
      uColB: { value: th.glyph[1].clone() },
      uColC: { value: th.glyph[2].clone() },
      uPal: { value: th.pal.map((v) => v.clone()) },
      uOrnPal: { value: th.orn.map((v) => v.clone()) },
      uStarCol: { value: th.star.clone() },
      uBeamCol: { value: th.beam.clone() },
    };
    this.time = 0;
    this.fade = 1;
    this.readyAt = 3.3;
    this.finaleAt = Infinity;
    this._clock = 0;
    this._lit = 0;
    this._orderPos = 0;
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();

    this._buildGlyphs();
    this._buildStarlight();
    this._buildOrnaments();
    this._buildStar();
    this._buildGifts();
    this._buildHangingGifts();
    this.gifts = [...this.giftItems, ...this.hangItems];
    this._buildProjector();
    this._buildBursts();
    this._buildMirror();
    this.update(0);
  }

  get bulbCount() {
    return this.bulbs.length;
  }

  get litCount() {
    return this._lit;
  }

  get progress() {
    return this.bulbs.length ? this._lit / this.bulbs.length : 0;
  }

  get allLit() {
    return this._lit >= this.bulbs.length;
  }

  setTheme(name) {
    if (THEMES[name]) this.theme = name;
  }

  _buildGlyphs() {
    const chars = Array.from(this.name).filter((c) => c.trim());
    const n = chars.length;
    const { tex, cols, rows } = makeGlyphAtlas(chars);
    const arc = [];
    const cell = [];
    const info = [];
    let cursor = 0;
    const addRow = (j, R, y, count) => {
      const step = CELL * glyphScale(R);
      for (let i = 0; i < count; i++) {
        const s = (i - (count - 1) / 2) * step;
        const ci = cursor++ % n;
        for (const back of [0, 1]) {
          arc.push(s, R, y, back);
          cell.push(ci % cols, rows - 1 - Math.floor(ci / cols));
          info.push(j, this.rng());
        }
      }
    };
    for (let j = 0; j < ROWS; j++) {
      const R = rowRadius(j);
      addRow(j, R, rowY(j), Math.max(3, Math.round((Math.PI * R) / (CELL * glyphScale(R)))));
    }
    for (let k = 0; k < 2; k++) addRow(-2 + k, 0.36, 0.24 + k * 0.44, 2);

    const plane = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.getAttribute('position'));
    geo.setAttribute('uv', plane.getAttribute('uv'));
    geo.instanceCount = arc.length / 4;
    geo.setAttribute('aArc', new THREE.InstancedBufferAttribute(new Float32Array(arc), 4));
    geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(new Float32Array(cell), 2));
    geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(new Float32Array(info), 2));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...this.uniforms,
        uAtlas: { value: tex },
        uGrid: { value: new THREE.Vector2(cols, rows) },
        uCell: { value: CELL },
        uR0: { value: R0 },
        uRows: { value: ROWS },
      },
      vertexShader: GLYPH_VERT,
      fragmentShader: GLYPH_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    this.glyphMat = mat;
    this.glyphMesh = mesh;
    this.group.add(mesh);
  }

  _buildStarlight() {
    const rng = this.rng;
    // 调色板下标：0 白 1 金 2 浅金 3 薄荷 4 阴影
    const N = { body: 5200, garland: 1400, dust: 260, halo: 500 };
    const total = N.body + N.garland + N.dust + N.halo;
    const position = new Float32Array(total * 3);
    const arc = new Float32Array(total * 4);
    const seed = new Float32Array(total * 4);
    const pal = new Float32Array(total);
    const size = new Float32Array(total);
    const kind = new Float32Array(total);
    let i = 0;
    const put = (p, a, c, s, k, sd) => {
      position.set(p, i * 3);
      arc.set(a, i * 4);
      seed.set(sd || [rng(), rng(), rng(), rng()], i * 4);
      pal[i] = c;
      size[i] = s;
      kind[i] = k;
      i++;
    };
    const span = TOP_Y - Y0;

    for (let n = 0; n < N.body; n++) {
      const t = Math.pow(rng(), 1.3) * 0.985;
      const y = Y0 + t * span;
      const Rs = surfaceRadius(t);
      const outer = rng() > 0.2;
      const r = Rs * (outer ? 0.84 + rng() * 0.16 : Math.sqrt(rng()) * 0.74);
      const th = (n * 2.399963 + rng() * 0.6) % TAU;
      const back = th > Math.PI ? 1 : 0;
      const pick = rng();
      const c = pick < 0.56 ? 0 : pick < 0.86 ? 1 : pick < 0.94 ? 4 : 3;
      put([0, y, 0], [(th - back * Math.PI) * r, r, y, back], c, 0.025 + Math.pow(rng(), 3) * 0.065, 0);
    }
    for (let n = 0; n < N.garland; n++) {
      const t = n / N.garland;
      const angle = t * TAU * 4.15;
      const r = surfaceRadius(t) * 1.045;
      put(
        [Math.cos(angle) * r, Y0 + t * span, Math.sin(angle) * r],
        [0, 0, 0, 0],
        rng() > 0.18 ? 1 : 2,
        0.035 + rng() * 0.04,
        1,
        [rng(), rng(), t, rng()]
      );
    }
    for (let n = 0; n < N.dust; n++) {
      const t = rng();
      const a = rng() * TAU;
      const r = surfaceRadius(t) + 0.06;
      put([Math.cos(a) * r, Y0 + t * span, Math.sin(a) * r], [0, 0, 0, 0], 1, 0.025 + rng() * 0.045, 2);
    }
    for (let n = 0; n < N.halo; n++) {
      const a = rng() * TAU;
      const r = 0.9 + rng() * 2.3;
      put(
        [Math.cos(a) * r, 0.05 + rng() * 0.1, Math.sin(a) * r],
        [0, 0, 0, 0],
        rng() > 0.3 ? 1 : 0,
        0.02 + rng() * 0.045,
        3
      );
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aArc', new THREE.BufferAttribute(arc, 4));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    geo.setAttribute('aPal', new THREE.BufferAttribute(pal, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aKind', new THREE.BufferAttribute(kind, 1));
    this.starlightMat = new THREE.ShaderMaterial({
      uniforms: { ...this.uniforms },
      vertexShader: STARLIGHT_VERT,
      fragmentShader: STARLIGHT_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(geo, this.starlightMat);
    pts.frustumCulled = false;
    pts.renderOrder = 2;
    this.starlightPts = pts;
    this.group.add(pts);
  }

  _buildOrnaments() {
    const rng = this.rng;
    const N = 84;
    const pos = new Float32Array(N * 3);
    const pal = new Float32Array(N);
    const info = new Float32Array(N * 2);
    this.bulbs = [];
    for (let i = 0; i < N; i++) {
      const f = rng() * (ROWS - 1);
      const j0 = Math.floor(f);
      const j1 = Math.min(ROWS - 1, j0 + 1);
      const R = lerp(rowRadius(j0), rowRadius(j1), f - j0) + 0.12;
      const a = rng() * TAU;
      const p = [Math.cos(a) * R, rowY(f), Math.sin(a) * R];
      pos.set(p, i * 3);
      const pi = (rng() * 3) | 0;
      pal[i] = pi;
      info.set([rng(), 0.13 + rng() * 0.08], i * 2);
      this.bulbs.push({ pos: new THREE.Vector3(...p), h: f / (ROWS - 1), pal: pi, lit: false });
    }
    // 自动点亮时从下往上走
    this._order = this.bulbs.map((_, i) => i).sort((a, b) => this.bulbs[a].h - this.bulbs[b].h);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aPal', new THREE.BufferAttribute(pal, 1));
    geo.setAttribute('aInfo', new THREE.BufferAttribute(info, 2));
    this.litAttr = new THREE.BufferAttribute(new Float32Array(N), 1);
    geo.setAttribute('aLit', this.litAttr);
    this.ornMat = new THREE.ShaderMaterial({
      uniforms: {
        uPop: { value: 0 },
        uScale: this.uniforms.uScale,
        uTime: this.uniforms.uTime,
        uFade: this.uniforms.uFade,
        uMirror: { value: 0 },
        uOrnPal: this.uniforms.uOrnPal,
      },
      vertexShader: ORN_VERT,
      fragmentShader: ORN_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(geo, this.ornMat);
    pts.frustumCulled = false;
    pts.renderOrder = 3;
    this.ornPts = pts;
    this.group.add(pts);
  }

  _buildStar() {
    const g = (this.star = new THREE.Group());
    g.position.y = STAR_Y;
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uniforms.uTime, uOn: { value: 0 }, uStarCol: this.uniforms.uStarCol },
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.starMesh = new THREE.Mesh(starGeometry(0.44, 0.18, 0.14), this.starMat);
    this.starGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.glow,
        color: 0xffd9a0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0,
        fog: false,
      })
    );
    g.add(this.starMesh, this.starGlow);
    if (this.textures.flare) {
      this.starFlare = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.textures.flare,
          color: 0xffe2b0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          transparent: true,
          opacity: 0,
          fog: false,
        })
      );
      g.add(this.starFlare);
    }
    g.scale.setScalar(0.0001);
    this.group.add(g);

    // 树身整体的柔光，让全息树像一束立着的光
    this.bodyGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.glow,
        color: 0x2fe39a,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        transparent: true,
        opacity: 0,
        fog: false,
      })
    );
    this.bodyGlow.position.set(0, (Y0 + TOP_Y) / 2, 0);
    this.bodyGlow.scale.set(5.6, 7.2, 1);
    this.bodyGlow.renderOrder = 1;
    this.group.add(this.bodyGlow);
  }

  // 礼物是实体：先画并写入深度，全息字形在它前面的部分才会盖住它
  _giftMaterial(h, lift) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uFade: this.uniforms.uFade,
        uK: { value: 0 },
        uOpen: { value: 0 },
        uLift: { value: lift },
        uLidY: { value: h - lidHeight(h) / 2 },
      },
      vertexShader: GIFT_VERT,
      fragmentShader: GIFT_FRAG,
      transparent: true,
      depthWrite: true,
    });
  }

  // 掀开盒盖后从盒口冒出来的一团光，用现成的光晕贴图，着色器跟别的光晕共用
  _giftHalo(size) {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.glow,
        color: 0xffd58a,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      })
    );
    s.scale.setScalar(size);
    s.visible = false;
    s.renderOrder = 2;
    return s;
  }

  _buildGifts() {
    const rng = this.rng;
    const N = 5;
    const glowGeo = new THREE.PlaneGeometry(1, 1);
    this.giftItems = [];
    for (let i = 0; i < N; i++) {
      const w = lerp(0.3, 0.5, rng());
      const h = lerp(0.22, 0.4, rng());
      const d = lerp(0.3, 0.48, rng());
      const st = GIFT_STYLES[i % GIFT_STYLES.length];
      const mat = this._giftMaterial(h, h * 0.45 + 0.1);
      const mesh = new THREE.Mesh(giftGeometry(w, h, d, st.body, st.ribbon), mat);
      // 摆在光锥两侧：正中间留给光锥和底部的祝福语
      const side = i % 2 ? 1 : -1;
      const u = Math.min(1, (Math.floor(i / 2) + rng() * 0.8) / 2.2);
      const ang = Math.PI / 2 + side * lerp(0.78, 1.45, u);
      const rad = lerp(1.72, 2.0, rng());
      mesh.position.set(Math.cos(ang) * rad, 0, Math.sin(ang) * rad);
      mesh.rotation.y = rng() * TAU;
      mesh.scale.setScalar(0.0001);
      mesh.renderOrder = 1;
      const glow = new THREE.Mesh(
        glowGeo,
        new THREE.MeshBasicMaterial({
          map: this.textures.glow,
          color: new THREE.Color(...st.body),
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        })
      );
      glow.rotation.x = -Math.PI / 2;
      glow.position.set(mesh.position.x, 0.03, mesh.position.z);
      glow.scale.setScalar(Math.max(w, d) * 3.4);
      glow.renderOrder = 1;
      const halo = this._giftHalo(Math.max(w, d) * 2.8);
      halo.position.set(mesh.position.x, h * 0.9, mesh.position.z);
      this.group.add(glow, mesh, halo);
      this.giftItems.push({
        mesh,
        mat,
        glow,
        halo,
        delay: 0.1 + i * 0.1,
        center: new THREE.Vector3(mesh.position.x, h * 0.5, mesh.position.z),
        radius: Math.max(w, d) * 0.6,
        top: h,
        k: 0,
        open: 0,
        openK: 0,
        note: GIFT_NOTES[i % GIFT_NOTES.length],
      });
    }
  }

  // 挂在每层裙摆最宽那一行的礼物，用细线吊着轻轻晃
  _buildHangingGifts() {
    const rng = this.rng;
    const stringGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -1, 0),
    ]);
    this.hangItems = [];
    for (const [j, n] of [
      [3, 3],
      [6, 3],
      [9, 2],
    ]) {
      const R = rowRadius(j) + 0.07;
      const scale = lerp(1, 0.6, j / (ROWS - 1));
      for (let k = 0; k < n; k++) {
        const a = Math.PI / 2 + ((k - (n - 1) / 2) * 2.7) / n + (rng() - 0.5) * 0.5;
        const s = lerp(0.14, 0.2, rng()) * scale;
        const w = s * lerp(0.9, 1.2, rng());
        const h = s * lerp(0.75, 1.05, rng());
        const d = s * lerp(0.9, 1.2, rng());
        const drop = lerp(0.16, 0.34, rng()) * scale + 0.05;
        const st = GIFT_STYLES[(this.hangItems.length + 1) % GIFT_STYLES.length];
        const mat = this._giftMaterial(h, h * 0.5 + 0.06);
        const mesh = new THREE.Mesh(giftGeometry(w, h, d, st.body, st.ribbon), mat);
        mesh.position.y = -drop - h;
        mesh.rotation.y = rng() * TAU;
        mesh.renderOrder = 1;
        const lineMat = new THREE.LineBasicMaterial({
          color: 0xffe2b0,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        });
        const line = new THREE.Line(stringGeo, lineMat);
        line.scale.y = drop + 0.02;
        const halo = this._giftHalo(Math.max(w, d) * 3.4);
        halo.position.set(0, -drop - h * 0.9, 0);
        const g = new THREE.Group();
        g.position.set(Math.cos(a) * R, rowY(j) - 0.05, Math.sin(a) * R);
        g.add(line, mesh, halo);
        g.scale.setScalar(0.0001);
        this.group.add(g);
        this.hangItems.push({
          g,
          mat,
          lineMat,
          halo,
          phase: rng() * TAU,
          delay: 0.05 + rng() * 0.5,
          center: new THREE.Vector3(g.position.x, g.position.y - drop - h * 0.5, g.position.z),
          radius: Math.max(w, d) * 0.8,
          top: h,
          k: 0,
          open: 0,
          openK: 0,
          note: GIFT_NOTES[(this.hangItems.length + this.giftItems.length) % GIFT_NOTES.length],
        });
      }
    }
  }

  _buildProjector() {
    const g = (this.projector = new THREE.Group());
    const additive = { transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false };
    this.floorGlow = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.MeshBasicMaterial({ map: this.textures.glow, color: 0x35e8a0, ...additive })
    );
    this.floorGlow.rotation.x = -Math.PI / 2;
    this.floorGlow.position.y = 0.02;
    this.rings = [0.24, 1.0, 1.72].map((r, i) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(r, r + (i === 0 ? 0.06 : 0.03), 96),
        new THREE.MeshBasicMaterial({ color: 0x8ff7cf, side: THREE.DoubleSide, ...additive })
      );
      m.rotation.x = -Math.PI / 2;
      m.position.y = 0.03;
      g.add(m);
      return m;
    });
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uniforms.uTime, uK: { value: 0 }, uBeamCol: this.uniforms.uBeamCol },
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(R0 + 0.1, 0.18, Y0, 72, 1, true), this.beamMat);
    beam.position.y = Y0 / 2;
    beam.renderOrder = 0; // 先于礼物画，礼物不会被光锥罩成一片淡绿
    this.dustMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uniforms.uTime,
        uScale: this.uniforms.uScale,
        uK: { value: 0 },
        uBeamCol: this.uniforms.uBeamCol,
      },
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const N = 240;
    const seed = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) seed.set([this.rng(), this.rng(), 0.02 + this.rng() * 0.03], i * 3);
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    const dust = new THREE.Points(dustGeo, this.dustMat);
    dust.frustumCulled = false;
    dust.renderOrder = 3;
    g.add(this.floorGlow, beam, dust);
    this.group.add(g);
  }

  // 点亮时迸出的火花：固定容量、循环覆盖的粒子池
  _buildBursts() {
    const N = 360;
    const b = (this.burst = {
      N,
      head: 0,
      pos: new Float32Array(N * 3),
      vel: new Float32Array(N * 3),
      col: new Float32Array(N * 3),
      size: new Float32Array(N),
      life: new Float32Array(N),
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(b.pos, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(b.col, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(b.size, 1));
    geo.setAttribute('aLife', new THREE.BufferAttribute(b.life, 1));
    b.geo = geo;
    const pts = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: { uScale: this.uniforms.uScale },
        vertexShader: BURST_VERT,
        fragmentShader: BURST_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      })
    );
    pts.frustumCulled = false;
    pts.renderOrder = 6;
    this.group.add(pts);
  }

  // 雪地上的倒影：同一批几何体沿地面翻折，着色器里按离地深度压暗
  _buildMirror() {
    const g = new THREE.Group();
    g.scale.y = -1;
    const mk = (src) =>
      new THREE.ShaderMaterial({
        uniforms: { ...src.uniforms, uMirror: { value: 1 } },
        vertexShader: src.vertexShader,
        fragmentShader: src.fragmentShader,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
    const add = (o) => {
      o.frustumCulled = false;
      o.renderOrder = 0;
      g.add(o);
    };
    add(new THREE.Mesh(this.glyphMesh.geometry, mk(this.glyphMat)));
    add(new THREE.Points(this.starlightPts.geometry, mk(this.starlightMat)));
    add(new THREE.Points(this.ornPts.geometry, mk(this.ornMat)));
    this.group.add(g);
  }

  _spawn(x, y, z, c, count, speed, size = 1) {
    const b = this.burst;
    for (let n = 0; n < count; n++) {
      const i = b.head;
      b.head = (b.head + 1) % b.N;
      const a = Math.random() * TAU;
      const e = Math.acos(2 * Math.random() - 1) - Math.PI / 2;
      const s = speed * (0.35 + Math.random() * 0.65);
      const k = i * 3;
      b.pos[k] = x;
      b.pos[k + 1] = y;
      b.pos[k + 2] = z;
      b.vel[k] = Math.cos(a) * Math.cos(e) * s;
      b.vel[k + 1] = Math.sin(e) * s + 0.25 * speed;
      b.vel[k + 2] = Math.sin(a) * Math.cos(e) * s;
      b.col[k] = c.x;
      b.col[k + 1] = c.y;
      b.col[k + 2] = c.z;
      b.size[i] = (0.05 + Math.random() * 0.07) * size;
      b.life[i] = 0.6 + Math.random() * 0.4;
    }
    const at = b.geo.attributes;
    at.position.needsUpdate = true;
    at.aColor.needsUpdate = true;
    at.aSize.needsUpdate = true;
    at.aLife.needsUpdate = true;
  }

  _lightBulb(i) {
    const b = this.bulbs[i];
    if (b.lit) return false;
    b.lit = true;
    this._lit++;
    this.litAttr.array[i] = this.uniforms.uTime.value + 0.001;
    this.litAttr.needsUpdate = true;
    this._spawn(b.pos.x, b.pos.y, b.pos.z, this.uniforms.uOrnPal.value[b.pal], 5, 0.9);
    return true;
  }

  // 指针划过的地方点亮灯珠，返回这次新点亮的灯珠高度（0..1），给铃音定音高
  lightNear(x, y, radius, camera, size) {
    const out = [];
    const v = this._v;
    for (let i = 0; i < this.bulbs.length; i++) {
      const b = this.bulbs[i];
      if (b.lit) continue;
      v.copy(b.pos).applyMatrix4(this.group.matrixWorld).project(camera);
      if (Math.hypot((v.x * 0.5 + 0.5) * size.w - x, (-v.y * 0.5 + 0.5) * size.h - y) > radius) continue;
      if (this._lightBulb(i)) out.push(b.h);
    }
    return out;
  }

  // 没人动手时由下往上替玩家点完，返回这一帧新点亮的数量
  autoLight(k) {
    const target = Math.ceil(k * this.bulbs.length);
    let n = 0;
    while (this._lit < target && this._orderPos < this._order.length) {
      if (this._lightBulb(this._order[this._orderPos++])) n++;
    }
    return n;
  }

  celebrate() {
    if (this.finaleAt !== Infinity) return;
    this.finaleAt = this.time;
    const c = this.uniforms.uStarCol.value;
    this._spawn(0, STAR_Y, 0, c, 70, 2.6, 1.6);
    this._spawn(0, STAR_Y, 0, c, 40, 1.2, 0.9);
  }

  // 屏幕上离指针最近的礼物。礼物在画面里很小，判定半径给得宽一些
  pickGift(x, y, camera, size) {
    const a = this._v;
    const b = this._v2;
    let best = null;
    let bestD = Infinity;
    for (const it of this.gifts) {
      if (it.k < 0.6) continue;
      a.copy(it.center).applyMatrix4(this.group.matrixWorld);
      b.copy(a).addScaledVector(camera.up, it.radius).project(camera);
      a.project(camera);
      const sx = (a.x * 0.5 + 0.5) * size.w;
      const sy = (-a.y * 0.5 + 0.5) * size.h;
      const r = Math.max(26, Math.hypot((b.x - a.x) * 0.5 * size.w, (b.y - a.y) * 0.5 * size.h) * 1.3);
      const d = Math.hypot(sx - x, sy - y);
      if (d < r && d < bestD) {
        bestD = d;
        best = it;
      }
    }
    return best;
  }

  // 同一时间只开一个礼物，返回这次是打开还是合上
  toggleGift(it) {
    const opening = it.open === 0;
    for (const g of this.gifts) g.open = 0;
    if (opening) {
      it.open = 1;
      this._spawn(it.center.x, it.center.y + it.top * 0.5, it.center.z, this.uniforms.uStarCol.value, 18, 1.2, 0.85);
    }
    return opening;
  }

  closeGifts() {
    for (const g of this.gifts) g.open = 0;
  }

  // 礼物在屏幕上的位置和半径，纸条跟着它走
  giftScreen(it, camera, size) {
    const a = this._v.copy(it.center).applyMatrix4(this.group.matrixWorld);
    const b = this._v2.copy(a).addScaledVector(camera.up, it.radius).project(camera);
    a.project(camera);
    return {
      x: (a.x * 0.5 + 0.5) * size.w,
      y: (-a.y * 0.5 + 0.5) * size.h,
      r: Math.hypot((b.x - a.x) * 0.5 * size.w, (b.y - a.y) * 0.5 * size.h),
    };
  }

  setPointScale(v, pr = 1) {
    this.uniforms.uScale.value = v;
    this.uniforms.uPr.value = pr;
  }

  update(time) {
    const t = this.time;
    const f = this.fade;
    const u = this.uniforms;
    const dt = Math.min(Math.max(time - this._clock, 0), 0.1);
    this._clock = time;
    u.uTime.value = time;
    u.uFade.value = f;
    u.uReveal.value = seg(t, 0.1, 1.3);
    u.uHolo.value = easeInOutCubic(seg(t, 1.3, 2.2));
    u.uCurl.value = easeInOutCubic(seg(t, 1.5, 2.9));
    const sweep = seg(t, 1.25, 2.5);
    u.uScanY.value = lerp(-0.3, TOP_Y + 0.5, sweep);
    u.uScanK.value = Math.sin(Math.PI * sweep);

    // 点亮进度：树身亮度跟着涨，全部点亮后放一次烟花
    const done = t >= this.finaleAt;
    const ft = t - this.finaleAt;
    const boom = done ? Math.exp(-ft * 2.6) : 0;
    const p = this.progress;
    u.uGlow.value = done ? 1 + boom * 0.35 : 0.74 + 0.26 * p;

    const pk = seg(t, 0.05, 0.5) * f;
    this.floorGlow.material.opacity = 0.5 * pk;
    this.rings.forEach((m, i) => {
      m.material.opacity = (i === 0 ? 0.9 : 0.45) * pk;
    });
    this.beamMat.uniforms.uK.value = pk * (0.55 + 0.45 * u.uHolo.value);
    this.dustMat.uniforms.uK.value = pk;

    this.ornMat.uniforms.uPop.value = seg(t, 2.7, 3.2);

    const sk = seg(t, 2.4, 3.0);
    const starOn = done ? 0.55 + 0.45 * easeOutCubic(seg(ft, 0, 0.35)) : 0.18 + 0.42 * p;
    this.star.scale.setScalar(Math.max(0.0001, easeOutCubic(sk) * f * (1 + boom * 0.35)));
    this.starMat.uniforms.uOn.value = sk * starOn * f;
    this.starGlow.material.opacity = (0.12 + 0.3 * starOn + boom * 0.5) * sk * f;
    this.starGlow.scale.setScalar(1.4 + Math.sin(time * 2.1) * 0.08 + boom * 1.6);
    if (this.starFlare) {
      this.starFlare.material.opacity = (0.1 + 0.4 * starOn + boom * 0.4) * sk * f;
      this.starFlare.scale.setScalar(2.6 + Math.sin(time * 1.7) * 0.15 + boom * 2.2);
    }
    this.starMesh.rotation.y = -this.group.rotation.y;
    this.bodyGlow.material.opacity = (0.16 * u.uHolo.value * (0.7 + 0.3 * p) + boom * 0.14) * f;

    // 礼物在全部点亮之后才登场
    const gt = done ? ft : -1;
    for (const it of this.giftItems) {
      const k = seg(gt, 0.15 + it.delay, 0.65 + it.delay);
      it.k = k;
      it.mesh.scale.setScalar(Math.max(0.0001, easeOutCubic(k) * f));
      it.mat.uniforms.uK.value = k;
      it.glow.material.opacity = 0.18 * k * f;
    }
    for (const it of this.hangItems) {
      const k = seg(gt, 0.1 + it.delay, 0.6 + it.delay);
      it.k = k;
      it.g.scale.setScalar(Math.max(0.0001, easeOutCubic(k) * f));
      it.mat.uniforms.uK.value = k;
      it.lineMat.opacity = 0.5 * k * f;
      it.g.rotation.z = Math.sin(time * 1.15 + it.phase) * 0.16;
      it.g.rotation.x = Math.cos(time * 0.9 + it.phase * 1.7) * 0.12;
    }
    // 掀开的盒盖：约 0.2 秒到位，点下去立刻有反应
    for (const it of this.gifts) {
      if (it.openK !== it.open) {
        it.openK += (it.open - it.openK) * (1 - Math.exp(-dt * 18));
        if (Math.abs(it.open - it.openK) < 0.004) it.openK = it.open;
      }
      it.mat.uniforms.uOpen.value = it.openK;
      it.halo.visible = it.openK > 0.01;
      it.halo.material.opacity = 0.8 * it.openK * f;
    }

    // 主题切换：颜色平滑过渡
    const tv = THEMES[this.theme].v;
    const k = 1 - Math.exp(-dt * 5);
    u.uColA.value.lerp(tv.glyph[0], k);
    u.uColB.value.lerp(tv.glyph[1], k);
    u.uColC.value.lerp(tv.glyph[2], k);
    for (let i = 0; i < 5; i++) u.uPal.value[i].lerp(tv.pal[i], k);
    for (let i = 0; i < 3; i++) u.uOrnPal.value[i].lerp(tv.orn[i], k);
    u.uStarCol.value.lerp(tv.star, k);
    u.uBeamCol.value.lerp(tv.beam, k);
    this.bodyGlow.material.color.lerp(tv.glow, k);
    this.floorGlow.material.color.lerp(tv.glow, k);
    this.starGlow.material.color.lerp(tv.starGlow, k);
    if (this.starFlare) this.starFlare.material.color.lerp(tv.flare, k);
    for (const m of this.rings) m.material.color.lerp(tv.ring, k);

    // 火花
    const b = this.burst;
    let alive = false;
    for (let i = 0; i < b.N; i++) {
      if (b.life[i] <= 0) continue;
      alive = true;
      b.life[i] = Math.max(0, b.life[i] - dt * 1.5);
      const q = i * 3;
      const drag = 1 - dt * 2.2;
      b.pos[q] += b.vel[q] * dt;
      b.pos[q + 1] += b.vel[q + 1] * dt;
      b.pos[q + 2] += b.vel[q + 2] * dt;
      b.vel[q] *= drag;
      b.vel[q + 1] = b.vel[q + 1] * drag - 0.5 * dt;
      b.vel[q + 2] *= drag;
    }
    if (alive) {
      b.geo.attributes.position.needsUpdate = true;
      b.geo.attributes.aLife.needsUpdate = true;
    }
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const mat = o.material;
      if (!mat) return;
      if (mat.map && mat.map !== this.textures.glow && mat.map !== this.textures.flare) mat.map.dispose();
      if (mat.uniforms && mat.uniforms.uAtlas) mat.uniforms.uAtlas.value.dispose();
      mat.dispose();
    });
  }
}
