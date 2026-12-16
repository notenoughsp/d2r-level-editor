// ---------- UI wiring ----------
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
  for (const t of ["presets", "models", "objects", "npcs", "kits"]) $("#pane-" + t).classList.toggle("hidden", b.dataset.tab !== t);
  if (b.dataset.tab === "kits") loadKits();
  if (b.dataset.tab === "npcs") { loadNpcs(); setTimeout(loadMonsters); }  // later: at start-up the monster code is not loaded yet
}));

function setSpace(local) {
  gizmo.setSpace(local ? "local" : "world");
  $("#btn-space").textContent = local ? "Local" : "World";
  $("#btn-space").classList.toggle("active", local);
  localStorage.setItem("gizmoSpace", local ? "local" : "world");
}
function setMode(m) {
  gizmo.setMode(m);
  document.querySelectorAll(".mode").forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
}
document.querySelectorAll(".mode").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));

function applySnap() {
  const on = $("#snap").checked;
  gizmo.setTranslationSnap(on ? +$("#snap-t").value || null : null);
  gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(+$("#snap-r").value || 15) : null);
  gizmo.setScaleSnap(on ? +$("#snap-s").value || null : null);
  for (const id of ["snap-t", "snap-r", "snap-s"]) localStorage.setItem(id, $("#" + id).value);
  localStorage.setItem("snapOn", on ? "1" : "0");
  $("#snap").parentElement.classList.toggle("snap-off", !on);
}
if (localStorage.getItem("snapOn")) $("#snap").checked = localStorage.getItem("snapOn") === "1";
if (localStorage.getItem("followGround")) $("#follow-ground").checked = localStorage.getItem("followGround") === "1";
$("#follow-ground").addEventListener("change", () => localStorage.setItem("followGround", $("#follow-ground").checked ? "1" : "0"));
for (const id of ["snap-t", "snap-r", "snap-s"]) {
  if (localStorage.getItem(id)) $("#" + id).value = localStorage.getItem(id);
  $("#" + id).addEventListener("change", applySnap);
}
$("#snap").addEventListener("change", applySnap);
$("#btn-space").addEventListener("click", () => setSpace(gizmo.space !== "local"));
setSpace(localStorage.getItem("gizmoSpace") === "local");
applySnap();

