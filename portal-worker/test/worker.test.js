// Runs the portal Worker against fake GitHub, email and Claude services and
// checks that an owner can only ever see and change their own listing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ORIGIN = "https://herenews.net";
let repo, emails, kvStore, aiCalls, aiPrompts, env;

class MemoryKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, String(v)); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix }) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
}

const listing = (title, extra = "") => `---\ntitle: "${title}"\ntier: "listing"\nbilling: "complimentary"\nactive: true\nbusiness_type: "Restaurants & Cafés"\ndescription: "Old description"\n${extra}---\nOld body.\n`;

beforeEach(() => {
  repo = new Map([
    ["content/businesses/alpha-cafe.md", { text: listing("Alpha Café"), sha: "a1" }],
    ["content/businesses/beta-grill.md", { text: listing("Beta Grill"), sha: "b1" }],
    ["content/businesses/gamma-blinds.md", { text: listing("Gamma Blinds").replace("Restaurants & Cafés", "Home Services"), sha: "g1" }],
    ["content/businesses/free-shop.md", { text: listing("Free Shop").replace('tier: "listing"', 'tier: "free"'), sha: "f1" }],
  ]);
  emails = [];
  aiCalls = 0;
  aiPrompts = [];
  kvStore = new MemoryKV();
  env = {
    PORTAL: kvStore, REPO: "o/r", BRANCH: "main", ALLOWED_ORIGINS: ORIGIN,
    GITHUB_TOKEN: "ghp_test", RESEND_API_KEY: "re_test", ANTHROPIC_API_KEY: "sk-test",
    ADMIN_EMAILS: "staff@herenews.net",
  };
  globalThis.fetch = fakeFetch;
});

let shaN = 0;
async function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = (init.method || (input.method) || "GET").toUpperCase();
  if (url.hostname === "api.github.com") {
    const m = /^\/repos\/o\/r\/contents\/(.+)$/.exec(url.pathname);
    // Files on other branches are stored as "branch:path".
    const ref = method === "GET" ? url.searchParams.get("ref") : JSON.parse(init.body).branch;
    const path = (ref && ref !== "main" ? ref + ":" : "") + decodeURIComponent(m[1]);
    const f = repo.get(path);
    if (method === "GET") {
      if (!f) return new Response("{}", { status: 404 });
      const accept = (init.headers && (init.headers.accept || init.headers.Accept)) || "";
      if (accept.includes("raw")) return new Response(f.bytes || new TextEncoder().encode(f.text));
      return Response.json({ sha: f.sha, content: Buffer.from(f.text).toString("base64") });
    }
    if (method === "PUT") {
      const body = JSON.parse(init.body);
      if (f && body.sha !== f.sha) return new Response("{}", { status: 409 });
      if (!f && body.sha) return new Response("{}", { status: 422 });
      const sha = `s${++shaN}`;
      const buf = Buffer.from(body.content, "base64");
      repo.set(path, { text: buf.toString("utf8"), bytes: new Uint8Array(buf), sha, message: body.message, committer: body.committer });
      return Response.json({ content: { sha } });
    }
  }
  if (url.hostname === "api.resend.com") {
    emails.push(JSON.parse(init.body));
    return Response.json({ id: "e1" });
  }
  if (url.hostname === "api.anthropic.com") {
    aiCalls++;
    const body = JSON.parse(init.body);
    aiPrompts.push(body.messages[0].content.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
    const isTranslate = body.messages[0].content.some((b) => b.type === "text" && b.text.startsWith("Translate"));
    const out = isTranslate
      ? { lines: ["مقبلات", "حمص مع الخبز", "شاورما دجاج"] }
      : { is_menu: true, sections: [{ section: "Mains", section_ar: "أطباق رئيسية", items: [{ name: "Chicken shawarma", name_ar: "شاورما دجاج", price: "$12", description: "With garlic sauce" }] }] };
    return Response.json({ id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } });
  }
  throw new Error(`unexpected fetch ${url}`);
}

function req(method, path, { body, token, raw, type } = {}) {
  const headers = { origin: ORIGIN };
  if (token) headers.authorization = `Bearer ${token}`;
  let b;
  if (raw) { b = raw; headers["content-type"] = type; headers["content-length"] = String(raw.length); }
  else if (body !== undefined) { b = JSON.stringify(body); headers["content-type"] = "application/json"; }
  return worker.fetch(new Request(`https://portal.test${path}`, { method, headers, body: b }), env);
}

