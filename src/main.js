import * as THREE from 'three/webgpu';
import {
  abs, color, dot, float, hash, instanceIndex, instancedDynamicBufferAttribute, normalView,
  pass, positionViewDirection, sin, time, uv, vec3, vec4,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import data from './galaxy.json';

const DAY = 86400000;
const start = Date.parse(data.start);
const totalDays = Math.round((Date.parse(data.generated) - start) / DAY);
const DAYS_PER_SEC = 110;
const STAR_POOL = 2500;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- data -> planets + a flat, day-sorted event list ----------
const rand = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
// Older repos orbit close to the core; radius follows age RANK so busy recent years do not pile up on one ring.
const rank = new Map([...data.repos.keys()].sort((a, b) => data.repos[a].days[0][0] - data.repos[b].days[0][0]).map((idx, k) => [idx, k]));
const repos = data.repos.map((r, i) => {
  const first = r.days[0][0];
  const radius = 5 + 27 * Math.sqrt(rank.get(i) / (data.repos.length - 1)) + (rand(i) - 0.5) * 1.5;
  return {
    ...r, i, first, last: r.days.at(-1)[0], radius,
    angle: i * 2.39996, tilt: (rand(i + 50) - 0.5) * 0.25,
    speed: 0.25 / Math.sqrt(radius),
    col: new THREE.Color(r.color ?? new THREE.Color().setHSL(0.55 + rand(i + 9) * 0.2, 0.65, 0.62).getStyle()),
    cum: 0, size: 0, pulse: 0, pos: new THREE.Vector3(),
  };
});
const events = repos.flatMap((r) => r.days.map(([day, count]) => ({ day, count, r }))).sort((a, b) => a.day - b.day);

// ---------- renderer / scene ----------
const renderer = new THREE.WebGPURenderer({ antialias: true }); // falls back to WebGL2 by itself
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 600);
camera.position.set(0, 34, 66);
const controls = new OrbitControls(camera, renderer.domElement);
Object.assign(controls, { enableDamping: true, autoRotate: !reduceMotion, autoRotateSpeed: 0.25, minDistance: 8, maxDistance: 140 });

const glow = (c, mul = 1) => {
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const falloff = float(1).sub(uv().sub(0.5).length().mul(2)).max(0).pow(2.2);
  m.colorNode = vec4(c.mul(falloff).mul(mul), falloff);
  return m;
};

// Core star.
const core = new THREE.Sprite(glow(color('#ffd9a8'), 2.2));
core.scale.setScalar(7);
scene.add(core);

// Background stars: positions are computed on the GPU from the instance index.
const bgMat = glow(color('#bcd0ff'), 0.9);
const dir = vec3(hash(instanceIndex).sub(0.5), hash(instanceIndex.add(7)).sub(0.5), hash(instanceIndex.add(13)).sub(0.5)).normalize();
bgMat.positionNode = dir.mul(hash(instanceIndex.add(21)).mul(160).add(140));
bgMat.colorNode = bgMat.colorNode.mul(sin(time.mul(hash(instanceIndex).mul(3).add(0.5)).add(hash(instanceIndex.add(3)).mul(6.28))).mul(0.35).add(0.65));
bgMat.scaleNode = hash(instanceIndex.add(5)).mul(0.9).add(0.3);
const bg = new THREE.Sprite(bgMat);
bg.count = 6000;
bg.frustumCulled = false;
scene.add(bg);

// Planets: one instance per repository, fresnel rim so they read as spheres without lights.
const planetMat = new THREE.MeshBasicNodeMaterial();
const fres = float(1).sub(abs(dot(normalView, positionViewDirection))).pow(2);
planetMat.colorNode = vec3(0.22).add(fres.mul(1.9));
const planets = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18), planetMat, repos.length);
repos.forEach((r) => planets.setColorAt(r.i, r.col));
planets.frustumCulled = false;
planets.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200);
scene.add(planets);

// Shooting stars: CPU-simulated pool, positions streamed to the GPU each frame.
const starPos = new THREE.InstancedBufferAttribute(new Float32Array(STAR_POOL * 3), 3);
const starAlpha = new THREE.InstancedBufferAttribute(new Float32Array(STAR_POOL), 1);
const starMat = glow(color('#ffffff'), 1.6);
starMat.positionNode = instancedDynamicBufferAttribute(starPos);
starMat.colorNode = starMat.colorNode.mul(instancedDynamicBufferAttribute(starAlpha));
starMat.scaleNode = float(0.5);
const stars = new THREE.Sprite(starMat);
stars.count = STAR_POOL;
stars.frustumCulled = false;
scene.add(stars);
const pool = Array.from({ length: STAR_POOL }, () => ({ live: false, t: 0, dur: 1, from: new THREE.Vector3(), r: null }));
let poolCursor = 0;

const spawn = (r, n) => {
  for (let k = 0; k < n; k++) {
    const s = pool[poolCursor];
    poolCursor = (poolCursor + 1) % STAR_POOL; // ponytail: oldest star is recycled when the pool is full
    s.live = true; s.t = 0; s.dur = 0.8 + Math.random() * 0.7; s.r = r;
    s.from.randomDirection().multiplyScalar(30 + Math.random() * 25).add(r.pos);
  }
};

