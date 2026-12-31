// ---------- options window (stored in the browser, applied at once) ----------
const OPTION_DEFAULTS = {
  uiScale: 100, fov: 45, rotateSpeed: 1, zoomSpeed: 1, panSpeed: 1, damping: false, showGrid: true, gridStep: 5,
  autosave: 60, undoSteps: 100, labels: true, labelScale: 0.6, hoverInfo: true, previewSpin: true, statusFade: 8,
  confirmDelete: 20, dupOffset: 2, minimapSize: 220, renderScale: 100, selColor: "#ffd400", bg: "", theme: "sanctuary", checkUpdates: true,
  maxListEntries: 1500, tooltips: true, thumbs: true, effects: true, stamps: true, animations: true, figures: true, figureScale: 1, walkPaths: true, reopen: true, zoomToCursor: true,
  hoverBox: true, waypointModel: true, modelMarks: true, modelWarnings: true, instancing: true, fpsCap: 0, autoCollision: true, placeGhost: true, farLod: true, freeModels: true, gizmoSize: 1, showFps: false, shotDouble: false, invertZoom: false, swapMouse: false, smoothFly: true, viewArrows: false, crosshair: false, helperSize: 1, showBorder: true,
};
let options = { ...OPTION_DEFAULTS, ...stored("options", {}) };
if (!options.v2) { options.damping = false; options.v2 = true; localStorage.setItem("options", JSON.stringify(options)); }  // smoothing off since 0.5.1
if (!options.v3) { if (options.labelScale === 1) options.labelScale = 0.6; options.v3 = true; localStorage.setItem("options", JSON.stringify(options)); }  // smaller names since 0.6
const OPTION_FORM = [
  ["Interface", [
    ["theme", "Colour theme", "choice", [["sanctuary", "Sanctuary (dark gold)"], ["blood", "Blood (dark red)"], ["frost", "Frost (dark blue)"],
      ["venom", "Venom (dark green)"], ["ash", "Ash (dark grey)"], ["parchment", "Parchment (light)"]]],
    ["uiScale", "Size of the interface (%)", "number", 70, 160, 5],
    ["tooltips", "Show tooltips", "check"],
    ["statusFade", "Status messages fade after (s, 0 = never)", "number", 0, 120, 1],
    ["hoverInfo", "Name of the object under the mouse in the status bar", "check"],
    ["maxListEntries", "Entries shown in the objects list", "number", 100, 20000, 100],
    ["checkUpdates", "Look for updates at start", "check"],
    ["reopen", "Open the last map at start", "check"],
    ["thumbs", "Pictures in the model list", "check"],
    ["modelMarks", "Colour the model list by game test (green tested, yellow untested, red crashes)", "check"],
    ["modelWarnings", "Warn when placing an untested or crashing model", "check"],
  ]],
  ["Camera and view", [
    ["fov", "Field of view (degrees)", "number", 20, 100, 1],
    ["rotateSpeed", "Turn speed", "number", 0.1, 5, 0.1],
    ["zoomSpeed", "Zoom speed", "number", 0.1, 5, 0.1],
    ["panSpeed", "Pan speed", "number", 0.1, 5, 0.1],
    ["damping", "Smooth camera movement", "check"],
    ["smoothFly", "Short camera flights when jumping to an object", "check"],
    ["crosshair", "A small cross in the middle of the view", "check"],
    ["showBorder", "Show the map's border", "check"],
    ["helperSize", "Size of the symbols for lights, effects and sounds", "number", 0.3, 4, 0.1],
    ["zoomToCursor", "Zoom towards the mouse cursor", "check"],
    ["invertZoom", "Turn the wheel the other way to zoom", "check"],
    ["swapMouse", "Right mouse pans, middle mouse turns", "check"],
    ["showFps", "Frames per second in the status bar", "check"],
    ["farLod", "Simpler versions of repeated models far from the camera (faster)", "check"],
    ["freeModels", "Free the models of maps closed earlier (less graphics memory; going back loads them again)", "check"],
    ["fpsCap", "Frame rate limit (less GPU work and heat)", "choice", [[0, "No limit"], [60, "60 fps"], [90, "90 fps"], [120, "120 fps"]]],
    ["shotDouble", "Screenshots at double resolution", "check"],
    ["renderScale", "Render resolution (%, lower = faster)", "number", 25, 200, 5],
    ["instancing", "Draw repeated models together (much faster in big towns; turning it on again needs the map reopened)", "check"],
    ["bg", "Background colour (empty = from the light)", "color"],
  ]],
  ["Grid and selection", [
    ["showGrid", "Show the grid", "check"],
    ["gridStep", "Grid line every (units, 10 = 1 tile)", "number", 1, 50, 1],
    ["selColor", "Colour of the selection box", "color"],
    ["hoverBox", "Box around the object under the mouse", "check"],
    ["viewArrows", "Arrow keys move along the view (up = away from the camera)", "check"],
    ["gizmoSize", "Size of the move/rotate handles (+ and - keys)", "number", 0.3, 3, 0.1],
    ["dupOffset", "Offset of duplicates (units)", "number", 0, 50, 0.5],
    ["confirmDelete", "Ask before deleting more than (objects, 0 = never)", "number", 0, 10000, 1],
    ["waypointModel", "Put a waypoint model under a waypoint you add", "check"],
    ["placeGhost", "See-through ghost of the chosen model at the mouse (where P places it)", "check"],
    ["autoCollision", "Block tiles under big models when you place them (houses, walls, big rocks)", "check"],
  ]],
  ["Game objects and labels", [
    ["labels", "Show names over game objects", "check"],
    ["labelScale", "Size of the names", "number", 0.3, 3, 0.1],
    ["effects", "Show effects (fire, smoke, fog, flies) as particles", "check"],
    ["stamps", "Show ground stamps with their ground layers (needs reopening the map)", "check"],
    ["animations", "Play character animations", "check"],
    ["figures", "Show NPCs and monsters as their figures (needs reopening the map)", "check"],
    ["figureScale", "Size of the figures", "number", 0.1, 5, 0.1],
    ["walkPaths", "NPC figures walk their paths", "check"],
  ]],
  ["Saving and undo", [
    ["autosave", "Autosave a draft every (s, 0 = off)", "number", 0, 3600, 10],
    ["undoSteps", "Undo steps kept", "number", 10, 1000, 10],
  ]],
  ["Previews and minimap", [
    ["previewSpin", "Turn the model preview by itself", "check"],
    ["minimapSize", "Size of the minimap (pixels)", "number", 100, 500, 10],
  ]],
];
let autosaveTimer = null;
function applyOptions() {
  let look = false;  // the game look keeps its own lens, black background and no grid
  try { look = gameLook.on; } catch { /* during start-up (17-game-look.js not run yet) */ }
  document.body.style.zoom = options.uiScale / 100;
  document.body.classList.toggle("no-model-marks", !options.modelMarks);
  if (!options.instancing) try { instDisable(); } catch { /* during start-up (18-instancing.js not run yet) */ }
  if (!look) { camera.fov = options.fov; camera.updateProjectionMatrix(); }
  orbit.rotateSpeed = options.rotateSpeed; orbit.zoomSpeed = options.zoomSpeed * (options.invertZoom ? -1 : 1); orbit.panSpeed = options.panSpeed;
  orbit.mouseButtons = options.swapMouse ? { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN } : { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  orbit.enableDamping = options.damping;
  orbit.zoomToCursor = options.zoomToCursor;
  gizmo.size = options.gizmoSize;
  applyCrosshair();
  if (scene.userData.border) scene.userData.border.visible = options.showBorder;
  $("#fps").classList.toggle("hidden", !options.showFps);
  grid.visible = options.showGrid && !look;
  updateTileGrid();
  if (look) tileGrid.visible = false;
  const div = Math.max(1, Math.round(1000 / options.gridStep));
  if (grid.userData.div !== div) {
    const g = new THREE.GridHelper(1000, div, 0x3a3326, 0x221f19);
    grid.geometry.dispose(); grid.geometry = g.geometry; grid.userData.div = div;
  }
  document.documentElement.dataset.theme = options.theme;
  localStorage.setItem("theme", options.theme);  // read by index.html before the page draws (no flash of the old colours)
  renderer.setPixelRatio(window.devicePixelRatio * options.renderScale / 100);
  resize();
  if (look) { /* stays black; the light comes from the game's files */ }
  else if (options.bg) scene.background.set(options.bg); else setLight(localStorage.getItem("light") || "day");
  for (const b of selectionBoxes) b.material.color.set(b === selectionBoxes[selectionBoxes.length - 1] ? options.selColor : 0xc7a35a);
  if (gameRoot) gameRoot.traverse((o) => { if (o.isSprite) { o.visible = options.labels; o.scale.set(o.userData.baseW * options.labelScale || o.scale.x, o.userData.baseH * options.labelScale || o.scale.y, 1); } });
  $("#hover-info").classList.toggle("hidden", !options.hoverInfo);
  document.body.classList.toggle("no-tips", !options.tooltips);
  clearInterval(autosaveTimer);
  if (options.autosave > 0) autosaveTimer = setInterval(async () => {
    if (!dirty || !doc || !presetPath) return;
    const r = await postJSON("draft", { path: presetPath }, doc);
    if (r.ok) setStatus(`Draft autosaved (${new Date().toLocaleTimeString(locale())})`);
  }, options.autosave * 1000);
}
function renderOptions() {
  const box = $("#opt-body");
  box.textContent = "";
  const search = Object.assign(document.createElement("input"), { id: "opt-search", placeholder: "Search the options …" });
  search.addEventListener("input", () => filterOptions(search.value));
  box.append(search);
  for (const [section, items] of OPTION_FORM) {
    const h = document.createElement("h4");
    h.textContent = section;
    box.append(h);
    const grid2 = document.createElement("div");
    grid2.className = "opt-grid";
    for (const [key, label, kind, min, max, step] of items) {
      const l = document.createElement("label");
      const span = document.createElement("span");
      span.textContent = label;
      const inp = document.createElement(kind === "choice" ? "select" : "input");
      inp.dataset.opt = key;
      if (kind === "check") { inp.type = "checkbox"; inp.checked = !!options[key]; }
      else if (kind === "color") { inp.type = "color"; inp.value = options[key] || "#15130f"; }
      else if (kind === "choice") { for (const [v, t] of min) inp.append(new Option(t, v)); inp.value = String(options[key]); }  // min holds the choices
      else Object.assign(inp, { type: "number", min, max, step, value: options[key] });
      inp.addEventListener("change", () => {
        const n = inp.value.trim() === "" ? NaN : +inp.value;  // 0 is a real value (0 = off, never)
        options[key] = kind === "check" ? inp.checked : kind === "color" ? inp.value : kind === "choice" ? (typeof OPTION_DEFAULTS[key] === "number" ? +inp.value : inp.value) : Math.max(min, Math.min(max, Number.isFinite(n) ? n : OPTION_DEFAULTS[key]));
        localStorage.setItem("options", JSON.stringify(options));
        applyOptions();
      });
      l.append(span, inp);
      if (kind === "color" && key === "bg") {  // a colour field always holds a colour: this button empties it again
        const reset = Object.assign(document.createElement("button"), { textContent: "↺", title: "From the light again" });
        reset.addEventListener("click", (e) => {
          e.preventDefault();
          options.bg = "";
          inp.value = "#15130f";
          localStorage.setItem("options", JSON.stringify(options));
          applyOptions();
        });
        l.append(reset);
      }
      grid2.append(l);
    }
    box.append(grid2);
  }
  renderKeyOptions(box);
}

// ---------- own keyboard shortcuts: a key per action, translated to the built-in key ----------
const KEY_ACTIONS = [
  ["w", "Move"], ["e", "Rotate"], ["r", "Scale"], ["t", "Top view"], ["g", "Drop to ground"], ["f", "Focus the selection"],
  ["h", "Hide the selection"], ["p", "Place the preview model"], ["o", "Add a game object"], ["m", "Ruler"], ["n", "Minimap"],
  ["c", "Compare with the original"], ["l", "World or object axes"], ["q", "Objects tool"], ["b", "Collision: block"], ["x", "Collision: clear"],
];
// built-in letter and digit keys that cannot be moved: an own key must not hide them
const FIXED_KEYS = [["i", "Isolate the selection"], ["j", "Next object with the same model"], ["u", "Previous selection"],
  ["1", "Saved views"], ["2", "Saved views"], ["3", "Saved views"], ["4", "Saved views"]];
let keyMap = stored("keyMap", {});  // built-in key -> own key
function translateKey(key) {
  const own = Object.entries(keyMap).find(([, k]) => k === key);
  if (own) return own[0];                       // an own key: do what its built-in key does
  if (keyMap[key] && keyMap[key] !== key) return null;  // a built-in key that was moved away
  return key;
}
function renderKeyOptions(box) {
  const h = document.createElement("h4");
  h.textContent = "Keyboard shortcuts";
  box.append(h);
  const hint = document.createElement("div");
  hint.className = "hint";
  hint.textContent = "Click a field and press a letter or digit key. Shift and Ctrl combinations stay as they are.";
  box.append(hint);
  const grid2 = document.createElement("div");
  grid2.className = "opt-grid";
  for (const [key, label] of KEY_ACTIONS) {
    const l = document.createElement("label");
    const span = document.createElement("span");
    span.textContent = label;
    const inp = Object.assign(document.createElement("input"), { value: (keyMap[key] || key).toUpperCase(), readOnly: true, className: "key-input" });
    inp.addEventListener("keydown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const k = ev.key.toLowerCase();
      if (ev.key === "Escape" || ev.key === "Tab") return;
      if (!/^[a-z0-9]$/.test(k)) return setStatus("Only letters and digits");
      const taken = KEY_ACTIONS.find(([b]) => b !== key && (keyMap[b] || b) === k) || FIXED_KEYS.find(([b]) => b === k);
      if (taken) return setStatus(`${k.toUpperCase()} is used by: ${taken[1]}`);
      if (k === key) delete keyMap[key]; else keyMap[key] = k;
      localStorage.setItem("keyMap", JSON.stringify(keyMap));
      inp.value = k.toUpperCase();
    });
    l.append(span, inp);
    grid2.append(l);
  }
  box.append(grid2);
  const tourBtn = Object.assign(document.createElement("button"), { textContent: "Show the tour again" });
  tourBtn.addEventListener("click", () => { $("#options-dialog").classList.add("hidden"); showTour(0); });
  box.append(tourBtn);
  const reset = Object.assign(document.createElement("button"), { textContent: "Default keys" });
  reset.addEventListener("click", () => { keyMap = {}; localStorage.removeItem("keyMap"); renderOptions(); });
  box.append(reset);
}
$("#btn-options").addEventListener("click", () => { renderOptions(); $("#options-dialog").classList.remove("hidden"); });
$("#opt-close").addEventListener("click", () => $("#options-dialog").classList.add("hidden"));
$("#opt-reset").addEventListener("click", () => {
  if (!confirm("Reset all options to their defaults?")) return;
  options = { ...OPTION_DEFAULTS };
  localStorage.setItem("options", JSON.stringify(options));
  applyOptions(); renderOptions();
});
applyOptions();

