import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
// ---------- game look: the view close to what the game shows ----------
// Light from the map's biome visual data (the game's key light, ambient strength), a light around the
// view centre like the light around the player, the map's own lights, warm light at torches and
// braziers, the game's camera angle, tone mapping and a black background; grid, symbols and names are
// hidden. Everything goes back as it was when it is switched off. Only the view: nothing is saved.
const gameLook = { on: false, saved: null, biome: null, vis: null, tick: 0 };
const lookKey = new THREE.DirectionalLight(0xffffff, 0);
lookKey.visible = false;
scene.add(lookKey, lookKey.target);
const lookPlayer = new THREE.PointLight(0xffe0b8, 0, 70, 1);  // the light the game puts around the player
lookPlayer.visible = false;
scene.add(lookPlayer);
const LOOK_FIRE_POOL = 10;
const lookFires = [];
for (let i = 0; i < LOOK_FIRE_POOL; i++) {
  const l = new THREE.PointLight(0xff9440, 0, 22, 1.5);
  l.visible = false;
  scene.add(l);
  lookFires.push(l);
}
const FIRE_OBJECT = /torch|brazier|fire|flame|candle|bbq|lamp|pyre|lantern|burning|campfire/i;
const GAME_PITCH = 38;   // degrees above the ground, from the south-east like the game
const GAME_FOV = 24;

// The map's biome names one visual data file per time of day; the day one (or the first) is used.
async function loadGameVis(biomePath) {
  gameLook.biome = biomePath;
  gameLook.vis = null;
  if (!biomePath) return;
  try {
    const b = await (await fetch(api("preset", { path: biomePath }))).json();
    const files = (b.visualDataFilenames || []).map((f) => f.visualDataFilename).filter(Boolean);
    const time = $("#look-time").value || "day";  // dawn, day, dusk, night as the game's files name them
    const file = files.find((f) => new RegExp(`_${time}1?\\.json$`, "i").test(f)) || files.find((f) => /_day\.json$/i.test(f)) || files[0];
    if (!file) return;
    const v = await (await fetch(api("preset", { path: file }))).json();
    const comps = (name) => (v.entities || []).find((e) => e.name === name)?.components || [];
    const data = comps("vis_data").find((c) => c.type === "VisualDataComponent") || {};
    const keyEnt = comps("global_key_light");
    const key = keyEnt.find((c) => c.type === "DirectionalLightDefinitionComponent");
    const tf = keyEnt.find((c) => c.type === "TransformDefinitionComponent");
    if (gameLook.biome !== biomePath) return;  // another map opened meanwhile
    gameLook.vis = { file, ibl: data.iblIntensity ?? 0.6, playerPower: data.playerUnitLightPower ?? 2000, key, orientation: tf?.orientation,
      bloom: data.bloomIntensity ?? 1 };
  } catch (e) {
    console.warn("visual data", e);
  }
}

function applyGameLight() {
  const v = gameLook.vis || { ibl: 0.6, playerPower: 2000 };
  hemi.color.setHex(0xd8dce8);
  hemi.groundColor.setHex(0x1a1814);
  hemi.intensity = 0.15 + 0.55 * v.ibl;
  sun.intensity = 0;
  const k = v.key;
  lookKey.visible = !!k && (k.power || 0) > 0;
  if (lookKey.visible) {
    lookKey.color.setRGB(k.color?.x ?? 1, k.color?.y ?? 1, k.color?.z ?? 1);
    lookKey.intensity = Math.min(3, k.power * 0.065);
    const o = v.orientation;
    const dir = new THREE.Vector3(0, 0, -1);
    if (o) dir.applyQuaternion(new THREE.Quaternion(o.x, o.y, o.z, o.w));
    if (dir.y > 0) dir.negate();  // the light shines down onto the map
    lookKey.userData.dir = dir.normalize();
    shadowAt.x = NaN;  // another time of day: the shadows are drawn again at once
  }
  lookPlayer.visible = true;
  lookPlayer.intensity = Math.min(60, v.playerPower / 60);
  stampShade.value = Math.min(1, 0.25 + hemi.intensity * 0.45 + (lookKey.visible ? lookKey.intensity * 0.12 : 0));  // unlit ground stamps as dark as the ground
}

