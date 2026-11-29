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
    const file = files.find((f) => /_day\.json$/i.test(f)) || files.find((f) => /day/i.test(f)) || files[0];
    if (!file) return;
    const v = await (await fetch(api("preset", { path: file }))).json();
    const comps = (name) => (v.entities || []).find((e) => e.name === name)?.components || [];
    const data = comps("vis_data").find((c) => c.type === "VisualDataComponent") || {};
    const keyEnt = comps("global_key_light");
    const key = keyEnt.find((c) => c.type === "DirectionalLightDefinitionComponent");
    const tf = keyEnt.find((c) => c.type === "TransformDefinitionComponent");
    if (gameLook.biome !== biomePath) return;  // another map opened meanwhile
    gameLook.vis = { file, ibl: data.iblIntensity ?? 0.6, playerPower: data.playerUnitLightPower ?? 2000, key, orientation: tf?.orientation };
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
  }
  lookPlayer.visible = true;
  lookPlayer.intensity = Math.min(60, v.playerPower / 60);
}

function updateGameLook() {
  if (!gameLook.on) return;
  if (doc && doc.biomeFilename !== gameLook.biome) loadGameVis(doc.biomeFilename).then(() => gameLook.on && applyGameLight());
  if (scene.userData.border) scene.userData.border.visible = false;  // the map border is no part of the game
  const t = orbit.target;
  lookPlayer.position.set(t.x, t.y + 7, t.z);
  if (lookKey.visible) {
    lookKey.target.position.copy(t);
    lookKey.position.copy(t).addScaledVector(lookKey.userData.dir, -150);
  }
  if (performance.now() - gameLook.tick < 400) return;
  gameLook.tick = performance.now();
  // warm light at the nearest torches, braziers and fires among the game objects
  const fires = [];
  (gameObjects?.objects || []).forEach((ob, i) => {
    const g = gameRoot?.children[i];
    if (g && ob.type !== 1 && FIRE_OBJECT.test(ob.name || "")) fires.push([g.position, g.position.distanceToSquared(t)]);
  });
  fires.sort((a, b) => a[1] - b[1]);
  lookFires.forEach((l, i) => {
    const f = fires[i];
    l.visible = !!f;
    if (!f) return;
    l.position.copy(f[0]).add(new THREE.Vector3(0, 4, 0));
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
    gameRoot.visible = false;
    $("#show-lights").checked = true;
    lightTick = 0;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    applyGameLight();
    gameCamera();
    if (doc && doc.biomeFilename !== gameLook.biome) loadGameVis(doc.biomeFilename).then(() => gameLook.on && applyGameLight());
    setStatus(tr("Game look: light and camera as in the game (only the view)"));
  } else {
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
    gameRoot.visible = s.objs && $("#show-objs").checked;
    $("#show-lights").checked = s.lights;
    lightTick = 0;
    renderer.toneMapping = s.toneMapping;
    renderer.toneMappingExposure = s.exposure;
    lookKey.visible = lookPlayer.visible = false;
    if (scene.userData.border) scene.userData.border.visible = options.showBorder !== false;
    for (const l of lookFires) l.visible = false;
    setStatus(tr("Game look off"));
  }
  $("#btn-gamelook").classList.toggle("active", on);
}

// symbols of lights, effects and sounds; the effects themselves stay on in the game look (fire, smoke)
function setHelpersVisible(on) {
  showHelpers = on;
  if (root) root.traverse((o) => { if (o.userData.helper) o.visible = on; });
}

$("#btn-gamelook").addEventListener("click", () => setGameLook(!gameLook.on));