// Changing the LOD reloads the map from disk, so unsaved edits would be lost: ask first.
$("#lod").addEventListener("change", (e) => {
  if (dirty && !confirm("The level of detail reloads the map. Discard unsaved changes?")) {
    e.target.value = String(lod);
    return;
  }
  lod = +e.target.value;
  if (presetPath) { dirty = false; openPreset(presetPath); }
});
$("#btn-save").addEventListener("click", save);
$("#btn-undo").addEventListener("click", undo);
$("#btn-redo").addEventListener("click", redo);
$("#btn-top").addEventListener("click", toggleTopView);
$("#btn-test").addEventListener("click", () => startTest());
$("#btn-crashtest").addEventListener("click", () => startTest("crash"));
// ---------- export dialog: mod info, check, optional upload zip ----------
const EXPORT_FIELDS = ["name", "title", "version", "author", "description", "website", "zoom"];
let checkRun = null;  // the running check: Export waits for it, so its errors are counted
function runCheck() {
  checkRun = runCheckNow();
  return checkRun;
}
async function runCheckNow() {
  const box = $("#ex-check");
  box.textContent = "Checking …";
  let r;
  try { r = await (await fetch(api("check"))).json(); } catch { r = null; }
  if (!r || !Array.isArray(r.problems)) {
    box.innerHTML = "";
    const d = Object.assign(document.createElement("div"), { className: "error", textContent: "✗ " + `The check could not run: ${r?.error || "No connection to the editor program"}` });
    box.append(d);
    return [];
  }
  const probs = [...r.problems];
  if (dirty) probs.unshift({ level: "warn", text: "The open map has unsaved changes (only saved work is exported)" });
  box.textContent = "";
  if (!probs.length) {
    box.innerHTML = `<div class="ok">✓ No problems found (${r.maps} edited map(s))</div>`;
  }
  for (const p of probs) {
    const d = document.createElement("div");
    d.className = p.level;
    const icon = document.createElement("span");
    icon.textContent = p.level === "error" ? "✗ " : "! ";
    const text = document.createElement("span");
    text.textContent = p.text;  // as text (map names and file paths come from the project)
    d.append(icon, text);
    const m = /^([\w./-]+\.json):/.exec(p.text);
    if (m && presets.includes("data/hd/env/preset/" + m[1])) {
      d.classList.add("link");
      d.title = "Click: open this map";
      d.onclick = () => { $("#export-dialog").classList.add("hidden"); openPreset("data/hd/env/preset/" + m[1]); };
    }
    box.append(d);
  }
  return probs;
}
async function openExport() {
  const info = await (await fetch(api("modinfo"))).json();
  for (const k of EXPORT_FIELDS) $("#ex-" + k).value = info[k] || "";
  if (!info.name || info.name === "D2REditor") $("#ex-name").value = localStorage.getItem("modName") || info.name || "D2REditor";
  $("#ex-result").textContent = "";
  $("#export-dialog").classList.remove("hidden");
  runCheck();
  // own maps (New map dialog) go into the mod with their yellow portal and the Own Maps window
  const own = await fetch(api("newmap/options")).then((r) => r.json()).catch(() => null);
  const ownBox = $("#ex-own");
  ownBox.classList.toggle("hidden", !own?.own);
  if (own?.own) {
    ownBox.textContent = own.world
      ? `${own.own} own map(s) go into this mod. In game: a Scroll of Identify alone in the Horadric Cube (act 5) opens a yellow portal to the Own Maps window.`
      : `${own.own} own map(s) cannot go into the game: d2r-world-mods was not found next to the editor.`;
  }
}
$("#btn-export").addEventListener("click", openExport);
$("#ex-cancel").addEventListener("click", () => $("#export-dialog").classList.add("hidden"));
$("#ex-recheck").addEventListener("click", runCheck);
$("#ex-open").addEventListener("click", () => postJSON("reveal"));
$("#ex-go").addEventListener("click", async () => {
  if (checkRun) await checkRun;  // an export clicked while the check still runs counts its errors too
  const errors = [...document.querySelectorAll("#ex-check .error")].length;
  if (errors && !confirm(`The check found ${errors} error(s). Export anyway?`)) return;
  const infoBody = Object.fromEntries(EXPORT_FIELDS.map((k) => [k, $("#ex-" + k).value]));
  localStorage.setItem("modName", infoBody.name);
  $("#ex-go").disabled = true;
  $("#ex-result").textContent = "Exporting …";
  try {
    const r = await postJSON("export", {}, { info: infoBody, zip: $("#ex-zip").checked });
    if (!r.ok) { $("#ex-result").textContent = `Export failed: ${r.data.error}`; return; }
    let msg = `Exported: ${r.data.files} file(s) to ${r.data.mod}`;
    if (r.data.own_maps !== undefined) msg += "\n" + "Own maps: in act 5, through the yellow portal of the cube";
    if (r.data.zip) msg += "\n" + `Zip for uploading: ${r.data.zip}`;
    $("#ex-result").textContent = msg;
    $("#ex-open").classList.toggle("hidden", !r.data.zip);
    setStatus(`Exported: ${r.data.files} file(s) to ${r.data.mod}`);
    noteExport(infoBody.name);
  } finally { $("#ex-go").disabled = false; }
});