// ---------- right-click menu on objects (a right click without dragging) ----------
let rightDown = null;
renderer.domElement.addEventListener("pointerdown", (e) => { if (e.button === 2) rightDown = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (!rightDown || Math.hypot(e.clientX - rightDown[0], e.clientY - rightDown[1]) > 4 || tool !== "objects" || !root) return;
  aimAt(e);
  let hit = null;
  for (const h of raycaster.intersectObject(root, true)) {
    let o = h.object;
    while (o && !o.userData.entity) o = o.parent;
    if (o && o.parent === root && !o.userData.terrain && o.visible && pickable(o)) { hit = o; break; }
  }
  if (hit && !selection.includes(hit)) select([hit]);
  const has = selection.length > 0, md = has && comp(primary().userData.entity, "ModelDefinitionComponent");
  const items = [
    ["Duplicate", "Ctrl+D", has, duplicate],
    ["Copy", "Ctrl+C", has, copySelection],
    ["Paste here", "Ctrl+V", !!localStorage.getItem("d2r-clipboard"), paste],
    ["Paste at the original places", "Ctrl+Shift+V", !!localStorage.getItem("d2r-clipboard"), pasteInPlace],
    ["Copy the position", "", has, copyPosition],
    ["Copy as JSON", "", has, copyAsJson],
    ["Copy rotation and size", "", has, copyTransform],
    ["Paste rotation and size", "", has && !!transformClip, pasteTransform],
    null,
    ["Replace with the preview model", "", has && !!previewPath, replaceWithPreview],
    ["Select same model", "", !!md, selectSameModel],
    ["Select same kind", "", has, selectSameKind],
    ["Drop to ground", "G", has, dropToGround],
    ["Random rotation", "", has, randomRotate],
    ["Focus the selection", "F", has, focusSelection],
    null,
    ["Save as group", "Ctrl+G", has, saveGroup],
    ["Save the selection as a kit", "", has, saveKit],
    ["Hide the selection", "H", has, hideSelection],
    ["Lock the selection", "Ctrl+L", has, lockSelection],
    null,
    ["Delete", "Del", has, removeSelected],
  ];
  const menu = $("#ctx-menu");
  menu.textContent = "";
  for (const it of items) {
    if (!it) { menu.append(Object.assign(document.createElement("hr"))); continue; }
    const [label, key, on, fn] = it;
    const b = document.createElement("button");
    b.innerHTML = `<span></span><kbd></kbd>`;
    b.firstChild.textContent = label;
    b.lastChild.textContent = key;
    b.disabled = !on;
    b.addEventListener("click", () => { menu.classList.add("hidden"); fn(); });
    menu.append(b);
  }
  menu.classList.remove("hidden");
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  Object.assign(menu.style, { left: `${Math.min(e.clientX, innerWidth - mw - 4)}px`, top: `${Math.min(e.clientY, innerHeight - mh - 4)}px` });
});
window.addEventListener("pointerdown", (e) => { if (!e.target.closest("#ctx-menu")) $("#ctx-menu").classList.add("hidden"); }, true);

