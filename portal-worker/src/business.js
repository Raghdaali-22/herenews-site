// What a business owner may change in their own listing, and how a change is
// checked before it is saved. Anything not listed here (name, tier, billing,
// category, tags, offers, "show on the site") stays editor-only.
import yaml from "js-yaml";
import { HttpError } from "./util.js";

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const TEXT_FIELDS = { description: 400, address: 200, phone: 40, hours: 600 };
export const URL_FIELDS = ["website", "booking_url", "menu_url", "instagram", "facebook", "tiktok", "youtube", "x", "linkedin", "yelp"];
export const LIMITS = {
  body: 6000, highlights: 12, highlight: 90, hoursRows: 14,
  gallery: 12, menuFiles: 10, menuSections: 40, menuItems: 300,
  itemName: 120, itemPrice: 30, itemDesc: 300, sectionName: 80, scanText: 20000,
};

export function fileFor(slug) {
  if (!SLUG_RE.test(slug)) throw new HttpError(400, "Unknown business.");
  return `content/businesses/${slug}.md`;
}
export function uploadsDir(slug) {
  return `assets/uploads/businesses/${slug}`;
}

// Front matter + body.
export function parseListing(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new HttpError(500, "This listing's file isn't in the expected format.");
  const data = yaml.load(m[1]) || {};
  return { data, body: m[2].replace(/^\s+/, "").replace(/\s+$/, "") };
}

export function serializeListing(data, body) {
  const fm = yaml.dump(data, { lineWidth: -1, noRefs: true, quotingType: '"', forceQuotes: true, flowLevel: 1 });
  return `---\n${fm}---\n${body ? body.trim() + "\n" : ""}`;
}

// Owners may sign in to listings on a paid tier that are shown on the site.
export function portalAllowed(data) {
  const tier = String(data.tier || "listing");
  return tier !== "free" && data.active !== false;
}

// What the portal shows the owner.
// Restaurants and cafés get a menu; every other business gets the same
// section for flyers, weekly ads and coupon books.
export const FOOD_TYPES = ["Restaurants & Cafés"];
export function isFood(data) {
  return FOOD_TYPES.includes(String((data && data.business_type) || ""));
}

export function editableView(slug, data, body) {
  const out = { slug, title: data.title || slug, tier: data.tier || "listing", body: body || "" };
  out.business_type = data.business_type || "";
  out.food = isFood(data);
  for (const k of Object.keys(TEXT_FIELDS)) out[k] = data[k] || "";
  for (const k of URL_FIELDS) out[k] = data[k] || "";
  out.highlights = list(data.highlights).map(String);
  out.opening_hours = list(data.opening_hours);
  out.logo = data.logo || "";
  out.image = data.image || "";
  out.gallery = list(data.gallery);
  out.menu = list(data.menu).map((s) => {
    const sec = { ...s };
    if (sec.valid_until) sec.valid_until = dayString(sec.valid_until);
    else delete sec.valid_until;
    return sec;
  });
  out.menu_files = list(data.menu_files);
  out.menu_scans = list(data.menu_scans);
  // Read-only details the owner can't change, so the portal can preview the
  // listing exactly as the site shows it.
  const o = data.offer && typeof data.offer === "object" ? data.offer : null;
  out.display = {
    location: data.location || "", price_level: data.price_level || "", service_area: data.service_area || "",
    vibes: list(data.vibes).map(String), activities: list(data.activities).map(String),
    amenities: list(data.amenities).map(String), languages: list(data.languages).map(String),
    offer: o && o.title ? { title: String(o.title), code: String(o.code || ""), terms: String(o.terms || ""), valid_until: o.valid_until instanceof Date ? o.valid_until.toISOString().slice(0, 10) : String(o.valid_until || "") } : null,
  };
  return out;
}

function list(v) {
  return Array.isArray(v) ? v : v == null || v === "" ? [] : [v];
}