window.addEventListener("keydown", (e) => {
  const t = e.target;
  // Esc in a field of a dialog closes the dialog
  if (e.key === "Escape" && t?.closest?.(".dialog:not(.hidden)")) { t.closest(".dialog").classList.add("hidden"); return; }
  if (t && (["INPUT", "SELECT", "TEXTAREA"].includes(t.tagName) || t.isContentEditable)) return;
  // a button keeps the focus after a click: only Space and Enter belong to it, the other shortcuts still work
  if (t && t.tagName === "BUTTON" && (e.key === " " || e.key === "Enter")) return;
  if (e.altKey || e.metaKey) return;
  if (document.querySelector(".dialog:not(.hidden), #modal:not(.hidden)") && e.key !== "Escape") return;  // a dialog is open
  const ev = e;
  if (ev.ctrlKey && ev.code === "Comma") { ev.preventDefault(); renderOptions(); $("#options-dialog").classList.remove("hidden"); return; }
  if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "e") { ev.preventDefault(); openExport(); return; }
  if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "f") { ev.preventDefault(); focusSearch(); return; }
  if (gameSel && !ev.altKey) {  // a selected game object (NPC, monster, chest ...)
    const k = ev.key.toLowerCase();
    if (ev.ctrlKey && k === "c") { ev.preventDefault(); return gameCopy(); }
    if (ev.ctrlKey && k === "d") { ev.preventDefault(); return gameDuplicate(); }
    const step = ev.shiftKey ? 5 : 1;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[ev.key]) { ev.preventDefault(); return gameNudge(...arrows[ev.key]); }
  }
  if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "v" && localStorage.getItem("d2r-clip-last") === "game") {
    ev.preventDefault();
    gamePaste();
    return;
  }
  if (!ev.ctrlKey && /^Numpad(0|1|3|Add|Subtract)$/.test(ev.code)) {
    ev.preventDefault();
    if (ev.code === "Numpad0") return viewWholeMap();
    if (ev.code === "NumpadAdd" || ev.code === "NumpadSubtract") return zoomStep(ev.code === "NumpadAdd" ? 0.8 : 1.25);
    return axisView(ev.code === "Numpad3");
  }
  if (!ev.ctrlKey && /^Numpad[24568]$/.test(ev.code)) {  // view keys on the number pad
    ev.preventDefault();
    if (ev.code === "Numpad5") return toggleTopView();
    const q = Math.PI / 4, t = Math.PI / 12;
    return turnView(ev.code === "Numpad4" ? -q : ev.code === "Numpad6" ? q : 0, ev.code === "Numpad8" ? -t : ev.code === "Numpad2" ? t : 0);
  }
  if (ev.key === " " && !ev.ctrlKey) { ev.preventDefault(); return cycleMode(); }
  // , and . by their place on the keyboard (Shift gives other characters on some layouts)
  if (!ev.ctrlKey && (ev.code === "Comma" || ev.code === "Period")) { (ev.shiftKey ? turnGroup : turnSelection)(ev.code === "Comma" ? -1 : 1); return; }
  if (!ev.ctrlKey && (ev.key === "+" || ev.key === "-")) {
    options.gizmoSize = Math.max(0.3, Math.min(3, +(options.gizmoSize + (ev.key === "+" ? 0.1 : -0.1)).toFixed(1)));
    gizmo.size = options.gizmoSize;
    localStorage.setItem("options", JSON.stringify(options));
    return setStatus(`Handle size ${options.gizmoSize}`);
  }
  if (ev.key.length === 1) {
    let key = ev.key.toLowerCase();
    if (!ev.ctrlKey && /^[a-z0-9]$/.test(key)) { key = translateKey(key); if (key === null) return; }  // own shortcuts
    e = { key, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey, preventDefault: () => ev.preventDefault() };
  }
  if (e.ctrlKey && e.key === "s") { e.preventDefault(); save(); }
  else if (e.ctrlKey && e.key === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  else if (e.ctrlKey && e.key === "y") { e.preventDefault(); redo(); }
  else if (e.key === "p" && e.shiftKey && previewPath) scatter(cursorGround ? cursorGround.clone() : null);
  else if (e.key === "p" && previewPath && cursorGround) placeModel(previewPath, cursorGround.clone());
  else if (["1", "2", "3", "4"].includes(e.key)) { if (e.ctrlKey) { e.preventDefault(); storeView(e.key); } else recallView(e.key); }
  else if (e.key === "l" && !e.ctrlKey) { setSpace(gizmo.space !== "local"); setStatus((gizmo.space === "local" ? "Gizmo: object axes" : "Gizmo: world axes")); }
  else if (e.key === "m") toggleRuler();
  else if (e.key === "n") toggleMinimap();
  else if (e.key === "c" && !e.ctrlKey) toggleCompare();
  else if (e.key === "g" && e.ctrlKey) { e.preventDefault(); saveGroup(); }
  else if (e.key === "q") setTool("objects");
  else if (e.key === "b") setTool(e.shiftKey ? "blockall" : "block");
  else if (e.key === "x") setTool("clear");
  else if (e.key === "[" || e.key === "]") setBrush(e.key === "]" ? 1 : -1);
  else if (e.key === "h" && e.shiftKey) showHidden();
  else if (e.key === "h") hideSelection();
  else if (e.key === "?" || e.key === "F1") { ev.preventDefault(); showHelpSearch(); }
  else if (e.ctrlKey && e.shiftKey && e.key === "d") { e.preventDefault(); duplicateAtCursor(); }
  else if (e.ctrlKey && e.shiftKey && e.key === "v") { e.preventDefault(); pasteInPlace(); }
  else if (e.ctrlKey && e.key === "i") { e.preventDefault(); invertSelection(); }
  else if (e.ctrlKey && e.shiftKey && e.key === "l") { e.preventDefault(); unlockAll(); }
  else if (e.ctrlKey && e.key === "l") { e.preventDefault(); lockSelection(); }
  else if (e.key === "Home") { e.preventDefault(); viewWholeMap(); }
  else if (e.ctrlKey && e.key === "d") { e.preventDefault(); duplicate(); }
  else if (e.ctrlKey && e.key === "a") { e.preventDefault(); selectAll(); }
  else if (e.key === "w") setMode("translate");
  else if (e.key === "e") setMode("rotate");
  else if (e.key === "r") setMode("scale");
  else if (e.key === "Delete") { if (gameSel) deleteGameObject(gameSel.userData.gameIndex); else removeSelected(); }
  else if (e.key === "o") addGameObject(cursorGround ? cursorGround.clone() : null);
  else if (e.ctrlKey && e.key === "k") { e.preventDefault(); openPalette(); }
  else if (e.key === "Escape" && flight) { flight = null; setStatus("Camera flight stopped"); }
  else if (e.key === "Escape" && measuring) toggleRuler();
  else if (e.key === "Escape" && brushOn) toggleScatterBrush();
  else if (e.key === "Escape" && stampOn) toggleStampBrush();
  else if (e.key === "Escape" && !$("#modal").classList.contains("hidden")) $("#modal").classList.add("hidden");
  else if (e.key === "Escape" && document.querySelector(".dialog:not(.hidden)")) [...document.querySelectorAll(".dialog:not(.hidden)")].pop().classList.add("hidden");
  else if (e.key === "Escape" && !$("#ctx-menu").classList.contains("hidden")) $("#ctx-menu").classList.add("hidden");
  else if (e.key === "Escape" && !$("#view-pop").classList.contains("hidden")) $("#view-pop").classList.add("hidden");
  else if (e.key === "Escape") { selectGameObject(null); select([]); }
  else if (e.ctrlKey && e.key === "c") { e.preventDefault(); copySelection(); }
  else if (e.ctrlKey && e.key === "v") { e.preventDefault(); paste(); }
  else if (e.key === "g") dropToGround();
  else if (e.key === "t" && e.shiftKey) topViewOnSelection();
  else if (e.key === "t") toggleTopView();
  else if (e.key === "i" && !e.ctrlKey) toggleIsolate();
  else if (e.key === "j" && !e.ctrlKey) nextSameModel();
  else if (e.key === "u" && !e.ctrlKey) previousSelection();
  else if (e.key.startsWith("Arrow") || e.key === "PageUp" || e.key === "PageDown") {
    if (!selection.length) return;
    e.preventDefault();
    const d = (+$("#snap-t").value || 0.5) * (e.shiftKey ? 10 : 1);
    if (options.viewArrows && e.key.startsWith("Arrow")) return viewNudge(e.key, d);
    const map = { ArrowLeft: [-d, 0, 0], ArrowRight: [d, 0, 0], ArrowUp: [0, 0, -d], ArrowDown: [0, 0, d], PageUp: [0, d, 0], PageDown: [0, -d, 0] };
    nudge(...map[e.key]);
  }
  else if (e.key === "f") focusSelection();
});
window.addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });

