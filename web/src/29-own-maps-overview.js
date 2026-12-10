// ---------- overview of the own maps (View menu "Own maps …") ----------
// Yo, a dungeon plan: every own map (New map dialog) as a box, sized by the map, and the stairs between
// them as lines (down end and up end marked). Drag boxes to tidy the plan (remembered per project),
// double-click a box to open the map, Shift + drag from one box to another to put stairs between them,
// click a line to open the map at those stairs.
const ovDlg = document.createElement("div");
ovDlg.id = "ownmaps-dialog";
ovDlg.className = "dialog hidden";
ovDlg.innerHTML = `<div class="dialog-box wide-box"><div class="modal-head"><span>Own maps and their stairs</span></div>
  <div class="dialog-body"><svg id="ov-svg" xmlns="http://www.w3.org/2000/svg"></svg>
  <div class="hint">Dot on a line: its down end · drag a box: move it · double-click: open the map · Shift + drag from one box to another: new stairs ·
    click a line: open the map at its stairs. All own maps are also reached through the yellow portal of the cube.</div></div>
  <div class="dialog-foot"><button id="ov-tidy" title="Lay the boxes out again">Tidy up</button><span class="spacer"></span><button id="ov-close" class="primary">Close</button></div></div>`;
document.body.append(ovDlg);
for (const [where, label] of [["#view-pop", "Own maps …"]]) {
  const b = document.createElement("button");
  b.textContent = label;
  b.title = "All own maps as a plan with the stairs between them";
  b.addEventListener("click", () => { $("#view-pop").classList.add("hidden"); ovOpen(); });
  $(where).append(b);
}
const ovBtn2 = document.createElement("button");
ovBtn2.textContent = "Plan …";
ovBtn2.title = "All own maps as a plan with the stairs between them";
ovBtn2.addEventListener("click", () => ovOpen());
$("#stairs-add").after(ovBtn2);

const OV_W = 900, OV_H = 520;
let ovPos = {}, ovDrag = null;
const ovKey = () => `ownmaps-plan:${window.projectName || ""}`;
const ovSize = (m) => {  // box size from the map size (tiles), kept readable
  const [w, h] = m.size || [40, 40];
  return [Math.max(90, Math.min(200, w * 1.6)), Math.max(44, Math.min(140, h * 1.2))];
};

function ovLayout(maps, keep = true) {
  const old = keep ? stored(ovKey(), {}) : {};
  ovPos = {};
  // the maps in the order you'd walk them: along the stairs, the lone ones at the end
  const order = [], seen = new Set();
  const byPath = Object.fromEntries(maps.map((m) => [m.path, m]));
  for (const start of maps) {
    if (seen.has(start.path)) continue;
    const queue = [start.path];
    seen.add(start.path);
    while (queue.length) {
      const p = queue.shift();
      order.push(p);
      for (const l of byPath[p].links || []) if (byPath[l.to] && !seen.has(l.to)) { seen.add(l.to); queue.push(l.to); }
    }
  }
  // up to 10 maps on a ring (no line runs through a third box), more on a staggered grid
  const n = order.length, cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.8)));
  order.forEach((p, i) => {
    if (old[p]) { ovPos[p] = old[p]; return; }
    if (n === 1) ovPos[p] = [OV_W / 2, OV_H / 2];
    else if (n <= 10) {
      const a = -Math.PI / 2 + i / n * Math.PI * 2;
      ovPos[p] = [OV_W / 2 + Math.cos(a) * (OV_W / 2 - 120), OV_H / 2 + Math.sin(a) * (OV_H / 2 - 60)];
    } else {
      const r = Math.floor(i / cols), c = i % cols;
      ovPos[p] = [90 + c * (OV_W - 180) / Math.max(1, cols - 1) + (r % 2) * 30, 50 + r * (OV_H - 100) / Math.max(1, Math.ceil(n / cols) - 1)];
    }
  });
}

async function ovOpen() {
  await stairsRefresh();
  ovLayout(ownMapsInfo);
  ovDlg.classList.remove("hidden");
  ovDraw();
}

function ovDraw() {
  const svg = $("#ov-svg");
  svg.setAttribute("viewBox", `0 0 ${OV_W} ${OV_H}`);
  const maps = ownMapsInfo;
  if (!maps.length) {
    svg.innerHTML = `<text x="${OV_W / 2}" y="${OV_H / 2}" class="ov-empty">No own maps yet: Maps tab, "New map …"</text>`;
    return;
  }
  const byPath = Object.fromEntries(maps.map((m) => [m.path, m]));
  let lines = "", boxes = "";
  const done = new Set();
  for (const m of maps) {
    for (const l of m.links || []) {
      const pair = [m.path, l.to].sort().join("|");
      if (done.has(pair) || !byPath[l.to]) continue;
      done.add(pair);
      const back = (byPath[l.to].links || []).find((b) => b.to === m.path);
      const [x1, y1] = ovPos[m.path], [x2, y2] = ovPos[l.to];
      const dn = l.dir === "up" ? [x2, y2, x1, y1] : [x1, y1, x2, y2];  // from the down end to the up end
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      lines += `<g class="ov-link${back ? "" : " ov-bad"}" data-from="${escHtml(m.path)}" data-to="${escHtml(l.to)}">
        <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><line class="ov-hit" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>
        <circle cx="${dn[0] + (dn[2] - dn[0]) * 0.28}" cy="${dn[1] + (dn[3] - dn[1]) * 0.28}" r="5"/>
        <text x="${mx}" y="${my - 6}">${back ? "stairs" : "no way back!"}</text></g>`;
    }
  }
  for (const m of maps) {
    const [x, y] = ovPos[m.path], [w, h] = ovSize(m);
    const n = (m.links || []).length;
    boxes += `<g class="ov-map${m.path === presetPath ? " ov-open" : ""}" data-path="${escHtml(m.path)}" transform="translate(${x - w / 2},${y - h / 2})">
      <rect width="${w}" height="${h}" rx="6"/>
      <text x="${w / 2}" y="${h / 2 - 3}" class="ov-name"><title>${escHtml(m.name)}</title>${escHtml(ovFit(m.name, w))}</text>
      <text x="${w / 2}" y="${h / 2 + 13}" class="ov-sub">${(m.size || []).join(" × ")} · ${n ? `${n} stairs` : "no stairs"}</text></g>`;
  }
  svg.innerHTML = lines + boxes + `<line id="ov-rubber" class="hidden"/>`;
}