function updateGameLook() {
  if (!gameLook.on) return;
  if (doc && doc.biomeFilename !== gameLook.biome) loadGameVis(doc.biomeFilename).then(() => gameLook.on && applyGameLight());
  if (scene.userData.border) scene.userData.border.visible = false;  // the map border is no part of the game
  const t = orbit.target;
  lookPlayer.position.set(t.x, t.y + 7, t.z);
  updateLookShadows(t);
  if (performance.now() - gameLook.tick < 400) return;
  gameLook.tick = performance.now();
  gameLookObjects(true);  // also for a map opened meanwhile
  shadowNewMeshes();
  addFlames();
  // warm light at the nearest torches, braziers and fires among the game objects
  const fires = [];
  (gameObjects?.objects || []).forEach((ob, i) => {
    const g = gameRoot?.children[i];
    const spots = g?.userData.flame?.userData?.spots;
    if (spots && spots.length) for (const sp of spots) { const w = g.localToWorld(sp.clone()); fires.push([w, w.distanceToSquared(t)]); }
    else if (g && ob.type !== 1 && FIRE_OBJECT.test(ob.name || "")) fires.push([g.position.clone().add(new THREE.Vector3(0, 4, 0)), g.position.distanceToSquared(t)]);
  });
  fires.sort((a, b) => a[1] - b[1]);
  lookFires.forEach((l, i) => {
    const f = fires[i];
    l.visible = !!f;
    if (!f) return;
    l.position.copy(f[0]).add(new THREE.Vector3(0, 0.8, 0));
    l.intensity = 40;
  });
}

// the game's camera: from the south-east, steep, narrow lens; the view centre stays where it is
function gameCamera() {
  const t = orbit.target.clone();
  const dist = 150;  // about as much of the map as the game shows
  const p = THREE.MathUtils.degToRad(GAME_PITCH);
  const flat = dist * Math.cos(p) / Math.SQRT2;
  camera.fov = GAME_FOV;
  camera.updateProjectionMatrix();
  camera.position.set(t.x + flat, t.y + dist * Math.sin(p), t.z + flat);
  orbit.update();
}

function setGameLook(on) {
  if (on === gameLook.on) return;
  if (on) {
    gameLook.saved = {
      bg: scene.background.getHex(), hemi: [hemi.color.getHex(), hemi.groundColor.getHex(), hemi.intensity], sun: sun.intensity,
      fov: camera.fov, grid: grid.visible, tileGrid: tileGrid.visible, helpers: showHelpers, objs: gameRoot.visible,
      lights: $("#show-lights").checked, toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
    };
    gameLook.on = true;
    scene.background.setHex(0x000000);
    if (scene.fog) scene.fog.color.setHex(0x000000);
    grid.visible = tileGrid.visible = false;
    setHelpersVisible(false);
    gameRoot.visible = true;
    gameLookObjects(true);
    $("#show-lights").checked = true;
    lightTick = 0;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    applyGameLight();
    setLookShadows(true);
    gameCamera();
    if (doc && doc.biomeFilename !== gameLook.biome) loadGameVis(doc.biomeFilename).then(() => gameLook.on && applyGameLight());
    setStatus("Game look: light and camera as in the game (only the view)");
  } else {
    setWalk(false);
    const s = gameLook.saved;
    gameLook.on = false;
    scene.background.setHex(s.bg);
    if (scene.fog) scene.fog.color.setHex(s.bg);
    hemi.color.setHex(s.hemi[0]); hemi.groundColor.setHex(s.hemi[1]); hemi.intensity = s.hemi[2];
    sun.intensity = s.sun;
    camera.fov = s.fov;
    camera.updateProjectionMatrix();
    grid.visible = s.grid; tileGrid.visible = s.tileGrid;
    setHelpersVisible(s.helpers);
    gameLookObjects(false);
    gameRoot.visible = $("#show-objs").checked;
    $("#show-lights").checked = s.lights;
    lightTick = 0;
    renderer.toneMapping = s.toneMapping;
    renderer.toneMappingExposure = s.exposure;
    lookKey.visible = lookPlayer.visible = false;
    setLookShadows(false);
    stampShade.value = 1;
    if (scene.userData.border) scene.userData.border.visible = options.showBorder !== false;
    for (const l of lookFires) l.visible = false;
    setStatus("Game look off");
  }
  $("#btn-gamelook").classList.toggle("active", on);
}

// symbols of lights, effects and sounds; the effects themselves stay on in the game look (fire, smoke)
function setHelpersVisible(on) {
  showHelpers = on;
  if (root) root.traverse((o) => { if (o.userData.helper) o.visible = on; });
}