let presets = [];
function renderPresets() {
  const f = $("#preset-filter").value.toLowerCase();
  const ul = $("#preset-list");
  ul.innerHTML = "";
  const favs = f ? [] : favMaps().filter((p) => presets.includes(p));
  if (favs.length) {
    const head = document.createElement("li");
    head.className = "list-head";
    head.textContent = "Favourites";
    ul.appendChild(head);
    for (const p of favs) {
      const li = document.createElement("li");
      li.textContent = p.replace("data/hd/env/preset/", "");
      li.className = "recent";
      li.title = p;
      li.prepend(starFor(p));
      li.onclick = () => openPreset(p);
      ul.appendChild(li);
    }
  }
  const recent = f ? [] : recentMaps().filter((p) => presets.includes(p));
  if (recent.length) {
    const head = document.createElement("li");
    head.className = "list-head";
    head.textContent = "Recently opened";
    const clr = Object.assign(document.createElement("button"), { className: "list-clear", textContent: "✕", title: "Clear the list" });
    clr.onclick = (e) => { e.stopPropagation(); clearRecentMaps(); };
    head.append(clr);
    ul.appendChild(head);
    for (const p of recent) {
      const li = document.createElement("li");
      li.textContent = p.replace("data/hd/env/preset/", "");
      li.className = "recent";
      li.title = p;
      li.onclick = () => openPreset(p);
      ul.appendChild(li);
    }
    const all = document.createElement("li");
    all.className = "list-head";
    all.textContent = "All maps";
    ul.appendChild(all);
  }
  const onlyEdited = $("#preset-edited").checked;
  for (const p of presets) {
    const short = p.replace("data/hd/env/preset/", "");
    if (f && !matches(short, f)) continue;
    if (onlyEdited && !editedMaps.has(p)) continue;
    const li = document.createElement("li");
    li.append(starFor(p), marked(short, f));
    if (localStorage.getItem(`note:${window.projectName || ""}:${p}`)) li.append(Object.assign(document.createElement("span"), { className: "map-note-mark", textContent: " ✎", title: "This map has a note" }));
    li.dataset.path = p;
    li.title = p;
    if (editedMaps.has(p)) li.classList.add("edited");
    li.onclick = () => openPreset(p);
    ul.appendChild(li);
  }
}
$("#preset-filter").addEventListener("input", () => { renderPresets(); countMaps(); });
function countMaps() {
  const n = document.querySelectorAll("#preset-list li[data-path]").length;
  $("#preset-filter").title = `${n} of ${presets.length} maps`;
  $("#preset-count").textContent = $("#preset-filter").value ? `${n} of ${presets.length} maps` : `${presets.length} maps`;
}

