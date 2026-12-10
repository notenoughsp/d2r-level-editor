// ---------- performance panel (View menu) ----------
// Yo, what the open map costs the graphics card, live: frame rate, draw calls, triangles, what's in GPU
// memory, how much the instanced batches save, and the models that eat the most triangles (count x
// triangles per copy). Big numbers tell you what to thin out before a map gets sluggish.
const perfBox = document.createElement("div");
perfBox.id = "perf-box";
perfBox.className = "hidden";
perfBox.innerHTML = `<div class="side-head"><span>Performance</span>
  <button id="perf-close" title="Close the performance panel">✕</button></div><div id="perf-body">
  <div id="perf-live"></div>
  <div class="prop-buttons"><button id="perf-reset" title="Start the average again">Reset average</button>
    <button id="perf-free" title="Throw out every loaded model that nothing on screen uses (also the last map's)">Free unused models</button></div>
  <div class="perf-head">Heaviest models (all copies, near version)</div><div id="perf-models"></div>
  <div class="hint">Red: likely to slow the editor down. Click a model to select all its copies.</div></div>`;
document.body.append(perfBox);
const perfBtn = document.createElement("button");
perfBtn.id = "btn-perf";
perfBtn.textContent = "Performance …";
perfBtn.title = "What the open map costs: frame rate, draw calls, triangles, memory and the heaviest models (live)";
$("#view-pop").append(perfBtn);

let perfOn = false, perfCalls = 0, perfTris = 0, perfFrames = 0, perfMs = 0, perfShownAt = 0, perfModelsAt = 0;
let perfModels = [];
const perfScene = { nodes: 0, meshes: 0, transparent: 0 };
const perfAcc = { t0: 0 };
const perfAvg = { n: 0, fps: 0, calls: 0, tris: 0, ms: 0, path: "" };
function perfAvgReset() { Object.assign(perfAvg, { n: 0, fps: 0, calls: 0, tris: 0, ms: 0, path: presetPath }); }

function triCount(g) {
  return Math.round((g.index ? g.index.count : g.attributes.position?.count || 0) / 3);
}

// called by the render loop (00-core.js) around the drawing: sums every render pass of one frame
function perfBegin() {
  if (!perfOn) return;
  renderer.info.autoReset = false;
  renderer.info.reset();
  perfAcc.t0 = performance.now();
}
function perfEnd() {
  if (!perfOn) return;
  perfCalls += renderer.info.render.calls;
  perfTris += renderer.info.render.triangles;
  perfMs += performance.now() - perfAcc.t0;
  perfFrames++;
  const now = performance.now();
  if (now - perfShownAt >= 500) perfShow(now);
}

// the heaviest models of the map: copies x triangles per copy (near version), recounted every 3 s
function perfModelList() {
  const by = new Map();
  for (const o of entityObjects.values()) {
    if (o.userData.terrain || !o.visible) continue;
    const md = comp(o.userData.entity, "ModelDefinitionComponent");
    if (!md?.filename) continue;
    let tris = 0, inst = false;
    o.traverse((m) => { if (m.isMesh) { tris += triCount(m.geometry); if (m.layers.mask === 1 << INST_LAYER) inst = true; } });
    const key = md.filename.split("/").pop().replace(/(_lod\d)?\.model$/, "");
    const e = by.get(key) || { key, n: 0, tris: 0, inst: false };
    e.n++;
    e.tris += tris;
    e.inst ||= inst;
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => b.tris - a.tris);
}

