// ---------- rough preview of the ground clutter ----------
// The game scatters the biome's clutter models (grass, flowers, pebbles) wherever a ground layer is
// painted. The editor only shows one ground layer, so this preview spreads that layer's clutter over the
// whole ground, at a density close-ish to the game. It's a vibe check, not the game's exact spread.
// Drawn in the browser it's harmless: only the game crashes on clutter models placed as map models.
const clutterRoot = new THREE.Group();
clutterRoot.name = "clutter preview";
scene.add(clutterRoot);
let clutterShownKey = "", clutterBusy = false, clutterStale = false;
const CLUTTER_PER_UNIT2 = 0.05;   // copies per square unit for density 1 (rough match of the game's look)
const CLUTTER_MAX = 12000;        // per model, so a huge map stays smooth

function clutterClear() {
  for (const m of [...clutterRoot.children]) { clutterRoot.remove(m); m.dispose?.(); }
}
function seeded(seed) {  // mulberry32: the same map gets the same spread every time
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function buildClutterPreview(key) {
  clutterBusy = true;
  try {
    clutterClear();
    const biome = await fetch(api("preset", { path: doc.biomeFilename })).then((r) => r.json()).catch(() => null);
    const layers = (biome?.terrainDataUltra || biome?.terrainDataHigh || {}).terrainLayers || [];
    const layer = layers.find((l) => l.name === biomeGroundLayer?.name) || null;
    if (!layer?.Clutter?.length) return setStatus("Ground clutter: the layer the view shows has no clutter");
    const box = new THREE.Box3();
    root.traverse((o) => { if (o.isMesh && o.parent && (() => { for (let p = o; p; p = p.parent) if (p.userData.terrain) return true; return false; })()) box.expandByObject(o); });
    if (box.isEmpty()) return;
    const area = (box.max.x - box.min.x) * (box.max.z - box.min.z);
    const rnd = seeded(key.length * 7919 + Math.round(area));
    let total = 0;
    for (const c of layer.Clutter) {
      const n = Math.min(CLUTTER_MAX, Math.round(area * (layer.ClutterDensity || 0) * (c.Density || 0) * CLUTTER_PER_UNIT2));
      if (!n || !c.ModelFilename) continue;
      const model = await loadModel(c.ModelFilename);
      if (!model || clutterShownKey !== key) continue;
      model.updateMatrixWorld(true);
      const mats = [];
      const q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      for (let i = 0; i < n; i++) {
        const x = box.min.x + rnd() * (box.max.x - box.min.x), z = box.min.z + rnd() * (box.max.z - box.min.z);
        const y = heightAt(x, z);
        if (y === null) continue;
        const k = (c.Scale?.x ?? 1) + rnd() * ((c.Scale?.y ?? 1) - (c.Scale?.x ?? 1));
        q.setFromAxisAngle(up, THREE.MathUtils.degToRad((rnd() * 2 - 1) * (c.RotationMax ?? 180)));
        p.set(x, y + (c.Sink?.x ?? 0), z);
        s.set(k, k, k);
        mats.push(new THREE.Matrix4().compose(p, q, s));
      }
      model.traverse((o) => {
        if (!o.isMesh || Array.isArray(o.material)) return;
        const im = new THREE.InstancedMesh(o.geometry, o.material, mats.length);
        const m = new THREE.Matrix4();
        mats.forEach((w, i) => im.setMatrixAt(i, m.multiplyMatrices(w, o.matrixWorld)));
        im.computeBoundingSphere();
        clutterRoot.add(im);
      });
      total += mats.length;
    }
    setStatus(`Ground clutter (rough preview): ${total.toLocaleString(locale())} plants and stones of ${layer.Clutter.length} kinds`);
  } finally {
    clutterBusy = false;
  }
}

// checked a few times a second: a new map, its ground being ready, a changed biome or the switch
setInterval(() => {
  const on = $("#show-clutter").checked && doc && root && heightGrid && biomeGroundLayer;
  const key = on ? `${presetPath}|${doc.biomeFilename}|${biomeGroundLayer.name}` : "";
  clutterRoot.visible = !!on;
  if (clutterBusy || (key === clutterShownKey && !clutterStale)) return;
  clutterShownKey = key;
  clutterStale = false;
  if (key) buildClutterPreview(key); else clutterClear();
}, 400);