let modelTimer = null;
$("#model-cat").addEventListener("change", searchModels);
$("#model-tested").checked = localStorage.getItem("modelTestedOnly") === "1";
$("#model-tested").addEventListener("change", () => { localStorage.setItem("modelTestedOnly", $("#model-tested").checked ? "1" : "0"); searchModels(); });
$("#model-filter").addEventListener("input", () => {
  clearTimeout(modelTimer);
  modelTimer = setTimeout(searchModels, 250);
});
function recentModels() { return stored("recentModels", []); }
function rememberModel(m) {
  const list = [m, ...recentModels().filter((x) => x !== m)].slice(0, 30);
  localStorage.setItem("recentModels", JSON.stringify(list));
}
let searchToken = 0;
async function searchModels() {
  const token = ++searchToken;
  await loadModelMarks();
  const q = $("#model-filter").value.trim().toLowerCase();
  const cat = $("#model-cat").value;
  let r;
  if (cat === "__recent") {
    const items = recentModels().filter((m) => matches(m, q));
    r = { items, total: items.length };
  } else if (cat === "__fav") {
    const items = favModels().filter((m) => matches(m, q));
    r = { items, total: items.length };
  } else if (cat === "__map") {
    const used = doc ? [...new Set(doc.entities.map((e) => comp(e, "ModelDefinitionComponent")?.filename?.toLowerCase()).filter(Boolean))].sort() : [];
    const items = used.filter((m) => matches(m, q));
    r = { items, total: items.length };
  } else if (cat === "__own") {
    r = await (await fetch(api("models", { limit: 2000, q, own: 1 }))).json();
  } else {
    // the server filters by text only; an area needs the full match list, narrowed here
    const testedOnly = $("#model-tested").checked;
    const all = await (await fetch(api("models", { limit: cat || testedOnly ? 20000 : 400, q }))).json();
    let items = cat ? all.items.filter((m) => m.startsWith(`data/hd/${cat}`)) : all.items;
    if (testedOnly) items = items.filter((m) => modelMark(m) === "tested");
    r = cat || testedOnly ? { items: items.slice(0, 400), total: items.length } : all;
  }
  if ($("#model-tested").checked && cat.startsWith("__")) {  // recent, favourites, this map, own models
    const items = r.items.filter((m) => modelMark(m) === "tested");
    r = { items, total: items.length };
  }
  if (token !== searchToken) return;  // a newer search is running
  $("#model-count").textContent = r.total > r.items.length ? `${r.total} models (first ${r.items.length})` : `${r.total} models`;
  const ul = $("#model-list");
  ul.innerHTML = "";
  for (const m of r.items) {
    const li = document.createElement("li");
    li.title = m;
    const mark = modelMark(m);
    li.classList.add(mark);
    if (options.thumbs) {
      li.classList.add("with-thumb");
      const img = document.createElement("img");
      img.className = "thumb";
      img.dataset.model = m;
      img.alt = "";
      li.append(img);
      thumbObserver.observe(img);
    }
    li.append(marked(m.replace("data/hd/", ""), q));
    const badge = document.createElement("span");
    badge.className = "mark";
    badge.title = MODEL_MARK_TEXT[mark];
    li.append(badge);
    li.onclick = (e) => {
      if (e.ctrlKey) return toggleFavModel(m);
      ul.querySelectorAll("li.active").forEach((x) => x.classList.remove("active"));
      li.classList.add("active");
      previewPath = m;
      showPreview(m);
    };
    li.ondblclick = () => placeModel(m);
    ul.appendChild(li);
  }
}

