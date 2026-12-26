// Business spreadsheet import (Excel .xlsx or .csv) → content/businesses/*.md
//
// Two ways to run it:
//   1. From the editor: Site Settings → "Import businesses" → upload the
//      spreadsheet and publish. The deploy workflow runs this script with no
//      arguments; it reads content/settings/business-import.json, imports the
//      file, deletes the uploaded copy and writes a short result back there.
//   2. By hand: node scripts/import-businesses.mjs <file.xlsx|file.csv>
//        [--existing update|skip] [--billing sheet|complimentary|paying]
//        [--dry-run]
//
// Column headings are the editor's field labels ("Business name", "URL name",
// "Package", "Opening hours", …) or field names (title, slug, tier, …).
// Free-text columns are turned into editor fields where possible:
//   - "Mon–Fri 9:00 AM–5:00 PM; Sat 10 AM–2 PM" → Opening hours rows
//   - vibes / things to do / amenities → the Directory filter words they match
//     (Site Settings → Directory); everything else goes to "What they offer"
//   - "Kingstowne / Alexandria", the address' city → Area (Site Settings → Locations)
//   - "$$" → Price; "Local Listing" or "$5" → Package
// Contact person, contact email, internal notes and similar columns are never
// written: the site's files are public on GitHub.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { replaceDashes } from "./dashes.mjs";

const require = createRequire(import.meta.url);
const matter = require("gray-matter");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const BIZ_DIR = path.join(ROOT, "content/businesses");
const SETTINGS = path.join(ROOT, "content/settings/business-import.json");

// ---------------------------------------------------------------- reading files

