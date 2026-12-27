// Here News business portal: lets a business owner sign in with their email
// and edit only their own listing. Every request is checked here, on the
// server, so an owner can never read or change another business.
import { json, HttpError, normEmail, sha256, randomToken, randomCode, safeEqual, b64FromBytes } from "./util.js";
import { readFile, writeText, writeB64 } from "./github.js";
import {
  SLUG_RE, fileFor, uploadsDir, parseListing, serializeListing, portalAllowed,
  editableView, cleanChanges, applyChanges, menuPlainText, isFood,
} from "./business.js";
import { readMenu, translateLines } from "./menu-ai.js";

const SESSION_DAYS = 30;
const CODE_MINUTES = 15;
const MAX_UPLOAD = { image: 8 * 1024 * 1024, pdf: 15 * 1024 * 1024 };
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const AI_SCANS_PER_DAY = 40;

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    try {
      const res = await route(request, env);
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err && err.stack || err);
      const message = err instanceof HttpError ? err.message : "Something went wrong. Please try again.";
      return json({ error: message }, status, cors);
    }
  },
};

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "https://herenews.net").split(",").map((s) => s.trim());
  const h = { "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "86400", vary: "origin" };
  if (allowed.includes(origin)) h["access-control-allow-origin"] = origin;
  return h;
}

async function route(request, env) {
  const url = new URL(request.url);
  const p = url.pathname.replace(/\/+$/, "") || "/";
  const m = request.method;

  if (p === "/" && m === "GET") return json({ ok: true, service: "Here News business portal" });
  if (p === "/auth/start" && m === "POST") return authStart(request, env);
  if (p === "/auth/verify" && m === "POST") return authVerify(request, env);

  const user = await requireUser(request, env);
  if (p === "/auth/logout" && m === "POST") return logout(request, env);
  if (p === "/me" && m === "GET") return me(env, user);

  let r;
  if ((r = /^\/business\/([a-z0-9-]+)$/.exec(p))) {
    if (m === "GET") return getBusiness(env, user, r[1]);
    if (m === "PUT") return saveBusiness(request, env, user, r[1]);
  }
  if ((r = /^\/business\/([a-z0-9-]+)\/upload$/.exec(p)) && m === "POST") return upload(request, env, user, r[1]);
  if ((r = /^\/business\/([a-z0-9-]+)\/read-menu$/.exec(p)) && m === "POST") return readMenuFile(request, env, user, r[1]);

  if (p === "/admin/owners") {
    requireAdmin(env, user);
    if (m === "GET") return listOwners(env);
    if (m === "POST") return addOwner(request, env);
    if (m === "DELETE") return removeOwner(request, env);
  }
  throw new HttpError(404, "Not found.");
}

// ---------------- sign-in ----------------

function admins(env) {
  return String(env.ADMIN_EMAILS || "").split(",").map(normEmail).filter(Boolean);
}
function isAdmin(env, email) {
  return admins(env).includes(email);
}
async function ownedSlugs(env, email) {
  const v = await env.PORTAL.get(`owner:${email}`, "json");
  return Array.isArray(v) ? v : [];
}

async function readJson(request, max = 64 * 1024) {
  const len = Number(request.headers.get("content-length") || 0);
  if (len > max) throw new HttpError(413, "That's too much to send at once.");
  try { return await request.json(); } catch { throw new HttpError(400, "Bad request."); }
}

async function bump(env, key, ttl) {
  const n = Number((await env.PORTAL.get(key)) || 0) + 1;
  await env.PORTAL.put(key, String(n), { expirationTtl: ttl });
  return n;
}

