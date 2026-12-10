// ---------- freeing the models no open map uses ----------
// Yo, every opened map left its models in memory for good: after a few towns the graphics card held
// 11 000+ geometries. Once a map has finished loading, the models that nothing on screen uses any more
// (main view, second map, preview) and that the map before didn't use either get thrown out: GPU
// buffers, materials and textures. Going back to the last map stays quick; older ones load again.
let freeGen = 0, freeAfterPath = null, freeQuiet = 0;
const modelSeen = new Map();  // cache key -> the sweep that last found it in use

function liveResources() {
  const geo = new Set(), mat = new Set(), tex = new Set();
  const scenes = [scene];
  try { scenes.push(sideScene, previewScene); } catch { /* not there yet */ }
  for (const s of scenes) {
    s.traverse((o) => {
      if (o.geometry) geo.add(o.geometry);
      for (const m of [].concat(o.material || [])) {
        mat.add(m);
        for (const v of Object.values(m)) if (v && v.isTexture) tex.add(v);
      }
    });
  }
  return { geo, mat, tex };
}

// throws out unused models; returns how many
function freeUnusedModels(keepPrevious = true) {
  freeGen++;
  const live = liveResources();
  let freed = 0;
  for (const [key, model] of modelLoaded) {
    let used = false;
    model.traverse((o) => { if (o.geometry && live.geo.has(o.geometry)) used = true; });
    if (used) { modelSeen.set(key, freeGen); continue; }
    if (keepPrevious && (modelSeen.get(key) ?? freeGen) >= freeGen - 1) {  // the map before: kept for a quick way back
      if (!modelSeen.has(key)) modelSeen.set(key, freeGen);
      continue;
    }
    model.traverse((o) => {
      if (o.geometry && !live.geo.has(o.geometry)) o.geometry.dispose();
      for (const m of [].concat(o.material || [])) {
        if (live.mat.has(m)) continue;
        for (const v of Object.values(m)) if (v && v.isTexture && !live.tex.has(v)) v.dispose();
        m.dispose();
      }
    });
    modelLoaded.delete(key);
    modelCache.delete(key);
    modelSeen.delete(key);
    freed++;
  }
  return freed;
}

// after a map has finished loading (all its models in), once per map
setInterval(() => {
  // quiet for two checks in a row: a map that just opened may not have asked for its models yet
  if (!presetPath || presetPath === freeAfterPath || options.freeModels === false) return;
  freeQuiet = loadsPending > 0 || !entityObjects.size ? 0 : freeQuiet + 1;
  if (freeQuiet < 2) return;
  freeAfterPath = presetPath;
  const n = freeUnusedModels();
  if (n) console.info(`freed ${n} unused models`);
}, 1500);
Object.assign(window.editor, { modelLoaded, freeUnusedModels });  // debugging hook
