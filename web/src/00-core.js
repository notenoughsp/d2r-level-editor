// D2R level editor: loads an HD preset (JSON entity list), renders terrain and models, and lets
// the user select (also several objects), move, rotate, scale, add, duplicate and delete entities,
// paint gameplay collision, and save/export/test the result through the local server.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
// three.js marks every node's world matrix dirty on every frame, moved or not, so a big town pushed all
// ~24 000 nodes through a matrix update each frame (a quarter of the frame time, bruh). Now a node only
// says "dirty" when its own transform really changed, or it just got a new parent; a moved parent still
// forces its whole subtree as before, so nothing can end up in the wrong place.
// Catch: updateWorldMatrix(x, false) (the selection box's Box3, the gizmo) already pulls a moved node's new
// matrix in without touching its kids, so the next frame saw "no change" and the model's parts stayed
// put while only its box moved (busted drag, 0.12.0). Such a node is marked "kids stale", and the mark
// only goes once the frame's updateMatrixWorld has really pushed it into the kids (any other updateMatrix
// in between, like the next selection box update, must not eat it).
{
  const P = THREE.Object3D.prototype;
  const update = P.updateMatrix, updateWorld = P.updateWorldMatrix, updateMW = P.updateMatrixWorld, add = P.add;
  const prev = new THREE.Matrix4();
  P.updateMatrix = function () {
    prev.copy(this.matrix);
    const was = this.matrixWorldNeedsUpdate;
    update.call(this);
    if (this.__matrixSeen && !was && this.matrix.equals(prev)) this.matrixWorldNeedsUpdate = false;
    this.__matrixSeen = true;
  };
  P.updateMatrixWorld = function (force) {
    if (this.__kidsStale) { this.__kidsStale = false; force = true; }
    return updateMW.call(this, force);
  };
  P.updateWorldMatrix = function (updateParents, updateChildren) {
    // only when the node really moved: getWorldPosition runs this on all parents up to the map's root,
    // and a root marked every frame would drag all its nodes through the update again. Each node keeps
    // its own "before" matrix: the parents' calls run in between (updateParents)
    const watch = !updateChildren && this.children.length;
    if (watch) (this.__worldBefore ||= new THREE.Matrix4()).copy(this.matrixWorld);
    updateWorld.call(this, updateParents, updateChildren);
    if (watch && !this.matrixWorld.equals(this.__worldBefore)) this.__kidsStale = true;
  };
  THREE.Object3D.prototype.add = function (...objs) {
    for (const o of objs) if (o && o.isObject3D) { o.__matrixSeen = false; o.matrixWorldNeedsUpdate = true; }
    return add.apply(this, objs);
  };
}
const locale = () => "en-GB";  // dates and times (the editor is English only)
const $ = (s) => document.querySelector(s);
// text for innerHTML: names and paths come from map files and the project
const escHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const statusEl = $("#status");
let statusTimer = null;
const statusLog = [];  // the last messages (a click on the status line shows them)
const setStatus = (t) => {
  statusEl.textContent = t;
  statusEl.title = t ? `${t} · Click: earlier messages` : "";
  try { markStatusError(t); } catch { /* during start-up */ }
  if (t) { statusLog.push([new Date().toLocaleTimeString(), t]); if (statusLog.length > 60) statusLog.shift(); }
  try { const top = undoStack[undoStack.length - 1]; if (top && !top.label) { top.label = t; updateUndoButtons(); } } catch { /* during start-up */ }
  statusEl.classList.remove("old");
  clearTimeout(statusTimer);
  let fade = 8;
  try { fade = options.statusFade; } catch { /* during start-up */ }
  if (fade > 0) statusTimer = setTimeout(() => statusEl.classList.add("old"), fade * 1000);
};
// a value kept in the browser; a damaged entry gives the default instead of stopping the editor
function stored(key, fallback) {
  try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
}
const api = (path, params = {}) => `/api/${path}?` + new URLSearchParams(params).toString();
async function postJSON(path, params, body) {
  let res;
  try {
    res = await fetch(api(path, params), {
      method: "POST", headers: { "Content-Type": "application/json", "X-D2R-Editor": "1" },
      body: body === undefined ? "" : JSON.stringify(body),
    });
  } catch {
    serverLost();
    return { ok: false, data: { error: "No connection to the editor program" } };
  }
  return { ok: res.ok, data: await res.json().catch(() => ({ error: `HTTP ${res.status}` })) };
}

// ---------- three.js setup ----------
const viewport = $("#viewport");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.outputColorSpace = THREE.SRGBColorSpace;
viewport.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15130f);
scene.add(new THREE.HemisphereLight(0xfff4dd, 0x2a2418, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-80, 160, 60);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 5000);
camera.position.set(0, 120, 120);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
orbit.enableDamping = false;  // no mouse smoothing (can be switched on in the options)
orbit.screenSpacePanning = false;  // panning moves over the ground (x/z), never up or down

const grid = new THREE.GridHelper(1000, 200, 0x3a3326, 0x221f19);
grid.position.y = -0.05; // below the terrain to avoid z-fighting
scene.add(grid);
const tileGrid = new THREE.GridHelper(1000, 100, 0x5a4d36, 0x3a3326);  // a clearer line every tile (10 units)
tileGrid.position.y = -0.04;
scene.add(tileGrid);
// the reach of selected lights (11-selection-commands.js fills it)
const radiusGroup = new THREE.Group();
scene.add(radiusGroup);
let radiusFor = null;
const radiusMat = new THREE.MeshBasicMaterial({ color: 0xffe066, wireframe: true, transparent: true, opacity: 0.18, depthWrite: false });
const ringMat = new THREE.LineBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.7 });

// The gizmo moves an invisible pivot; the change is applied to every selected object, so the
// same code handles one and many objects.
const pivot = new THREE.Object3D();
scene.add(pivot);
const gizmo = new TransformControls(camera, renderer.domElement);
scene.add(gizmo.getHelper ? gizmo.getHelper() : gizmo);

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
new ResizeObserver(resize).observe(viewport); // the toolbar may wrap and change the viewport height
resize();
let frameLast = performance.now(), frameSlot = 0;
renderer.setAnimationLoop(() => {
  // frame rate limit (option): frames that come before the next slot are skipped, so a 144 Hz screen draws
  // 60/90/120. The slots run on a fixed beat (not "since the last frame"), so 60 on 144 Hz stays ~60, bruh
  let cap = 0;
  try { cap = options.fpsCap || 0; } catch { /* first frames: 08-options-panels.js not run yet */ }
  if (cap > 0) {
    const t = performance.now(), step = 1000 / cap;
    if (t < frameSlot - 2) return;  // 2 ms slack for timer jitter
    frameSlot = t - frameSlot > step ? t + step : frameSlot + step;  // fell behind: start the beat again
  }
  const now = performance.now(), frameDt = Math.min(0.1, (now - frameLast) / 1000);  // seconds, any refresh rate
  frameLast = now;
  orbit.update();
  for (const b of selectionBoxes) b.update();
  keepMarkersUnscaled();
  instSync();  // world matrices and the instanced model batches (18-instancing.js)
  perfBegin();  // performance panel (26-performance.js)
  renderView();  // with glow in the game look (17-game-look.js)
  perfEnd();
  updateFx();
  updateMixers();
  updateMapLights();
  updateGameLook();
  updateFlight(frameDt);
  updateCameraAnim(frameDt);
  updateWalk(frameDt);
  processStamps();
  if (gameSelBox) gameSelBox.update();
  updateLightRadius();
  syncTileGrid();
  countFrame();
  drawMinimap();
});