const pipeline = new THREE.RenderPipeline(renderer);
const scenePass = pass(scene, camera);
pipeline.outputNode = scenePass.add(bloom(scenePass, 0.9, 0.45, 0.05));

// ---------- timeline ----------
let day = 0, cursor = 0, playing = !reduceMotion;
const resetTo = () => { cursor = 0; repos.forEach((r) => { r.cum = 0; }); pool.forEach((s) => { s.live = false; }); };
const advance = (to, withStars) => {
  if (to < day) resetTo();
  while (cursor < events.length && events[cursor].day <= to) {
    const e = events[cursor++];
    e.r.cum += e.count;
    if (withStars) spawn(e.r, Math.min(e.count, 5));
  }
  day = to;
};

const $ = (id) => document.getElementById(id);
const fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
$('scrub').max = totalDays;
const setPlaying = (p) => { playing = p; $('play').textContent = p ? 'Pause' : 'Play'; $('play').ariaLabel = p ? 'Pause' : 'Play'; };
setPlaying(playing);
$('play').onclick = () => { if (!playing && day >= totalDays) advance(0, false); setPlaying(!playing); };
$('replay').onclick = () => { advance(0, false); setPlaying(true); };
$('scrub').oninput = (e) => { setPlaying(false); advance(+e.target.value, false); };
addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); $('play').click(); } });
if (reduceMotion) advance(totalDays, false);

// ---------- hover / click ----------
const ray = new THREE.Raycaster();
const mouse = new THREE.Vector2(-9, -9);
let hovered = null;
addEventListener('pointermove', (e) => {
  mouse.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  $('tip').style.left = `${e.clientX + 14}px`;
  $('tip').style.top = `${e.clientY + 14}px`;
});
renderer.domElement.addEventListener('click', () => { if (hovered?.url) open(hovered.url, '_blank', 'noopener'); });

// ---------- loop ----------
const dummy = new THREE.Object3D();
const timer = new THREE.Timer();
let shownDay = -1, shownTotal = -1;

renderer.setAnimationLoop((t) => {
  timer.update(t);
  const dt = Math.min(timer.getDelta(), 0.05);
  if (playing) {
    advance(Math.min(day + dt * DAYS_PER_SEC, totalDays), true);
    if (day >= totalDays) setPlaying(false);
  }

  for (const r of repos) {
    r.angle += r.speed * dt;
    r.pos.set(Math.cos(r.angle) * r.radius, Math.sin(r.angle) * r.radius * r.tilt, Math.sin(r.angle) * r.radius);
    const target = r.cum ? 0.14 + 0.1 * Math.log2(1 + r.cum) : 0;
    r.size += (target - r.size) * Math.min(1, dt * 4);
    r.pulse *= Math.exp(-dt * 5);
    dummy.position.copy(r.pos);
    dummy.scale.setScalar(r.size * (1 + r.pulse));
    dummy.updateMatrix();
    planets.setMatrixAt(r.i, dummy.matrix);
  }
  planets.instanceMatrix.needsUpdate = true;

  for (let k = 0; k < STAR_POOL; k++) {
    const s = pool[k];
    if (s.live) {
      s.t += dt / s.dur;
      if (s.t >= 1) { s.live = false; s.r.pulse = Math.min(s.r.pulse + 0.12, 0.6); }
    }
    const p = s.live ? s.from.clone().lerp(s.r.pos, s.t * s.t) : s.from;
    starPos.setXYZ(k, p.x, p.y, p.z);
    starAlpha.setX(k, s.live ? Math.min(1, s.t * 4) : 0);
  }
  starPos.needsUpdate = true;
  starAlpha.needsUpdate = true;

  // HUD, only when it changes.
  const d = Math.floor(day);
  const total = repos.reduce((s, r) => s + r.cum, 0);
  if (d !== shownDay || total !== shownTotal) {
    shownDay = d; shownTotal = total;
    $('date').textContent = fmt.format(start + d * DAY);
    const born = repos.filter((r) => r.cum).length;
    $('stats').textContent = `${total.toLocaleString('en')} commits · ${born} repositories`;
    if (!$('scrub').matches(':active')) $('scrub').value = d;
  }

  ray.setFromCamera(mouse, camera);
  const hit = ray.intersectObject(planets)[0];
  hovered = hit && repos[hit.instanceId].cum ? repos[hit.instanceId] : null;
  const tip = $('tip');
  if (hovered) {
    const r = hovered;
    tip.innerHTML = `<b>${r.name ?? 'Private project'}</b><br>${r.cum.toLocaleString('en')} commits<br>${monthFmt.format(start + r.first * DAY)} to ${monthFmt.format(start + r.last * DAY)}${r.url ? '<br>Click to open on GitHub' : ''}`;
    tip.style.display = 'block';
  } else tip.style.display = 'none';
  renderer.domElement.style.cursor = hovered?.url ? 'pointer' : '';

  controls.update();
  pipeline.render();
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