$("#btn-gamelook").addEventListener("click", () => setGameLook(!gameLook.on));

// game objects in the game look: their models stay, markers, names and walking paths go
function gameLookObjects(on) {
  if (!gameRoot) return;
  gameRoot.visible = on || $("#show-objs").checked;
  for (const g of gameRoot.children) {
    for (const c of g.children) {
      if (c.userData.figure) continue;
      if (c.userData.lookOnly) { c.visible = on; continue; }
      c.visible = on ? false : (c.isSprite ? options.labels !== false : true);
    }
  }
}

// ---------- shadows of the key light (sun), only in the game look ----------
lookKey.shadow.mapSize.set(4096, 4096);
Object.assign(lookKey.shadow.camera, { left: -140, right: 140, top: 140, bottom: -140, near: 1, far: 500 });
lookKey.shadow.bias = -0.0006;
lookKey.shadow.normalBias = 0.4;
// The shadow map is the costliest part of a frame (a second drawing of every mesh). It is drawn
// again only when the light moved or a moment passed (animated figures, edited objects); the light
// follows the view centre in steps, so panning does not redraw it every frame (and edges stay still).
const SHADOW_STEP = 8, SHADOW_EVERY_MS = 200;
const shadowAt = { x: NaN, z: NaN, time: 0 };
function updateLookShadows(t) {
  if (!lookKey.visible) return;
  const x = Math.round(t.x / SHADOW_STEP) * SHADOW_STEP, z = Math.round(t.z / SHADOW_STEP) * SHADOW_STEP;
  const now = performance.now();
  if (x === shadowAt.x && z === shadowAt.z && now - shadowAt.time < SHADOW_EVERY_MS) return;
  lookKey.target.position.set(x, t.y, z);
  lookKey.position.copy(lookKey.target.position).addScaledVector(lookKey.userData.dir, -150);
  renderer.shadowMap.needsUpdate = true;
  Object.assign(shadowAt, { x, z, time: now });
}
function setLookShadows(on) {
  renderer.shadowMap.enabled = on;
  renderer.shadowMap.type = THREE.PCFShadowMap;  // three.js r187 has no PCFSoftShadowMap any more
  renderer.shadowMap.autoUpdate = !on;  // in the game look: drawn when needed (updateLookShadows)
  renderer.shadowMap.needsUpdate = true;
  shadowAt.x = NaN;
  lookKey.castShadow = on;
  scene.traverse((o) => { if (o.isMesh && o.material) { for (const m of [].concat(o.material)) m.needsUpdate = true; } });
  if (on) shadowNewMeshes(true);
}
function shadowNewMeshes(all = false) {
  for (const top of [root, gameRoot]) {
    if (!top) continue;
    top.traverse((o) => {
      if (!o.isMesh || (!all && o.userData.lookShadow)) return;
      o.userData.lookShadow = true;
      let terrain = false;
      for (let p = o; p; p = p.parent) if (p.userData.terrain) { terrain = true; break; }
      o.receiveShadow = true;
      o.castShadow = !terrain && !o.userData.stamp && !(o.material && o.material.transparent);
    });
  }
}

// ---------- flames on torches, braziers and fires (the game draws them as effects) ----------
function addFlames() {
  (gameObjects?.objects || []).forEach((ob, i) => {
    const g = gameRoot?.children[i];
    if (!g || g.userData.flame || ob.type === 1) return;
    const fig = g.children.find((c) => c.userData.figure);
    if (ob.hd && !fig) return;  // wait for the model: its effects have their places in it
    // the object's own effect places (fire of torches and braziers, smoke, bubbles, runes), each with its
    // own kind of effect; without a model a fire name gets a fire at the ground
    const fireName = FIRE_OBJECT.test(ob.name || "");
    let places = (g.userData.fxPlaces || []).map((f) => ({ file: f.file, fire: FIRE_OBJECT.test(f.file), node: f.node }));
    if (fireName && !places.some((p) => p.fire)) places.forEach((p) => { p.fire = true; });  // a torch whose effects have other names
    if (!places.length && !ob.hd && fireName) places = [{ file: "fire", fire: true, at: new THREE.Vector3(0, 1, 0) }];
    if (!places.length) { g.userData.flame = true; return; }
    const holder = new THREE.Group();
    holder.userData.lookOnly = true;
    g.add(holder);
    g.updateMatrixWorld(true);
    const spots = [];
    for (const p of places) {
      const at = p.at || g.worldToLocal(p.node.getWorldPosition(new THREE.Vector3()));
      const fx = fxFor({ name: ob.name || "", components: [{ type: "VfxDefinitionComponent", filename: p.fire && !FIRE_OBJECT.test(p.file) ? "fire" : p.file }] });
      if (p.fire) spots.push(at);  // fires also light their surroundings
      if (!fx) continue;
      const spot = new THREE.Group();
      spot.position.copy(at);
      spot.add(fx);
      holder.add(spot);
    }
    holder.userData.spots = spots;
    g.userData.flame = holder;
  });
}

