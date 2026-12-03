// ---------- the chosen model as a see-through ghost at the mouse ----------
// Yo, P places the model chosen in the list right at the mouse. The ghost shows where and how big it
// lands before you press it. Only the view: not in the map, not pickable, gone when the mouse leaves.
let ghost = null, ghostPath = null, ghostLoading = null, mouseInView = false;
const ghostRoot = new THREE.Group();
ghostRoot.name = "place ghost";
scene.add(ghostRoot);

function ghostClear() {
  for (const c of [...ghostRoot.children]) ghostRoot.remove(c);
  ghost = null;
}
async function ghostFor(path) {
  ghostPath = path;
  ghostClear();
  const token = (ghostLoading = {});
  const m = await loadModel(path);
  if (!m || ghostLoading !== token || ghostPath !== path) return;
  ghost = m.clone(true);
  ghost.traverse((o) => {
    if (!o.isMesh) return;
    // own see-through copies of the materials: the placed models keep theirs
    o.material = [].concat(o.material).map((x) => Object.assign(x.clone(), { transparent: true, opacity: 0.45, depthWrite: false }));
    if (o.material.length === 1) o.material = o.material[0];
    o.raycast = () => {};  // never picked
  });
  ghostRoot.add(ghost);
}
function ghostUpdate() {
  const on = options.placeGhost !== false && mouseInView && previewPath && cursorGround && doc && tool === "objects"
    && !brushOn && !gizmo.dragging;
  ghostRoot.visible = !!on;
  if (!on) return;
  if (previewPath !== ghostPath) ghostFor(previewPath);
  ghostRoot.position.set(Math.round(cursorGround.x * 2) / 2, 0, Math.round(cursorGround.z * 2) / 2);  // as P places it
}
renderer.domElement.addEventListener("pointermove", () => { mouseInView = true; ghostUpdate(); });
renderer.domElement.addEventListener("pointerleave", () => { mouseInView = false; ghostUpdate(); });
