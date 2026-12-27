// Reads and writes files in the site's GitHub repository.
// The token stays on the server; owners never see it.
import { b64FromText, textFromB64, HttpError } from "./util.js";

const COMMITTER = { name: "Here News business portal", email: "portal@herenews.net" };

function api(env) {
  return (env.GITHUB_API || "https://api.github.com").replace(/\/$/, "");
}

async function gh(env, path, init = {}) {
  const res = await fetch(`${api(env)}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "user-agent": "herenews-portal",
      "x-github-api-version": "2022-11-28",
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
  });
  return res;
}

function contentsPath(env, file) {
  const enc = file.split("/").map(encodeURIComponent).join("/");
  return `/repos/${env.REPO}/contents/${enc}`;
}

// Returns { text, sha } or null when the file (or the branch) doesn't exist.
export async function readFile(env, file, branch = env.BRANCH || "main") {
  const res = await gh(env, `${contentsPath(env, file)}?ref=${encodeURIComponent(branch)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new HttpError(502, `Couldn't read from GitHub (${res.status}).`);
  const data = await res.json();
  return { text: textFromB64(data.content || ""), sha: data.sha };
}

// Writes a text file. `sha` must be the version that was read, so two saves
// can't overwrite each other silently.
export async function writeText(env, file, text, sha, message, branch) {
  return writeB64(env, file, b64FromText(text), sha, message, branch);
}

export async function writeB64(env, file, b64, sha, message, branch = env.BRANCH || "main") {
  const body = { message, content: b64, branch, committer: COMMITTER };
  if (sha) body.sha = sha;
  const res = await gh(env, contentsPath(env, file), { method: "PUT", body: JSON.stringify(body) });
  if (res.status === 409 || res.status === 422) {
    throw new HttpError(409, "This listing was changed somewhere else in the meantime. Reload the page and try again.");
  }
  if (!res.ok) throw new HttpError(502, `Couldn't save to GitHub (${res.status}).`);
  const data = await res.json();
  return { sha: data.content && data.content.sha };
}