// ---------- thumbnails in the model list (rendered once, kept by the server) ----------
const thumbRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
thumbRenderer.setSize(96, 96);
thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
const thumbScene = new THREE.Scene();
thumbScene.add(new THREE.HemisphereLight(0xfff4dd, 0x2a2418, 1.8));
const thumbSun = new THREE.DirectionalLight(0xffffff, 2.2);
thumbSun.position.set(-1, 2, 1.5);
thumbScene.add(thumbSun);
const thumbCam = new THREE.PerspectiveCamera(35, 1, 0.1, 5000);
const thumbQueue = [];
let thumbBusy = false;
function queueThumb(img) { thumbQueue.push(img); runThumbs(); }
async function runThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const img = thumbQueue.shift();
    if (!img.isConnected) continue;
    const path = img.dataset.model;
    const g = await new Promise((ok) => loader.load(api("model", { v: ASSET_VERSION, lod: 2, path }), (r) => ok(r.scene), undefined, () => ok(null)));
    if (!g) { img.classList.add("none"); continue; }
    g.traverse((o) => { if (o.isMesh && o.material && o.material.map) o.material.map.colorSpace = THREE.SRGBColorSpace; });
    const box = new THREE.Box3().setFromObject(g), size = box.getSize(new THREE.Vector3());
    g.position.sub(box.getCenter(new THREE.Vector3()));
    thumbScene.add(g);
    const r = Math.max(size.x, size.y, size.z) || 1;
    thumbCam.position.set(r * 0.9, r * 0.7, r * 1.3);
    thumbCam.lookAt(0, 0, 0);
    thumbRenderer.render(thumbScene, thumbCam);
    const url = thumbRenderer.domElement.toDataURL("image/webp", 0.8);
    thumbScene.remove(g);
    g.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); [].concat(o.material).forEach((m) => { m.map?.dispose(); m.dispose(); }); } });
    img.src = url;
    postJSON("thumb", { path }, { data: url });
  }
  thumbBusy = false;
}
const thumbObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    const img = en.target;
    thumbObserver.unobserve(img);
    img.onerror = () => { img.onerror = null; queueThumb(img); };
    img.src = api("thumb", { path: img.dataset.model });
  }
}, { root: $("#model-list"), rootMargin: "200px" });

// ---------- where is a model used? ----------
let usageToken = 0;
async function showUsage() {
  if (!previewPath) return setStatus("Choose a model in the list first");
  const box = $("#usage-box");
  box.classList.remove("hidden");
  const token = ++usageToken, model = previewPath;  // a newer search (another model) ends this one
  for (;;) {
    let r;
    try { r = await (await fetch(api("usage", { model }))).json(); } catch { r = { error: "No connection to the editor program" }; }
    if (token !== usageToken || box.classList.contains("hidden")) return;
    if (r.error || !r.state || r.state === "error") { box.textContent = r.error || "The search failed"; return; }
    if (r.state !== "ready") {
      box.textContent = `Looking through all maps once … ${r.done}/${r.total}`;
      await new Promise((ok) => setTimeout(ok, 1000));
      continue;
    }
    box.textContent = "";
    const head = document.createElement("div");
    head.className = "hint";
    head.textContent = `${model.split("/").pop()} used in ${r.maps.length} map(s):`;
    box.append(head);
    for (const m of r.maps.slice(0, 200)) {
      const a = document.createElement("div");
      a.className = "usage-item";
      a.textContent = m.replace("data/hd/env/preset/", "");
      a.title = "Open this map";
      a.addEventListener("click", () => openPreset(m));
      box.append(a);
    }
    return;
  }
}
$("#usage-btn").addEventListener("click", showUsage);

