// Replace em dashes (—) with plain punctuation, choosing by context:
//   "A — aside — B"        → "A, aside, B"        (a pair: commas)
//   "Call us — (703) 555…" → "Call us: (703) 555…" (before a number, phone, price)
//   "Tonight — Shoppers…"  → "Tonight: Shoppers…" (before a capitalised word)
//   "warm — but windy"     → "warm, but windy"     (anything else: a comma)
//   "**SPRINGFIELD, Va.** — The…" → "**SPRINGFIELD, Va.**: The…" (datelines)
//   a dash that starts a line is dropped
// In Arabic text a comma is "،". Names ("Carpetland — Springfield") use " | ".

const DASH = "\u2014";
const AR = /[\u0600-\u06FF]/;

function comma(before, after) {
  return AR.test(before.slice(-1)) || AR.test(after.charAt(0)) ? "\u060C " : ", ";
}

export function replaceDashes(text, kind = "prose") {
  if (typeof text !== "string" || !text.includes(DASH)) return text;
  if (kind === "name") return text.replace(/\s*\u2014\s*/g, " | ");
  let t = text;
  // Dash starting a line (list items, attributions).
  t = t.replace(/^([ \t]*)\u2014[ \t]*/gm, "$1");
  // Datelines in bold.
  t = t.replace(/(\*\*[^*\n]+\*\*)[ \t]*\u2014[ \t]*/g, "$1: ");
  // Plain datelines: "SPRINGFIELD, Va. — The …".
  t = t.replace(/^([ \t]*[A-Z][A-Z .'-]+(?:,[ \t]*[A-Z][A-Za-z.]*)?)[ \t]*\u2014[ \t]*/gm, "$1: ");
  // Pairs inside one sentence: "A — aside — B".
  t = t.replace(/([^\s\u2014])[ \t]*\u2014[ \t]*([^\u2014.!?\n]{1,140}?)[ \t]*\u2014[ \t]*(?=\S)/g,
    (m, a, mid, offset, whole) => /[,\u060C]/.test(mid)
      // An aside that is itself a list reads better in brackets.
      ? a + " (" + mid.trim() + ") "
      : a + comma(a, mid) + mid + comma(mid, whole.charAt(offset + m.length)));
  // Single dashes.
  t = t.replace(/(\S)?([ \t]*)\u2014([ \t]*\n?[ \t]*)(\S*)/g, (m, a, s1, s2, word, offset, whole) => {
    if (!a) return (s1 || "") + word;                  // nothing before it
    if (!word) return a;                               // dash at the very end
    const gap = /\n/.test(s2) ? s2.replace(/^[ \t]*/, "") : " "; // keep the next line's indent
    // What follows up to the end of the sentence: a list ("since 1967 — sales,
    // design, installation and repair") is introduced with a colon.
    const rest = whole.slice(offset + m.length).split(/[.!?;\n](?:\s|$)/)[0];
    const isList = ((word + rest).match(/[,\u060C]/g) || []).length >= 2;
    if (isList || /^[\d($£€]/.test(word) || /^[A-Z][a-z]/.test(word)) return a + ":" + gap + word;
    return a + (AR.test(a) || AR.test(word.charAt(0)) ? "\u060C" : ",") + gap + word;
  });
  // Tidy ", ," / ": ," left by the rules above.
  return t.replace(/([,:\u060C])\s*([,:\u060C])/g, "$1").replace(/[ \t]+([,:\u060C])/g, "$1");
}