window.editor = { THREE, scene, camera, orbit, renderer, selectGameObject, get gameRoot() { return gameRoot; }, get gameObjects() { return gameObjects; }, get doc() { return doc; }, get selection() { return selection; }, select, openPreset, entityObjects }; // debugging hook

(async () => {
  presets = await (await fetch(api("presets"))).json();
  await loadEdited();
  searchModels();
  setStatus(`${presets.length} map presets available`);
})();

// ---------- updates (packaged program only, see tools/updater.py) ----------
const updateBar = $("#update-bar");
function updateMessage(text, buttons = []) {
  updateBar.textContent = "";
  const span = document.createElement("span");
  span.textContent = text;
  updateBar.append(span);
  for (const [label, fn] of buttons) {
    const b = document.createElement("button");
    b.textContent = label;
    b.addEventListener("click", fn);
    updateBar.append(b);
  }
  updateBar.classList.toggle("hidden", !text);
}
async function waitForRestart(version) {
  for (let i = 0; i < 180; i++) {  // the launcher swaps the program and starts the new server
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const v = await (await fetch(api("version"))).json();
      if (v.version === version) return location.reload();
    } catch { /* server not back yet */ }
  }
  updateMessage("The editor did not come back after the update. Please start it again.");
}
async function restartForUpdate(version) {
  if (dirty && !confirm("Discard unsaved changes?")) return;
  const r = await postJSON("update/apply");
  if (!r.ok) return updateMessage(`Update failed: not ready`);
  dirty = false;
  updateMessage(`Restarting with version ${version} …`);
  waitForRestart(version);
}
async function downloadUpdate(info) {
  const r = await postJSON("update/download");
  if (!r.ok) return updateMessage(`Update failed: ${r.data.error}`);
  const poll = async () => {
    let s;
    try { s = await (await fetch(api("update/state"))).json(); } catch { setTimeout(poll, 2000); return; }  // busy: ask again
    if (s.phase === "downloading") {
      const pct = s.total ? Math.round((100 * s.done) / s.total) : 0;
      updateMessage(`Downloading update … ${pct} %`);
      setTimeout(poll, 700);
    } else if (s.phase === "unpacking") {
      updateMessage("Unpacking update …");
      setTimeout(poll, 700);
    } else if (s.phase === "ready") {
      updateMessage(`Version ${s.version} is ready. Save your work, then restart.`,
        [["Restart now", () => restartForUpdate(s.version)]]);
    } else {
      updateMessage(`Update failed: ${s.error || s.phase}`);
    }
  };
  poll();
}
// every update comes from GitHub: say that only the Nexus Mods copy was virus-scanned there
function warnBeforeUpdate(info) {
  updateMessage("Before you update: the copy of the editor you got from Nexus Mods was scanned for viruses by Nexus Mods. "
    + "This update comes straight from GitHub and has NOT been scanned by Nexus Mods. New versions will not be uploaded "
    + "to Nexus Mods, because every upload there has to be checked again. Updates are only available from GitHub. "
    + "Only download this update if you trust this source.",
  [["Download from GitHub", () => downloadUpdate(info)], ["Not now", () => updateMessage("")]]);
}
async function checkForUpdate() {
  let info;
  try {
    info = await (await fetch(api("update"))).json();
  } catch { return; }
  if (!info.packaged || !info.newer || localStorage.getItem("skipUpdate") === info.latest) return;
  const buttons = [["Update now", () => warnBeforeUpdate(info)]];
  if (info.page) buttons.push(["What's new", () => window.open(info.page, "_blank")]);
  buttons.push(["Later", () => { localStorage.setItem("skipUpdate", info.latest); updateMessage(""); }]);
  updateMessage(`Version ${info.latest} is available (you have ${info.current}).`, buttons);
}
setTimeout(() => { if (options.checkUpdates) checkForUpdate(); }, 3000);

