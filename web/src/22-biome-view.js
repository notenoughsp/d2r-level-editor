// ---------- view the ground as another biome ----------
// Just a look, bruh: the map keeps its own biome in the file and in the export. Handy to check how a map
// would look as snow, desert or hell before you take over a map of another area.
const biomeRow = document.createElement("label");
biomeRow.id = "biome-view-row";
biomeRow.title = "Show the ground of this map with another biome's ground texture (only the view, the map keeps its biome)";
biomeRow.innerHTML = `View ground as <select id="biome-view"><option value="">this map's biome</option></select>`;
$("#map-note").before(biomeRow);
let biomeViewList = null;
async function fillBiomeView() {
  if (biomeViewList) return;
  biomeViewList = await fetch(api("biomes")).then((r) => r.json()).catch(() => null);
  if (!biomeViewList) return;
  for (const b of biomeViewList) $("#biome-view").append(new Option(b.split("/").pop().replace(/\.json$/, ""), b));
}
$("#biome-view").addEventListener("focus", fillBiomeView);
$("#biome-view").addEventListener("pointerdown", fillBiomeView);
$("#biome-view").addEventListener("change", () => setBiomeView($("#biome-view").value));

async function setBiomeView(biome) {
  if (!doc || !root) return;
  const path = presetPath, keepLayers = biomeLayers;
  await loadBiomeMaterial(biome || doc.biomeFilename, path, () => path !== presetPath);
  if (path !== presetPath) return;
  if (biome) biomeLayers = keepLayers;  // the ground brush keeps painting this map's own layers
  const v = new THREE.Vector3();
  root.traverse((o) => {
    if (!o.isMesh) return;
    let terrain = false;
    for (let p = o; p; p = p.parent) if (p.userData.terrain) { terrain = true; break; }
    if (!terrain || o.userData.stamp) return;
    if (biomeMaterial && !o.userData.biomeUv) {  // ground made without a biome: it needs map coordinates first
      o.geometry = o.geometry.clone();
      const pos = o.geometry.attributes.position, uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        uv[i * 2] = v.x / TERRAIN_REPEAT;
        uv[i * 2 + 1] = v.z / TERRAIN_REPEAT;
      }
      o.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      o.userData.biomeUv = true;
    }
    o.material = biomeMaterial || terrainMaterial;
  });
  setStatus(biome ? `Ground shown as ${biome.split("/").pop()} (only the view)` : "Ground: this map's own biome again");
}