// Minimal .xlsx reader: an .xlsx file is a zip of XML files. Reads the first
// worksheet (or the one named "Businesses") as rows of text.
function unzip(buf) {
  const files = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("This doesn't look like an Excel (.xlsx) file.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    files[name] = () => (method === 0 ? data : zlib.inflateRawSync(data)).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const xmlText = s => s
  .replace(/<rPh\b[\s\S]*?<\/rPh>/g, "")
  .replace(/<[^>]+>/g, "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, "&");

function colIndex(ref) {
  const letters = ref.replace(/\d+/g, "");
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

function readXlsx(buf) {
  const files = unzip(buf);
  const shared = [];
  if (files["xl/sharedStrings.xml"]) {
    for (const m of files["xl/sharedStrings.xml"]().matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xmlText(m[1]));
  }
  // Pick the sheet called "Businesses" if there is one, else the first.
  let sheetPath = "xl/worksheets/sheet1.xml";
  if (files["xl/workbook.xml"] && files["xl/_rels/workbook.xml.rels"]) {
    const wb = files["xl/workbook.xml"](), rels = files["xl/_rels/workbook.xml.rels"]();
    const sheets = [...wb.matchAll(/<sheet\b[^>]*name="([^"]*)"[^>]*r:id="([^"]*)"/g)].map(m => ({ name: xmlText(m[1]), id: m[2] }));
    const pick = sheets.find(s => /business/i.test(s.name)) || sheets[0];
    if (pick) {
      const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0]).find(r => r.includes(`Id="${pick.id}"`));
      const target = rel && (rel.match(/Target="([^"]*)"/) || [])[1];
      if (target) sheetPath = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    }
  }
  if (!files[sheetPath]) throw new Error("Couldn't find a worksheet in this Excel file.");
  const rows = [];
  for (const r of files[sheetPath]().matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], inner = c[2] || "";
      const ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
      const type = (attrs.match(/\bt="(\w+)"/) || [])[1];
      let value = "";
      if (type === "s") value = shared[Number((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1])] || "";
      else if (type === "inlineStr") value = xmlText((inner.match(/<is>([\s\S]*?)<\/is>/) || [])[1] || "");
      else value = xmlText((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "");
      row[ref ? colIndex(ref) : row.length] = value;
    }
    rows.push(Array.from(row, v => v || ""));
  }
  return rows;
}

function readCsv(text) {
  text = text.replace(/^\uFEFF/, "");
  const delim = (text.split("\n")[0].match(/;/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? ";" : ",";
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

export function readSpreadsheet(file) {
  const buf = fs.readFileSync(file);
  const isZip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  if (isZip) return readXlsx(buf);
  if (/\.xls$/i.test(file)) throw new Error("Old .xls files aren't supported: save the sheet as .xlsx or .csv.");
  return readCsv(buf.toString("utf8"));
}

// ---------------------------------------------------------------- helpers

const clean = v => String(v == null ? "" : v).replace(/\u00a0/g, " ").trim();
const norm = v => clean(v).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const EMPTY = /^(none|n\/?a|-|—|not supplied.*|tbd|null)$/i;
const blank = v => !clean(v) || EMPTY.test(clean(v));
const slugify = v => clean(v).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return {}; }
}

// "a, b; c" → ["a", "b", "c"], keeping "Licensed, bonded & insured" together
// (a piece that starts with a small letter belongs to the one before).
function splitList(v, keepTogether = true) {
  if (blank(v)) return [];
  const text = clean(v);
  const parts = text.split(text.includes(";") ? /\s*;\s*/ : /\s*,\s*/);
  const out = [];
  parts.forEach(p => {
    p = p.trim();
    if (!p) return;
    if (keepTogether && out.length && /^[a-z]/.test(p) && !text.includes(";")) out[out.length - 1] += ", " + p;
    else out.push(p);
  });
  return out.map(s => s.replace(/^[\s•\-–]+/, "").trim()).filter(Boolean);
}

const uniq = list => [...new Set(list.filter(Boolean))];

// ---------------------------------------------------------------- columns

// Editor field → headings it may appear under (lower case, compared after norm()).
const COLUMNS = {
  title: ["business name", "name", "title"],
  slug: ["url name", "slug"],
  tier: ["package", "tier"],
  active: ["show on the site", "active", "show"],
  billing: ["billing", "charged", "payment"],
  business_type: ["type of business", "business type", "type", "category"],
  description: ["short description", "description"],
  name_ar: ["name in arabic", "arabic name", "name ar"],
  description_ar: ["short description in arabic", "description in arabic", "description ar"],
  body: ["about the business", "about", "body"],
  logo: ["logo"],
  image: ["photo", "image"],
  vibes: ["vibe", "vibes"],
  activities: ["things to do here", "things to do", "activities"],
  amenities: ["amenities", "services", "features"],
  highlights: ["what they offer", "highlights"],
  price_level: ["price", "price level"],
  languages: ["languages spoken", "languages"],
  tags: ["search keywords", "keywords", "tags"],
  address: ["street address", "address"],
  location: ["area", "location", "city"],
  service_area: ["area served", "service area"],
  phone: ["phone", "telephone"],
  website: ["website", "web site", "url"],
  menu_url: ["menu link", "menu"],
  booking_url: ["booking ordering link", "booking link", "ordering link", "booking"],
  instagram: ["instagram"],
  facebook: ["facebook"],
  tiktok: ["tiktok", "tik tok"],
  youtube: ["youtube"],
  x: ["x", "twitter", "x twitter"],
  linkedin: ["linkedin"],
  yelp: ["yelp"],
  opening_hours: ["opening hours", "hours"],
  hours: ["hours note", "hours note optional"],
  offer: ["here news reader offer", "reader offer", "offer"],
  offer_code: ["promo code", "offer code"],
  partner_since: ["partner since"]
};
// Never written to the (public) site files.
const PRIVATE = ["contact person", "contact email", "contact name", "contact phone", "internal notes", "notes", "to confirm", "source file"];

function mapHeadings(header) {
  const map = {}, unknown = [];
  header.forEach((h, i) => {
    const n = norm(h);
    if (!n) return;
    if (PRIVATE.includes(n)) return;
    const field = Object.keys(COLUMNS).find(f => f === n.replace(/ /g, "_") || COLUMNS[f].includes(n));
    if (field && map[field] === undefined) map[field] = i;
    else if (!field) unknown.push(clean(h));
  });
  return { map, unknown };
}

// ---------------------------------------------------------------- vocabularies

function loadVocab() {
  const dir = readJSON(path.join(ROOT, "content/settings/directory.json"));
  const locs = readJSON(path.join(ROOT, "content/settings/locations.json")).locations || [];
  const config = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
  const langLine = (config.match(/name: "languages"\n\s+widget: "select"\n\s+multiple: true\n\s+required: false\n\s+options: \[([^\]]*)\]/) || [])[1] || "";
  const languages = [...langLine.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  return { dir, locs, languages };
}

// Does a sheet value match a Directory entry? Its name, or one of its
// several-word phrases, appears in the value; or the value is one of its words.
function vocabMatch(value, entry) {
  const v = " " + norm(value) + " ";
  const name = norm(entry.name);
  if (v.includes(" " + name + " ")) return true;
  return (entry.words || []).some(w => {
    const nw = norm(w);
    if (!nw) return false;
    // Several-word phrases only: a single word ("parking") says too little
    // to tag a business with "Free parking".
    return nw.includes(" ") && v.includes(" " + nw + " ");
  });
}

function matchType(value, types) {
  if (blank(value)) return "";
  const exact = types.find(t => norm(t.name) === norm(value) || norm(t.name_ar || "") === norm(value));
  if (exact) return exact.name;
  let best = null, score = 0;
  const v = " " + norm(value) + " ";
  types.forEach(t => {
    let s = 0;
    [t.name].concat(t.words || []).forEach(w => {
      norm(w).split(" ").filter(x => x.length > 2 && x !== "and").forEach(part => { if (v.includes(" " + part + " ")) s++; });
    });
    if (s > score) { score = s; best = t; }
  });
  return best ? best.name : "";
}

function matchLocation(text, locs) {
  if (blank(text)) return "";
  const v = " " + norm(text) + " ";
  const hits = [];
  locs.forEach(l => {
    [l.name].concat(l.aliases || []).forEach(n => {
      const nn = norm(n);
      const i = nn ? v.indexOf(" " + nn + " ") : -1;
      if (i >= 0) hits.push({ name: l.name, at: i, len: nn.length });
    });
  });
  if (!hits.length) return "";
  // "HQ Gaithersburg, MD" / "based in X" names the place itself.
  const hq = v.match(/ (?:hq|headquarters|based in|office in) ([\p{L} ]+)/u);
  if (hq) { const h = hits.find(x => (" " + hq[1] + " ").includes(" " + norm(x.name) + " ")); if (h) return h.name; }
  // "Serves Virginia, Maryland & DC": a region list, not a place.
  const regions = (v.match(/ (virginia|maryland|dc|d c|washington) /g) || []).length;
  const pool = regions >= 2 ? hits.filter(x => x.name !== "DC") : hits;
  if (!pool.length) return "";
  pool.sort((a, b) => a.at - b.at || b.len - a.len);
  return pool[0].name;
}

// ---------------------------------------------------------------- hours

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_RE = { mon: 0, monday: 0, tue: 1, tues: 1, tuesday: 1, wed: 2, weds: 2, wednesday: 2, thu: 3, thur: 3, thurs: 3, thursday: 3, fri: 4, friday: 4, sat: 5, saturday: 5, sun: 6, sunday: 6 };

function parseDays(text) {
  const t = text.toLowerCase().replace(/\./g, "").trim();
  if (/^(every ?day|daily|7 days( a week)?|mon\w*\s*[-–—to]+\s*sun\w*)$/.test(t)) return DAYS.slice();
  if (/^weekdays$/.test(t)) return DAYS.slice(0, 5);
  if (/^weekends?$/.test(t)) return DAYS.slice(5);
  const out = [];
  for (const part of t.split(/\s*(?:,|&|\band\b)\s*/)) {
    const range = part.match(/^([a-z]+)\s*(?:-|–|—|to)\s*([a-z]+)$/);
    if (range) {
      const a = DAY_RE[range[1]], b = DAY_RE[range[2]];
      if (a === undefined || b === undefined) return null;
      for (let i = a; ; i = (i + 1) % 7) { out.push(DAYS[i]); if (i === b) break; }
    } else if (DAY_RE[part] !== undefined) out.push(DAYS[DAY_RE[part]]);
    else return null;
  }
  return out.length ? uniq(out) : null;
}

function parseTime(text, fallbackPm) {
  const t = text.toLowerCase().replace(/\./g, "").trim();
  if (t === "noon") return "12:00";
  if (t === "midnight") return "00:00";
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]), min = Number(m[2] || 0);
  const ap = m[3] ? m[3][0] : fallbackPm;
  if (h > 23 || min > 59) return null;
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  return String(h).padStart(2, "0") + ":" + String(min).padStart(2, "0");
}

