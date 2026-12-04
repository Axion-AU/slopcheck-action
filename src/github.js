/* Minimal GitHub REST client for pull-request comments.
 *
 * Hand-written on node:https so the action has zero dependencies. The token is
 * only ever sent to api.github.com, is never logged, and is never written to a
 * file. All other code paths (scanning, rendering) are offline.
 */

import https from "node:https";

const HOST = "api.github.com";
const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 20000;
const MAX_PAGES = 5;
const PER_PAGE = 100;

function request(method, endpoint, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "slopcheck-action",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = https.request(
      { hostname: HOST, port: 443, path: endpoint, method, headers, timeout: TIMEOUT_MS },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          if (text) {
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = null;
            }
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            const message = parsed && parsed.message ? parsed.message : text.slice(0, 200);
            reject(new Error(`GitHub API ${method} ${endpoint} -> ${res.statusCode}: ${message}`));
          }
        });
      }
    );

    req.on("timeout", () => req.destroy(new Error(`GitHub API ${method} ${endpoint} timed out`)));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * A comment we are allowed to overwrite.
 *
 * The default `GITHUB_TOKEN` posts as github-actions[bot]; a personal access
 * token posts as its owner. Both are ours. Anything else is a person who may
 * have quoted the marker, and is never edited.
 */
function isOurs(comment, actor) {
  const user = comment && comment.user ? comment.user : {};
  const login = String(user.login || "");
  if (user.type === "Bot" || login.endsWith("[bot]")) return true;
  return Boolean(actor) && login.toLowerCase() === String(actor).toLowerCase();
}

function findMarked(comments, marker, actor) {
  if (!Array.isArray(comments)) return null;
  return (
    comments.find(
      (comment) =>
        comment &&
        typeof comment.body === "string" &&
        comment.body.includes(marker) &&
        isOurs(comment, actor)
    ) || null
  );
}

/**
 * Create the report comment, or update the comment that already carries the
 * marker. Returns { id, action: "created" | "updated" }.
 */
export async function upsertComment({ token, owner, repo, issueNumber, body, marker }) {
  const base = `/repos/${owner}/${repo}/issues/${issueNumber}/comments`;
  const actor = process.env.GITHUB_ACTOR || "";

  let previous = null;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await request(
      "GET",
      `${base}?per_page=${PER_PAGE}&page=${page}&sort=created&direction=desc`,
      token
    );
    previous = findMarked(batch, marker, actor);
    if (previous || !Array.isArray(batch) || batch.length < PER_PAGE) break;
  }

  if (previous) {
    await request("PATCH", `/repos/${owner}/${repo}/issues/comments/${previous.id}`, token, { body });
    return { id: previous.id, action: "updated" };
  }

  const created = await request("POST", base, token, { body });
  return { id: created && created.id, action: "created" };
}
