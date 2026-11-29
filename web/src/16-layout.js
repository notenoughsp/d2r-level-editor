// ---------- tidy layout: toolbar menus and foldable side sections ----------
// Menus in the toolbar: a button with data-menu="<id>" opens the panel with that id; a click outside,
// Escape or a button inside closes it again (the View menu has its own handler in 08-options-panels).
const menuButtons = [...document.querySelectorAll("#toolbar [data-menu]")];
function closeMenus(except) {
  for (const b of menuButtons) if (b.dataset.menu !== except) $("#" + b.dataset.menu).classList.add("hidden");
}
for (const b of menuButtons) {
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    closeMenus(b.dataset.menu);
    $("#view-pop").classList.add("hidden");
    $("#" + b.dataset.menu).classList.toggle("hidden");
  });
  // a command in the menu closes it; fields and check boxes leave it open
  $("#" + b.dataset.menu).addEventListener("click", (e) => { if (e.target.closest("button")) closeMenus(); });
}
$("#btn-view").addEventListener("click", () => closeMenus());
$("#view-pop").addEventListener("click", (e) => {
  if (e.target.closest("button") && !e.target.closest("#view-buttons")) $("#view-pop").classList.add("hidden");
});
window.addEventListener("pointerdown", (e) => { if (!e.target.closest(".tb-menu")) closeMenus(); }, true);
window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

// The Snap button says what is set: "Snap 0.5 ▾" or "Snap off ▾".
function updateSnapLabel() {
  const on = $("#snap").checked;
  $("#btn-snap").textContent = `${tr("Snap")} ${on ? $("#snap-t").value : tr("off")} ▾`;
  $("#btn-snap").classList.toggle("active", on);
}
for (const id of ["snap", "snap-t", "snap-r", "snap-s"]) {
  $("#" + id).addEventListener("change", updateSnapLabel);
  $("#" + id).addEventListener("input", updateSnapLabel);
}
updateSnapLabel();

// Side sections fold and remember it.
for (const d of document.querySelectorAll("#right details.side-sec")) {
  const key = "side:" + d.dataset.sec;
  const was = localStorage.getItem(key);
  if (was !== null) d.open = was === "1";
  d.addEventListener("toggle", () => localStorage.setItem(key, d.open ? "1" : "0"));
}
// a selection opens its section, so the properties are never hidden by a folded section
const selectionSection = document.querySelector('#right details[data-sec="selection"]');
new MutationObserver(() => { if (!$("#props").classList.contains("empty")) selectionSection.open = true; })
  .observe($("#props"), { attributes: true, attributeFilter: ["class"] });

// Side panels fold away: the arrow on each splitter, or \ for both (a clean view for pictures).
function setPanelFolded(side, folded) {
  $("#" + side).classList.toggle("folded", folded);
  const sp = document.querySelector(`.splitter[data-side="${side}"]`);
  sp.classList.toggle("folded", folded);
  const btn = sp.querySelector(".fold-btn");
  const pointsLeft = (side === "left") !== folded;
  btn.textContent = pointsLeft ? "‹" : "›";
  btn.title = tr(folded ? "Show the panel (\\ both panels)" : "Fold the panel away (\\ both panels)");
  localStorage.setItem("fold:" + side, folded ? "1" : "0");
}
for (const sp of document.querySelectorAll(".splitter")) {
  const side = sp.dataset.side;
  const btn = document.createElement("button");
  btn.className = "fold-btn";
  btn.addEventListener("pointerdown", (e) => e.stopPropagation());  // a click, not a drag of the splitter
  btn.addEventListener("dblclick", (e) => e.stopPropagation());
  btn.addEventListener("click", () => setPanelFolded(side, !$("#" + side).classList.contains("folded")));
  sp.appendChild(btn);
  setPanelFolded(side, localStorage.getItem("fold:" + side) === "1");
}
window.addEventListener("keydown", (e) => {
  if (e.key !== "\\" || e.ctrlKey || e.altKey || e.metaKey || (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) return;
  const fold = !($("#left").classList.contains("folded") && $("#right").classList.contains("folded"));
  setPanelFolded("left", fold);
  setPanelFolded("right", fold);
});
