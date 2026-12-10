// ---------- feedback (toolbar button) ----------
// Yo, the way to tell the maker what's busted or what you'd like: a GitHub issue (filled in with the
// editor version, the open map and your text) or a plain mail. No server of our own involved.
const FEEDBACK_ISSUES = "https://github.com/notenoughsp/d2r-level-editor/issues";
const FEEDBACK_MAIL = "orilokos@hotmail.com";
const fbDlg = document.createElement("div");
fbDlg.id = "feedback-dialog";
fbDlg.className = "dialog hidden";
fbDlg.innerHTML = `<div class="dialog-box"><div class="modal-head"><span>Feedback</span></div>
  <div class="dialog-body">
    <p class="fb-lead">I'd love to hear from you: feedback, ideas for new features, bugs you ran into, maps you made
      with the editor, or anything else.</p>
    <textarea id="fb-text" rows="6" placeholder="What's on your mind? (goes into the issue or the mail)" spellcheck="true"></textarea>
    <label class="fb-check"><input type="checkbox" id="fb-info" checked> Add the editor version and the open map (helps with bugs)</label>
    <div class="fb-ways">
      <div><b>GitHub</b> (needs a GitHub account; everyone can see and add to it)<br>
        <a href="${FEEDBACK_ISSUES}" target="_blank" rel="noopener">${FEEDBACK_ISSUES.replace("https://", "")}</a></div>
      <div><b>Mail</b><br><a href="mailto:${FEEDBACK_MAIL}">${FEEDBACK_MAIL}</a>
        <button id="fb-copy" class="link-btn" title="Copy the mail address">copy</button></div>
    </div>
  </div>
  <div class="dialog-foot"><button id="fb-issue" class="primary" title="Opens a new GitHub issue with your text filled in">Open a GitHub issue</button>
    <button id="fb-mail" title="Opens your mail program with your text filled in">Write a mail</button>
    <span class="spacer"></span><button id="fb-close">Close</button></div></div>`;
document.body.append(fbDlg);

const fbBtn = document.createElement("button");
fbBtn.id = "btn-feedback";
fbBtn.className = "tb-icon";
fbBtn.textContent = "Feedback";
fbBtn.title = "Feedback, ideas, bug reports and anything else";
$("#btn-help").before(fbBtn);
fbBtn.addEventListener("click", () => { fbDlg.classList.remove("hidden"); $("#fb-text").focus(); });

async function fbBody() {
  let text = $("#fb-text").value.trim();
  if ($("#fb-info").checked) {
    let version = "?";
    try { version = (await (await fetch(api("version"))).json()).version; } catch { /* offline: no version */ }
    text += `\n\n---\nEditor ${version}` + (presetPath ? ` · map ${presetPath.replace("data/hd/env/preset/", "")}` : "");
  }
  return text.trim();
}
const fbTitle = () => ($("#fb-text").value.trim().split("\n")[0] || "Feedback").slice(0, 80);

$("#fb-issue").addEventListener("click", async () => {
  // a long text would make the address too long for the browser: GitHub then gets the start of it
  const body = (await fbBody()).slice(0, 6000);
  window.open(`${FEEDBACK_ISSUES}/new?${new URLSearchParams({ title: fbTitle(), body })}`, "_blank", "noopener");
});
$("#fb-mail").addEventListener("click", async () => {
  const body = (await fbBody()).slice(0, 1800);  // mail programs take only short links
  location.href = `mailto:${FEEDBACK_MAIL}?subject=${encodeURIComponent("D2R Level Editor: " + fbTitle())}&body=${encodeURIComponent(body)}`;
});
$("#fb-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(FEEDBACK_MAIL); setStatus("Mail address copied"); }
  catch { setStatus(FEEDBACK_MAIL); }
});
$("#fb-close").addEventListener("click", () => fbDlg.classList.add("hidden"));