// a name cut to the box (about 8 px a letter at 14 px), the full one shows on hover
function ovFit(name, w) {
  const max = Math.max(4, Math.floor((w - 12) / 8));
  return name.length > max ? name.slice(0, max - 1) + "…" : name;
}

function ovPoint(e) {  // the mouse in plan units (the plan keeps its shape, so it may sit letterboxed in the box)
  const svg = $("#ov-svg"), pt = svg.createSVGPoint();
  pt.x = e.clientX;
  pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return [p.x, p.y];
}
$("#ov-svg").addEventListener("pointerdown", (e) => {
  const g = e.target.closest(".ov-map");
  if (!g) return;
  const p = g.dataset.path, [px, py] = ovPoint(e);
  ovDrag = { path: p, link: e.shiftKey, dx: ovPos[p][0] - px, dy: ovPos[p][1] - py, moved: false };
  $("#ov-svg").setPointerCapture(e.pointerId);
});
$("#ov-svg").addEventListener("pointermove", (e) => {
  if (!ovDrag) return;
  const [px, py] = ovPoint(e);
  ovDrag.moved = true;
  if (ovDrag.link) {  // a rubber band line to the box under the mouse
    const r = $("#ov-rubber"), [x, y] = ovPos[ovDrag.path];
    Object.entries({ x1: x, y1: y, x2: px, y2: py }).forEach(([k, v]) => r.setAttribute(k, v));
    r.classList.remove("hidden");
    return;
  }
  ovPos[ovDrag.path] = [Math.min(Math.max(px + ovDrag.dx, 50), OV_W - 50), Math.min(Math.max(py + ovDrag.dy, 30), OV_H - 30)];
  ovDraw();
});
$("#ov-svg").addEventListener("pointerup", async (e) => {
  if (!ovDrag) return;
  const d = ovDrag;
  ovDrag = null;
  if (!d.link) { localStorage.setItem(ovKey(), JSON.stringify(ovPos)); return; }
  $("#ov-rubber").classList.add("hidden");
  const [px, py] = ovPoint(e);
  const target = ownMapsInfo.find((m) => {
    const [x, y] = ovPos[m.path], [w, h] = ovSize(m);
    return m.path !== d.path && Math.abs(px - x) <= w / 2 && Math.abs(py - y) <= h / 2;
  });
  if (!target) return;
  const src = ownMapsInfo.find((m) => m.path === d.path);
  if ((src.links || []).some((l) => l.to === target.path)) return setStatus(`${src.name} has stairs to ${target.name} already`);
  const links = (src.links || []).map((l) => ({ ...l })).concat([{ to: target.path, dir: "down" }]);  // the server finds free spots
  const r = await postJSON("ownmaps/links", {}, { path: src.path, links });
  if (!r.ok) return setStatus(r.data.error || "Saving the stairs failed");
  ownMapsInfo = r.data.maps;
  stairsRender();
  ovDraw();
  setStatus(`Stairs ${src.name} → ${target.name} added near the middle of both maps; move them in each map`);
});
$("#ov-svg").addEventListener("dblclick", (e) => {
  const g = e.target.closest(".ov-map");
  if (!g) return;
  ovDlg.classList.add("hidden");
  openPreset(g.dataset.path);
});
$("#ov-svg").addEventListener("click", async (e) => {
  const g = e.target.closest(".ov-link");
  if (!g) return;
  ovDlg.classList.add("hidden");
  const from = g.dataset.from, to = g.dataset.to;
  if (presetPath !== from) await openPreset(from);
  if (presetPath !== from) return;  // opening was cancelled (unsaved changes kept)
  const l = (ownMapOf(from)?.links || []).find((x) => x.to === to);
  if (l) flyTo(new THREE.Vector3(l.tile[0] * 10 + 10, root ? groundHeight(l.tile[0] * 10 + 10, l.tile[1] * 10 + 5) : 0, l.tile[1] * 10 + 5), 60);
});
$("#ov-tidy").addEventListener("click", () => { ovLayout(ownMapsInfo, false); localStorage.removeItem(ovKey()); ovDraw(); });
$("#ov-close").addEventListener("click", () => ovDlg.classList.add("hidden"));
