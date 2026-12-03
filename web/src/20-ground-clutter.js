// ---------- ground clutter: grass, flowers, pebbles the game scatters on painted ground layers ----------
// Placed as map models these clutter models straight up kill the graphics driver; the legit way is the
// biome: every terrain layer has a clutter list and a density, and the game scatters the models wherever
// that layer is painted (ground brush). The biome is shared by all maps that use it. Edits happen on the
// Ultra tier; on save only the layers you touched go into the lower tiers, and their densities keep the
// game's own ratio, so low-quality settings stay light. The editor view doesn't draw clutter.
const clutterDialog = document.createElement("div");
clutterDialog.id = "clutter-dialog";
clutterDialog.className = "dialog hidden";
clutterDialog.innerHTML = `<div class="dialog-box wide-box">
  <div class="modal-head"><span>Ground clutter</span></div>
  <div class="dialog-body" id="cl-body"></div>
  <div class="dialog-foot"><button id="cl-reset" title="Use the game's clutter of this biome again">Back to the game's</button><span class="spacer"></span><button id="cl-close">Close</button><button id="cl-save" class="primary">Save</button></div>
</div>`;
document.body.append(clutterDialog);
const clutterBtn = document.createElement("button");
clutterBtn.id = "btn-clutter";
clutterBtn.textContent = "Ground clutter";
clutterBtn.title = "Grass, flowers and pebbles the game scatters on the ground layers of this map's biome";
$("#btn-revert").after(clutterBtn);

let clutterBiome = null, clutterPath = "";
let clutterTouched = new Set(), clutterOrig = [];  // layers changed in the dialog, Ultra densities as loaded
const TIERS = ["terrainDataUltra", "terrainDataHigh", "terrainDataMed", "terrainDataLow"];
const clName = (m) => m.split("/").pop().replace(/\.model$/, "");