// ---------- glow of fires and lights (bloom), only in the game look ----------
let lookComposer = null, lookBloom = null;
function renderView() {
  if (!gameLook.on) return renderer.render(scene, camera);
  const size = renderer.getSize(new THREE.Vector2());
  if (!lookComposer) {
    lookComposer = new EffectComposer(renderer);
    lookComposer.addPass(new RenderPass(scene, camera));
    lookBloom = new UnrealBloomPass(size.clone(), 0.55, 0.5, 0.82);
    lookComposer.addPass(lookBloom);
    lookComposer.addPass(new OutputPass());
  }
  const ratio = renderer.getPixelRatio();  // changes for double-size screenshots
  const u = lookComposer.userData;
  if (u?.w !== size.x || u?.h !== size.y || u?.ratio !== ratio) {
    lookComposer.setPixelRatio(ratio);
    lookComposer.setSize(size.x, size.y);
    lookComposer.userData = { w: size.x, h: size.y, ratio };
  }
  lookBloom.strength = 0.45 * (gameLook.vis?.bloom ?? 1);
  lookComposer.render();
}
$("#look-time").value = localStorage.getItem("look:time") || "day";
$("#look-time").addEventListener("change", () => {
  localStorage.setItem("look:time", $("#look-time").value);
  gameLook.biome = null;  // read the visual data of the new time
  if (gameLook.on && doc) loadGameVis(doc.biomeFilename).then(() => gameLook.on && applyGameLight());
});

