import * as THREE from 'three';
import { lerp, seg, easeInOutCubic, easeOutCubic } from './util.js';

export const GlassShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uHalf: { value: new THREE.Vector2(100, 38) },
    uRadius: { value: 38 },
    uOpacity: { value: 0 },
    uGlow: { value: 0 },
    uGlowSize: { value: 14 },
    uTime: { value: 0 },
    uPointer: { value: new THREE.Vector2(-9999, -9999) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uRes;
    uniform vec2 uCenter;
    uniform vec2 uHalf;
    uniform float uRadius;
    uniform float uOpacity;
    uniform float uGlow;
    uniform float uGlowSize;
    uniform float uTime;
    uniform vec2 uPointer;
    varying vec2 vUv;

    float sdRoundBox(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + r;
      return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    }

    void main() {
      vec2 frag = vUv * uRes;
      vec2 p = frag - uCenter;
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 col = base.rgb;

      if (uOpacity > 0.001) {
        float wob = (sin(p.x * 0.021 + uTime * 1.9) + cos(p.y * 0.027 - uTime * 1.4)) * 1.1;
        float d = sdRoundBox(p, uHalf, uRadius) + wob;

        float sh = smoothstep(36.0, 0.0, d) * (1.0 - uGlow);
        col *= 1.0 - 0.3 * sh * uOpacity;

        if (d < 1.5) {
          float e = 1.5;
          vec2 gv = vec2(
            sdRoundBox(p + vec2(e, 0.0), uHalf, uRadius) - sdRoundBox(p - vec2(e, 0.0), uHalf, uRadius),
            sdRoundBox(p + vec2(0.0, e), uHalf, uRadius) - sdRoundBox(p - vec2(0.0, e), uHalf, uRadius));
          vec2 g = gv / max(length(gv), 1e-4);
          float bevel = min(uRadius * 0.9, 44.0);
          float t = clamp(-d / bevel, 0.0, 1.0);
          float lens = pow(1.0 - t, 2.4);
          vec2 off = -g * lens * 30.0 / uRes;
          vec2 uv = vUv + off;

          vec3 refr = vec3(
            texture2D(tDiffuse, uv + off * 0.12).r,
            texture2D(tDiffuse, uv).g,
            texture2D(tDiffuse, uv - off * 0.12).b);

          float r = 4.0 / uRes.y;
          vec3 soft = texture2D(tDiffuse, uv + vec2(r, 0.0)).rgb + texture2D(tDiffuse, uv - vec2(r, 0.0)).rgb
                    + texture2D(tDiffuse, uv + vec2(0.0, r)).rgb + texture2D(tDiffuse, uv - vec2(0.0, r)).rgb;
          refr = mix(refr, soft * 0.25, 0.3);

          vec3 glass = refr * 0.9 + vec3(0.010, 0.014, 0.028);
          float rim = pow(1.0 - t, 3.0);
          glass += rim * vec3(0.88, 0.94, 1.0) * 0.36;
          float spec = pow(max(dot(g, normalize(vec2(-0.5, 0.86))), 0.0), 5.0) * rim;
          glass += spec * vec3(1.0, 0.97, 0.9) * 0.85;
          float bounce = pow(max(dot(g, normalize(vec2(0.55, -0.83))), 0.0), 4.0) * rim;
          glass += bounce * vec3(1.0, 0.8, 0.6) * 0.2;

          float pd = length(frag - uPointer);
          glass += exp(-pd * pd / 7200.0) * 0.09;

          col = mix(col, glass, smoothstep(1.0, -1.0, d) * uOpacity);
        }
      }

      float gd = length(p);
      float s = max(uGlowSize, 1.0);
      float glow = exp(-gd * gd / (2.0 * s * s)) * 1.9 + exp(-gd * gd / (18.0 * s * s)) * 0.34;
      col += uGlow * glow * vec3(3.2, 2.3, 1.15);

      // 个别显卡驱动会产出 NaN/Inf，泛光会把它扩散成整屏黑，输出前统一清理
      if (!(col.r >= 0.0 && col.r <= 64.0)) col.r = 0.0;
      if (!(col.g >= 0.0 && col.g <= 64.0)) col.g = 0.0;
      if (!(col.b >= 0.0 && col.b <= 64.0)) col.b = 0.0;

      gl_FragColor = vec4(col, base.a);
    }
  `,
};

// 屏幕空间的液态玻璃胶囊：跟随输入框，提交后收缩成一滴光飞向树顶
export class LiquidGlass {
  constructor(pass) {
    this.u = pass.uniforms;
    this.state = 'hidden'; // hidden | idle | morph | fly | fade
    this.t = 0;
    this.opacity = 0;
    this.opacityTarget = 0;
    this.glow = 0;
    this.rect = { cx: 0, cy: 0, hw: 100, hh: 38 };
    this.cur = { cx: 0, cy: 0, hw: 100, hh: 38 };
    this.from = { cx: 0, cy: 0 };
    this.pointer = { x: -9999, y: -9999 };
    this.onArrive = null;
    this._arrived = false;
  }

  setRect(r) {
    this.rect = { cx: r.left + r.width / 2, cy: r.top + r.height / 2, hw: r.width / 2, hh: r.height / 2 };
  }

  show() {
    this.state = 'idle';
    this.opacityTarget = 1;
    Object.assign(this.cur, this.rect);
  }

  hide() {
    this.state = 'hidden';
    this.opacityTarget = 0;
  }

  launch() {
    this.state = 'morph';
    this.t = 0;
    this._arrived = false;
    Object.assign(this.cur, this.rect);
    this.from = { cx: this.cur.cx, cy: this.cur.cy };
  }

  // target: 光滴要飞向的屏幕坐标（CSS 像素）；未提供时原地收缩
  update(dt, time, size, target) {
    const u = this.u;
    const pr = size.pr;
    const vh = size.h;

    this.opacity += (this.opacityTarget - this.opacity) * (1 - Math.exp(-dt * 9));
    let cx;
    let cy;
    let hw;
    let hh;
    let glow = 0;
    let glowSize = 12;

    if (this.state === 'idle' || this.state === 'hidden') {
      const k = 1 - Math.exp(-dt * 14);
      this.cur.cx += (this.rect.cx - this.cur.cx) * k;
      this.cur.cy += (this.rect.cy - this.cur.cy) * k;
      this.cur.hw += (this.rect.hw - this.cur.hw) * k;
      this.cur.hh += (this.rect.hh - this.cur.hh) * k;
      cx = this.cur.cx;
      cy = this.cur.cy;
      hw = this.cur.hw * (1 + Math.sin(time * 1.3) * 0.006);
      hh = this.cur.hh * (1 + Math.sin(time * 1.7 + 1) * 0.012);
    } else if (this.state === 'morph') {
      this.t += dt;
      const k = easeInOutCubic(seg(this.t, 0, 0.5));
      const r = lerp(this.cur.hh, 15, k);
      hw = lerp(this.cur.hw, 15, k);
      hh = r;
      cx = this.cur.cx;
      cy = this.cur.cy;
      glow = k;
      glowSize = lerp(20, 11, k);
      if (this.t >= 0.5) {
        this.state = 'fly';
        this.t = 0;
        this.from = { cx, cy };
      }
    } else if (this.state === 'fly') {
      this.t += dt;
      const k = easeInOutCubic(seg(this.t, 0, 1.25));
      const tx = target ? target.x : this.from.cx;
      const ty = target ? target.y : this.from.cy - vh * 0.3;
      const mx = (this.from.cx + tx) / 2 + (tx - this.from.cx) * 0.35;
      const my = Math.min(this.from.cy, ty) - 40;
      const a = 1 - k;
      cx = a * a * this.from.cx + 2 * a * k * mx + k * k * tx;
      cy = a * a * this.from.cy + 2 * a * k * my + k * k * ty;
      hw = hh = lerp(15, 9, k);
      glow = 1;
      glowSize = lerp(11, 8, k);
      if (this.t >= 1.25) {
        this.state = 'fade';
        this.t = 0;
        if (!this._arrived) {
          this._arrived = true;
          this.onArrive && this.onArrive();
        }
      }
    } else {
      // fade：光滴到达后炸开
      this.t += dt;
      const k = seg(this.t, 0, 0.6);
      cx = target ? target.x : this.from.cx;
      cy = target ? target.y : this.from.cy;
      hw = hh = 9;
      glow = 1 - easeOutCubic(k);
      glowSize = lerp(10, 70, easeOutCubic(k));
      if (k >= 1) {
        this.state = 'hidden';
        this.opacity = 0;
        this.opacityTarget = 0;
      }
    }

    u.uRes.value.set(size.w * pr, size.h * pr);
    u.uCenter.value.set(cx * pr, (vh - cy) * pr);
    u.uHalf.value.set(Math.max(hw, 1) * pr, Math.max(hh, 1) * pr);
    u.uRadius.value = Math.min(hw, hh) * pr;
    u.uOpacity.value = this.state === 'hidden' ? this.opacity : Math.max(this.opacity, this.state === 'idle' ? 0 : 1);
    u.uGlow.value = glow;
    u.uGlowSize.value = glowSize * pr;
    u.uTime.value = time;
    u.uPointer.value.set(this.pointer.x * pr, (vh - this.pointer.y) * pr);
  }

  setPointer(x, y) {
    this.pointer.x = x;
    this.pointer.y = y;
  }
}