// ---------- first start: a short tour ----------
const TOUR = [
  ["#pane-presets", "Maps: choose a map here. Recently opened maps come first; the project selector is at the top."],
  ['[data-tab="models"]', "Models: search all HD models, see a preview, place them with a double-click, scatter, recolour or import your own."],
  ["#viewport", "The view: left click selects, drag draws a box, right mouse turns, middle mouse pans, the wheel zooms. Right-click an object for its menu."],
  [".mode.active", "Move, rotate and scale the selection with W, E and R, or with these buttons."],
  ["#right", "Selection: position, rotation, size and many tools for the selected objects; below, game objects and the map."],
  ["#btn-save", "Save the map (Ctrl+S). Unsaved work is also kept as a draft."],
  ["#btn-export", "Export: checks the project and writes everything into the game as a mod (D2RLoader -mod <name>)."],
  ["#btn-options", "Options: camera, grid, autosave, keyboard shortcuts and more. ? shows all keys."],
];
let tourStep = -1;
function showTour(i) {
  tourStep = i;
  const box = $("#tour"), hl = $("#tour-hl");
  if (i < 0 || i >= TOUR.length) { box.classList.add("hidden"); hl.classList.add("hidden"); localStorage.setItem("tourDone", "1"); return; }
  const [sel, text] = TOUR[i];
  const el = document.querySelector(sel);
  const r = el ? el.getBoundingClientRect() : { left: innerWidth / 2 - 100, top: innerHeight / 2 - 50, width: 200, height: 100, right: innerWidth / 2 + 100, bottom: innerHeight / 2 + 50 };
  Object.assign(hl.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
  hl.classList.remove("hidden");
  $("#tour-text").textContent = text;
  $("#tour-count").textContent = `${i + 1}/${TOUR.length}`;
  $("#tour-next").textContent = (i === TOUR.length - 1 ? "Done" : "Next");
  box.classList.remove("hidden");
  const bw = box.offsetWidth, bh = box.offsetHeight;
  let x = r.right + 12, y = r.top;
  if (x + bw > innerWidth - 8) x = Math.max(8, r.left - bw - 12);
  if (x < 8 || r.width > innerWidth * 0.5) { x = Math.min(innerWidth - bw - 8, Math.max(8, r.left + r.width / 2 - bw / 2)); y = r.bottom + 12; }
  if (y + bh > innerHeight - 8) y = Math.max(8, r.top + 20);
  Object.assign(box.style, { left: `${x}px`, top: `${y}px` });
}
$("#tour-next").addEventListener("click", () => showTour(tourStep + 1));
$("#tour-skip").addEventListener("click", () => showTour(-1));
if (!localStorage.getItem("tourDone")) setTimeout(() => showTour(0), 1500);

// ---------- tabs of open maps: switch without losing unsaved work (kept as a draft) ----------
let mapTabs = stored("mapTabs", []);  // [{ path, draft }]
function saveTabs() { localStorage.setItem("mapTabs", JSON.stringify(mapTabs)); }
function renderTabs() {
  const bar = $("#map-tabs");
  bar.textContent = "";
  bar.classList.toggle("hidden", !mapTabs.length);
  for (const t of mapTabs) {
    const b = document.createElement("div");
    b.className = "map-tab" + (t.path === presetPath ? " active" : "");
    b.title = t.path;
    const name = document.createElement("span");
    const unsaved = t.path === presetPath ? dirty : t.draft;
    name.textContent = (unsaved ? "● " : "") + t.path.replace("data/hd/env/preset/", "").replace(/\.json$/, "");
    const x = document.createElement("button");
    x.textContent = "✕";
    x.title = "Close the tab (unsaved work stays as a draft)";
    x.addEventListener("click", (e) => { e.stopPropagation(); closeTab(t.path); });
    b.append(name, x);
    b.addEventListener("click", () => switchTab(t.path));
    b.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.path); } });
    b.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });  // no autoscroll
    bar.append(b);
  }
  makeTabsDraggable();
}
function addTab(path) {
  if (!mapTabs.some((t) => t.path === path)) { mapTabs.push({ path, draft: false }); if (mapTabs.length > 12) mapTabs.shift(); }
  saveTabs(); renderTabs();
}
// false: the draft could not be stored and the person chose to stay (the unsaved work is still open)
async function keepAsDraft() {
  if (!dirty || !doc || !presetPath) return true;
  let r = null;
  try { r = await postJSON("draft", { path: presetPath }, doc); } catch { /* server not reachable */ }
  if (!r || !r.ok) {
    setStatus("The unsaved work could not be kept as a draft");
    return confirm("The unsaved work could not be kept as a draft. Leave this map anyway (the changes are lost)?");
  }
  const t = mapTabs.find((x) => x.path === presetPath);
  if (t) t.draft = true;
  dirty = false;
  saveTabs();
  return true;
}
async function switchTab(path) {
  if (path === presetPath) return;
  if (!(await keepAsDraft())) return;
  openPreset(path, { fromTab: true });
}
async function closeTab(path) {
  const active = path === presetPath;
  if (active && !(await keepAsDraft())) return;
  const at = mapTabs.findIndex((t) => t.path === path);
  mapTabs = mapTabs.filter((t) => t.path !== path);
  saveTabs(); renderTabs();
  // the open map's tab closed: the neighbouring tab opens (else the map would stay open without a tab)
  const next = active && mapTabs[Math.min(at, mapTabs.length - 1)];
  if (next) openPreset(next.path, { fromTab: true });
}
renderTabs();