async function signIn(email) {
  await req("POST", "/auth/start", { body: { email } });
  const mail = emails.filter((e) => e.to[0] === email).pop();
  assert.ok(mail, `no email sent to ${email}`);
  const code = /(\d{6})/.exec(mail.text)[1];
  const res = await req("POST", "/auth/verify", { body: { email, code } });
  assert.equal(res.status, 200);
  return (await res.json()).token;
}

async function giveAccess(email, slug) {
  const staff = await signIn("staff@herenews.net");
  const res = await req("POST", "/admin/owners", { token: staff, body: { email, slug } });
  assert.equal(res.status, 200);
}

test("unknown emails get the same answer and no email", async () => {
  const res = await req("POST", "/auth/start", { body: { email: "nobody@example.com" } });
  assert.equal(res.status, 200);
  assert.equal(emails.length, 0);
});

test("wrong codes are refused, and a code can't be guessed forever", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  await req("POST", "/auth/start", { body: { email: "owner@alpha.com" } });
  for (let i = 0; i < 5; i++) {
    const r = await req("POST", "/auth/verify", { body: { email: "owner@alpha.com", code: "000000" } });
    assert.equal(r.status, 401);
  }
  const code = /(\d{6})/.exec(emails.pop().text)[1];
  const r = await req("POST", "/auth/verify", { body: { email: "owner@alpha.com", code } });
  assert.equal(r.status, 401, "code should be burned after 5 wrong tries");
});

test("an owner sees and edits only their own business", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");

  const meRes = await (await req("GET", "/me", { token: t })).json();
  assert.deepEqual(meRes.businesses.map((b) => b.slug), ["alpha-cafe"]);

  assert.equal((await req("GET", "/business/alpha-cafe", { token: t })).status, 200);
  assert.equal((await req("GET", "/business/beta-grill", { token: t })).status, 403);
  assert.equal((await req("PUT", "/business/beta-grill", { token: t, body: { changes: { description: "hacked" } } })).status, 403);
  assert.equal((await req("POST", "/business/beta-grill/upload?kind=logo", { token: t, raw: new Uint8Array([0xff, 0xd8, 0xff, 1]), type: "image/jpeg" })).status, 403);
  assert.equal((await req("GET", "/admin/owners", { token: t })).status, 403);
  assert.equal((await req("POST", "/admin/owners", { token: t, body: { email: "owner@alpha.com", slug: "beta-grill" } })).status, 403);
  assert.match(repo.get("content/businesses/beta-grill.md").text, /Old description/);
});

test("saving changes only the allowed fields and keeps the rest", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const { version } = await (await req("GET", "/business/alpha-cafe", { token: t })).json();
  const res = await req("PUT", "/business/alpha-cafe", { token: t, body: { version, changes: {
    description: "Fresh coffee and Lebanese breakfast",
    body: "We bake every morning. <script>alert(1)</script>",
    opening_hours: [{ days: ["Sat", "Mon"], open: "08:00", close: "15:00" }],
    instagram: "https://instagram.com/alphacafe",
    tier: "featured", title: "Hacked", active: false, billing: "paying",
  } } });
  assert.equal(res.status, 200, await res.clone().text());
  const saved = repo.get("content/businesses/alpha-cafe.md");
  assert.match(saved.text, /description: "Fresh coffee and Lebanese breakfast"/);
  assert.match(saved.text, /title: "Alpha Café"/);
  assert.match(saved.text, /tier: "listing"/);
  assert.match(saved.text, /active: true/);
  assert.doesNotMatch(saved.text, /<script>/);
  assert.match(saved.text, /&lt;script&gt;/);
  assert.match(saved.text, /opening_hours: \[\{"days": \["Mon", "Sat"\], "open": "08:00", "close": "15:00"\}\]/);
  assert.equal(saved.message, "Business portal: alpha-cafe updated by its owner");
  assert.doesNotMatch(JSON.stringify(saved.committer) + saved.message, /owner@alpha\.com/, "owner's email must not go into the public repo");
});