async function authStart(request, env) {
  const { email: raw } = await readJson(request);
  const email = normEmail(raw);
  // Same answer whether or not the email is registered, so nobody can probe
  // which businesses have accounts.
  const reply = json({ ok: true, message: "If that email belongs to a business on Here News, a sign-in code is on its way." });
  if (!email) return reply;
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if ((await bump(env, `rl:ip:${ip}`, 3600)) > 30) throw new HttpError(429, "Too many tries. Please wait an hour.");
  if ((await bump(env, `rl:email:${email}`, 3600)) > 5) return reply;
  if (!isAdmin(env, email) && !(await ownedSlugs(env, email)).length) return reply;

  const code = randomCode();
  await env.PORTAL.put(`code:${email}`, JSON.stringify({ hash: await sha256(`${email}:${code}`), tries: 0 }), { expirationTtl: CODE_MINUTES * 60 });
  await sendEmail(env, email, "Your Here News sign-in code",
    `Your Here News business portal sign-in code is ${code}\n\nIt works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
    `<p>Your Here News business portal sign-in code is</p><p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p><p>It works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.</p>`);
  return reply;
}

async function sendEmail(env, to, subject, text, html) {
  if (!env.RESEND_API_KEY) throw new HttpError(503, "Sign-in emails aren't set up yet.");
  const res = await fetch(`${(env.RESEND_API || "https://api.resend.com").replace(/\/$/, "")}/emails`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "Here News <portal@herenews.net>", to: [to], subject, text, html }),
  });
  if (!res.ok) {
    console.error("email failed", res.status, await res.text().catch(() => ""));
    throw new HttpError(502, "We couldn't send the sign-in email. Please try again in a minute.");
  }
}

async function authVerify(request, env) {
  const { email: raw, code } = await readJson(request);
  const email = normEmail(raw);
  const key = `code:${email}`;
  const rec = email && (await env.PORTAL.get(key, "json"));
  const bad = new HttpError(401, "That code isn't right or has expired. Ask for a new one.");
  if (!rec) throw bad;
  if (rec.tries >= 5) { await env.PORTAL.delete(key); throw bad; }
  const ok = safeEqual(rec.hash, await sha256(`${email}:${String(code || "").trim()}`));
  if (!ok) {
    rec.tries += 1;
    await env.PORTAL.put(key, JSON.stringify(rec), { expirationTtl: CODE_MINUTES * 60 });
    throw bad;
  }
  await env.PORTAL.delete(key);
  const token = randomToken();
  await env.PORTAL.put(`sess:${await sha256(token)}`, JSON.stringify({ email }), { expirationTtl: SESSION_DAYS * 86400 });
  return json({ token, email });
}

async function requireUser(request, env) {
  const h = request.headers.get("authorization") || "";
  const token = /^Bearer ([a-f0-9]{64})$/.exec(h);
  if (!token) throw new HttpError(401, "Please sign in.");
  const s = await env.PORTAL.get(`sess:${await sha256(token[1])}`, "json");
  if (!s || !s.email) throw new HttpError(401, "Your sign-in has expired. Please sign in again.");
  return { email: s.email, token: token[1], admin: isAdmin(env, s.email) };
}

async function logout(request, env) {
  const user = await requireUser(request, env);
  await env.PORTAL.delete(`sess:${await sha256(user.token)}`);
  return json({ ok: true });
}

function requireAdmin(env, user) {
  if (!user.admin) throw new HttpError(403, "Only Here News staff can do that.");
}

// The listings this person may edit. Ownership is checked on every request,
// not just at sign-in, so removing an owner takes effect straight away.
async function authorize(env, user, slug) {
  if (!SLUG_RE.test(slug)) throw new HttpError(404, "Unknown business.");
  if (!user.admin && !(await ownedSlugs(env, user.email)).includes(slug)) {
    throw new HttpError(403, "You can only edit your own business.");
  }
  const file = await readFile(env, fileFor(slug));
  if (!file) throw new HttpError(404, "This business isn't on Here News any more.");
  const { data, body } = parseListing(file.text);
  if (!user.admin && !portalAllowed(data)) {
    throw new HttpError(403, "Editing your listing yourself is part of the paid plans. Contact Here News to upgrade.");
  }
  return { file, data, body };
}

async function me(env, user) {
  const slugs = user.admin ? [] : await ownedSlugs(env, user.email);
  const businesses = [];
  for (const slug of slugs) {
    try {
      const f = await readFile(env, fileFor(slug));
      if (!f) continue;
      const { data } = parseListing(f.text);
      businesses.push({ slug, title: data.title || slug, allowed: portalAllowed(data) });
    } catch (e) { if (!(e instanceof HttpError)) throw e; }
  }
  return json({ email: user.email, admin: user.admin, businesses });
}

// ---------------- the listing ----------------

async function getBusiness(env, user, slug) {
  const { file, data, body } = await authorize(env, user, slug);
  return json({ business: editableView(slug, data, body), version: file.sha });
}

async function saveBusiness(request, env, user, slug) {
  const { changes: input, version } = await readJson(request, 256 * 1024);
  const { file, data, body } = await authorize(env, user, slug);
  if (version && version !== file.sha) {
    throw new HttpError(409, "This listing was changed somewhere else in the meantime. Reload the page and try again.");
  }
  const changes = cleanChanges(input, slug, data);

  // Arabic search text for a typed menu (shown nowhere, only searched).
  if ("menu" in changes) {
    const before = menuPlainText(data.menu);
    const after = menuPlainText(changes.menu);
    if (after !== before) {
      changes.menu_ar = "";
      if (after && env.ANTHROPIC_API_KEY) {
        try {
          const lines = after.split("\n").filter(Boolean).slice(0, 600);
          changes.menu_ar = (await translateLines(env, lines)).join("\n");
        } catch (e) {
          console.error("menu translation failed", e && e.message);
          changes.menu_ar = data.menu_ar || "";
        }
      }
    }
  }

  const next = applyChanges(data, body, changes);
  const text = serializeListing(next.data, next.body);
  if (text === file.text) return json({ ok: true, unchanged: true, version: file.sha });
  const saved = await writeText(env, fileFor(slug), text, file.sha, `Business portal: ${slug} updated by its owner`);
  await syncDraft(env, slug, changes);
  return json({ ok: true, version: saved.sha, business: editableView(slug, next.data, next.body) });
}

// The editor (Decap CMS, editorial workflow) keeps each unpublished edit as a
// draft on its own branch, cms/businesses/<slug>, and publishing a draft writes
// the draft's whole file over the live one. So the same changes go into an open
// draft too: the editor shows them, and publishing the draft doesn't undo them.
// Fields the owner didn't touch keep the draft's version.
export function draftBranch(slug) {
  return `cms/businesses/${slug}`;
}

async function syncDraft(env, slug, changes) {
  const branch = draftBranch(slug);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const draft = await readFile(env, fileFor(slug), branch);
      if (!draft) return;
      const { data, body } = parseListing(draft.text);
      const next = applyChanges(data, body, changes);
      const text = serializeListing(next.data, next.body);
      if (text === draft.text) return;
      await writeText(env, fileFor(slug), text, draft.sha, `Business portal: ${slug} updated by its owner (draft kept in step)`, branch);
      return;
    } catch (e) {
      // The live listing is already saved; a draft that can't be updated is
      // logged rather than failing the owner's save.
      if (attempt === 1 || !(e instanceof HttpError && e.status === 409)) {
        console.error("draft sync failed", slug, e && e.message);
        return;
      }
    }
  }
}

// Uploads go to this business's own folder only. The file is sent as raw
// bytes with its type in the Content-Type header.
async function upload(request, env, user, slug) {
  await authorize(env, user, slug);
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  if (!["logo", "image", "gallery", "menu"].includes(kind)) throw new HttpError(400, "Unknown upload.");
  const type = (request.headers.get("content-type") || "").split(";")[0].trim();
  const isPdf = type === "application/pdf";
  if (!IMAGE_TYPES[type] && !(isPdf && kind === "menu")) {
    throw new HttpError(415, kind === "menu" ? "Menus can be JPG, PNG, WebP or PDF files." : "Photos can be JPG, PNG or WebP files.");
  }
  const max = isPdf ? MAX_UPLOAD.pdf : MAX_UPLOAD.image;
  if (Number(request.headers.get("content-length") || 0) > max) throw new HttpError(413, `That file is too big (at most ${max / 1024 / 1024} MB).`);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) throw new HttpError(400, "That file is empty.");
  if (bytes.length > max) throw new HttpError(413, `That file is too big (at most ${max / 1024 / 1024} MB).`);
  if (!sniff(bytes, type)) throw new HttpError(415, "That file doesn't look like the type it says it is.");

  const ext = isPdf ? "pdf" : IMAGE_TYPES[type];
  const name = `${kind}-${Date.now().toString(36)}-${randomToken(3)}.${ext}`;
  const path = `${uploadsDir(slug)}/${name}`;
  await writeB64(env, path, b64FromBytes(bytes), null, `Business portal: ${slug} uploaded a ${kind === "menu" ? "menu" : "photo"}`);
  return json({ ok: true, path: `/${path}`, type });
}

function sniff(b, type) {
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (type === "image/jpeg") return starts(0xff, 0xd8, 0xff);
  if (type === "image/png") return starts(0x89, 0x50, 0x4e, 0x47);
  if (type === "image/webp") return starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  if (type === "application/pdf") return starts(0x25, 0x50, 0x44, 0x46);
  return false;
}

// Reads the text of a menu photo or PDF the owner has just uploaded.
async function readMenuFile(request, env, user, slug) {
  const { data } = await authorize(env, user, slug);
  const { file } = await readJson(request);
  const prefix = `/${uploadsDir(slug)}/`;
  if (typeof file !== "string" || !file.startsWith(prefix) || file.includes("..")) throw new HttpError(400, "Unknown menu file.");
  const day = new Date().toISOString().slice(0, 10);
  if ((await bump(env, `rl:ai:${slug}:${day}`, 86400)) > AI_SCANS_PER_DAY) throw new HttpError(429, "That's a lot of files to read for one day. Please try again tomorrow.");

  // Read the file back from the repository (it was saved by /upload).
  const res = await fetch(`${(env.GITHUB_API || "https://api.github.com").replace(/\/$/, "")}/repos/${env.REPO}/contents/${file.slice(1)}?ref=${encodeURIComponent(env.BRANCH || "main")}`, {
    headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github.raw", "user-agent": "herenews-portal", "x-github-api-version": "2022-11-28" },
  });
  if (!res.ok) throw new HttpError(404, "That menu file wasn't found.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  const ext = file.split(".").pop();
  const type = ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
  const result = await readMenu(env, b64FromBytes(bytes), type, isFood(data));
  return json({ ok: true, file, ...result });
}

// ---------------- staff: who owns which business ----------------

async function listOwners(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.PORTAL.list({ prefix: "owner:", cursor });
    for (const k of page.keys) {
      const slugs = (await env.PORTAL.get(k.name, "json")) || [];
      out.push({ email: k.name.slice(6), businesses: slugs });
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  out.sort((a, b) => a.email.localeCompare(b.email));
  return json({ owners: out });
}

async function addOwner(request, env) {
  const { email: raw, slug } = await readJson(request);
  const email = normEmail(raw);
  if (!email) throw new HttpError(400, "Please enter a valid email address.");
  if (!SLUG_RE.test(String(slug || ""))) throw new HttpError(400, "Please choose a business.");
  const f = await readFile(env, fileFor(slug));
  if (!f) throw new HttpError(404, "That business wasn't found.");
  const slugs = await ownedSlugs(env, email);
  if (!slugs.includes(slug)) slugs.push(slug);
  await env.PORTAL.put(`owner:${email}`, JSON.stringify(slugs));
  return json({ ok: true, email, businesses: slugs });
}

async function removeOwner(request, env) {
  const { email: raw, slug } = await readJson(request);
  const email = normEmail(raw);
  const slugs = (await ownedSlugs(env, email)).filter((s) => s !== slug);
  if (slugs.length) await env.PORTAL.put(`owner:${email}`, JSON.stringify(slugs));
  else await env.PORTAL.delete(`owner:${email}`);
  return json({ ok: true, email, businesses: slugs });
}
