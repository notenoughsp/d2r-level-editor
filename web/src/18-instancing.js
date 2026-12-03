// ---------- instanced drawing of repeated models ----------
// Yo, big towns place ~9000 model meshes but only ~1400 different ones, and three.js draws each mesh on
// its own: the frame time went straight into thousands of draw calls (Lut Gholein ~16 fps, busted).
// Every placed model mesh still lives in its entity group, so picking, boxes, moving and undo work like
// before. It just hops onto a layer the cameras don't draw, and one InstancedMesh per geometry + material
// draws all copies in one go, with the meshes' world matrices copied in each frame. Loners stay as they are.
const INST_LAYER = 5;
const instMembers = new Set();   // registered model meshes
let instBatches = [];            // { im, members, mirror }
let instDirty = false, instBuiltAt = 0;
const instRoot = new THREE.Group();
instRoot.name = "instanced models";
scene.add(instRoot);
const INST_FLIP = new THREE.Matrix4().makeScale(-1, 1, 1);  // mirrored meshes: the batch itself gets mirrored
const instTmp = new THREE.Matrix4();

// called for a freshly placed model clone (after freezeParts)
function instRegister(obj) {
  if (options.instancing === false) return;
  obj.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || o.isInstancedMesh || Array.isArray(o.material) || o.morphTargetInfluences) return;
    // see-through stuff (glass, water) needs sorting per copy, which one batch can't do: those draw alone
    if (o.material.transparent) return;
    instMembers.add(o);
    instDirty = true;
  });
}

// 1 = in the scene and it plus all its parents visible, 0 = hidden, -1 = gone from the scene
function instState(o) {
  let vis = true;
  for (let p = o; p; p = p.parent) {
    if (!p.visible) vis = false;
    if (p === scene) return vis ? 1 : 0;
  }
  return -1;
}

function instRebuild() {
  instDirty = false;
  instBuiltAt = performance.now();
  for (const b of instBatches) { instRoot.remove(b.im); b.im.dispose(); }
  instBatches = [];
  const groups = new Map();
  for (const o of instMembers) {
    if (instState(o) < 0) { instMembers.delete(o); o.layers.set(0); continue; }
    o.userData.instMirror = o.matrixWorld.determinant() < 0;
    const key = `${o.geometry.id}|${o.material.id}|${o.userData.instMirror ? 1 : 0}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  for (const members of groups.values()) {
    if (members.length < 2) { members[0].layers.set(0); continue; }
    const im = new THREE.InstancedMesh(members[0].geometry, members[0].material, members.length);
    im.matrixAutoUpdate = false;
    const mirror = members[0].userData.instMirror;
    if (mirror) im.matrix.copy(INST_FLIP);
    im.userData.instanced = true;
    for (const o of members) o.layers.set(INST_LAYER);
    instRoot.add(im);
    instBatches.push({ im, members, mirror });
  }
}

// once per frame, before drawing: world matrices of the whole scene, then the batches
function instSync() {
  scene.updateMatrixWorld();
  // while a map still loads, every finished model would trigger a full rebuild: at most a few per second
  if (instDirty && (loadsPending === 0 || performance.now() - instBuiltAt > 500)) instRebuild();
  for (const b of instBatches) {
    // shadows of the game look are set on the single meshes (17-game-look.js); the batch draws them
    b.im.castShadow = b.members[0].castShadow;
    b.im.receiveShadow = b.members[0].receiveShadow;
    let k = 0;
    for (const o of b.members) {
      const s = instState(o);
      if (s < 0 || (o.matrixWorld.determinant() < 0) !== b.mirror) { instDirty = true; if (s < 0) continue; }
      if (s !== 1) continue;
      b.im.setMatrixAt(k++, b.mirror ? instTmp.multiplyMatrices(INST_FLIP, o.matrixWorld) : o.matrixWorld);
    }
    b.im.count = k;
    b.im.instanceMatrix.needsUpdate = true;
    // bounds of the copies drawn now, so a batch fully out of view is skipped (frustum culling)
    b.im.computeBoundingSphere();
  }
}

// the option off: every mesh drawn on its own again
function instDisable() {
  for (const b of instBatches) { instRoot.remove(b.im); b.im.dispose(); }
  instBatches = [];
  for (const o of instMembers) o.layers.set(0);
  instMembers.clear();
}

// the renderer must not update the world matrices again (instSync did, once per frame)
scene.matrixWorldAutoUpdate = false;
// picking still finds the single meshes on their layer
raycaster.layers.enable(INST_LAYER);