test("an owner can't point images at other files or another business", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  for (const logo of ["/assets/uploads/businesses/beta-grill/logo.png", "/assets/uploads/businesses/alpha-cafe/../beta-grill/x.png", "https://evil.example/x.png"]) {
    const r = await req("PUT", "/business/alpha-cafe", { token: t, body: { changes: { logo } } });
    assert.equal(r.status, 400, logo);
  }
  assert.equal((await req("PUT", "/business/alpha-cafe", { token: t, body: { changes: { website: "javascript:alert(1)" } } })).status, 400);
});

test("uploads go to the business's own folder and must be real images", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const fake = await req("POST", "/business/alpha-cafe/upload?kind=gallery", { token: t, raw: new TextEncoder().encode("<html>"), type: "image/png" });
  assert.equal(fake.status, 415);
  const ok = await req("POST", "/business/alpha-cafe/upload?kind=gallery", { token: t, raw: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), type: "image/png" });
  assert.equal(ok.status, 200);
  const { path } = await ok.json();
  assert.match(path, /^\/assets\/uploads\/businesses\/alpha-cafe\/gallery-[a-z0-9]+-[a-f0-9]+\.png$/);
  const save = await req("PUT", "/business/alpha-cafe", { token: t, body: { changes: { gallery: [path] } } });
  assert.equal(save.status, 200);
  assert.match(repo.get("content/businesses/alpha-cafe.md").text, new RegExp(path.replace(/\//g, "\\/")));
});

test("menu uploads are read for search, and typed menus get Arabic search words", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const up = await req("POST", "/business/alpha-cafe/upload?kind=menu", { token: t, raw: new TextEncoder().encode("%PDF-1.4 menu"), type: "application/pdf" });
  assert.equal(up.status, 200);
  const { path } = await up.json();
  const read = await (await req("POST", "/business/alpha-cafe/read-menu", { token: t, body: { file: path } })).json();
  assert.equal(read.is_menu, true);
  assert.match(read.text, /Chicken shawarma/);
  assert.match(read.text_ar, /شاورما دجاج/);
  // Another business's file can't be read.
  assert.equal((await req("POST", "/business/alpha-cafe/read-menu", { token: t, body: { file: "/assets/uploads/businesses/beta-grill/menu.pdf" } })).status, 400);

  const save = await req("PUT", "/business/alpha-cafe", { token: t, body: { changes: {
    menu_files: [path],
    menu_scans: [{ file: path, text: read.text, text_ar: read.text_ar }, { file: "/not/listed.pdf", text: "spam" }],
    menu: [{ section: "Starters", items: [{ name: "Hummus", description: "with bread", price: "$7" }, { name: "Chicken shawarma", price: "$12" }] }],
  } } });
  assert.equal(save.status, 200, await save.clone().text());
  const text = repo.get("content/businesses/alpha-cafe.md").text;
  assert.match(text, /menu_ar: "مقبلات\\nحمص مع الخبز\\nشاورما دجاج"/);
  assert.match(text, /"text_ar": "أطباق رئيسية/);
  assert.doesNotMatch(text, /spam/);
});

test("free listings can't be edited by their owner", async () => {
  await giveAccess("owner@free.com", "free-shop");
  const t = await signIn("owner@free.com");
  const me = await (await req("GET", "/me", { token: t })).json();
  assert.equal(me.businesses[0].allowed, false);
  assert.equal((await req("GET", "/business/free-shop", { token: t })).status, 403);
});

test("removing an owner takes effect straight away", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const staff = await signIn("staff@herenews.net");
  await req("DELETE", "/admin/owners", { token: staff, body: { email: "owner@alpha.com", slug: "alpha-cafe" } });
  assert.equal((await req("GET", "/business/alpha-cafe", { token: t })).status, 403);
});

test("a stale save is refused instead of overwriting", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const { version } = await (await req("GET", "/business/alpha-cafe", { token: t })).json();
  await req("PUT", "/business/alpha-cafe", { token: t, body: { version, changes: { phone: "(703) 555-0100" } } });
  const stale = await req("PUT", "/business/alpha-cafe", { token: t, body: { version, changes: { phone: "(703) 555-0199" } } });
  assert.equal(stale.status, 409);
});