// ---------- combine two exported mods ----------
async function openMods() {
  const mods = await (await fetch(api("mods"))).json();
  for (const id of ["#mm-a", "#mm-b"]) {
    const sel = $(id);
    sel.textContent = "";
    for (const m of mods) sel.append(new Option(m, m));
  }
  if (mods.length > 1) $("#mm-b").selectedIndex = 1;
  $("#mm-result").textContent = "";
  $("#mods-dialog").classList.remove("hidden");
}
$("#mm-check").addEventListener("click", async () => {
  const r = await (await fetch(api("mods/check", { a: $("#mm-a").value, b: $("#mm-b").value }))).json();
  if (r.error) return ($("#mm-result").textContent = r.error);
  const kinds = { table: "data table: merged row by row", strings: "texts: merged by key", file: "file: only one can win" };
  $("#mm-result").textContent = r.conflicts.length
    ? `${r.conflicts.length} file(s) changed by both:` + "\n" + r.conflicts.map((c) => `  ${c.file}  (${kinds[c.kind]})`).join("\n")
    : "No file is changed by both mods: they work side by side when merged.";
  if (!$("#mm-out").value) $("#mm-out").value = `${$("#mm-a").value}_${$("#mm-b").value}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
});
$("#mm-merge").addEventListener("click", async () => {
  const r = await postJSON("mods/merge", { a: $("#mm-a").value, b: $("#mm-b").value, out: $("#mm-out").value, bwins: $("#mm-bwins").checked ? 1 : 0 });
  if (!r.ok) return ($("#mm-result").textContent = r.data.error);
  const d = r.data;
  let msg = d.written ? `Merged mod written: ${d.written}` : "Not merged: these files clash (tick \"second mod wins\" to take the second mod's version):";
  if (d.clashes.length) msg += "\n" + d.clashes.map((c) => "  ✗ " + c).join("\n");
  if (d.merged.length) msg += "\n" + "Merged row by row:" + "\n" + d.merged.map((c) => "  ✓ " + c).join("\n");
  if (d.warnings.length) msg += "\n" + "Check:" + "\n" + d.warnings.map((c) => "  ! " + c).join("\n");
  $("#mm-result").textContent = msg;
});
$("#ex-mods").addEventListener("click", () => { $("#export-dialog").classList.add("hidden"); openMods(); });
$("#mm-close").addEventListener("click", () => $("#mods-dialog").classList.add("hidden"));

// ---------- new map: a completely new map (size, ground, hills, start content) ----------
let newMapOptions = null;
async function newMap() {
  if (!newMapOptions) {
    newMapOptions = await (await fetch(api("newmap/options"))).json();
    const sel = $("#nm-ground");
    for (const g of newMapOptions.grounds) sel.append(new Option(g.name, g.key));
    for (const id of ["#nm-w", "#nm-h"]) Object.assign($(id), { min: newMapOptions.min, max: newMapOptions.max });
    const box = $("#nm-content");
    for (const c of newMapOptions.content) {
      const l = document.createElement("label");
      l.className = "check-line";
      l.innerHTML = `<input type="checkbox" value="${escHtml(c.key)}"${c.default ? " checked" : ""}> ${escHtml(c.name)}`;
      box.append(l);
    }
  }
  $("#nm-result").textContent = "";
  $("#nm-recipe-box").classList.add("hidden");
  loadRecipe();
  $("#newmap-dialog").classList.remove("hidden");
  $("#nm-name").focus();
}
// the cube recipe of the yellow portal to the own maps
let cubeRecipe = null;
async function loadRecipe() {
  cubeRecipe = await (await fetch(api("ownmaps/recipe"))).json();
  $("#nm-recipe-text").textContent = cubeRecipe.text;
  const list = $("#cube-items");
  if (!list.options.length) for (const c of cubeRecipe.choices) list.append(new Option(c.name, c.code));
}
function recipeRow(code = "", qty = 1) {
  const names = Object.fromEntries(cubeRecipe.choices.map((c) => [c.code, c.name]));
  const row = document.createElement("div");
  row.className = "nm-row nm-recipe-row";
  row.innerHTML = `<input class="rc-code" list="cube-items" placeholder="item code, e.g. isc" title="Item code or item type (the list shows names)">
    <span class="rc-name"></span><input class="rc-qty" type="number" min="1" max="12" title="How many"><button type="button" title="Remove">✕</button>`;
  const [codeIn, nameEl, qtyIn, del] = row.children;
  codeIn.value = code;
  qtyIn.value = qty;
  const show = () => (nameEl.textContent = names[codeIn.value.trim()] || (codeIn.value.trim() ? "unknown item" : ""));
  codeIn.addEventListener("input", show);
  del.addEventListener("click", () => row.remove());
  show();
  $("#nm-recipe-rows").append(row);
}
$("#nm-recipe-edit").addEventListener("click", () => {
  const box = $("#nm-recipe-box");
  box.classList.toggle("hidden");
  if (box.classList.contains("hidden")) return;
  $("#nm-recipe-rows").innerHTML = "";
  $("#nm-recipe-msg").textContent = "";
  for (const i of cubeRecipe.inputs) recipeRow(i.code, i.qty);
});
$("#nm-recipe-add").addEventListener("click", () => recipeRow());
async function saveRecipe(body) {
  const r = await postJSON("ownmaps/recipe", {}, body);
  if (!r.ok) return ($("#nm-recipe-msg").textContent = r.data.error);
  cubeRecipe = { ...cubeRecipe, ...r.data };
  $("#nm-recipe-text").textContent = cubeRecipe.text;
  $("#nm-recipe-box").classList.add("hidden");
  setStatus(`Cube recipe of the own maps portal: ${cubeRecipe.text} (in the game after the next export).`);
}
$("#nm-recipe-save").addEventListener("click", () =>
  saveRecipe({ inputs: [...$("#nm-recipe-rows").children].map((row) => ({ code: row.querySelector(".rc-code").value.trim(), qty: Number(row.querySelector(".rc-qty").value) || 1 })) }));
$("#nm-recipe-default").addEventListener("click", () => saveRecipe({ reset: true }));
$("#nm-hills").addEventListener("input", () => ($("#nm-hills-v").textContent = Number($("#nm-hills").value).toFixed(2)));
$("#nm-dice").addEventListener("click", () => ($("#nm-seed").value = 1 + Math.floor(Math.random() * 99999)));
$("#nm-title").addEventListener("input", () => {
  // the file name follows the shown name until it is typed in by hand
  if ($("#nm-name").dataset.own) return;
  $("#nm-name").value = $("#nm-title").value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
});
$("#nm-name").addEventListener("input", () => ($("#nm-name").dataset.own = $("#nm-name").value ? "1" : ""));
$("#nm-cancel").addEventListener("click", () => $("#newmap-dialog").classList.add("hidden"));
$("#nm-create").addEventListener("click", async () => {
  const body = {
    name: $("#nm-name").value.trim().toLowerCase(), title: $("#nm-title").value.trim(), ground: $("#nm-ground").value,
    width: $("#nm-w").value, height: $("#nm-h").value, hills: $("#nm-hills").value, seed: $("#nm-seed").value,
    content: [...$("#nm-content").querySelectorAll("input:checked")].map((i) => i.value),
  };
  $("#nm-create").disabled = true;
  $("#nm-result").textContent = "Making the map …";
  try {
    const r = await postJSON("newmap", {}, body);
    if (!r.ok) return ($("#nm-result").textContent = r.data.error);
    $("#newmap-dialog").classList.add("hidden");
    presets = await (await fetch(api("presets"))).json();
    await loadEdited();
    await openPreset(r.data.path);
    setStatus(`New map ${r.data.path.replace("data/hd/env/preset/", "")} (${r.data.size[0]} × ${r.data.size[1]} tiles).`);
  } finally {
    $("#nm-create").disabled = false;
  }
});
$("#preset-new").addEventListener("click", newMap);

// act editor: an area with a fixed map (a map of the project or the game, edited in the editor)
async function addMapArea() {
  const path = prompt("Map of the new area (path as in the Maps list, e.g. act1/court/my_map.json). Make one with \"New map\" in the Maps tab first:",
    presetPath ? presetPath.replace("data/hd/env/preset/", "") : "");
  if (!path) return;
  const full = path.startsWith("data/") ? path : "data/hd/env/preset/" + path;
  const info = await (await fetch(api("presetinfo2", { path: full }))).json();
  if (info.error) return setStatus(info.error);
  // the level settings come from a game level that uses a map piece of this folder
  let row = info.rows.find((r) => r.levelId > 0 && r.levelId < 137) || info.rows.find((r) => r.levelId > 0);
  if (!row) {
    const folder = full.split("/").slice(0, -1).join("/");
    for (const sib of presets.filter((p) => p.startsWith(folder + "/") && p !== full).slice(0, 40)) {
      const rs = (await (await fetch(api("presetinfo2", { path: sib }))).json()).rows;
      row = rs.find((r) => r.levelId > 0 && r.levelId < 137) || rs.find((r) => r.levelId > 0);
      if (row) break;
    }
  }
  if (!row) return setStatus("No game level uses maps of this folder; choose a map from another folder");
  const taken = act.zones.filter((z) => z.offset).map((z) => [z.offset[0], z.offset[1], 220, 220]);
  const free = await (await fetch(api("world/free", { w: info.size[0], h: info.size[1], taken: JSON.stringify(taken) }))).json();
  if (free.error) return setStatus(free.error);
  const name = prompt("Name of the new area:", "New Glade");
  if (!name) return;
  const prefix = act.prefix || "a6";
  const key = prefix.toUpperCase() + name.replace(/[^A-Za-z0-9]/g, "").slice(0, 20);
  const id = Math.max(...act.zones.map((z) => z.id)) + 1;
  const own = full.split("/").pop().startsWith(prefix + "_");
  act.zones.push({ id, key, name, open: act.quest.length, template_level: row.levelId, lvlprest: row.name, preset: full,
    path: own ? full : full.replace(/[^/]+\.json$/, `${prefix}_${name.toLowerCase().replace(/[^a-z0-9]/g, "")}.json`),
    offset: free.offset, monsters: ["fallen1", "skeleton1"], mlvl: [45, 69, 85],
    design: { keep_map: true, keep_objects: true, objects: [] } });
  renderAct();
  setStatus(`Area ${name} added at ${free.offset[0]}, ${free.offset[1]}. After the first build its map is in the project: edit it there, later builds keep it.`);
}

// ---------- effects shown as simple particles (fire, smoke and fog, flies, water, magic) ----------
const FX_KINDS = [
  [/fire|torch|flame|ember|brazier|burn|lava|candle/i, { color: 0xff8a2a, count: 26, size: 0.9, rise: 2.4, spread: 0.6, life: 1.1, blend: true }],
  [/smoke|fog|mist|haze|dust|cloud|steam/i, { color: 0x8a857c, count: 10, size: 2.2, rise: 0.2, spread: 4, life: 6, blend: false, opacity: 0.06 }],
  [/fl(y|ies)|insect|bug|moth|bat/i, { color: 0x222018, count: 10, size: 0.35, rise: 0, spread: 2.5, life: 3, blend: false, buzz: true }],
  [/water|drip|splash|rain|fountain|wave/i, { color: 0x6fb7ff, count: 18, size: 0.5, rise: -1.5, spread: 1.5, life: 1.4, blend: true }],
  [/magic|glow|spark|portal|light|aura|rune|holy|soul/i, { color: 0xc77dff, count: 18, size: 0.6, rise: 0.8, spread: 1.2, life: 2, blend: true }],
];
const fxSystems = new Set();
const fxTexture = (() => {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.4, "rgba(255,255,255,.6)"); gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
function fxFor(ent) {
  const v = comp(ent, "VfxDefinitionComponent");
  if (!v) return null;
  const name = (v.filename || ent.name || "").split("/").pop();
  const kind = (FX_KINDS.find(([rx]) => rx.test(name)) || [null, { color: 0xc77dff, count: 12, size: 0.5, rise: 0.6, spread: 1, life: 2, blend: true }])[1];
  const n = kind.count;
  const pos = new Float32Array(n * 3), st = [];
  for (let i = 0; i < n; i++) st.push({ age: Math.random() * kind.life, seed: Math.random() * 100 });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ color: kind.color, size: kind.size, map: fxTexture, transparent: true, depthWrite: false,
    opacity: kind.opacity ?? 0.85, blending: kind.blend ? THREE.AdditiveBlending : THREE.NormalBlending });
  const pts = new THREE.Points(geo, mat);
  pts.userData.fx = { kind, st };
  pts.userData.helperFx = true;
  pts.raycast = () => {};  // effects are picked by their marker, not by the particles
  fxSystems.add(pts);
  return pts;
}
let fxLast = performance.now();
function updateFx() {
  const now = performance.now(), dt = Math.min(0.1, (now - fxLast) / 1000);
  fxLast = now;
  for (const p of fxSystems) {
    let top = p;
    while (top.parent) top = top.parent;
    if (top !== scene) { fxSystems.delete(p); p.geometry.dispose(); p.material.dispose(); continue; }
    p.visible = options.effects && (showHelpers || gameLook.on);
    if (!p.visible) continue;
    const { kind, st } = p.userData.fx, a = p.geometry.attributes.position.array;
    const s = p.parent.scale, sx = 1 / (s.x || 1), sy = 1 / (s.y || 1), sz = 1 / (s.z || 1);
    st.forEach((q, i) => {
      q.age += dt;
      if (q.age > kind.life) { q.age = 0; q.seed = Math.random() * 100; }
      const t = q.age / kind.life, r = kind.spread * (kind.buzz ? 1 : 0.3 + t);
      const ang = q.seed * 7 + (kind.buzz ? now / 300 * (1 + (q.seed % 1)) : 0);
      a[i * 3] = Math.cos(ang) * r * ((q.seed * 13) % 1) * sx;
      a[i * 3 + 1] = (1 + kind.rise * q.age + (kind.buzz ? Math.sin(now / 200 + q.seed) * 0.5 + 1.5 : 0)) * sy;
      a[i * 3 + 2] = Math.sin(ang) * r * ((q.seed * 17) % 1) * sz;
    });
    p.geometry.attributes.position.needsUpdate = true;
  }
}

// ---------- into the game: start right at the view centre of this map ----------
async function playHere() {
  if (!presetPath) return setStatus("Open a map first.");
  const at = orbit.target.clone();
  // asked first: a "no" (Cancel) must not save the map either. The answer is the camera zoom of this run.
  const zoom = prompt("Export the mod and start the game at the view centre of this map? (The game must be closed.)\n\n"
    + "Camera zoom in game: 1 = the game's view, smaller = farther away (e.g. 0.7), empty = as in the export dialog.",
    localStorage.getItem("playZoom") || "");
  if (zoom === null) return;
  localStorage.setItem("playZoom", zoom.trim());
  if (dirty) await save();
  if (dirty) return;  // saving failed (the status line says why): the game would get the old map
  setStatus("Exporting and starting the game …");
  const r = await postJSON("play", {}, { path: presetPath, x: at.x, z: at.z, ...(zoom.trim() ? { zoom: zoom.trim() } : {}) });
  if (!r.ok) return setStatus(`Not started: ${r.data.error}`);
  setStatus(`The game starts with mod ${r.data.mod} and goes to ${r.data.levelName}; after that it is yours. `
    + "If D2RLoader asks about the mod's plugins, choose \"Always allow this mod\".");
  const poll = async () => {  // when the game has closed: say so if the plugin that goes to the place never ran
    let s;
    try { s = await (await fetch(api("play"))).json(); } catch { return setTimeout(poll, 5000); }  // busy: ask again
    if (s.running) return setTimeout(poll, 5000);
    if (s.error) setStatus(s.error);
  };
  setTimeout(poll, 5000);
}
$("#btn-play").addEventListener("click", playHere);

async function testAct() {
  if (!confirm("Test the act in the game: export first with \"Build and export\". The game starts on the second monitor, muted, visits every area and closes. Start?")) return;
  const r = await postJSON("world/test");
  if (!r.ok) return ($("#acts-log").textContent = `Test not started: ${r.data.error}`);
  $("#acts-log").textContent = `Act test running: ${r.data.areas} areas …`;
  const poll = async () => {
    let s;
    try { s = await (await fetch(api("play"))).json(); } catch { return setTimeout(poll, 4000); }  // busy: ask again
    if (s.test.running) return setTimeout(poll, 2000);
    $("#acts-log").textContent = s.test.report;
  };
  setTimeout(poll, 3000);
}
$("#acts-test").addEventListener("click", testAct);

// ---------- ground: terrain stamps paint the biome's ground layers through a mask ----------
let biomeLayers = [];          // terrain layers of the open map's biome (name, Albedo)
let stampMasks = null;
const stampTexCache = new Map();
// colour pictures (ground layers) are sRGB like the terrain's own texture; masks stay linear data
function stampTexture(path, colour = false) {
  const key = `${path}|${colour ? "srgb" : "data"}`;
  if (!stampTexCache.has(key)) {
    const t = new THREE.TextureLoader().load(api("texture", { path }));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (colour) t.colorSpace = THREE.SRGBColorSpace;
    stampTexCache.set(key, t);
  }
  return stampTexCache.get(key);
}
const blankTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
blankTex.needsUpdate = true;
// stamp materials draw without the scene's lights: the game look darkens them with "shade"
const stampShade = { value: 1.0 };
function stampMaterial(sc) {
  // a channel's layer index 4294967295 (-1) means "no layer": that channel paints nothing
  const has = (i) => (biomeLayers[i] && biomeLayers[i].Albedo ? 1 : 0);
  const alb = (i) => { const l = biomeLayers[i]; return l && l.Albedo ? stampTexture(l.Albedo, true) : blankTex; };
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    uniforms: { mask: { value: stampTexture(sc.mask) }, aR: { value: alb(sc.layerIndexR) }, aG: { value: alb(sc.layerIndexG) },
      aB: { value: alb(sc.layerIndexB) }, rep: { value: 4.0 }, shade: stampShade,
      use: { value: new THREE.Vector3(has(sc.layerIndexR), has(sc.layerIndexG), has(sc.layerIndexB)) } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform sampler2D mask, aR, aG, aB; uniform float rep, shade; uniform vec3 use; varying vec2 vUv;
      void main(){ vec4 m = texture2D(mask, vUv); m.rgb *= use; vec2 t = vUv * rep;
        float sum = m.r + m.g + m.b;
        vec3 c = (texture2D(aR, t).rgb * m.r + texture2D(aG, t).rgb * m.g + texture2D(aB, t).rgb * m.b) / max(sum, 0.001);
        float a = clamp(max(m.r, max(m.g, m.b)), 0.0, 1.0);
        gl_FragColor = vec4(c * 0.85 * shade, a * 0.9);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}
function stampPlane(ent) {
  const sc = comp(ent, "TerrainStampDefinitionComponent");
  if (!sc || !sc.mask || !options.stamps) return null;
  // a grid of points, laid onto the ground once the terrain is there (conformStamp)
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 12, 12).rotateX(-Math.PI / 2), stampMaterial(sc));
  m.position.y = 0.15;
  pendingStamps.add(m);
  m.renderOrder = 2;
  m.userData.stamp = true;
  m.raycast = () => {};
  return m;
}
// ---------- ground stamps follow the ground: a height grid of the terrain (1 unit per cell) ----------
let heightGrid = null;
const pendingStamps = new Set();
function buildHeightGrid(terrains) {
  const box = new THREE.Box3();
  for (const t of terrains) { t.updateMatrixWorld(true); box.expandByObject(t); }
  if (box.isEmpty()) return null;
  const x0 = Math.floor(box.min.x), z0 = Math.floor(box.min.z);
  const w = Math.ceil(box.max.x) - x0 + 1, h = Math.ceil(box.max.z) - z0 + 1;
  const data = new Float32Array(w * h).fill(NaN);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (const terrain of terrains) terrain.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position, idx = o.geometry.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i += 3) {
      const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, ib).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, ic).applyMatrix4(o.matrixWorld);
      const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(d) < 1e-9) continue;
      const minX = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)) - x0), maxX = Math.min(w - 1, Math.floor(Math.max(a.x, b.x, c.x)) - x0);
      const minZ = Math.max(0, Math.ceil(Math.min(a.z, b.z, c.z)) - z0), maxZ = Math.min(h - 1, Math.floor(Math.max(a.z, b.z, c.z)) - z0);
      for (let gz = minZ; gz <= maxZ; gz++) {
        for (let gx = minX; gx <= maxX; gx++) {
          const px = gx + x0, pz = gz + z0;
          const l1 = ((b.z - c.z) * (px - c.x) + (c.x - b.x) * (pz - c.z)) / d;
          const l2 = ((c.z - a.z) * (px - c.x) + (a.x - c.x) * (pz - c.z)) / d;
          const l3 = 1 - l1 - l2;
          if (l1 < -1e-4 || l2 < -1e-4 || l3 < -1e-4) continue;
          const y = l1 * a.y + l2 * b.y + l3 * c.y;
          const k = gz * w + gx;
          if (!(data[k] >= y)) data[k] = y;  // the top surface
        }
      }
    }
  });
  return { x0, z0, w, h, data };
}
function heightAt(x, z) {
  const g = heightGrid;
  if (!g) return null;
  const fx = x - g.x0, fz = z - g.z0, ix = Math.floor(fx), iz = Math.floor(fz);
  if (ix < 0 || iz < 0 || ix >= g.w - 1 || iz >= g.h - 1) return null;
  const v = (i, j) => g.data[j * g.w + i];
  const h00 = v(ix, iz), h10 = v(ix + 1, iz), h01 = v(ix, iz + 1), h11 = v(ix + 1, iz + 1);
  const hs = [h00, h10, h01, h11].filter((q) => !Number.isNaN(q));
  if (!hs.length) return null;
  if (hs.length < 4) return Math.max(...hs);
  const tx = fx - ix, tz = fz - iz;
  return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
}
function conformStamp(m) {
  m.updateMatrixWorld(true);
  const inv = m.matrixWorld.clone();
  if (Math.abs(inv.determinant()) < 1e-9) return;
  inv.invert();
  const pos = m.geometry.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
    const y = heightAt(v.x, v.z);
    if (y === null) continue;
    v.y = y + 0.06;  // just above the ground
    v.applyMatrix4(inv);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  pos.needsUpdate = true;
  m.geometry.computeBoundingSphere();
  m.userData.conformedAt = m.matrixWorld.clone();
  liveStamps.add(m);
}
// stamps laid onto the ground: moved, turned or scaled later (gizmo, undo) they are laid down again
const liveStamps = new Set();
let stampCheckTick = 0;
function checkMovedStamps() {
  if (performance.now() - stampCheckTick < 200) return;
  stampCheckTick = performance.now();
  for (const m of liveStamps) {
    let top = m;
    while (top.parent) top = top.parent;
    if (top !== scene) { liveStamps.delete(m); continue; }
    m.updateMatrixWorld(true);
    if (!m.matrixWorld.equals(m.userData.conformedAt)) { liveStamps.delete(m); pendingStamps.add(m); }
  }
}
// called every frame: stamps that are in the scene once the ground's height grid exists
function processStamps() {
  if (heightGrid) checkMovedStamps();
  if (!heightGrid || !pendingStamps.size) return;
  for (const m of pendingStamps) {
    let top = m;
    while (top.parent) top = top.parent;
    if (top !== scene) { if (!m.parent) continue; pendingStamps.delete(m); continue; }  // not placed yet, or its map closed
    pendingStamps.delete(m);
    m.position.y = 0;
    conformStamp(m);
  }
}
// a ground mesh has loaded: the height grid covers every ground of the open map (some maps have several);
// stamps and game objects (placed before the ground was there) are laid onto it
function terrainReady(t) {
  let top = t;
  while (top.parent && top !== root) top = top.parent;
  if (top !== root) return;  // the ground of a map that was closed meanwhile
  const terrains = [];
  root.traverse((o) => { if (o.userData.terrain && o.isObject3D && o.children.length && !o.parent?.userData.terrain) terrains.push(o); });
  heightGrid = buildHeightGrid(terrains.length ? terrains : [t]);
  root.traverse((o) => { if (o.userData.stamp) pendingStamps.add(o); });
  for (const g of gameRoot?.children || []) {
    const y = heightAt(g.position.x, g.position.z);
    if (y !== null) g.position.y = y;
  }
}

async function loadStampMasks() {
  if (!stampMasks) stampMasks = await (await fetch(api("stamps"))).json();
  const sel = $("#st-mask");
  sel.textContent = "";
  for (const m of stampMasks) sel.append(new Option(m.split("/").pop().replace(/_STAMP\.texture$/i, "").replace(/\.texture$/, ""), m));
  const layers = biomeLayers.map((l, i) => new Option(`${i}: ${(l.name || "").replace(/.*terrainLayers_/, "layer ")} – ${(l.Albedo || "").split("/").pop().replace(/_ALB\.texture$/i, "")}`, i));
  for (const id of ["#st-r", "#st-g", "#st-b"]) {
    const s = $(id), keep = s.value;
    s.textContent = "";
    layers.forEach((o) => s.append(new Option(o.text, o.value)));
    s.append(new Option("– no layer (paints nothing)", 4294967295));  // as the game's own stamps leave a channel empty
    if (keep !== "") s.value = keep;
  }
}
let stampOn = false, stampStroke = null;
function toggleStampBrush() {
  stampOn = !stampOn;
  $("#st-brush").classList.toggle("active", stampOn);
  setStatus(stampOn ? "Ground brush: click or drag to stamp (Esc ends it)" : "Ground brush off");
}
async function placeStamp(at, yaw = null) {
  const size = Math.max(2, +$("#st-size").value || 20), strength = Math.max(0, Math.min(1, +$("#st-strength").value || 0.6));
  const biomeName = (doc.biomeFilename || "").split("/").pop().replace(/\.json$/, "");
  const name = `stamp_${Date.now() % 100000}_${Math.floor(Math.random() * 1000)}`;
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw !== null ? yaw : $("#st-rot").checked ? Math.random() * Math.PI * 2 : 0);
  const ent = { type: "Entity", name, id: newId(), components: [
    { type: "TransformDefinitionComponent", name: `${name}_TransformDefinitionComponent`, position: { x: at.x, y: 0, z: at.z },
      orientation: { x: q.x, y: q.y, z: q.z, w: q.w }, scale: { x: size, y: 80, z: size }, inheritOnlyPosition: false },
    { type: "TerrainStampDefinitionComponent", name: `${name}_TerrainStampDefinition`, mask: $("#st-mask").value,
      stomp: strength, stompG: strength, stompB: strength, snapOptions: 7, biomeName,
      layerIndexR: +$("#st-r").value || 0, layerIndexG: +$("#st-g").value || 0, layerIndexB: +$("#st-b").value || 0 },
  ] };
  doc.entities.push(ent);
  return addObjectFor(ent);
}
renderer.domElement.addEventListener("pointerdown", (e) => {
  if (!stampOn || e.button !== 0 || tool !== "objects") return;
  e.stopImmediatePropagation();
  if (!doc || !cursorGround || !$("#st-mask").value) return setStatus("Open a map and choose a mask first");
  beginEdit();
  stampStroke = { last: null, made: [] };
  orbit.enabled = false;
}, true);
renderer.domElement.addEventListener("pointermove", async () => {
  const s = stampStroke;  // the stroke may end (pointerup) while the stamp is placed
  if (!s || !cursorGround) return;
  const spacing = Math.max(2, (+$("#st-size").value || 20) * 0.6);
  if (s.last && s.last.distanceTo(cursorGround) < spacing) return;
  s.last = cursorGround.clone();
  s.made.push(await placeStamp(cursorGround.clone()));
});
renderer.domElement.addEventListener("pointerup", (e) => { if (stampOn) e.stopImmediatePropagation(); }, true);
window.addEventListener("pointerup", async () => {
  if (!stampStroke) return;
  const s = stampStroke;
  stampStroke = null;
  orbit.enabled = true;
  if (!s.last && cursorGround) s.made.push(await placeStamp(cursorGround.clone()));
  if (!s.made.length) { undoStack.pop(); return; }
  markDirty();
  setStatus(`${s.made.length} ground stamp(s) placed`);
});
$("#st-brush").addEventListener("click", toggleStampBrush);
$("#st-box").addEventListener("toggle", () => { if ($("#st-box").open) loadStampMasks(); });

// ---------- loot: treasure classes (chests, bosses, monsters) ----------
let lootName = null;
async function lootSearch() {
  const list = await (await fetch(api("loot", { q: $("#lt-q").value }))).json();
  const ul = $("#lt-list");
  ul.textContent = "";
  for (const n of list) {
    const li = document.createElement("li");
    li.textContent = n;
    li.classList.toggle("active", n === lootName);
    li.onclick = () => lootOpen(n);
    ul.append(li);
  }
}
async function lootOpen(name) {
  lootName = name;
  const r = await (await fetch(api("loot", { name }))).json();
  if (r.error) return setStatus(r.error);
  document.querySelectorAll("#lt-list li").forEach((li) => li.classList.toggle("active", li.textContent === name));
  const f = r.fields, box = $("#lt-form");
  const num = (k, label, title) => `<label title="${title || ""}">${label} <input data-tc="${k}" value="${f[k] || ""}"></label>`;
  let html = `<h4><span translate="no">${name}</span>${r.changed ? ` <span class="changed">(changed)</span>` : ""}</h4><div class="tc-grid">` +
    num("Picks", "Picks", "How many times the list is drawn (negative: every entry its Prob times)") + num("NoDrop", "Nothing (weight)") +
    num("Unique", "Unique (per mille)") + num("Set", "Set (per mille)") + num("Rare", "Rare (per mille)") + num("Magic", "Magic (per mille)") + "</div>" +
    `<table class="act-table"><tr><th>Entry (treasure class or item code)</th><th>Weight</th></tr>`;
  for (let i = 1; i <= 10; i++) html += `<tr><td><input data-tc="Item${i}" list="tc-names" value="${f["Item" + i] || ""}"></td><td><input data-tc="Prob${i}" value="${f["Prob" + i] || ""}"></td></tr>`;
  box.innerHTML = html + "</table>";
  $("#lt-save").disabled = $("#lt-reset").disabled = false;
}
$("#lt-q").addEventListener("input", () => { clearTimeout(lootSearch.t); lootSearch.t = setTimeout(lootSearch, 250); });
$("#lt-save").addEventListener("click", async () => {
  const fields = Object.fromEntries([...document.querySelectorAll("[data-tc]")].map((i) => [i.dataset.tc, i.value]));
  const r = await postJSON("loot", {}, { name: lootName, fields });
  setStatus(r.ok ? `Loot ${lootName} saved; it goes into the mod with the export` : `Not saved: ${r.data.error}`);
  if (r.ok) lootOpen(lootName);
});
$("#lt-reset").addEventListener("click", async () => {
  if (!confirm(`Put ${lootName} back as in the game?`)) return;
  await postJSON("loot", {}, { name: lootName, reset: true });
  lootOpen(lootName);
});
$("#btn-loot").addEventListener("click", async () => {
  $("#loot-dialog").classList.remove("hidden");
  if (!$("#tc-names").options.length) {
    const all = await (await fetch(api("loot", { q: "" }))).json();
    $("#tc-names").innerHTML = all.map((n) => `<option value="${n.replace(/"/g, "&quot;")}">`).join("");
  }
  if (!$("#lt-q").value) $("#lt-q").value = "Chest";
  lootSearch();
});
$("#lt-close").addEventListener("click", () => $("#loot-dialog").classList.add("hidden"));

