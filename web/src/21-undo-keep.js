// ---------- the undo list survives a restart ----------
// Yo, Ctrl+Z used to forget everything when the editor closed. Now the last steps of every map go into
// the browser's IndexedDB (per project and map), with a fingerprint of the map as it was then. Opening
// the map again brings the steps back, but only if the map is still exactly that state (else they'd undo
// into the wrong map). Steps with collision paint are cut off: their tile history lives on the server
// only while it runs.
const UNDO_KEEP = 30;  // steps kept per map
let undoKeepTimer = null;
function undoDb() {
  return new Promise((ok, bad) => {
    const r = indexedDB.open("d2r-editor-undo", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("maps");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}
async function undoStore(mode, fn) {
  const db = await undoDb();
  return new Promise((ok, bad) => {
    const tx = db.transaction("maps", mode);
    const req = fn(tx.objectStore("maps"));
    tx.oncomplete = () => { db.close(); ok(req?.result); };
    tx.onerror = () => { db.close(); bad(tx.error); };
  });
}
// a cheap fingerprint of the map's objects (FNV-1a over their JSON)
function docFingerprint(d) {
  let h = 0x811c9dc5;
  for (const e of d.entities) {
    const s = JSON.stringify(e);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return (h >>> 0).toString(16) + ":" + d.entities.length;
}
const undoKey = (path) => `${window.projectName || ""}|${path}`;

// after every change: keep the list a moment later (not on every single mouse move)
function scheduleUndoKeep() {
  clearTimeout(undoKeepTimer);
  const path = presetPath, d = doc;
  undoKeepTimer = setTimeout(() => {
    if (!d || d !== doc || path !== presetPath) return;
    const steps = undoStack.slice(-UNDO_KEEP);
    undoStore("readwrite", (s) => steps.length ? s.put({ sig: docFingerprint(d), steps }, undoKey(path)) : s.delete(undoKey(path)))
      .catch(() => { /* private mode or a full disk: the undo list just isn't kept */ });
  }, 1500);
}

// when a map is open again: its steps come back if the map is the same as when they were kept
async function restoreUndo(path, d) {
  try {
    const kept = await undoStore("readonly", (s) => s.get(undoKey(path)));
    if (!kept?.steps?.length || d !== doc || path !== presetPath || undoStack.length) return;
    if (kept.sig !== docFingerprint(d)) return;  // the map changed elsewhere: old steps would be wrong
    // only the steps after the last one with collision paint (those need the server's tile history)
    const cut = kept.steps.reduce((k, x, i) => (x.collisionSteps ? i + 1 : k), 0);
    const steps = kept.steps.slice(cut);
    if (!steps.length) return;
    undoStack.push(...steps);
    updateUndoButtons();
    setStatus(`${steps.length} undo step(s) of this map kept from last time (Ctrl+Z)`);
  } catch { /* no IndexedDB: nothing kept */ }
}
