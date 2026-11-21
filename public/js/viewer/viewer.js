// 3D/2D-просмотрщик сборки на three.js: сцена, камеры, подписи, смена темы.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { caseDims, boardPlacement, boardLayout, formFactorOf } from './layout.js';
import { buildCase } from './case-model.js';
import { buildParts } from './parts.js';
import { disposeTree } from './primitives.js';
import { clearLeds, tickLeds } from './materials.js';

const LABEL_GAP = 4;
const THEME_LOOK = {
  dark: {
    envIntensity: 0.85, light: 1.6, hemi: 0.3, shadow: 0.55, bloom: 0.65, bg: ['#10131b', '#050608'], grid: '#8aa0c8', gridOpacity: 0.22, rim: 1.2, interior: 150,
  },
  light: {
    envIntensity: 0.85, light: 2.4, hemi: 0.7, shadow: 0.25, bloom: 0.28, bg: ['#f3f5f9', '#c9cfdb'], grid: '#7e8aa6', gridOpacity: 0.16, rim: 0.4, interior: 40,
  },
};

/** Свет подсветки: у «серых» брендов (Lian Li, be quiet!) берём насыщенный синий, иначе пол светится серым. */
function glowColor(hex) {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return hsl.s < 0.3 ? '#4d8dff' : hex;
}

/** Сетка пола: тонкие линии, плавно исчезающие к краям (как «пол сцены» в BuildCores). */
function floorTexture(color) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 1024;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 1024, 1024);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  const cells = 32;
  for (let i = 0; i <= cells; i += 1) {
    const p = (i / cells) * 1024;
    ctx.globalAlpha = i % 4 === 0 ? 1 : 0.55;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 1024);
    ctx.moveTo(0, p);
    ctx.lineTo(1024, p);
    ctx.stroke();
  }
  // радиальное затухание
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-in';
  const g = ctx.createRadialGradient(512, 512, 60, 512, 512, 512);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.55)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1024, 1024);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Фон сцены: радиальный градиент в цвет темы (холст непрозрачный, чтобы постобработка не портила альфу). */
function backgroundTexture([inner, outer]) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(256, 210, 20, 256, 256, 380);
  g.addColorStop(0, inner);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** options.shiftY — сдвиг сцены вверх (доля высоты): в «герое» нижнюю часть кадра закрывает карточка со сборкой. */