// "Mon–Thu 2:00 PM–8:00 PM; Fri–Sun 12 PM–8 PM; Sun closed" → rows, or null
// when any part can't be read (then the text goes into the hours note).
export function parseHours(text) {
  if (blank(text)) return null;
  const rows = [];
  for (let seg of clean(text).split(/\s*(?:;|\n|·|\|)\s*/)) {
    if (!seg) continue;
    seg = seg.replace(/^open\s+/i, "");
    if (/^(.+?)\s*:?\s*closed$/i.test(seg)) { if (!parseDays(seg.replace(/\s*:?\s*closed$/i, ""))) return null; continue; }
    const m = seg.match(/^(.+?)[\s:,]+(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?|[ap])?|noon)\s*(?:-|–|—|to)\s*(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?|[ap])?|noon|midnight)$/i);
    if (!m) {
      if (/^(open )?24\s*(hours|\/7)$/i.test(seg)) { rows.push({ days: DAYS.slice(), open: "00:00", close: "23:59" }); continue; }
      return null;
    }
    const days = parseDays(m[1]);
    const closeAp = (m[3].toLowerCase().match(/[ap]/) || [])[0];
    const open = parseTime(m[2], m[2].toLowerCase().match(/[ap]/) ? undefined : closeAp);
    const close = parseTime(m[3], undefined);
    if (!days || !open || !close) return null;
    rows.push({ days, open, close });
  }
  return rows.length ? rows : null;
}

