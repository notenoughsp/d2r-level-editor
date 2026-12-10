// ---------- stairs between own maps (sidebar box "Stairs to other maps") ----------
// Yo, own maps (New map dialog) can lead into each other now: a stairs spot here goes to another own map
// and comes out at that map's stairs back. The game needs both ends (a warp into a map without stairs
// back crashes it), so the server always keeps them in pairs. In game the spot is clickable like a cave
// entrance ("To <map>"); "Model" puts the game's stairs model on it so you can see it too.
const stairsSec = document.createElement("details");
stairsSec.className = "side-sec hidden";
stairsSec.dataset.sec = "stairs";
stairsSec.open = true;
stairsSec.innerHTML = `<summary>Stairs to other maps</summary><div id="stairs-box">
  <div id="stairs-list"></div>
  <div class="prop-buttons"><select id="stairs-to" title="The own map the new stairs lead to"></select>
    <button id="stairs-add" title="New stairs to the chosen map; then click the spot in the view">Add stairs</button></div>
  <div class="hint">Each stairs takes two tiles side by side. The other map gets stairs back near its middle; move them there.</div>
</div>`;
$("#right details[data-sec='map']").after(stairsSec);

const STAIRS_MODEL = "data/hd/env/model/act1/catacomb/act1_catacomb_egress/stairs02.model";
let ownMapsInfo = [], stairsPick = -1;
const stairsMarks = new THREE.Group();
stairsMarks.name = "stairs marks";
scene.add(stairsMarks);

const ownMapOf = (path) => ownMapsInfo.find((m) => m.path === path);
// a tile under the mouse, kept inside this map (the stairs take x and x + 1): the map's own size in tiles
function stairsTileAt(p) {
  const [w, h] = ownMapOf(presetPath)?.size || [coll.width - 1, coll.height - 1];
  return [Math.min(Math.max(Math.floor(p.x / 10), 0), w - 2), Math.min(Math.max(Math.floor(p.z / 10), 0), h - 1)];
}

async function stairsRefresh() {
  stairsPick = -1;  // a pick left open on the map before must not swallow clicks here
  try {
    ownMapsInfo = (await (await fetch(api("ownmaps"))).json()).maps || [];
  } catch { ownMapsInfo = []; }
  stairsRender();
}

function stairsRender() {
  const me = ownMapOf(presetPath);
  stairsSec.classList.toggle("hidden", !me);
  for (const b of stairsMarks.children) { b.geometry.dispose(); b.material.dispose(); b.children[0].geometry.dispose(); b.children[0].material.dispose(); }
  stairsMarks.clear();
  if (!me) return;
  const others = ownMapsInfo.filter((m) => m.path !== presetPath);
  const sel = $("#stairs-to");
  sel.innerHTML = "";
  for (const m of others) if (!me.links.some((l) => l.to === m.path)) sel.append(new Option(m.name, m.path));
  $("#stairs-add").disabled = !sel.options.length || me.links.length >= 8;
  if (!others.length) sel.append(new Option("(make a second own map first)", ""));
  else if (!sel.options.length) sel.append(new Option("(stairs to every own map already)", ""));
  $("#stairs-list").innerHTML = me.links.map((l, i) => `<div class="stairs-row" data-i="${i}">
    <span class="stairs-name" title="${escHtml(l.to)}">→ ${escHtml(ownMapOf(l.to)?.name || l.to)}</span>
    <button class="stairs-del" title="Remove these stairs and their way back in the other map">✕</button>
    <select class="stairs-dir" title="Down: a floor entrance (lvlwarp Floor R); up: a way up (Cave Up)">
      <option value="down"${l.dir !== "up" ? " selected" : ""}>down</option><option value="up"${l.dir === "up" ? " selected" : ""}>up</option></select>
    <input class="stairs-x" type="number" min="0" value="${l.tile[0]}" title="Tile x (the stairs also take x + 1)">
    <input class="stairs-y" type="number" min="0" value="${l.tile[1]}" title="Tile y">
    <button class="stairs-pick${stairsPick === i ? " active" : ""}" title="Click the spot in the view">Pick</button>
    <button class="stairs-model" title="Put the game's stairs model on this spot (only the look; the stairs work without it)">Model</button></div>`).join("")
    || `<div class="hint">No stairs yet.</div>`;
  for (const l of me.links) {  // a teal frame over the two tiles in the view
    const [x, y] = l.tile, h = root ? groundHeight(x * 10 + 10, y * 10 + 5) : 0;
    const box = new THREE.Mesh(new THREE.BoxGeometry(20, 3, 10), new THREE.MeshBasicMaterial({ color: 0x3fc7b5, transparent: true, opacity: 0.35, depthWrite: false, depthTest: false }));
    box.position.set(x * 10 + 10, h + 1.5, y * 10 + 5);
    const edge = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: 0x7ff5e5, depthTest: false }));
    box.renderOrder = edge.renderOrder = 20;  // seen through hills and models
    box.add(edge);
    stairsMarks.add(box);
  }
}

