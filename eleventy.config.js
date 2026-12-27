const fs = require("fs");
const path = require("path");
const markdownIt = require("markdown-it");
const smart = require("./assets/smart.js");

const md = markdownIt({ html: true });

const KINDS = {
  articles: { label: "Article", labelAr: "مقال" },
  documentaries: { label: "Documentary / Video", labelAr: "فيلم وثائقي / فيديو" },
  audio: { label: "Audio", labelAr: "صوت" }
};

// Labels shown on publication pages. Arabic is used for Arabic-language items.
const LABELS = {
  en: {
    all: "All publications", by: "By", source: "Source", credits: "Credits", tags: "Tags",
    category: "Category", series: "Part of the series", moreInSeries: "More in this series",
    part: "Part", advertisement: "Advertisement", sponsoredBy: "Sponsored by", read: "Read / View →",
    listen: "Listen to this recording", openAudio: "Open audio file ↗", watchVideo: "Watch video ↗"
  },
  ar: {
    all: "كل المنشورات", by: "بقلم", source: "المصدر", credits: "إسهامات", tags: "الوسوم",
    category: "التصنيف", series: "جزء من سلسلة", moreInSeries: "المزيد من هذه السلسلة",
    part: "الجزء", advertisement: "إعلان", sponsoredBy: "برعاية", read: "اقرأ / شاهد ←",
    listen: "استمع إلى التسجيل", openAudio: "افتح الملف الصوتي ↗", watchVideo: "شاهد الفيديو ↗"
  }
};

const AD_PLACEMENTS = ["in-article", "sidebar", "bottom", "listing"];

function slugify(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function kindOf(item) {
  const path = item.inputPath || "";
  if (path.includes("/content/articles/")) return "articles";
  if (path.includes("/content/documentaries/")) return "documentaries";
  if (path.includes("/content/audio/")) return "audio";
  return "";
}

// Matches the editor's "URL name" field. Used where the editor links one
// entry to another (series, sponsor), not for page addresses.
function pubSlug(item) {
  return slugify((item.data && item.data.slug) || item.fileSlug);
}

// Page addresses come from the file name, which the editor keeps unique
// within a collection (a reused "URL name" gets saved as name-1.md), so two
// entries can never claim the same page. preview_path uses {{filename}} to match.
function pageSlug(item) {
  return slugify(item.fileSlug);
}

function pubUrl(item) {
  const kind = kindOf(item);
  return kind ? `/publications/${kind}/${pageSlug(item)}/` : "/";
}

function asList(value) {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).filter(v => v !== null && v !== undefined && v !== "");
}

// ---- Site Settings (editable in the CMS under "Site Settings") ----
function readSettings(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "content", "settings", `${name}.json`), "utf8"));
  } catch {
    return {};
  }
}
const SETTINGS = {
  categories: asList(readSettings("categories").categories),
  locations: asList(readSettings("locations").locations),
  showLocalMenu: readSettings("locations").show_menu === true,
  advertise: readSettings("advertise")
};

// Business directory: paying partners first.
const TIERS = {
  featured: { rank: 0, label: "Featured Partner", partner: true },
  sponsor: { rank: 1, label: "Partner", partner: true },
  listing: { rank: 2, label: "", partner: false },
  free: { rank: 3, label: "", partner: false }
};
function tierOf(data) {
  return TIERS[data && data.tier] || TIERS.listing;
}