// ---------- walk through the map in the game look: a hero you steer with W A S D ----------
// a rogue of the act 1 camp: one model with stand, walk and run (player heroes are put together from
// many armour parts, some of them lie flat without the game's equipment logic)
const WALK_HERO = "data/hd/character/npc/rogue1.json";
const WALK_ANIMS = ["neutral", "walk", "run"];
const walk = { on: false, hero: null, keys: new Set(), clip: null, slow: false };
let walkHeroGltf = null;
function loadWalkHero() {
  if (!walkHeroGltf) walkHeroGltf = trackLoad(new Promise((ok) => loader.load(api("character", { ref: WALK_HERO, lod: 1, anims: WALK_ANIMS.join(",") }), (g) => {
    g.scene.traverse((o) => { if (o.isMesh && o.material && o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace; });
    ok(g);
  }, undefined, () => ok(null))));
  return walkHeroGltf;
}
function walkPlay(name) {
  const fig = walk.hero?.userData.fig;
  if (!fig || walk.clip === name) return;
  const clip = (fig.userData.clips || []).find((c) => c.name === name);
  if (!clip) return;
  fig.userData.mixer.stopAllAction();
  fig.userData.mixer.clipAction(clip).play();
  walk.clip = name;
}
async function setWalk(on) {
  if (on === walk.on) return;
  if (on && !gameLook.on) setGameLook(true);
  walk.on = on;
  $("#btn-walk").classList.toggle("active", on);
  if (!on) {
    if (walk.hero) scene.remove(walk.hero);
    walk.hero = null;
    walk.keys.clear();
    setStatus("Walking off");
    return;
  }
  setStatus("Walk with W A S D (Shift: walk slowly), Esc ends it");
  const g = await loadWalkHero();
  if (!g || !walk.on) return;
  const hero = new THREE.Group();
  const fig = animate(g, WALK_ANIMS[0]);
  fig.userData.figure = true;
  hero.add(fig);
  hero.userData.fig = fig;
  // feet on the ground and the figure over its place (the model's own placement lifts and moves it)
  fig.userData.mixer.update(0);
  fig.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(fig, true);
  const mid = box.getCenter(new THREE.Vector3());
  fig.position.set(-mid.x, -box.min.y, -mid.z);
  const t = orbit.target;
  hero.position.set(t.x, walkGround(t.x, t.z), t.z);
  scene.add(hero);
  walk.hero = hero;
  walk.clip = WALK_ANIMS[0];
}
// [forward, right] on the screen: W is always up on the screen, however the camera is turned
const WALK_KEYS = { w: [1, 0], s: [-1, 0], a: [0, -1], d: [0, 1], arrowup: [1, 0], arrowdown: [-1, 0], arrowleft: [0, -1], arrowright: [0, 1] };
window.addEventListener("keydown", (e) => {
  if (!walk.on || (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) return;
  walk.slow = e.shiftKey;
  const k = e.key.toLowerCase();
  if (k === "escape") { setWalk(false); return; }
  if (k === "k") {  // collision on and off while walking
    $("#walk-coll").checked = !$("#walk-coll").checked;
    $("#walk-coll").dispatchEvent(new Event("change"));
    e.stopPropagation(); e.preventDefault();
    return;
  }
  if (WALK_KEYS[k]) { walk.keys.add(k); e.stopPropagation(); e.preventDefault(); }
}, true);
window.addEventListener("keyup", (e) => { walk.slow = e.shiftKey; walk.keys.delete(e.key.toLowerCase()); }, true);
window.addEventListener("blur", () => walk.keys.clear());
function updateWalk(dt) {
  if (!walk.on || !walk.hero) return;
  let f = 0, r = 0;
  for (const k of walk.keys) { f += WALK_KEYS[k][0]; r += WALK_KEYS[k][1]; }
  const fwd = new THREE.Vector3().subVectors(orbit.target, camera.position).setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const dx = fwd.x * f + right.x * r, dz = fwd.z * f + right.z * r;
  const len = Math.hypot(dx, dz);
  if (!len) { walkPlay(WALK_ANIMS[0]); return; }
  const slow = walk.slow;
  const speed = slow ? 4 : 11;  // units per second, about the game's walk and run
  const sx = dx / len * speed * dt, sz = dz / len * speed * dt;
  const h = walk.hero;
  // with collision on the hero stops at walls and slides along them, as in the game
  let mx = sx, mz = sz;
  const x = h.position.x, z = h.position.z;
  if ($("#walk-coll").checked && coll && !walkBlocked(x, z)) {  // standing in a blocked spot: free to walk out
    if (walkBlocked(x + sx, z + sz)) {
      if (!walkBlocked(x + sx, z)) mz = 0;
      else if (!walkBlocked(x, z + sz)) mx = 0;
      else { walkPlay(WALK_ANIMS[0]); return; }
    }
  }
  h.position.x += mx; h.position.z += mz;
  h.position.y = walkGround(h.position.x, h.position.z);
  h.rotation.y = Math.atan2(dx, dz);
  walkPlay(slow ? WALK_ANIMS[1] : WALK_ANIMS[2]);
  // the camera follows like in the game
  const dy = h.position.y - orbit.target.y;  // up and down hills the camera keeps its angle
  camera.position.x += mx; camera.position.y += dy; camera.position.z += mz;
  orbit.target.x += mx; orbit.target.y += dy; orbit.target.z += mz;
}
// the ground under the hero: the height grid (fast), else a ray onto the terrain
function walkGround(x, z) {
  const y = heightAt(x, z);
  return y === null ? groundHeight(x, z) : y;
}
$("#btn-walk").addEventListener("click", () => setWalk(!walk.on));

// the map's collision for walking: subtiles of 2 units, bit 1 blocks walking; outside the map is blocked
let walkCells = null, walkCellsOf = null;
function walkBlocked(x, z) {
  if (walkCellsOf !== coll) { walkCells = Uint8Array.from(atob(coll.grid), (ch) => ch.charCodeAt(0)); walkCellsOf = coll; }
  const [w, h] = coll.subtiles;
  const sx = Math.floor(x / 2), sz = Math.floor(z / 2);
  if (sx < 0 || sz < 0 || sx >= w || sz >= h) return true;
  return (walkCells[sz * w + sx] & 1) !== 0;
}
$("#walk-coll").checked = localStorage.getItem("walk:coll") !== "0";
$("#walk-coll").addEventListener("change", () => {
  localStorage.setItem("walk:coll", $("#walk-coll").checked ? "1" : "0");
  setStatus(($("#walk-coll").checked ? "Walking with collision (K)" : "Walking without collision (K)"));
});