// ---------- panels: drag the left and right panel wider or narrower ----------
const PANEL_DEFAULT = { left: 300, right: 280 };
function setPanelWidth(side, w, keep = true) {
  if (keep) localStorage.setItem("panel-" + side, Math.round(w));  // the wish; small windows only show less
  // the 3D view keeps at least 360 pixels between the panels
  const other = $("#" + (side === "left" ? "right" : "left")).getBoundingClientRect().width || 0;
  const max = Math.max(200, Math.floor(Math.min(innerWidth * 0.45, innerWidth - other - 360 - 14)));
  w = Math.max(200, Math.min(max, Math.round(w)));
  $("#" + side).style.width = w + "px";
  // the model preview grows with the panel
  if (side === "left") document.documentElement.style.setProperty("--thumb", w >= 420 ? "60px" : w >= 340 ? "50px" : "40px");
  if (side === "left") $("#preview").style.height = Math.round(Math.min(480, innerHeight * 0.32, Math.max(180, w * 0.72))) + "px";
  resize();
}
for (const side of ["left", "right"]) {
  const saved = +localStorage.getItem("panel-" + side);
  setPanelWidth(side, saved || PANEL_DEFAULT[side], false);
}
document.querySelectorAll(".splitter").forEach((sp) => {
  const side = sp.dataset.side;
  sp.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { sp.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    sp.classList.add("dragging");
    const startX = e.clientX, startW = $("#" + side).getBoundingClientRect().width;
    const move = (ev) => setPanelWidth(side, side === "left" ? startW + (ev.clientX - startX) : startW - (ev.clientX - startX));
    const up = () => { sp.classList.remove("dragging"); sp.removeEventListener("pointermove", move); sp.removeEventListener("pointerup", up); };
    sp.addEventListener("pointermove", move);
    sp.addEventListener("pointerup", up);
  });
  sp.addEventListener("dblclick", () => setPanelWidth(side, PANEL_DEFAULT[side]));
});
window.addEventListener("resize", () => { for (const side of ["left", "right"]) setPanelWidth(side, +localStorage.getItem("panel-" + side) || PANEL_DEFAULT[side], false); });

// ---------- toolbar: the View menu ----------
$("#btn-view").addEventListener("click", (e) => { e.stopPropagation(); $("#view-pop").classList.toggle("hidden"); });
window.addEventListener("pointerdown", (e) => { if (!e.target.closest(".tb-menu")) $("#view-pop").classList.add("hidden"); }, true);