function plainText(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function bodyOf(item) {
  let raw = "";
  try { raw = fs.readFileSync(item.inputPath, "utf8").replace(/^---[\s\S]*?\n---\s*/, ""); } catch {}
  const blockText = asList(item.data.blocks)
    .map(b => [b.body, b.text, b.caption, b.title, b.attribution].filter(Boolean).join("\n\n"))
    .join("\n\n");
  return `${raw}\n\n${blockText}`;
}

/*
 * Fill in what the editor left blank, from the article's own words:
 * category (from Site Settings → Categories keywords), location (from the
 * covered cities' names) and the summary (first paragraph). Values the
 * editor chose are never changed. Safe to call more than once.
 */
function enrich(item) {
  const d = item.data;
  if (d.__enriched) return item;
  const body = bodyOf(item);
  const fields = { title: d.title, subtitle: d.subtitle, description: d.description, body };
  if (!d.category) {
    const guess = smart.suggestCategory(fields, SETTINGS.categories);
    if (guess) { d.category = guess.name; d.category_auto = true; }
  }
  if (!d.location) {
    const guess = smart.suggestLocation(fields, SETTINGS.locations);
    if (guess) { d.location = guess.name; d.location_auto = true; }
  }
  if (d.image && !assetExists(d.image)) {
    warnMissing(d.image, item.inputPath);
    d.image = "";
  }
  if (!String(d.description || "").trim()) {
    const first = body.split(/\n\s*\n/).map(plainText).find(p => p.length > 40) || "";
    if (first) d.description = first.length > 220 ? `${first.slice(0, 217).replace(/\s+\S*$/, "")}…` : first;
  }
  d.__enriched = true;
  return item;
}

// Does a site path like "/assets/uploads/x.jpg" exist in the project?
// External links (https://...) are assumed fine.
const missingAssets = new Set();
function assetExists(src) {
  if (!src) return false;
  let p = String(src).replace(/&amp;/g, "&").split(/[?#]/)[0];
  if (/^[a-z]+:\/\//i.test(p) || p.startsWith("//") || p.startsWith("data:")) return true;
  try { p = decodeURI(p); } catch {}
  return fs.existsSync(path.join(__dirname, p.replace(/^\/+/, "")));
}
function warnMissing(src, where) {
  const key = `${src} (${where})`;
  if (!missingAssets.has(key)) {
    missingAssets.add(key);
    console.warn(`[HERE NEWS] Missing image left out: ${key}`);
  }
}

// Pinned items first (by pin position, then newest), then everything else newest first.
function byDisplayOrder(a, b) {
  const pa = a.data.pinned === true;
  const pb = b.data.pinned === true;
  if (pa !== pb) return pa ? -1 : 1;
  if (pa) {
    const oa = Number(a.data.pin_order) || 999;
    const ob = Number(b.data.pin_order) || 999;
    if (oa !== ob) return oa - ob;
  }
  return new Date(b.data.date || 0) - new Date(a.data.date || 0);
}

function langOf(data) {
  const lang = data && data.language;
  return lang === "ar" || lang === "en" ? lang : "bilingual";
}

function currentMenu(menu) {
  return asList(menu).filter(sec => {
    const until = toTime(sec && sec.valid_until);
    return until === null || until + 24 * 3600 * 1000 > Date.now();
  });
}

function toTime(value) {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/*
 * Contextual ad matching. Uses article metadata only (category, tags,
 * language) — no personal tracking.
 *
 * Returns candidates in order of preference. Campaigns that have not started
 * yet are kept so /assets/ads.js can switch them on when their start date
 * arrives; expired ones are dropped at build time.
 */
function adsFor(ads, context, placement, limit) {
  context = context || {};
  if (context.ads === false) return [];
  const now = Date.now();
  const contextTopics = asList(context.topics).map(slugify);
  const contextLang = context.language ? langOf(context) : null;
  const sponsor = context.sponsor ? slugify(context.sponsor) : "";

  const live = asList(ads)
    // id: the file name, unique even if two ads share a "URL name"; slug: for sponsor matching.
    .map(ad => ({ ...ad.data, id: pageSlug(ad), slug: pubSlug(ad) }))
    .filter(ad => ad.active !== false && ad.image && ad.url)
    .filter(ad => assetExists(ad.image) || (warnMissing(ad.image, `ad ${ad.id}`), false))
    .filter(ad => {
      const placements = asList(ad.placements);
      return placements.length === 0 || placements.includes(placement);
    })
    .filter(ad => {
      const end = toTime(ad.end);
      return end === null || end > now;
    });

  let candidates;
  if (sponsor) {
    // Manual sponsor selection overrides automatic matching.
    candidates = live.filter(ad => ad.slug === sponsor || ad.id === sponsor).map(ad => ({ ad, score: 100 }));
  } else {
    candidates = live
      // Area targeting: an ad limited to some areas only runs next to stories
      // from those areas, never on general lists that every reader sees.
      .filter(ad => {
        const areas = asList(ad.locations).map(a => String(a).trim().toLowerCase());
        if (!areas.length) return true;
        return !!context.location && areas.includes(String(context.location).trim().toLowerCase());
      })
      .filter(ad => {
        const langs = asList(ad.languages);
        if (!contextLang || langs.length === 0) return true;
        if (contextLang === "bilingual") return langs.some(l => l === "en" || l === "ar");
        return langs.includes(contextLang);
      })
      .map(ad => {
        const adCategories = asList(ad.categories);
        const adTopics = asList(ad.topics).map(slugify);
        const targeted = adCategories.length > 0 || adTopics.length > 0;
        const categoryMatch = !!context.category && adCategories.includes(context.category);
        const topicMatches = adTopics.filter(t => contextTopics.includes(t)).length;
        // Targeted ads only run next to matching content, or on general listings.
        if (targeted && !context.general && !categoryMatch && topicMatches === 0) return null;
        return { ad, score: (categoryMatch ? 2 : 0) + topicMatches };
      })
      .filter(Boolean);
  }

  return candidates
    .sort((a, b) =>
      (Number(b.ad.priority) || 0) - (Number(a.ad.priority) || 0) ||
      b.score - a.score ||
      (toTime(b.ad.start) || 0) - (toTime(a.ad.start) || 0))
    .slice(0, limit || 5)
    .map(c => c.ad);
}

// Inserts `insert` after the nth top-level paragraph of an HTML fragment.
// Falls back to appending when the text is shorter than that.
function injectAfterParagraph(html, n, insert) {
  html = String(html || "");
  if (!insert || !String(insert).trim()) return html;
  const re = /<(\/?)(p|blockquote|ul|ol|div|figure|table|section|aside|details)\b[^>]*>/gi;
  let depth = 0;
  let count = 0;
  let match;
  while ((match = re.exec(html))) {
    const closing = match[1] === "/";
    const tag = match[2].toLowerCase();
    if (tag === "p") {
      if (closing && depth === 0 && ++count === n) {
        const at = match.index + match[0].length;
        return html.slice(0, at) + insert + html.slice(at);
      }
      continue;
    }
    depth += closing ? -1 : 1;
    if (depth < 0) depth = 0;
  }
  return html + insert;
}

function videoEmbed(value) {
  if (!value) return "";
  try {
    const u = new URL(value);
    const host = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
    if (host === "youtube.com") {
      let id = "";
      if (u.pathname === "/watch") id = u.searchParams.get("v") || "";
      else if (/^\/(shorts|embed|live)\//.test(u.pathname)) id = u.pathname.split("/")[2];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : "";
    }
    if (host === "youtu.be") {
      const id = u.pathname.slice(1);
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : "";
    }
    if (host === "vimeo.com" || host === "player.vimeo.com") {
      const id = (u.pathname.match(/(\d{6,})/) || [])[1];
      return id ? `https://player.vimeo.com/video/${id}` : "";
    }
    return "";
  } catch { return ""; }
}

module.exports = function(eleventyConfig) {
  // The business portal's server lives in its own folder and isn't part of the site.
  eleventyConfig.ignores.add("portal-worker/**");
  eleventyConfig.addPassthroughCopy("admin");
  eleventyConfig.addPassthroughCopy("assets");
  eleventyConfig.addPassthroughCopy("favicon.png");
  eleventyConfig.addPassthroughCopy("CNAME");
  eleventyConfig.addPassthroughCopy("robots.txt");
  // IndexNow key file: proves to Bing & co. that pings for this site come from us.
  eleventyConfig.addPassthroughCopy("b1d17cb8aa035d71d981828fad0e5fa2.txt");
  // Settings the editor preview and the reader's browser also read.
  eleventyConfig.addPassthroughCopy({ "content/settings": "data" });
  eleventyConfig.addGlobalData("settings", SETTINGS);
  eleventyConfig.addGlobalData("advertise", SETTINGS.advertise);
  // Writers with a profile page: bylines link there, and search engines are
  // told it's the same person as the listed profiles (sameAs).
  const AUTHORS = {
    "ali gamal": {
      url: "/about.html",
      sameAs: ["https://www.linkedin.com/in/ali-gamal-journalist/"]
    }
  };
  const authorOf = name => AUTHORS[String(name || "").trim().toLowerCase()] || null;
  eleventyConfig.addFilter("authorUrl", name => (authorOf(name) || {}).url || "");
  eleventyConfig.addFilter("authorSameAs", name => (authorOf(name) || {}).sameAs || []);

  eleventyConfig.addGlobalData("site", { url: "https://herenews.net", name: "Here News" });

  // Browsers keep /assets files for a while, so after an update they could mix
  // new pages with an old stylesheet. Stamp every local .css/.js link with this
  // build's id so each deploy is fetched fresh.
  const ASSET_VERSION = Date.now().toString(36);
  eleventyConfig.addTransform("asset-version", function (content) {
    if (!(this.page.outputPath || "").endsWith(".html")) return content;
    return content.replace(/((?:href|src)=")(\/assets\/[^"?#]+\.(?:css|js))(")/g, "$1$2?v=" + ASSET_VERSION + "$3");
  });
  eleventyConfig.addGlobalData("buildYear", new Date().getFullYear());
  eleventyConfig.addFilter("absoluteUrl", (path, base) => {
    if (!path) return "";
    try { return new URL(path, base || "https://herenews.net").href; } catch { return path; }
  });
  eleventyConfig.addFilter("json", value => JSON.stringify(value === undefined ? null : value).replace(/</g, "\\u003c"));
  eleventyConfig.addFilter("xmlEscape", value => String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  eleventyConfig.addWatchTarget("./assets/");

  const byDateDesc = (a, b) => new Date(b.data.date || 0) - new Date(a.data.date || 0);

  for (const kind of Object.keys(KINDS)) {
    eleventyConfig.addCollection(kind, collection => {
      const items = collection.getFilteredByGlob(`./content/${kind}/*.md`).map(enrich).sort(byDateDesc);
      console.log(`[HERE NEWS] ${kind}: ${items.length} items`, items.map(item => item.inputPath));
      return items;
    });
  }

  const allPublications = collection =>
    collection.getFilteredByGlob(Object.keys(KINDS).map(kind => `./content/${kind}/*.md`)).map(enrich);

  eleventyConfig.addCollection("publications", collection => allPublications(collection).sort(byDisplayOrder));

  eleventyConfig.addCollection("featured", collection =>
    allPublications(collection)
      .filter(item => item.data.featured === true)
      .sort(byDateDesc));

  eleventyConfig.addCollection("series", collection =>
    collection.getFilteredByGlob("./content/series/*.md")
      .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || ""))));

  // Local business directory (Businesses & Sponsors in the editor).
  eleventyConfig.addCollection("businesses", collection =>
    collection.getFilteredByGlob("./content/businesses/*.md")
      .filter(item => item.data.active !== false)
      .map(item => {
        const d = item.data;
        if (!d.location && d.address) {
          const guess = smart.suggestLocation({ title: `${d.address} ${d.address}` }, SETTINGS.locations);
          if (guess) d.location = guess.name;
        }
        for (const key of ["logo", "image"]) {
          if (d[key] && !assetExists(d[key])) { warnMissing(d[key], item.inputPath); d[key] = ""; }
        }
        return item;
      })
      .sort((a, b) => tierOf(a.data).rank - tierOf(b.data).rank ||
        String(a.data.title || "").localeCompare(String(b.data.title || ""))));

  eleventyConfig.addCollection("advertisements", collection =>
    collection.getFilteredByGlob("./content/ads/*.md"));

  // Category and tag landing pages, built from article metadata.
  const taxonomy = (field) => collection => {
    const groups = new Map();
    for (const item of allPublications(collection).sort(byDisplayOrder)) {
      for (const name of asList(item.data[field])) {
        const slug = slugify(name);
        if (!slug) continue;
        if (!groups.has(slug)) groups.set(slug, { name: String(name), slug, items: [] });
        groups.get(slug).items.push(item);
      }
    }
    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  };
  eleventyConfig.addCollection("categoryList", taxonomy("category"));
  eleventyConfig.addCollection("tagList", taxonomy("topics"));

  eleventyConfig.addFilter("shortDate", (value, lang) => {
    if (!value) return "";
    const d = new Date(value);
    const locale = lang === "ar" ? "ar-EG" : "en-US";
    return Number.isNaN(d.getTime()) ? "" : new Intl.DateTimeFormat(locale, {year:"numeric", month:"long", day:"numeric", timeZone:"UTC"}).format(d);
  });
  eleventyConfig.addFilter("isoDate", value => {
    const t = toTime(value);
    return t === null ? "" : new Date(t).toISOString();
  });
  eleventyConfig.addFilter("youtubeEmbed", videoEmbed);
  eleventyConfig.addFilter("videoEmbed", videoEmbed);
  eleventyConfig.addFilter("markdown", value => md.render(String(value || "")));
  eleventyConfig.addFilter("paragraphs", value =>
    String(value || "").split(/\n\s*\n/).map(p => p.trim()).filter(Boolean));
  eleventyConfig.addFilter("taxonomySlug", slugify);
  eleventyConfig.addFilter("asList", asList);
  eleventyConfig.addFilter("head", (items, n) => asList(items).slice(0, n));
  // Plain text of a story (body + content blocks) for the site search index.
  eleventyConfig.addFilter("searchText", item => plainText(bodyOf(item)).slice(0, 6000));
  // What the reader's browser needs to pick their area (assets/local.js):
  // every location, how many published stories it has, and the menu switch.
  eleventyConfig.addFilter("placesData", items => {
    const counts = {};
    for (const item of asList(items)) {
      const key = String(item.data.location || "").trim().toLowerCase();
      if (key) counts[key] = (counts[key] || 0) + 1;
    }
    return {
      show_menu: SETTINGS.showLocalMenu,
      locations: SETTINGS.locations.map(loc => ({ ...loc, stories: counts[String(loc.name || "").trim().toLowerCase()] || 0 }))
    };
  });
  eleventyConfig.addFilter("tierLabel", data => tierOf(data).label);
  eleventyConfig.addFilter("tierRank", data => tierOf(data).rank);
  eleventyConfig.addFilter("isPartner", data => tierOf(data).partner);
  // Restaurants and cafés show a menu; other businesses show offers and coupons.
  eleventyConfig.addFilter("isFoodBusiness", type => type === "Restaurants & Cafés");
  eleventyConfig.addFilter("mapsUrl", (name, address) =>
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([name, address].filter(Boolean).join(", "))}`);
  eleventyConfig.addFilter("telHref", phone => {
    const digits = String(phone || "").replace(/[^0-9+]/g, "");
    return digits ? `tel:${digits}` : "";
  });
  eleventyConfig.addFilter("offerActive", offer => {
    if (!offer || !offer.title) return false;
    const until = toTime(offer.valid_until);
    return until === null || until > Date.now();
  });
  // Menu / offers sections with a "Valid until" date stop showing the day
  // after it (the site rebuilds every night).
  eleventyConfig.addFilter("currentMenu", menu => currentMenu(menu));
  // Pages and coupons of the menu book (assets/menu-book.js groups them the same way in the portal preview).
  // Current deals (reader offer, coupons, weekly ads) and the one label for the card.
  const MenuBook = require("./assets/menu-book.js");
  const dealsOf = d => MenuBook.sortDeals(MenuBook.deals(d.offer, currentMenu(d.menu), d.business_type === "Restaurants & Cafés"));
  eleventyConfig.addFilter("dealsOf", d => dealsOf(d || {}));
  eleventyConfig.addFilter("findCode", text => MenuBook.findCode(text));
  eleventyConfig.addFilter("bestDeal", list => MenuBook.bestDeal(asList(list)));
  eleventyConfig.addFilter("menuBook", (menu, food) => require("./assets/menu-book.js").pack(asList(menu), food !== false));
  eleventyConfig.addFilter("lines", value => String(value || "").split(/\n+/).map(l => l.trim()).filter(Boolean));
  eleventyConfig.addFilter("businessTypes", items => [...new Set(asList(items).map(i => i.data.business_type).filter(Boolean))].sort());
  // Local business search: everything the browser needs to search and
  // filter the directory (assets/directory.js), published as /data/businesses.json.
  const menuSearchText = d => currentMenu(d.menu)
    .map(sec => [sec && sec.section].concat(asList(sec && sec.items).map(i => i && [i.name, i.description].filter(Boolean).join(" "))).filter(Boolean).join("\n"))
    .concat(asList(d.menu_scans).map(m => m && m.text))
    .filter(Boolean).join("\n");
  eleventyConfig.addFilter("businessesData", items => asList(items).map(item => {
    const d = item.data;
    const deals = dealsOf(d);
    return {
      id: pageSlug(item),
      url: `/businesses/${pageSlug(item)}/`,
      name: d.title || "",
      name_ar: d.name_ar || "",
      type: d.business_type || "",
      tier: tierOf(d).rank,
      location: d.location || "",
      address: [d.address, d.service_area].filter(Boolean).join(" · "),
      description: [d.description].concat(asList(d.highlights)).filter(Boolean).join(". "),
      description_ar: d.description_ar || "",
      vibes: asList(d.vibes),
      activities: asList(d.activities),
      amenities: asList(d.amenities),
      languages: asList(d.languages),
      price: d.price_level ? String(d.price_level) : "",
      tags: asList(d.tags),
      hours: asList(d.opening_hours).filter(h => h && h.open && h.close && asList(h.days).length)
        .map(h => ({ days: asList(h.days), open: String(h.open), close: String(h.close) })),
      // Anything on offer right now (reader offer, coupons, a current weekly ad).
      offer: deals.length ? { title: deals.map(x => [x.label, x.title].join(" ")).join(". "), label: MenuBook.bestDeal(deals).label, count: deals.length } : null,
      // Menu words (typed menu + text read from uploaded menus), English and
      // Arabic. Searched, never shown in the directory.
      menu: menuSearchText(d).slice(0, 6000),
      menu_ar: [d.menu_ar].concat(asList(d.menu_scans).map(m => m && m.text_ar)).filter(Boolean).join("\n").slice(0, 6000),
      text: plainText(bodyOf(item)).slice(0, 3000)
    };
  }));
  // Filter choices for the directory: only values some business actually uses.
  eleventyConfig.addFilter("directoryFacets", items => {
    const list = asList(items);
    const used = key => {
      const set = new Set();
      list.forEach(i => asList(i.data[key]).forEach(v => v && set.add(String(v))));
      return set;
    };
    const vocab = readSettings("directory");
    const ordered = (kind, set) => {
      const names = asList(vocab[kind]).map(v => v.name).filter(n => set.has(n));
      const extra = [...set].filter(n => !names.includes(n)).sort();
      return names.concat(extra).map(n => {
        const v = asList(vocab[kind]).find(x => x.name === n);
        return { name: n, name_ar: (v && v.name_ar) || "" };
      });
    };
    return {
      types: ordered("types", used("business_type")),
      areas: [...used("location")].sort(),
      vibes: ordered("vibes", used("vibes")),
      activities: ordered("activities", used("activities")),
      amenities: ordered("amenities", used("amenities")),
      languages: [...used("languages")].sort(),
      prices: [...used("price_level")].sort(),
      hasHours: list.some(i => asList(i.data.opening_hours).length),
      hasOffers: list.some(i => dealsOf(i.data).length)
    };
  });
  eleventyConfig.addFilter("concat", (a, b) => asList(a).concat(asList(b)));
  // "14:30" → "2:30 PM", "09:00" → "9 AM" (US style for the hours table).
  eleventyConfig.addFilter("time12", value => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
    if (!m) return value || "";
    const h = Number(m[1]) % 24, min = m[2];
    const label = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${label}${min === "00" ? "" : ":" + min}\u00a0${h < 12 ? "AM" : "PM"}`;
  });
  eleventyConfig.addFilter("priceLabel", v => v ? "$".repeat(Number(v) || 0) : "");
  eleventyConfig.addFilter("newestFirst", items =>
    asList(items).slice().sort((a, b) => new Date(b.data.date || 0) - new Date(a.data.date || 0)));
  // Items published within the last `hours` hours of this build (Google News sitemaps cover 2 days).
  eleventyConfig.addFilter("publishedWithin", (items, hours) => {
    const since = Date.now() - hours * 3600 * 1000;
    return asList(items).filter(item => {
      const t = toTime(item.data.date);
      return t !== null && t >= since && t <= Date.now() + 3600 * 1000;
    });
  });
  eleventyConfig.addFilter("pubUrl", pubUrl);
  eleventyConfig.addFilter("pubSlug", pubSlug);
  eleventyConfig.addFilter("pageSlug", pageSlug);
  eleventyConfig.addFilter("pubKind", item => kindOf(item));
  eleventyConfig.addFilter("kindLabel", (item, lang) => {
    const kind = KINDS[kindOf(item)];
    if (!kind) return "";
    return lang === "ar" ? kind.labelAr : kind.label;
  });
  eleventyConfig.addFilter("pubKind", item => kindOf(item));
  eleventyConfig.addFilter("pubLang", data => langOf(data));
  eleventyConfig.addFilter("label", (key, lang) => (LABELS[lang === "ar" ? "ar" : "en"][key] || LABELS.en[key] || key));
  eleventyConfig.addFilter("inSeries", (items, seriesSlug) =>
    asList(items)
      .filter(item => seriesSlug && slugify(item.data.series) === slugify(seriesSlug))
      .sort((a, b) => (Number(a.data.series_order) || 0) - (Number(b.data.series_order) || 0) || byDateDesc(b, a)));
  eleventyConfig.addFilter("findSeries", (series, slug) =>
    asList(series).find(s => slug && pubSlug(s) === slugify(slug)));
  eleventyConfig.addFilter("adsFor", (ads, context, placement, limit) => {
    if (!AD_PLACEMENTS.includes(placement)) throw new Error(`Unknown ad placement "${placement}"`);
    return adsFor(ads, context, placement, limit);
  });
  eleventyConfig.addFilter("injectAfterParagraph", injectAfterParagraph);

  // Never publish a broken image: drop <img> tags whose local file is gone
  // (e.g. deleted from the media library while an article still used it).
  eleventyConfig.addTransform("dropMissingImages", function(content) {
    const out = this.page && this.page.outputPath;
    if (!out || !out.endsWith(".html")) return content;
    return content.replace(/<img\b[^>]*?\ssrc="([^"]+)"[^>]*>/g, (tag, src) => {
      if (assetExists(src)) return tag;
      warnMissing(src, this.page.inputPath);
      return "";
    });
  });

  // Let each paragraph, heading and caption pick its own direction so
  // Arabic and English text in the same article both align correctly.
  eleventyConfig.addTransform("bidi", function(content) {
    const out = this.page && this.page.outputPath;
    if (!out || !out.endsWith(".html") || !this.page.url || !(this.page.url === "/" || this.page.url.startsWith("/publications/"))) return content;
    return content.replace(/<(p|h[1-6]|li|blockquote|figcaption|dd|dt)(\s[^>]*)?>/g, (tag, name, attrs = "") =>
      /\sdir=/.test(attrs) ? tag : `<${name} dir="auto"${attrs}>`);
  });

  return { dir: { input: ".", output: "_site", includes: "templates" }, templateFormats: ["md", "njk"], markdownTemplateEngine: "njk", htmlTemplateEngine: "njk" };
};