// ---------------------------------------------------------------- one row

const TIER_OF = [
  [/featured|\$?\s*150\b/i, "featured"],
  [/sponsor|partner|\$?\s*50\b/i, "sponsor"],
  [/free/i, "free"],
  [/listing|\$?\s*5\b/i, "listing"]
];

function link(value, kind) {
  const v = clean(value);
  if (blank(v)) return { url: "" };
  if (/^https?:\/\//i.test(v) && !/\s/.test(v)) return { url: v };
  if (kind === "instagram" && /^@?[\w.]+$/.test(v)) return { url: "https://www.instagram.com/" + v.replace(/^@/, "") + "/" };
  if (kind === "tiktok" && /^@?[\w.]+$/.test(v)) return { url: "https://www.tiktok.com/@" + v.replace(/^@/, "") };
  if (kind === "x" && /^@?\w+$/.test(v)) return { url: "https://x.com/" + v.replace(/^@/, "") };
  if (/^(www\.)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(v)) return { url: "https://" + v };
  return { url: "", text: v };
}

function convertRow(cells, map, vocab, opts) {
  const get = f => (map[f] === undefined ? "" : clean(cells[map[f]]));
  const warn = [];
  const d = {};
  const extra = [];   // lines added to "About the business"

  d.title = get("title");
  if (!d.title) return null;
  d.slug = slugify(get("slug") || d.title);

  const tierText = get("tier");
  d.tier = "listing";
  if (tierText) {
    const t = TIER_OF.find(([re]) => re.test(tierText));
    if (t) d.tier = t[1]; else warn.push(`Package "${tierText}" not recognised; set to Local Listing`);
  }
  const act = get("active");
  d.active = !act || !/^(no|n|false|0|hide|hidden)$/i.test(act);

  const billingText = get("billing");
  if (opts.billing === "complimentary" || opts.billing === "paying") d.billing = opts.billing;
  else if (billingText) d.billing = /free|comp|not charged|no charge|waiv/i.test(billingText) ? "complimentary" : "paying";

  const typeText = get("business_type");
  d.business_type = matchType(typeText, vocab.dir.types || []);
  if (typeText && !d.business_type) { d.business_type = "Other"; warn.push(`Type "${typeText}" didn't match a type in Site Settings → Directory; set to Other`); }

  ["description", "name_ar", "description_ar"].forEach(f => { if (!blank(get(f))) d[f] = get(f); });
  if (!blank(get("body"))) d.body = get("body");

  ["logo", "image"].forEach(f => {
    const v = get(f);
    if (blank(v)) return;
    if (/^(https?:\/\/|\/assets\/)\S+\.(jpe?g|png|webp|gif|svg)(\?\S*)?$/i.test(v)) d[f] = v;
    else warn.push(`${f === "logo" ? "Logo" : "Photo"} "${v}" isn't a picture link; add it in the editor`);
  });

  // Vibes, things to do, amenities → Directory words; the rest → "What they offer".
  const kinds = [["vibes", vocab.dir.vibes || []], ["activities", vocab.dir.activities || []], ["amenities", vocab.dir.amenities || []]];
  const picked = { vibes: [], activities: [], amenities: [] };
  const highlights = splitList(get("highlights"));
  const tags = splitList(get("tags").replace(/\s*;\s*/g, ", "), false);
  ["vibes", "activities", "amenities"].forEach(col => {
    splitList(get(col)).forEach(item => {
      let hit = false;
      kinds.forEach(([kind, list]) => list.forEach(entry => {
        if (vocabMatch(item, entry)) { picked[kind].push(entry.name); hit = true; }
      }));
      const exactName = kinds.some(([, list]) => list.some(e => norm(e.name) === norm(item)));
      if (col === "vibes") { if (!hit) tags.push(item); }
      else if (!exactName) highlights.push(item);
    });
  });
  ["vibes", "activities", "amenities"].forEach(k => { if (picked[k].length) d[k] = uniq(picked[k]); });

  const price = get("price_level");
  if (!blank(price)) {
    const m = price.match(/^\s*(\${1,4})(?![\d])/);
    if (m) d.price_level = String(m[1].length);
    else if (/^[1-4]$/.test(price)) d.price_level = price;
    else {
      const amen = (vocab.dir.amenities || []).filter(e => vocabMatch(price, e)).map(e => e.name);
      if (amen.length) d.amenities = uniq((d.amenities || []).concat(amen));
      else highlights.push(price);
    }
  }

  const langs = [];
  splitList(get("languages"), false).forEach(l => {
    const known = vocab.languages.find(x => norm(x) === norm(l));
    if (known) langs.push(known);
    else tags.push(l);
  });
  if (!blank(get("languages")) && !langs.length) warn.push("Languages column had no language names; moved to search keywords");
  if (langs.length) d.languages = uniq(langs);

  if (highlights.length) d.highlights = uniq(highlights.map(h => h.charAt(0).toUpperCase() + h.slice(1))).slice(0, 20);
  if (tags.length) d.tags = uniq(tags.map(t => t.trim())).slice(0, 40);

  // Values that landed in the wrong column (e.g. a row shifted by one).
  const PHONE = /^[+(]?\d[\d\s().\-]{6,}\d(\s*(x|ext\.?)\s*\d+)?$/i;
  const URL = /^(https?:\/\/|www\.)\S+$/i;
  let phone = get("phone"), website = get("website"), areaText = get("location"), address = get("address");
  if (URL.test(phone) && blank(website)) { website = phone; phone = ""; warn.push("Website was in the Phone column; moved"); }
  if (PHONE.test(areaText) && blank(phone)) { phone = areaText; areaText = ""; warn.push("Phone number was in the Area column; moved"); }
  if (!blank(address) && !/\d/.test(address)) { if (blank(areaText)) areaText = address; else areaText = address + " · " + areaText; address = ""; }
  if (!blank(address)) d.address = address;
  const cityFromAddress = (d.address || "").split(",").slice(-2, -1)[0] || "";
  d.location = matchLocation(cityFromAddress, vocab.locs) || matchLocation(areaText, vocab.locs);
  const serviceArea = get("service_area") || areaText;
  if (!blank(serviceArea) && norm(serviceArea) !== norm(d.location)) d.service_area = serviceArea;
  if (!d.location && !blank(areaText)) warn.push(`Area "${areaText}" isn't a city in Site Settings → Locations; left empty`);

  if (!blank(phone)) d.phone = phone;
  const overrides = { website };
  [["website", "Website"], ["menu_url", "Menu"], ["booking_url", "Booking / ordering"], ["instagram", "Instagram"], ["facebook", "Facebook"],
    ["tiktok", "TikTok"], ["youtube", "YouTube"], ["x", "X"], ["linkedin", "LinkedIn"], ["yelp", "Yelp"]].forEach(([f, label]) => {
    const l = link(f in overrides ? overrides[f] : get(f), f);
    if (l.url) d[f] = l.url;
    else if (l.text) extra.push(`**${label}:** ${l.text}`);
  });

  const hoursText = get("opening_hours");
  const rows = parseHours(hoursText);
  const notes = [];
  if (rows) d.opening_hours = rows;
  else if (!blank(hoursText)) notes.push(hoursText);
  if (!blank(get("hours"))) notes.push(get("hours"));
  if (notes.length) d.hours = notes.join("\n");

  const offer = get("offer");
  if (!blank(offer)) {
    if (/\d|%|\bfree\b|\boff\b|discount|\bdeals?\b|\bbogo\b|خصم/i.test(offer)) {
      d.offer = { title: offer };
      if (!blank(get("offer_code"))) d.offer.code = get("offer_code");
    } else {
      extra.push(`**Offer:** ${offer}`);
      warn.push("Reader offer text has no discount in it; added to the description instead");
    }
  }

  const since = get("partner_since");
  if (!blank(since)) {
    const serial = Number(since);
    const date = serial > 20000 && serial < 80000 ? new Date(Date.UTC(1899, 11, 30) + serial * 864e5) : new Date(since);
    if (!isNaN(date)) d.partner_since = date.toISOString().slice(0, 10);
  }

  if (extra.length) d.body = [d.body, ...extra].filter(Boolean).join("\n\n");
  return { data: d, warn };
}

// ---------------------------------------------------------------- writing

const ORDER = ["title", "slug", "tier", "billing", "active", "business_type", "description", "name_ar", "description_ar",
  "logo", "image", "vibes", "activities", "amenities", "highlights", "price_level", "languages", "tags", "address",
  "location", "service_area", "phone", "website", "menu_url", "booking_url", "instagram", "facebook",
  "tiktok", "youtube", "x", "linkedin", "yelp",
  "opening_hours", "hours", "offer", "partner_since"];

// The site doesn't use em dashes: names get " | ", text gets commas/colons.
const NO_DASH = new Set(["slug", "logo", "image", "website", "menu_url", "booking_url", "instagram", "facebook", "tiktok", "youtube", "x", "linkedin", "yelp"]);
function undash(value, key, top) {
  if (typeof value === "string") return NO_DASH.has(key) ? value : replaceDashes(value, top && (key === "title" || key === "name_ar") ? "name" : "prose");
  if (Array.isArray(value)) return value.map(v => undash(v, key, false));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, undash(v, k, false)]));
  return value;
}