// ---------- NPC creator (tools/npc_creator.py, plugin/npc.cpp) ----------
let npcData = null;
let npcSel = -1;
let npcDirty = false;  // edits not saved yet: opening the tab again must not drop them
async function loadNpcs() {
  if (npcData && npcDirty) return;
  npcData = await (await fetch(api("npcs"))).json();
  const look = $("#npc-look"), trade = $("#npc-trade");
  look.textContent = "";
  for (const [id, name] of Object.entries(npcData.looks)) look.append(new Option(`${id} (${name})`, id));
  trade.textContent = "";
  for (const [id, label] of Object.entries(npcData.traders)) trade.append(new Option(label, id));
  const items = $("#npc-goods-items");
  items.textContent = "";
  for (const g of npcData.goods_items || []) items.append(new Option(g.name, g.code));
  renderNpcs();
}
function renderNpcs() {
  const list = $("#npc-list");
  list.textContent = "";
  npcData.npcs.forEach((n, i) => {
    if (n.removed) return;
    const li = document.createElement("li");
    li.textContent = `${n.name} · ${n.role === "trade" ? "trades" : "talks"}`;
    li.classList.toggle("sel", i === npcSel);
    li.addEventListener("click", () => selectNpc(i));
    list.append(li);
  });
  $("#npc-form").classList.toggle("hidden", npcSel < 0);
}
function selectNpc(i) {
  npcSel = i;
  const n = npcData.npcs[i];
  $("#npc-name").value = n.name;
  $("#npc-look").value = n.look;
  $("#npc-role").value = n.role;
  $("#npc-trade").value = n.trade_like || "charsi";
  $("#npc-text").value = n.text || "";
  $("#npc-trade-row").classList.toggle("hidden", n.role !== "trade");
  $("#npc-goods-box").classList.toggle("hidden", n.role !== "trade");
  $("#npc-goods-box").open = !!(n.goods && n.goods.length);
  $("#npc-stages-box").open = !!(n.stages && n.stages.length);
  renderGoods();
  renderStages();
  renderNpcs();
}
// an own goods list: rows of item code, plain copies, magic copies
function renderGoods() {
  const box = $("#npc-goods");
  box.textContent = "";
  const n = npcData.npcs[npcSel];
  const names = Object.fromEntries((npcData.goods_items || []).map((g) => [g.code, g.name]));
  if ((n.goods || []).length) {
    const head = document.createElement("div");
    head.className = "npc-goods-head";
    head.innerHTML = '<span>Item</span><span class="n">plain</span><span class="n">magic</span><span class="x"></span>';
    box.append(head);
  }
  (n.goods || []).forEach((g, k) => {
    const row = document.createElement("div");
    row.className = "row npc-goods-row";
    const code = Object.assign(document.createElement("input"), { value: g.code, placeholder: "item code", title: "Item code (the list shows names)" });
    code.setAttribute("list", "npc-goods-items");
    const name = Object.assign(document.createElement("span"), { className: "goods-name" });
    const show = () => (name.textContent = names[code.value.trim()] || (code.value.trim() ? "unknown item" : ""));
    code.addEventListener("input", () => { g.code = code.value.trim(); show(); npcDirty = true; });
    const count = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 20, value: g.count ?? 1, title: "Plain copies" });
    count.addEventListener("input", () => { g.count = +count.value || 0; npcDirty = true; });
    const magic = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 20, value: g.magic ?? 0, title: "Magic copies" });
    magic.addEventListener("input", () => { g.magic = +magic.value || 0; npcDirty = true; });
    const del = Object.assign(document.createElement("button"), { textContent: "✕", title: "Remove" });
    del.addEventListener("click", () => { n.goods.splice(k, 1); npcDirty = true; renderGoods(); });
    show();
    row.append(code, name, count, magic, del);
    box.append(row);
  });
  $("#npc-goods-count").textContent = n.goods && n.goods.length ? `${n.goods.length} item(s)` : "none";
}
$("#npc-goods-add").addEventListener("click", () => {
  if (npcSel < 0) return;
  const n = npcData.npcs[npcSel];
  if ((n.goods || []).length >= (npcData.max_goods || 40)) return setStatus("The goods list is full.");
  n.goods = n.goods || [];
  n.goods.push({ code: "", count: 1, magic: 0 });
  npcDirty = true;
  renderGoods();
});
function renderStages() {
  const box = $("#npc-stages");
  box.textContent = "";
  const n = npcData.npcs[npcSel];
  (n.stages || []).forEach((st, k) => {
    const div = document.createElement("div");
    div.className = "npc-stage";
    const row = document.createElement("div");
    row.className = "row";
    const label = document.createElement("span");
    label.textContent = "From quest stage";
    const num = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 99, value: st.stage });
    num.addEventListener("input", () => { st.stage = +num.value || 0; npcDirty = true; });
    const del = Object.assign(document.createElement("button"), { textContent: "Remove" });
    del.addEventListener("click", () => { n.stages.splice(k, 1); npcDirty = true; renderStages(); });
    row.append(label, num, del);
    const text = Object.assign(document.createElement("textarea"), { rows: 4, value: st.text });
    text.addEventListener("input", () => { st.text = text.value; npcDirty = true; });
    div.append(row, text);
    box.append(div);
  });
}
$("#npc-stage-add").addEventListener("click", () => {
  if (npcSel < 0) return;
  const n = npcData.npcs[npcSel];
  n.stages = n.stages || [];
  const last = n.stages.length ? n.stages[n.stages.length - 1].stage : 0;
  n.stages.push({ stage: last + 1, text: "" });
  npcDirty = true;
  renderStages();
});
function formToNpc() {
  if (npcSel < 0) return;
  npcDirty = true;
  const n = npcData.npcs[npcSel];
  n.name = $("#npc-name").value;
  n.look = $("#npc-look").value;
  n.role = $("#npc-role").value;
  n.trade_like = $("#npc-trade").value;
  n.text = $("#npc-text").value;
  $("#npc-trade-row").classList.toggle("hidden", n.role !== "trade");
  $("#npc-goods-box").classList.toggle("hidden", n.role !== "trade");
}
for (const id of ["#npc-name", "#npc-look", "#npc-role", "#npc-trade", "#npc-text"])
  $(id).addEventListener("input", () => { formToNpc(); renderNpcs(); });
$("#npc-new").addEventListener("click", () => {
  if (!npcData) return;
  npcData.npcs.push({ name: "New NPC", look: "charsi", role: "talk", trade_like: "charsi", text: "" });
  npcDirty = true;
  selectNpc(npcData.npcs.length - 1);
});
$("#npc-remove").addEventListener("click", () => {
  if (npcSel < 0) return;
  npcData.npcs[npcSel].removed = true;
  npcDirty = true;
  npcSel = -1;
  renderNpcs();
});
$("#npc-save").addEventListener("click", async () => {
  if (!npcData) return;
  formToNpc();
  const r = await postJSON("npcs", {}, { npcs: npcData.npcs });
  if (!r.ok) return setStatus(`NPCs not saved: ${r.data.error}`);
  npcData.npcs = r.data.npcs;  // same order (removed NPCs stay as hidden entries)
  npcDirty = false;
  renderNpcs();
  setStatus("NPCs saved; place them with Add game object, then export");
});

$("#ex-backups").addEventListener("click", () => postJSON("reveal", { what: "backups" }));