async function stairsSave(links, msg) {
  const r = await postJSON("ownmaps/links", {}, { path: presetPath, links });
  const data = r.data;
  if (!r.ok) { setStatus(data.error || "Saving the stairs failed"); stairsRender(); return false; }
  ownMapsInfo = data.maps;
  stairsRender();
  const back = (data.added_back || []).map((p) => ownMapOf(p)?.name || p);
  setStatus(msg + (back.length ? ` · stairs back added in ${back.join(", ")} (near its middle)` : "") + " · in game after the next export");
  return true;
}

const myLinks = () => (ownMapOf(presetPath)?.links || []).map((l) => ({ ...l, tile: [...l.tile] }));

$("#stairs-add").addEventListener("click", async () => {
  const to = $("#stairs-to").value;
  if (!to || !coll) return;
  const links = myLinks();
  links.push({ to, dir: "down", tile: stairsTileAt(cursorGround || orbit.target) });
  if (await stairsSave(links, `Stairs to ${ownMapOf(to)?.name} added`)) {
    stairsPick = myLinks().findIndex((l) => l.to === to);  // the server may have dropped stale stairs before it
    stairsRender();
    setStatus("Click the spot for the stairs in the view (Esc: keep it where it is)");
  }
});

$("#stairs-list").addEventListener("change", (e) => {
  const row = e.target.closest(".stairs-row");
  if (!row) return;
  const links = myLinks(), l = links[+row.dataset.i];
  l.dir = row.querySelector(".stairs-dir").value;
  const x = row.querySelector(".stairs-x").value, y = row.querySelector(".stairs-y").value;
  if (x === "" || y === "") return;  // half typed: no stairs jump to 0
  l.tile = [Math.round(+x), Math.round(+y)];
  stairsSave(links, "Stairs changed");
});

$("#stairs-list").addEventListener("click", async (e) => {
  const row = e.target.closest(".stairs-row");
  if (!row) return;
  const i = +row.dataset.i, links = myLinks();
  if (e.target.classList.contains("stairs-del")) {
    const name = ownMapOf(links[i].to)?.name;
    if (!confirm(`Remove the stairs to ${name}? Its stairs back in ${name} go too.`)) return;
    links.splice(i, 1);
    stairsPick = -1;
    stairsSave(links, `Stairs to ${name} removed`);
  } else if (e.target.classList.contains("stairs-pick")) {
    stairsPick = stairsPick === i ? -1 : i;
    stairsRender();
    if (stairsPick >= 0) setStatus("Click the spot for the stairs in the view (Esc: cancel)");
  } else if (e.target.classList.contains("stairs-model")) {
    const [x, y] = links[i].tile;
    await placeModel(STAIRS_MODEL, new THREE.Vector3(x * 10 + 10, 0, y * 10 + 5));
    const o = selection[0];  // onto the ground (placeModel puts it at height 0, under a hill it vanishes)
    if (o && root && selection.length === 1 && comp(o.userData.entity, "ModelDefinitionComponent")?.filename === STAIRS_MODEL) { o.position.y = groundHeight(o.position.x, o.position.z); writeTransform(o); showProps(); }
  }
});

// pick mode: the next left click on the ground sets the tile (and no object gets selected)
renderer.domElement.addEventListener("pointerdown", (e) => { if (stairsPick >= 0 && e.button === 0) e.stopImmediatePropagation(); }, true);
renderer.domElement.addEventListener("pointerup", (e) => {
  if (stairsPick < 0 || e.button !== 0 || !cursorGround || !coll) return;
  e.stopImmediatePropagation();
  const links = myLinks(), l = links[stairsPick];
  stairsPick = -1;
  if (!l) return stairsRender();
  l.tile = stairsTileAt(cursorGround);
  stairsSave(links, `Stairs to ${ownMapOf(l.to)?.name} at tile ${l.tile[0]},${l.tile[1]}`);
}, true);
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && stairsPick >= 0) { stairsPick = -1; stairsRender(); setStatus("Stairs spot kept"); }
});