function frontMatter(data) {
  data = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, undash(v, k, true)]));
  const keys = ORDER.filter(k => data[k] !== undefined && data[k] !== "").concat(Object.keys(data).filter(k => !ORDER.includes(k) && k !== "body"));
  // JSON is valid YAML, so every value is written as JSON.
  return "---\n" + keys.map(k => `${k}: ${JSON.stringify(data[k])}`).join("\n") + "\n---\n" + (data.body ? data.body.trim() + "\n" : "");
}

export function importFile(file, opts = {}) {
  const existing = opts.existing === "skip" ? "skip" : "update";
  const vocab = loadVocab();
  const rows = readSpreadsheet(file).filter(r => r.some(c => clean(c)));
  if (rows.length < 2) throw new Error("The sheet has no rows under the heading row.");
  const headerAt = rows.findIndex(r => r.some(c => ["business name", "name", "title"].includes(norm(c))));
  if (headerAt < 0) throw new Error('Couldn\'t find a "Business name" column heading.');
  const { map, unknown } = mapHeadings(rows[headerAt]);
  const report = { added: [], updated: [], skipped: [], warnings: [], unknownColumns: unknown };
  const seen = new Set();
  if (!opts.dryRun) fs.mkdirSync(BIZ_DIR, { recursive: true });
  // Businesses already on the site, by name, so a sheet without URL names
  // still updates them instead of adding a second copy.
  const byName = {};
  fs.readdirSync(BIZ_DIR).filter(f => f.endsWith(".md")).forEach(f => {
    try { const t = matter(fs.readFileSync(path.join(BIZ_DIR, f), "utf8")).data.title; if (t) byName[norm(t)] = f.slice(0, -3); } catch (e) {}
  });
  rows.slice(headerAt + 1).forEach((cells, i) => {
    const row = convertRow(cells, map, vocab, opts);
    if (!row) return;
    const { data, warn } = row;
    if (map.slug === undefined || blank(cells[map.slug])) { if (byName[norm(data.title)]) data.slug = byName[norm(data.title)]; }
    if (!data.slug) { report.skipped.push(`${data.title} (no URL name)`); return; }
    if (seen.has(data.slug)) { report.skipped.push(`${data.title} (URL name "${data.slug}" used twice in the sheet)`); return; }
    seen.add(data.slug);
    const target = path.join(BIZ_DIR, data.slug + ".md");
    let out = data;
    if (fs.existsSync(target)) {
      if (existing === "skip") { report.skipped.push(`${data.title} (already listed)`); return; }
      const old = matter(fs.readFileSync(target, "utf8"));
      out = Object.assign({}, old.data, data);
      if (!data.body && old.content.trim()) out.body = old.content;
      report.updated.push(data.title);
    } else report.added.push(data.title);
    warn.forEach(w => report.warnings.push(`${data.title}: ${w}`));
    if (!opts.dryRun) fs.writeFileSync(target, frontMatter(out));
  });
  return report;
}