test("requests without a valid sign-in are refused", async () => {
  assert.equal((await req("GET", "/business/alpha-cafe")).status, 401);
  assert.equal((await req("GET", "/business/alpha-cafe", { token: "f".repeat(64) })).status, 401);
});

test("restaurants get a menu; other businesses get flyers and coupons", async () => {
  await giveAccess("owner@alpha.com", "alpha-cafe");
  await giveAccess("owner@gamma.com", "gamma-blinds");
  const a = await signIn("owner@alpha.com");
  const g = await signIn("owner@gamma.com");
  assert.equal((await (await req("GET", "/business/alpha-cafe", { token: a })).json()).business.food, true);
  assert.equal((await (await req("GET", "/business/gamma-blinds", { token: g })).json()).business.food, false);

  for (const [t, slug, word] of [[a, "alpha-cafe", /restaurant or shop menu/], [g, "gamma-blinds", /flyer, weekly ad, coupon book/]]) {
    const up = await (await req("POST", `/business/${slug}/upload?kind=menu`, { token: t, raw: new TextEncoder().encode("%PDF-1.4 x"), type: "application/pdf" })).json();
    aiPrompts = [];
    assert.equal((await req("POST", `/business/${slug}/read-menu`, { token: t, body: { file: up.path } })).status, 200);
    assert.match(aiPrompts[0], word);
  }
});

test("a save also goes into an open editor draft of the same listing, keeping the draft's other edits", async () => {
  // Staff have an unpublished draft with a new phone number and a different description.
  const draftPath = "cms/businesses/alpha-cafe:content/businesses/alpha-cafe.md";
  repo.set(draftPath, { text: listing("Alpha Café", 'phone: "(703) 555-0199"\n').replace("Old description", "Draft description"), sha: "d1" });
  await giveAccess("owner@alpha.com", "alpha-cafe");
  const t = await signIn("owner@alpha.com");
  const res = await req("PUT", "/business/alpha-cafe", { token: t, body: { changes: { description: "Owner's new description", website: "https://alpha.example" }, version: "a1" } });
  assert.equal(res.status, 200);
  const live = repo.get("content/businesses/alpha-cafe.md").text;
  assert.match(live, /Owner's new description/);
  assert.doesNotMatch(live, /555-0199/);
  const draft = repo.get(draftPath);
  assert.match(draft.message, /draft kept in step/);
  assert.match(draft.text, /description: "Owner's new description"/);
  assert.match(draft.text, /website: "https:\/\/alpha.example"/);
  assert.match(draft.text, /phone: "\(703\) 555-0199"/, "the draft's own edits stay");
  // No draft: nothing is created on another branch.
  await giveAccess("owner@beta.com", "beta-grill");
  const t2 = await signIn("owner@beta.com");
  await req("PUT", "/business/beta-grill", { token: t2, body: { changes: { description: "New" }, version: "b1" } });
  assert.ok(![...repo.keys()].some((k) => k.startsWith("cms/businesses/beta-grill")));
});

test("menu sections keep a valid-until date; bad dates and oversized menus are refused", async () => {
  await giveAccess("owner@gamma.com", "gamma-blinds");
  const t = await signIn("owner@gamma.com");
  const menu = [{ section: "Weekly ad", valid_until: "2027-01-05", items: [{ name: "Blinds", price: "20% off" }] }, { section: "Always", valid_until: "", items: [{ name: "Free estimate" }] }];
  const ok = await req("PUT", "/business/gamma-blinds", { token: t, body: { changes: { menu }, version: "g1" } });
  assert.equal(ok.status, 200);
  const saved = (await ok.json()).business.menu;
  assert.equal(saved[0].valid_until, "2027-01-05");
  assert.equal("valid_until" in saved[1], false);
  const v = repo.get("content/businesses/gamma-blinds.md").sha;
  const bad = await req("PUT", "/business/gamma-blinds", { token: t, body: { changes: { menu: [{ section: "X", valid_until: "next week", items: [{ name: "A" }] }] }, version: v } });
  assert.equal(bad.status, 400);
  const big = [{ section: "All", items: Array.from({ length: 301 }, (_, i) => ({ name: `Item ${i}` })) }];
  assert.equal((await req("PUT", "/business/gamma-blinds", { token: t, body: { changes: { menu: big }, version: v } })).status, 400);
});