function str(v, max, label) {
  if (v == null) return "";
  if (typeof v !== "string" && typeof v !== "number") throw new HttpError(400, `${label} must be text.`);
  const s = String(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (s.length > max) throw new HttpError(400, `${label} is too long (at most ${max} characters).`);
  return s;
}

function url(v, label) {
  const s = str(v, 400, label);
  if (!s) return "";
  let u;
  try { u = new URL(s); } catch { throw new HttpError(400, `${label} must be a full web address starting with https://`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new HttpError(400, `${label} must start with https://`);
  if (/[\s"<>]/.test(s)) throw new HttpError(400, `${label} isn't a valid web address.`);
  return s;
}

// The page body is rendered as Markdown with HTML allowed, so turn any HTML an
// owner types into plain text.
function safeMarkdown(v) {
  return str(v, LIMITS.body, "About your business").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function time(v, label) {
  const s = str(v, 5, label);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s) && s !== "24:00") throw new HttpError(400, `${label} must be a time like 09:30.`);
  return s;
}

// An image or file path must be one of this business's own uploads, or the
// value the listing already had (e.g. a logo the editor added).
function ownPath(v, slug, current, label) {
  const s = str(v, 300, label);
  if (!s) return "";
  const prefix = `/${uploadsDir(slug)}/`;
  const already = list(current).includes(s);
  if (!already && (!s.startsWith(prefix) || s.includes("..") || !/^[\w./-]+$/.test(s))) {
    throw new HttpError(400, `${label}: please upload the file through the portal.`);
  }
  return s;
}

// Checks the owner's changes and returns the fields to write.
export function cleanChanges(input, slug, current) {
  if (!input || typeof input !== "object") throw new HttpError(400, "Nothing to save.");
  const out = {};
  const labels = { description: "Short description", address: "Address", phone: "Phone", hours: "Hours note" };
  for (const [k, max] of Object.entries(TEXT_FIELDS)) if (k in input) out[k] = str(input[k], max, labels[k]);
  for (const k of URL_FIELDS) if (k in input) out[k] = url(input[k], k.replace("_url", "").replace("_", " "));
  if ("body" in input) out.body = safeMarkdown(input.body);

  if ("highlights" in input) {
    const h = list(input.highlights).map((x) => str(x, LIMITS.highlight, "Highlight")).filter(Boolean);
    if (h.length > LIMITS.highlights) throw new HttpError(400, `At most ${LIMITS.highlights} highlights.`);
    out.highlights = h;
  }

  if ("opening_hours" in input) {
    const rows = list(input.opening_hours);
    if (rows.length > LIMITS.hoursRows) throw new HttpError(400, "Too many rows of hours.");
    out.opening_hours = rows.map((r) => {
      const days = list(r && r.days).map(String).filter((d) => DAYS.includes(d));
      if (!days.length) throw new HttpError(400, "Each row of hours needs at least one day.");
      return { days: DAYS.filter((d) => days.includes(d)), open: time(r.open, "Opening time"), close: time(r.close, "Closing time") };
    });
  }

  for (const k of ["logo", "image"]) if (k in input) out[k] = ownPath(input[k], slug, current[k], k === "logo" ? "Logo" : "Cover photo");
  if ("gallery" in input) {
    const g = list(input.gallery).map((p) => ownPath(p, slug, current.gallery, "Photo")).filter(Boolean);
    if (g.length > LIMITS.gallery) throw new HttpError(400, `At most ${LIMITS.gallery} photos.`);
    out.gallery = g;
  }
  if ("menu_files" in input) {
    const f = list(input.menu_files).map((p) => ownPath(p, slug, current.menu_files, "Menu file")).filter(Boolean);
    if (f.length > LIMITS.menuFiles) throw new HttpError(400, `At most ${LIMITS.menuFiles} menu files.`);
    out.menu_files = f;
  }

  if ("menu" in input) {
    const secs = list(input.menu);
    if (secs.length > LIMITS.menuSections) throw new HttpError(400, "Too many menu sections.");
    let count = 0;
    out.menu = secs.map((s) => {
      const items = list(s && s.items).map((it) => {
        const item = { name: str(it && it.name, LIMITS.itemName, "Menu item name") };
        const price = str(it && it.price, LIMITS.itemPrice, "Menu item price");
        const description = str(it && it.description, LIMITS.itemDesc, "Menu item description");
        if (price) item.price = price;
        if (description) item.description = description;
        return item;
      }).filter((it) => it.name);
      count += items.length;
      const sec = { section: str(s && s.section, LIMITS.sectionName, "Menu section name"), items };
      const until = dayString(s && s.valid_until);
      if (until) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(until))) throw new HttpError(400, "Use a real date for \u201cValid until\u201d.");
        sec.valid_until = until;
      }
      return sec;
    }).filter((s) => s.items.length || s.section);
    if (count > LIMITS.menuItems) throw new HttpError(400, `At most ${LIMITS.menuItems} items in the menu.`);
  }

  // Text read from uploaded menus; only kept for files that are still listed.
  if ("menu_scans" in input) {
    const files = out.menu_files || list(current.menu_files);
    out.menu_scans = list(input.menu_scans)
      .filter((s) => s && files.includes(s.file))
      .map((s) => ({ file: s.file, text: str(s.text, LIMITS.scanText, "Menu text"), text_ar: str(s.text_ar, LIMITS.scanText, "Arabic menu text") }));
  }
  return out;
}

// A date as YYYY-MM-DD (YAML may have read it as a Date).
function dayString(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  return typeof v === "string" ? v.trim().slice(0, 10) : "";
}

// Plain text of a typed menu, for search.
export function menuPlainText(menu) {
  return list(menu).map((s) => [s.section, ...list(s.items).map((i) => [i.name, i.description].filter(Boolean).join(" "))].filter(Boolean).join("\n")).join("\n").trim();
}

// Applies cleaned changes; empty values remove the field.
export function applyChanges(data, body, changes) {
  const next = { ...data };
  let nextBody = body;
  for (const [k, v] of Object.entries(changes)) {
    if (k === "body") { nextBody = v; continue; }
    const empty = v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) delete next[k]; else next[k] = v;
  }
  return { data: next, body: nextBody };
}
