// ---------- a second map beside the open one ----------
// Yo, compare two maps or peek at how the game built another town while you work on yours. The second
// map sits in its own small view (own camera: drag to turn, wheel to zoom, right mouse to pan) and is
// only for looking: edits and copies go through the main view as always (Ctrl+C / Ctrl+V work across maps).
const sideBox = document.createElement("div");
sideBox.id = "side-map";
sideBox.className = "hidden";
sideBox.innerHTML = `<div class="side-head"><span id="side-title">Second map</span>
  <button id="side-open" title="Open this map in the main view">Open here</button>
  <button id="side-close" title="Close the second map">✕</button></div><div id="side-view"></div>`;
document.body.append(sideBox);
const sideBtn = document.createElement("button");
sideBtn.id = "btn-side";
sideBtn.textContent = "Second map …";
sideBtn.title = "Show another map in a small second view beside this one (only to look at)";
$("#view-pop").append(sideBtn);

const sideScene = new THREE.Scene();
sideScene.add(new THREE.HemisphereLight(0xfff4dd, 0x2a2418, 1.6));
const sideSun = new THREE.DirectionalLight(0xffffff, 2.2);
sideSun.position.set(-60, 120, 40);
sideScene.add(sideSun);
const sideCam = new THREE.PerspectiveCamera(45, 1, 1, 6000);
let sideRenderer = null, sideOrbit = null, sideRoot = null, sidePath = "";

function sideSetup() {
  if (sideRenderer) return;
  sideRenderer = new THREE.WebGLRenderer({ antialias: true });
  sideRenderer.outputColorSpace = renderer.outputColorSpace;
  sideRenderer.toneMapping = renderer.toneMapping;
  $("#side-view").append(sideRenderer.domElement);
  sideOrbit = new OrbitControls(sideCam, sideRenderer.domElement);
  sideOrbit.screenSpacePanning = false;
  new ResizeObserver(sideResize).observe($("#side-view"));
  sideResize();
  sideRenderer.setAnimationLoop(() => {
    if (sideBox.classList.contains("hidden")) return;
    sideOrbit.update();
    sideRenderer.render(sideScene, sideCam);
  });
}
function sideResize() {
  const el = $("#side-view"), w = el.clientWidth || 400, h = el.clientHeight || 300;
  sideRenderer.setSize(w, h, false);
  sideRenderer.domElement.style.width = "100%";
  sideRenderer.domElement.style.height = "100%";
  sideCam.aspect = w / h;
  sideCam.updateProjectionMatrix();
}

async function openSideMap(path) {
  sideSetup();
  sideBox.classList.remove("hidden");
  if (sideRoot) sideScene.remove(sideRoot);
  sideRoot = new THREE.Group();
  sideScene.add(sideRoot);
  const myRoot = sideRoot;
  sidePath = path;
  $("#side-title").textContent = path.replace("data/hd/env/preset/", "").replace(/\.json$/, "") + " (loading …)";
  const d = await fetch(api("preset", { path })).then((r) => r.json()).catch(() => null);
  if (!d || myRoot !== sideRoot) return;
  if (!d.entities.some((e) => comp(e, "TerrainDefinitionComponent"))) {
    loadModel(path.replace(/\.json$/, "/terrain_lod0.model")).then((m) => { if (m && myRoot === sideRoot) myRoot.add(terrainObject(m)); });
  }
  for (const e of d.entities) { const f = modelFileOf(e); if (f) loadModel(f); }
  for (let i = 0; i < d.entities.length; i += 250) {
    if (myRoot !== sideRoot) return;
    await Promise.all(d.entities.slice(i, i + 250).map((e) => buildEntity(e, myRoot)));
  }
  // frame it like the main view does
  const box = new THREE.Box3();
  for (const g of myRoot.children) box.expandByPoint(g.position);
  if (!box.isEmpty()) {
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
    sideOrbit.target.copy(c);
    sideCam.position.set(c.x, c.y + size * 0.7, c.z + size * 0.7);
  }
  $("#side-title").textContent = path.replace("data/hd/env/preset/", "").replace(/\.json$/, "");
}

let sideMaps = null;
sideBtn.addEventListener("click", async () => {
  sideMaps = sideMaps || await fetch(api("presets")).then((r) => r.json()).catch(() => []);
  const q = prompt("Second map beside this one: part of its name (e.g. act2/town/lutn or towne1)", sidePath.replace("data/hd/env/preset/", "").replace(/\.json$/, ""));
  if (!q) return;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = sideMaps.find((p) => p.endsWith(`/${q.toLowerCase()}.json`) || p.endsWith(`${q.toLowerCase()}.json`))
    || sideMaps.find((p) => words.every((w) => p.includes(w)));
  if (!hit) return setStatus(`No map matches "${q}"`);
  openSideMap(hit);
});
$("#side-close").addEventListener("click", () => {
  sideBox.classList.add("hidden");
  if (sideRoot) { sideScene.remove(sideRoot); sideRoot = null; }
  sidePath = "";
});
$("#side-open").addEventListener("click", () => { if (sidePath) openPreset(sidePath); });