function perfShow(now) {
  if (perfAvg.path !== presetPath) perfAvgReset();  // another map: its own average
  const n = Math.max(1, perfFrames), secs = (now - perfShownAt) / 1000;
  const fps = perfShownAt ? perfFrames / secs : 0;
  const calls = Math.round(perfCalls / n), tris = Math.round(perfTris / n), ms = perfMs / n;
  if (fps && loadsPending === 0) {  // the average (not while models still load) since the panel opened (or the map changed): every half-second sample counts once
    perfAvg.n++;
    perfAvg.fps += fps; perfAvg.calls += calls; perfAvg.tris += tris; perfAvg.ms += ms;
  }
  const an = Math.max(1, perfAvg.n);
  const avg = { fps: perfAvg.fps / an, calls: Math.round(perfAvg.calls / an), tris: Math.round(perfAvg.tris / an), ms: perfAvg.ms / an };
  perfCalls = perfTris = perfFrames = perfMs = 0;
  perfShownAt = now;
  let modelsChanged = false;
  if (now - perfModelsAt > 3000) {  // the slow counts every 3 s, so the panel doesn't slow the frames it measures
    perfModels = perfModelList();
    modelsChanged = true;
    perfModelsAt = now;
    perfScene.nodes = perfScene.meshes = perfScene.transparent = 0;
    scene.traverse((o) => { perfScene.nodes++; if (o.isMesh && !o.isInstancedMesh) { perfScene.meshes++; if (o.material?.transparent) perfScene.transparent++; } });
  }
  const { nodes, meshes, transparent } = perfScene;
  const copies = instBatches.reduce((s, b) => s + b.members.length, 0);
  const far = instBatches.filter((b) => b.far).length;
  const mem = renderer.info.memory;
  const fmt = (v) => v >= 1e6 ? `${(v / 1e6).toFixed(2)} M` : v >= 1e4 ? `${Math.round(v / 1e3)} k` : String(v);
  const warn = (bad, text) => bad ? `<span class="perf-warn">${text}</span>` : text;
  const total = perfModels.reduce((s, m) => s + m.tris, 0) || 1;
  const rows = perfModels.slice(0, 12).map((m) =>
    `<tr><td>${escHtml(m.key)}</td><td>${m.n}</td><td>${fmt(m.tris)}</td><td>${Math.round(m.tris / total * 100)}%</td><td>${m.inst ? "batch" : ""}</td></tr>`).join("");
  // only the numbers are rebuilt each half second: buttons and the model list stay clickable
  $("#perf-live").innerHTML = `
    <table class="perf-sum">
      <tr><th></th><th>Now</th><th title="Since the panel opened or the map changed (${perfAvg.n} samples, ${(perfAvg.n / 2).toFixed(0)} s)">Average</th></tr>
      <tr><td>Frame rate${options.fpsCap ? ` (limit ${options.fpsCap})` : ""}</td><td>${warn(fps && fps < 30, fps ? `${Math.round(fps)} fps` : "…")}</td>
        <td>${perfAvg.n ? warn(avg.fps < 30, `${Math.round(avg.fps)} fps`) : "…"}</td></tr>
      <tr><td>Drawing time (CPU)</td><td>${warn(ms > 16, `${ms.toFixed(1)} ms`)}</td><td>${perfAvg.n ? warn(avg.ms > 16, `${avg.ms.toFixed(1)} ms`) : "…"}</td></tr>
      <tr><td>Draw calls</td><td>${warn(calls > 3000, fmt(calls))}</td><td>${perfAvg.n ? warn(avg.calls > 3000, fmt(avg.calls)) : "…"}</td></tr>
      <tr><td>Triangles drawn</td><td>${warn(tris > 8e6, fmt(tris))}</td><td>${perfAvg.n ? warn(avg.tris > 8e6, fmt(avg.tris)) : "…"}</td></tr>
    </table>
    <table class="perf-sum">
      <tr><td>GPU memory</td><td>${mem.geometries} geometries, ${mem.textures} textures</td></tr>
      <tr><td>Scene</td><td>${fmt(nodes)} nodes, ${fmt(meshes)} meshes (${transparent} see-through, drawn alone)</td></tr>
      <tr><td>Batches</td><td>${options.instancing === false ? "off (option)" : `${instBatches.length} batches draw ${fmt(copies)} copies, ${far} with a far LOD`}</td></tr>
    </table>`;
  if (modelsChanged) $("#perf-models").innerHTML = `<table class="perf-models"><tr><th>Model</th><th>Copies</th><th>Triangles</th><th>Share</th><th></th></tr>${rows ||
      "<tr><td colspan=5>No models in this map</td></tr>"}</table>`;
}

$("#perf-body").addEventListener("click", (e) => {
  if (e.target.id === "perf-reset") { perfAvgReset(); return; }
  if (e.target.id === "perf-free") { setStatus(`${freeUnusedModels(false)} unused model(s) freed`); return; }
  const td = e.target.closest(".perf-models td:first-child");
  if (!td) return;
  const key = td.textContent;
  const objs = [...entityObjects.values()].filter((o) => {
    if (!o.visible || !pickable(o)) return false;  // hidden and locked copies stay out of the selection
    const md = comp(o.userData.entity, "ModelDefinitionComponent");
    return md?.filename && md.filename.split("/").pop().replace(/(_lod\d)?\.model$/, "") === key;
  });
  select(objs);
  setStatus(`${objs.length} × ${key} selected`);
});

function perfToggle(on = !perfOn) {
  perfOn = on;
  perfBox.classList.toggle("hidden", !on);
  renderer.info.autoReset = !on;
  perfShownAt = perfModelsAt = 0;
  perfCalls = perfTris = perfFrames = perfMs = 0;
  perfAvgReset();
  if (on) { $("#perf-live").textContent = "Measuring …"; $("#perf-models").textContent = ""; }
}
perfBtn.addEventListener("click", () => { $("#view-pop").classList.add("hidden"); perfToggle(); });
$("#perf-close").addEventListener("click", () => perfToggle(false));
Object.assign(window.editor, { perfToggle, perfAvg });  // debugging hook: measure maps from the console
