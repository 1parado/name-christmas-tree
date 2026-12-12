import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GlassShader } from './glass.js';
import { makeGroundAlpha, makeSnowGroundTexture } from './textures.js';
import { TAU, mulberry32 } from './util.js';

const BACKDROP = { z: -32, w: 84, h: 48, horizonV: 0.268 };
// 取景范围：树顶星尖、最靠前的地面礼物、树身半宽
const CONTENT = { top: 5.86, front: 2.25, halfW: 2.3 };

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.size = { w: 1, h: 1, pr: 1 };

    const renderer = (this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
    }));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;

    const scene = (this.scene = new THREE.Scene());
    scene.fog = new THREE.FogExp2(0x0a1428, 0.02);

    this.camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
    this.viewInput = { pos: new THREE.Vector3(0, 2.3, 7.6), target: new THREE.Vector3(0, 2.4, 0) };
    this.view = { mix: 0, zoom: 1 };
    this.reserve = 130; // 底部祝福语占掉的高度，由 main.js 量出来填进来
    this.fit = { d: 12, y: 1.95 };
    this._target = new THREE.Vector3();
    this._rp = new THREE.Vector3();
    this._rt = new THREE.Vector3();

    this._buildEnvironment();
    this._buildBackdrop();
    this._buildLights();
    this._buildGround();
    this._buildSnow();

    const pr = Math.min(window.devicePixelRatio || 1, 2);
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: pr >= 2 ? 2 : 4 });
    const composer = (this.composer = new EffectComposer(renderer, target));
    composer.addPass(new RenderPass(scene, this.camera));
    this.glassPass = new ShaderPass(GlassShader);
    composer.addPass(this.glassPass);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.45, 0.8);
    composer.addPass(this.bloom);
    composer.addPass(new OutputPass());

    this.resize();
  }

  // 供挂球反射用的暖色环境：暖窗光 + 一圈小彩灯 + 雪地反光
  _buildEnvironment() {
    const env = new THREE.Scene();
    env.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(60, 32, 16),
        new THREE.MeshBasicMaterial({ color: 0x0b1730, side: THREE.BackSide })
      )
    );
    const panel = (color, k, w, h, x, y, z) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide })
      );
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    panel(0xfff0dc, 5, 16, 12, -22, 12, 20);
    panel(0x9fc2ff, 2.5, 20, 14, 24, 10, -16);
    const rng = mulberry32(5);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * TAU;
      const c = new THREE.Color().setHSL(0.07 + rng() * 0.06, 1, 0.55).multiplyScalar(12);
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.8, 8, 6), new THREE.MeshBasicMaterial({ color: c }));
      b.position.set(Math.cos(a) * 34, (rng() - 0.35) * 22, Math.sin(a) * 34);
      env.add(b);
    }
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(50, 32),
      new THREE.MeshBasicMaterial({ color: 0x33415e })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -14;
    env.add(floor);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(env, 0.03).texture;
    pmrem.dispose();
    env.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        o.material.dispose();
      }
    });
  }

  _buildBackdrop() {
    const tex = new THREE.TextureLoader().load('./assets/img/bg-night.jpg');
    tex.colorSpace = THREE.SRGBColorSpace;
    const { z, w, h, horizonV } = BACKDROP;
    const camY = this.viewInput.pos.y;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: tex, fog: false, color: new THREE.Color(1, 1, 1) })
    );
    plane.position.set(0, camY - horizonV * h + h / 2, z);
    this.scene.add(plane);

    // 树身后的暗角，让树从背景光斑里跳出来
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, 'rgba(2,6,16,0.5)');
    g.addColorStop(0.5, 'rgba(2,6,16,0.26)');
    g.addColorStop(1, 'rgba(2,6,16,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    const shade = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 24),
      new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture(cv),
        transparent: true,
        depthWrite: false,
        fog: false,
      })
    );
    shade.position.set(0, 2.8, z + 0.5);
    this.scene.add(shade);
  }

  _buildLights() {
    this.scene.add(new THREE.HemisphereLight(0x9dbcff, 0x0c1424, 0.55));
    const moon = new THREE.DirectionalLight(0xa9c6ff, 0.9);
    moon.position.set(-6, 9, -5);
    this.scene.add(moon);
    const fill = new THREE.DirectionalLight(0xbfd2ff, 0.28);
    fill.position.set(5, 4, 8);
    this.scene.add(fill);
  }

  _buildGround() {
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(20, 96),
      new THREE.MeshStandardMaterial({
        map: makeSnowGroundTexture(),
        alphaMap: makeGroundAlpha(),
        color: new THREE.Color(0.08, 0.1, 0.17),
        roughness: 0.95,
        metalness: 0,
        transparent: true,
        envMapIntensity: 0.2,
      })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.renderOrder = -1;
    this.scene.add(ground);

    // 雪地上的细碎闪光
    const M = 280;
    const rng = mulberry32(31);
    const pos = new Float32Array(M * 3);
    const seed = new Float32Array(M * 3);
    for (let i = 0; i < M; i++) {
      const a = rng() * TAU;
      const r = 0.6 + Math.pow(rng(), 0.7) * 6.5;
      pos.set([Math.cos(a) * r, 0.03, Math.sin(a) * r], i * 3);
      seed.set([rng(), rng(), 0.02 + rng() * 0.03], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    this.sparkle = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uScale: { value: 1 } },
        vertexShader: /* glsl */ `
          attribute vec3 aSeed;
          uniform float uTime;
          uniform float uScale;
          varying float vA;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = aSeed.z * uScale / -mv.z;
            vA = pow(max(0.0, sin(uTime * (1.2 + aSeed.x * 2.6) + aSeed.y * 40.0)), 10.0);
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vA;
          void main() {
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.0, d) * vA;
            gl_FragColor = vec4(vec3(1.6, 1.7, 2.0) * a, a);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.sparkle.frustumCulled = false;
    this.sparkle.renderOrder = 3;
    this.scene.add(this.sparkle);
  }

  _buildSnow() {
    const N = 620;
    const rng = mulberry32(77);
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      pos.set([(rng() - 0.5) * 26, rng() * 11, -8 + rng() * 13.5], i * 3);
      seed.set([rng(), 0.3 + rng() * 0.5, 0.016 + rng() * 0.034], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 3));
    this.snow = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uScale: { value: 1 }, uMaxSize: { value: 9 } },
        vertexShader: /* glsl */ `
          attribute vec3 aSeed;
          uniform float uTime;
          uniform float uScale;
          uniform float uMaxSize;
          varying float vA;
          void main() {
            vec3 p = position;
            p.y = mod(p.y - uTime * aSeed.y, 11.0);
            p.x += sin(uTime * 0.6 + aSeed.x * 6.283) * 0.35 + sin(uTime * 0.23 + aSeed.x * 17.0) * 0.5;
            p.z += cos(uTime * 0.5 + aSeed.x * 4.0) * 0.3;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = min(aSeed.z * uScale / -mv.z, uMaxSize);
            vA = smoothstep(0.0, 0.9, p.y) * (1.0 - smoothstep(9.6, 11.0, p.y));
          }
        `,
        fragmentShader: /* glsl */ `
          varying float vA;
          void main() {
            float d = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.12, d) * vA * 0.72;
            gl_FragColor = vec4(vec3(1.0), a);
          }
        `,
        transparent: true,
        depthWrite: false,
      })
    );
    this.snow.frustumCulled = false;
    this.snow.renderOrder = 5;
    this.scene.add(this.snow);
  }

  // 让树顶到最靠前的礼物正好落在「顶部留白」和「底部祝福语」之间
  _fit() {
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const h = this.size.h;
    const topPx = Math.max(16, h * 0.035);
    const bottomPx = Math.min(h * 0.42, this.reserve);
    const A = 1 - (2 * topPx) / h;
    const B = 1 - (2 * bottomPx) / h;
    const dV = (CONTENT.top + B * half * CONTENT.front) / (half * (A + B));
    const dW = CONTENT.halfW / (half * this.camera.aspect);
    const d = Math.max(dV, dW);
    const y = dV >= dW ? B * half * (d - CONTENT.front) : CONTENT.top - A * half * d;
    this.fit = { d, y };
  }

  resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    let pr = Math.min(window.devicePixelRatio || 1, 2);
    const budget = 3.2e6;
    if (w * h * pr * pr > budget) pr = Math.sqrt(budget / (w * h));
    this.size = { w, h, pr };
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const scale = (h * pr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    this.pointScale = scale;
    this.snow.material.uniforms.uScale.value = scale;
    this.snow.material.uniforms.uMaxSize.value = 6 * pr;
    this.sparkle.material.uniforms.uScale.value = scale;
    this._fit();
  }

  update(time) {
    const m = this.view.mix;
    const d = this.fit.d * this.view.zoom;
    this._rp.set(0, this.fit.y, d);
    this.camera.position.lerpVectors(this.viewInput.pos, this._rp, m);
    this.camera.position.x += Math.sin(time * 0.21) * 0.2;
    this.camera.position.y += Math.sin(time * 0.33) * 0.06;
    this._rt.set(0, this.fit.y, 0);
    this._target.lerpVectors(this.viewInput.target, this._rt, m);
    this.camera.lookAt(this._target);
    this.snow.material.uniforms.uTime.value = time;
    this.sparkle.material.uniforms.uTime.value = time;
  }

  project(v) {
    const p = v.clone().project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * this.size.w, y: (-p.y * 0.5 + 0.5) * this.size.h };
  }

  addTree(tree) {
    this.scene.add(tree.group);
  }

  removeTree(tree) {
    this.scene.remove(tree.group);
  }

  render() {
    this.composer.render();
  }
}