export function summary(report) {
  const lines = [`${report.added.length} added, ${report.updated.length} updated, ${report.skipped.length} skipped.`];
  if (report.skipped.length) lines.push("Skipped: " + report.skipped.join("; "));
  if (report.unknownColumns.length) lines.push("Columns not used: " + report.unknownColumns.join(", "));
  // Group the same problem across businesses: "No photo: A, B, C".
  const groups = {};
  report.warnings.forEach(w => {
    const [name, ...rest] = w.split(": ");
    const msg = rest.join(": ");
    const key = /^(Logo|Photo) "/.test(msg) ? `${msg.split(" ")[0]} not a picture link (add it in the editor)`
      : /^Area ".*" isn't a city/.test(msg) ? "Area not one of the cities in Site Settings → Locations (left empty)"
      : msg;
    (groups[key] = groups[key] || []).push(name);
  });
  const keys = Object.keys(groups);
  if (keys.length) lines.push("To check:\n" + keys.map(k => `- ${k}: ${groups[k].join("; ")}`).join("\n"));
  return lines.join("\n");
}

// ---------------------------------------------------------------- command line

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };
  const fileArg = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--dry-run"));
  if (fileArg) {
    const report = importFile(fileArg, { existing: flag("existing"), billing: flag("billing"), dryRun: args.includes("--dry-run") });
    console.log(summary(report));
  } else {
    // Editor mode: Site Settings → Import businesses.
    const settings = readJSON(SETTINGS);
    if (!settings.file) { console.log("No spreadsheet waiting to be imported."); process.exit(0); }
    const file = path.join(ROOT, settings.file.replace(/^\/+/, ""));
    const when = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
    let result;
    if (!fs.existsSync(file) || !file.startsWith(path.join(ROOT, "imports") + path.sep)) {
      result = `${when}: the uploaded file wasn't found. Upload it again and publish.`;
    } else {
      try {
        result = `${when} (${path.basename(file)}): ` + summary(importFile(file, { existing: settings.existing, billing: settings.billing }));
      } catch (e) {
        result = `${when} (${path.basename(file)}): import failed: ${e.message}`;
      }
      fs.rmSync(file, { force: true });
    }
    console.log(result);
    settings.file = "";
    settings.last_result = result;
    fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + "\n");
  }
}