export function createViewer(options = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  } catch {
    return null; // WebGL недоступен
  }

  const el = document.createElement('div');
  el.className = 'viewer';
  const labelLayer = document.createElement('div');
  labelLayer.className = 'viewer-labels';
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  lines.setAttribute('class', 'viewer-lines');
  el.append(renderer.domElement, lines, labelLayer);

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const sun = new THREE.DirectionalLight('#ffffff', 1.5);
  sun.position.set(40, 70, 60);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 5;
  Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, near: 10, far: 220 });
  sun.shadow.bias = -0.0004;
  // Заполняющий свет «из камеры»: в режиме 2D иначе внутренности корпуса остаются тёмными
  const fill = new THREE.DirectionalLight('#ffffff', 0.5);
  fill.position.set(10, 15, 100);
  const hemi = new THREE.HemisphereLight('#cfe0ff', '#3a3f4d', 0.3);
  scene.add(sun, fill, hemi);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), new THREE.ShadowMaterial({ opacity: 0.4 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const grid = new THREE.Mesh(
    new THREE.PlaneGeometry(380, 380),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false }),
  );
  grid.rotation.x = -Math.PI / 2;
  scene.add(grid);

  // Цветная «лужа» света под корпусом: подсветка RGB отражается от пола
  const poolTex = (() => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.25)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    return new THREE.CanvasTexture(c);
  })();
  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(130, 130),
    new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, depthWrite: false, toneMapped: false, opacity: 0.3, blending: THREE.AdditiveBlending }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.scale.set(1.35, 0.75, 1);
  scene.add(pool);

  // Контровые цветные источники — отделяют тёмный корпус от тёмного фона
  const rimL = new THREE.DirectionalLight('#6c8dff', 1.0);
  rimL.position.set(-70, 25, -30);
  const rimR = new THREE.DirectionalLight('#ff6aa8', 0.8);
  rimR.position.set(70, 20, -35);
  scene.add(rimL, rimR);

  const persp = new THREE.PerspectiveCamera(24, 1, 1, 900);
  const ortho = new THREE.OrthographicCamera(-50, 50, 50, -50, 1, 800);
  let camera = persp;
  let controls = null;

  // Постобработка: рендер в MSAA-буфер, свечение (bloom) для RGB-подсветки, тон-маппинг
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, target);
  const renderPass = new RenderPass(scene, camera);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.45, 2.1);
  composer.addPass(renderPass);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const state = {
    interiorLevel: 70, accent: '#ff7a2f', mode: '3d', glass: true, autoRotate: false, theme: 'dark', fitKey: '', dims: caseDims(null),
    group: null, glassMesh: null, userMoved: false, spinners: [], items: [], buildToken: 0, labelText: (key) => key, parts: null,
  };
  let size = { w: 1, h: 1 };

  function makeControls() {
    controls?.dispose();
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.52;
    controls.minDistance = 20;
    controls.maxDistance = 260;
    controls.target.set(0, 0, 0);
    controls.autoRotate = state.autoRotate && state.mode === '3d';
    controls.autoRotateSpeed = 1.6;
    if (state.mode === '2d') {
      controls.enableRotate = false;
      controls.screenSpacePanning = true;
    }
    controls.addEventListener('start', () => { state.userMoved = true; });
    controls.update();
  }

  function frame() {
    state.userMoved = false;
    const { L, H } = state.dims;
    // 3D: перспектива спереди-сбоку
    const tanHalf = Math.tan((persp.fov * Math.PI) / 360);
    const aspect0 = size.w / size.h;
    const dist = Math.max(H / (2 * tanHalf), (L * 1.25) / (2 * tanHalf * aspect0)) * 1.38;
    persp.position.set(Math.sin(0.4) * dist, dist * 0.1, Math.cos(0.4) * dist);
    persp.lookAt(0, 0, 0);
    // 2D: ортогональный вид сбоку
    const aspect = aspect0;
    const half = Math.max(H * 0.62, (L * 0.62) / aspect);
    Object.assign(ortho, { left: -half * aspect, right: half * aspect, top: half, bottom: -half, zoom: 1 });
    ortho.position.set(0, 0, 200);
    ortho.lookAt(0, 0, 0);
    ortho.updateProjectionMatrix();
    ground.position.y = -state.dims.H / 2 - 1.2;
    grid.position.y = ground.position.y + 0.02;
    pool.position.y = ground.position.y + 0.04;
    makeControls();
  }

  function applyMode(recreateControls = true) {
    const is3d = state.mode === '3d';
    camera = is3d ? persp : ortho;
    renderPass.camera = camera;
    grid.visible = is3d;
    pool.visible = is3d;
    if (state.glassMesh) state.glassMesh.visible = is3d && state.glass;
    ground.visible = is3d;
    fill.intensity = is3d ? 0.5 : 2.4;
    labelLayer.style.display = is3d ? 'none' : 'block';
    lines.style.display = is3d ? 'none' : 'block';
    el.dataset.mode = state.mode;
    if (recreateControls) makeControls();
  }

  function applyTheme() {
    const look = THEME_LOOK[state.theme];
    scene.environmentIntensity = look.envIntensity;
    sun.intensity = look.light;
    hemi.intensity = look.hemi;
    ground.material.opacity = look.shadow;
    bloom.strength = look.bloom;
    grid.material.map?.dispose();
    grid.material.map = floorTexture(look.grid);
    grid.material.opacity = look.gridOpacity;
    grid.material.needsUpdate = true;
    rimL.intensity = look.rim;
    rimR.intensity = look.rim * 0.8;
    state.interiorLevel = look.interior;
    pool.material.opacity = state.theme === 'dark' ? 0.3 : 0.1;
    scene.background?.dispose();
    scene.background = backgroundTexture(look.bg);
  }

  function resize() {
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    if (w === size.w && h === size.h) return;
    size = { w, h };
    renderer.setSize(w, h);
    composer.setSize(w, h);
    persp.aspect = w / h;
    if (options.shiftY) persp.setViewOffset(w, h, 0, h * options.shiftY, w, h);
    persp.updateProjectionMatrix();
    const half = ortho.top;
    ortho.left = -half * (w / h);
    ortho.right = half * (w / h);
    ortho.updateProjectionMatrix();
    lines.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (!state.userMoved) frame();
  }
  new ResizeObserver(resize).observe(el);

  // ───────── Подписи в режиме 2D ─────────
  const labelNodes = new Map();
  function syncLabelNodes() {
    for (const node of labelNodes.values()) node.remove();
    labelNodes.clear();
    state.items.forEach((item, i) => {
      const node = document.createElement('div');
      node.className = 'viewer-label';
      labelLayer.appendChild(node);
      labelNodes.set(i, node);
    });
    refreshLabelText();
  }
  function refreshLabelText() {
    state.items.forEach((item, i) => {
      const node = labelNodes.get(i);
      if (!node) return;
      node.innerHTML = '';
      const cat = document.createElement('b');
      cat.textContent = state.labelText(item.key);
      const name = document.createElement('span');
      name.textContent = item.text;
      node.append(cat, name);
    });
  }

  const tmp = new THREE.Vector3();
  function layoutLabels() {
    const placed = state.items.map((item, i) => {
      tmp.copy(item.anchor).project(camera);
      return { i, x: (tmp.x * 0.5 + 0.5) * size.w, y: (-tmp.y * 0.5 + 0.5) * size.h };
    });
    const sides = { left: [], right: [] };
    for (const p of placed) (p.x < size.w / 2 ? sides.left : sides.right).push(p);
    let svg = '';
    for (const [side, list] of Object.entries(sides)) {
      list.sort((a, b) => a.y - b.y);
      let bottom = 4;
      for (const p of list) {
        p.h = labelNodes.get(p.i).offsetHeight || 30;
        p.ly = Math.max(p.y, bottom + p.h / 2);
        bottom = p.ly + p.h / 2 + LABEL_GAP;
      }
      const overflow = bottom - LABEL_GAP - (size.h - 4);
      if (overflow > 0) list.forEach((p) => { p.ly -= overflow; });
      for (const p of list) {
        const node = labelNodes.get(p.i);
        node.style.top = `${p.ly - p.h / 2}px`;
        node.style[side] = '6px';
        node.style[side === 'left' ? 'right' : 'left'] = 'auto';
        const edgeX = side === 'left' ? node.offsetWidth + 6 : size.w - node.offsetWidth - 6;
        svg += `<line x1="${edgeX}" y1="${p.ly}" x2="${p.x}" y2="${p.y}"/><circle cx="${p.x}" cy="${p.y}" r="3"/>`;
      }
    }
    lines.innerHTML = svg;
  }

  // ───────── Цикл отрисовки ─────────
  const clock = new THREE.Clock();
  let disposed = false;
  function tick() {
    if (disposed) return;
    requestAnimationFrame(tick);
    if (!el.isConnected || document.hidden) return;
    resize();
    const dt = Math.min(clock.getDelta(), 0.05);
    for (const rotor of state.spinners) rotor.rotation.z += rotor.userData.spin * dt;
    tickLeds(clock.elapsedTime);
    controls?.update();
    composer.render();
    if (state.mode === '2d') layoutLabels();
  }
  requestAnimationFrame(tick);

  // ───────── Публичный API ─────────
  async function update(parts) {
    const token = ++state.buildToken;
    state.parts = parts;
    clearLeds();
    const caseSpec = parts.case?.specs ?? null;
    const dims = caseDims(caseSpec);
    const ff = formFactorOf(parts.motherboard?.specs, caseSpec);
    const bp = boardPlacement(dims, ff);
    const lay = boardLayout(ff);
    const aio = parts.cooler?.specs.cooler_type === 'AIO';
    const built = buildCase(dims, parts.case, {
      hasFrontRadiator: aio, psuFormFactor: parts.psu?.specs.form_factor ?? (dims.itx ? 'SFX' : 'ATX'), bp, lay,
    });
    const { root, items } = await buildParts(parts, { dims, bp, lay, shroudTop: built.shroudTop });
    if (token !== state.buildToken) { disposeTree(root); disposeTree(built.group); return null; }

    const group = new THREE.Group();
    group.add(built.group, root);
    if (state.group) { scene.remove(state.group); disposeTree(state.group); }
    state.group = group;
    state.glassMesh = built.glass;
    state.accent = built.accent ?? '#ff7a2f';
    if (built.interior) built.interior.intensity = state.interiorLevel;
    pool.material.color.set(glowColor(state.accent));
    state.items = items;
    state.spinners = [];
    group.traverse((o) => { if (o.userData.spin) state.spinners.push(o); });
    scene.add(group);
    syncLabelNodes();

    const key = `${dims.L}|${dims.H}|${dims.W}`;
    state.dims = dims;
    if (key !== state.fitKey) { state.fitKey = key; frame(); }
    applyMode(false);
    return { defaultCase: !parts.case, ghostBoard: !parts.motherboard };
  }

  applyTheme();
  frame();
  applyMode();

  /** Приблизить/отдалить: factor > 1 приближает. */
  function zoomBy(factor) {
    if (state.mode === '2d') {
      ortho.zoom = Math.max(0.4, Math.min(8, ortho.zoom * factor));
      ortho.updateProjectionMatrix();
      return;
    }
    const offset = persp.position.clone().sub(controls.target);
    const next = Math.max(controls.minDistance, Math.min(controls.maxDistance, offset.length() / factor));
    persp.position.copy(controls.target).add(offset.setLength(next));
    state.userMoved = true;
  }

  /** Один кадр заданного размера как JPEG (dataURL): для статичных картинок сайта. Размер экрана после съёмки восстанавливается. */
  function snapshot(width = 1400, height = 900, quality = 0.92) {
    const prevRatio = renderer.getPixelRatio();
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    persp.aspect = width / height;
    if (options.shiftY) persp.clearViewOffset();
    persp.updateProjectionMatrix();
    size = { w: width, h: height };
    frame();
    controls?.update();
    tickLeds(2);
    composer.render();
    const url = renderer.domElement.toDataURL('image/jpeg', quality);
    renderer.setPixelRatio(prevRatio);
    size = { w: 1, h: 1 }; // следующий resize() вернёт реальный размер
    return url;
  }

  function dispose() {
    disposed = true;
    controls?.dispose();
    if (state.group) disposeTree(state.group);
    composer.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    el.remove();
  }

  return {
    el,
    update,
    snapshot,
    zoomBy,
    dispose,
    setMode(mode) { state.mode = mode === '2d' ? '2d' : '3d'; applyMode(); },
    getMode: () => state.mode,
    setGlass(on) { state.glass = on; if (state.glassMesh) state.glassMesh.visible = state.mode === '3d' && on; },
    setAutoRotate(on) { state.autoRotate = on; if (controls) controls.autoRotate = on && state.mode === '3d'; },
    resetView() { frame(); applyMode(); },
    setTheme(theme) { state.theme = theme === 'light' ? 'light' : 'dark'; applyTheme(); },
    setLabelText(fn) { state.labelText = fn; refreshLabelText(); },
    isGlassOn: () => state.glass,
    isAutoRotating: () => state.autoRotate,
  };
}
