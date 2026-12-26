// Replace em dashes in every story and business (content/**/*.md), front
// matter and text alike. See scripts/dashes.mjs for the rules.
//   node scripts/replace-dashes.mjs [--dry-run]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { replaceDashes } from "./dashes.mjs";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml");
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dry = process.argv.includes("--dry-run");

// Business names get a separator ("Carpetland | Springfield"); links and ids are left alone.
const NAMES = new Set(["title", "name_ar"]);
const SKIP = new Set(["slug", "date", "image", "logo", "file", "url", "video_url", "audio_url", "external_audio_url",
  "website", "menu_url", "booking_url", "instagram", "facebook", "tiktok", "youtube", "x", "linkedin", "yelp", "source_url", "series", "sponsor", "layout", "permalink"]);

function walk(value, key, isBusiness, top = true) {
  if (typeof value === "string") {
    if (SKIP.has(key)) return value;
    return replaceDashes(value, isBusiness && top && NAMES.has(key) ? "name" : "prose");
  }
  if (Array.isArray(value)) return value.map(v => walk(v, key, isBusiness, top));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = walk(v, k, isBusiness, key === "");
    return out;
  }
  return value;
}

const load = s => yaml.load(s, { schema: yaml.CORE_SCHEMA }); // CORE keeps dates as written
let files = 0, dashes = 0;

function fix(file) {
  const text = fs.readFileSync(file, "utf8");
  if (!text.includes("\u2014")) return;
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return;
  const isBusiness = file.includes(`${path.sep}businesses${path.sep}`);
  const fixedData = walk(load(m[1]) || {}, "", isBusiness, false);
  // Keep the file as written where possible: replace in the raw front matter
  // line by line, and rewrite it only if that would read back differently
  // (e.g. a ":" that YAML would misread).
  let key = "";
  let front = m[1].split("\n").map(line => {
    const k = (line.match(/^([a-z_]+):/) || [])[1];
    if (k) key = k;
    if (SKIP.has(key)) return line;
    return replaceDashes(line, isBusiness && NAMES.has(key) ? "name" : "prose");
  }).join("\n");
  let same = false;
  try { same = JSON.stringify(load(front)) === JSON.stringify(fixedData); } catch (e) {}
  if (!same) front = yaml.dump(fixedData, { schema: yaml.CORE_SCHEMA, lineWidth: -1, noRefs: true }).trimEnd();
  if (JSON.stringify(load(front)) !== JSON.stringify(fixedData)) throw new Error("front matter check failed: " + file);
  const out = `---\n${front}\n---\n${replaceDashes(m[2], "prose")}`;
  if (out.includes("\u2014")) console.warn("dash left in", file);
  files++; dashes += (text.match(/\u2014/g) || []).length;
  if (!dry) fs.writeFileSync(file, out);
}

(function each(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) each(p);
    else if (f.endsWith(".md")) fix(p);
  }
})(path.join(ROOT, "content"));
console.log(`${dashes} em dashes replaced in ${files} files${dry ? " (dry run)" : ""}.`);
