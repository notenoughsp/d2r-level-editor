// UI language: the editor is English only. tr() and locale() stay so the editor's texts and dates
// keep one place for wording and formats.

/** A UI text as shown (English). */
export const tr = (text) => text;

/** Locale for dates and times. */
export const locale = () => "en-GB";

export function initI18n() {
  document.documentElement.lang = "en";
  try { localStorage.removeItem("lang"); } catch { /* storage blocked */ }  // the former language choice
}