async function openClutter() {
  if (!doc?.biomeFilename) return setStatus("This map has no biome (no ground layers).");
  clutterPath = doc.biomeFilename.toLowerCase();
  clutterBiome = await fetch(api("preset", { path: clutterPath })).then((r) => r.json()).catch(() => null);
  if (!clutterBiome?.terrainDataUltra) return setStatus("The biome could not be read.");
  await loadModelMarks();
  clutterLoaded();
  renderClutter();
  clutterDialog.classList.remove("hidden");
}
function clutterLoaded() {
  clutterTouched = new Set();
  clutterOrig = (clutterBiome.terrainDataUltra.terrainLayers || []).map((l) => l.ClutterDensity ?? 0);
}
function renderClutter() {
  const body = $("#cl-body");
  const layers = clutterBiome.terrainDataUltra.terrainLayers || [];
  const choices = [...(modelMarks?.clutter || [])].sort((a, b) => clName(a).localeCompare(clName(b)));
  body.innerHTML = `<p class="hint">Biome <b>${clutterPath.split("/").pop()}</b>: the changes count for <b>every map</b> with this biome.
    The game scatters these models wherever a layer is painted (ground brush); the editor view does not show them.</p>`;
  layers.forEach((l, i) => {
    const box = document.createElement("div");
    box.className = "cl-layer";
    const tex = (l.Albedo || "").split("/").pop().replace(/_ALB\.texture$/i, "");
    box.innerHTML = `<div class="cl-head"><b>Layer ${i}</b> ${tex}
      <label title="How much clutter this layer gets overall">Density <input type="number" min="0" max="5" step="0.01" class="cl-dens" value="${l.ClutterDensity ?? 0}"></label></div>`;
    box.querySelector(".cl-dens").onchange = (e) => { l.ClutterDensity = Math.max(0, +e.target.value || 0); clutterTouched.add(i); };
    const list = document.createElement("div");
    for (const [k, c] of (l.Clutter || []).entries()) {
      const row = document.createElement("div");
      row.className = "cl-row";
      row.innerHTML = `<span class="cl-model" title="${c.ModelFilename}">${clName(c.ModelFilename || "")}</span>
        <label title="Share of this model in the layer's clutter">Share <input type="number" min="0" max="5" step="0.01" class="cl-d" value="${c.Density ?? 0.2}"></label>
        <label title="Smallest and largest size">Size <input type="number" min="0.05" max="5" step="0.05" class="cl-s0" value="${c.Scale?.x ?? 1}"> – <input type="number" min="0.05" max="5" step="0.05" class="cl-s1" value="${c.Scale?.y ?? 1}"></label>
        <button class="cl-del" title="Remove this model from the layer">✕</button>`;
      row.querySelector(".cl-d").onchange = (e) => { c.Density = Math.max(0, +e.target.value || 0); clutterTouched.add(i); };
      row.querySelector(".cl-s0").onchange = (e) => { c.Scale = { ...(c.Scale || { y: 1 }), x: Math.max(0.05, +e.target.value || 1) }; clutterTouched.add(i); };
      row.querySelector(".cl-s1").onchange = (e) => { c.Scale = { ...(c.Scale || { x: 1 }), y: Math.max(0.05, +e.target.value || 1) }; clutterTouched.add(i); };
      row.querySelector(".cl-del").onclick = () => { l.Clutter.splice(k, 1); clutterTouched.add(i); renderClutter(); };
      list.append(row);
    }
    const add = document.createElement("div");
    add.className = "cl-row";
    const sel = document.createElement("select");
    for (const m of choices) sel.append(new Option(clName(m), m));
    const b = document.createElement("button");
    b.textContent = "Add";
    b.title = "Add this clutter model to the layer";
    b.disabled = !choices.length;  // no clutter list loaded: nothing to add (never an empty model path)
    b.onclick = () => {
      if (!sel.value) return;
      clutterTouched.add(i);
      l.Clutter = l.Clutter || [];
      l.Clutter.push({ type: "Clutter", name: "", ModelFilename: sel.value, Density: 0.2, Scale: { x: 0.8, y: 1.2 }, Sink: { x: 0, y: 0 }, RotationMax: 180, IsFloorModel: false });
      renderClutter();
    };
    add.append(sel, b);
    box.append(list, add);
    body.append(box);
  });
}
async function saveClutter() {
  const ultra = clutterBiome.terrainDataUltra.terrainLayers || [];
  for (const tier of TIERS) {
    const layers = clutterBiome[tier]?.terrainLayers || [];
    layers.forEach((l, i) => {
      const src = ultra[i];
      if (!src || !clutterTouched.has(i)) return;  // untouched layers keep the game's tier tuning
      const was = clutterOrig[i], own = l.ClutterDensity ?? 0;
      l.ClutterDensity = tier === "terrainDataUltra" || !was ? src.ClutterDensity : Math.round(own * (src.ClutterDensity / was) * 1000) / 1000;
      l.Clutter = (src.Clutter || []).map((c, k) => ({ ...JSON.parse(JSON.stringify(c)), name: `${l.name || "layer" + i}_Clutter_${k}` }));
    });
  }
  // the biome names the models it needs
  const deps = clutterBiome.dependencies?.models;
  if (Array.isArray(deps)) {
    for (const l of ultra) for (const c of l.Clutter || []) if (!deps.some((d) => d.path?.toLowerCase() === c.ModelFilename.toLowerCase())) deps.push({ path: c.ModelFilename });
  }
  const r = await postJSON("biome", { path: clutterPath }, clutterBiome);
  if (!r.ok) return setStatus(`Ground clutter not saved: ${r.data.error}`);
  clutterDialog.classList.add("hidden");
  clutterStale = true;  // the rough preview in the view shows the new clutter (23-clutter-preview.js)
  setStatus(`Ground clutter saved in ${clutterPath.split("/").pop()} (goes into the mod with the next export)`);
}
async function resetClutter() {
  if (!confirm("Use the game's ground clutter of this biome again? Your clutter changes of this biome are dropped.")) return;
  await postJSON("biome/reset", { path: clutterPath });
  clutterBiome = await fetch(api("preset", { path: clutterPath })).then((r) => r.json());
  clutterLoaded();
  renderClutter();
  clutterStale = true;
  setStatus("Ground clutter: back to the game's");
}
clutterBtn.addEventListener("click", openClutter);
$("#cl-close").addEventListener("click", () => clutterDialog.classList.add("hidden"));
$("#cl-save").addEventListener("click", saveClutter);
$("#cl-reset").addEventListener("click", resetClutter);
