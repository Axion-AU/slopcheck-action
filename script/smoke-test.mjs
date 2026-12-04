#!/usr/bin/env node
/* Smoke test: runs the real analysis stack against test/fixtures/risky and
 * asserts the shape of everything the action depends on: the scan result, the
 * rendered comment, the gate decision, and the process exit code.
 *
 *   node script/smoke-test.mjs
 *
 * No network, no token, no fixtures beyond the ones committed here.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { scanDirectory } from "../src/scan.js";
import { MARKER, SITE_URL, gate, renderComment } from "../src/report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const fixture = path.join(root, "test", "fixtures", "risky");
const entry = path.join(root, "src", "main.js");

let checks = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  checks++;
}

/* 1. The scan runs against the fixture directory ------------------- */

const result = scanDirectory(fixture);

ok(Number.isInteger(result.score) && result.score >= 0 && result.score <= 100, "score is an integer 0..100");
ok(result.score === 83, `fixture score is the documented 83 (got ${result.score})`);
ok(typeof result.grade.label === "string" && result.grade.label.length > 0, "grade has a label");
ok(["ok", "medium", "high"].includes(result.grade.tone), "grade tone is one of ok|medium|high");
ok(Array.isArray(result.findings) && result.findings.length > 0, "findings is a non-empty array");
ok(result.findings.length >= 7, `fixture produces at least 7 findings (got ${result.findings.length})`);
ok(result.coverage && result.meta, "coverage and meta are present");
ok(result.meta.sampledFiles <= 40, "sample is capped at 40 files");
ok(result.meta.treeFiles >= result.meta.sampledFiles, "tree is at least as large as the sample");

const TITLES = new Set();

for (const finding of result.findings) {
  ok(typeof finding.id === "string" && finding.id.length > 0, `finding has an id (${finding.id})`);
  ok(["high", "medium", "low"].includes(finding.severity), `${finding.id} has a known severity`);
  ok(Number.isFinite(finding.points) && finding.points > 0, `${finding.id} has positive points`);
  ok(typeof finding.title === "string" && finding.title.length > 5, `${finding.id} has a title`);
  ok(Array.isArray(finding.evidence), `${finding.id} has an evidence array`);
  for (const evidencePath of finding.evidence) {
    ok(typeof evidencePath === "string" && evidencePath.length > 0, `${finding.id} evidence entries are paths`);
    ok(!path.isAbsolute(evidencePath), `${finding.id} evidence paths are repo-relative`);
    TITLES.add(finding.title);
  }
}

const points = result.findings.map((finding) => finding.points);
assert.deepEqual(points, [...points].sort((a, b) => b - a));
checks++;

const ids = new Set(result.findings.map((finding) => finding.id));
for (const expected of ["no-tests", "type-escapes", "strict-off", "committed-env", "secret-pattern", "committed-build", "no-lockfile"]) {
  ok(ids.has(expected), `fixture triggers ${expected}`);
}

/* 2. The comment renders with score, grade, evidence and the link --- */

const markdown = renderComment(result, {
  threshold: 70,
  prNumber: 12,
  runUrl: "https://github.com/example/repo/actions/runs/1",
});

ok(markdown.startsWith(MARKER), "comment starts with the marker (so it can be found and updated)");
ok(markdown.includes("**83/100**"), "comment states the score");
ok(markdown.includes(result.grade.label), "comment states the grade");
ok(markdown.includes("| Severity | Finding | Pts | Evidence |"), "comment has a findings table");
ok(/🔴 high/.test(markdown), "comment shows severity");
ok(markdown.includes("`.env`"), "comment shows an evidence file path");
ok(markdown.includes(SITE_URL), "comment links to the full report");
ok(markdown.includes("Failing"), "comment states the gate result");
ok(markdown.length < 8000, "comment stays concise");

/* 3. The gate only fails at or above the threshold ---------------- */

assert.equal(gate(83, 70).failing, true);
assert.equal(gate(70, 70).failing, true);
assert.equal(gate(69, 70).failing, false);
assert.equal(gate(83, 90).failing, false);
assert.equal(gate(0, 70).failing, false);
checks += 5;

/* 4. The analysis logic has no network or process access ----------- */

const analysisSource = fs.readFileSync(path.join(root, "src", "analysis.js"), "utf8");
for (const banned of ["node:https", "node:http", "fetch(", "XMLHttpRequest", "require(", "child_process"]) {
  ok(!analysisSource.includes(banned), `analysis.js does not reference ${banned}`);
}

/* 5. End to end: exit code, outputs and job summary ---------------- */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopcheck-"));
const outputFile = path.join(tmp, "output");
const summaryFile = path.join(tmp, "summary");
fs.writeFileSync(outputFile, "");
fs.writeFileSync(summaryFile, "");

function runMain(threshold) {
  return spawnSync(process.execPath, [entry, "--path", fixture, "--threshold", String(threshold), "--dry-run"], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REPOSITORY: "example/repo",
    },
  });
}

const failing = runMain(70);
ok(failing.status === 1, `run at threshold 70 exits 1 (got ${failing.status})`);
ok(failing.stdout.includes("83/100"), "run prints the score");
ok(failing.stdout.includes("::error::"), "run emits an error annotation when failing");

const outputs = fs.readFileSync(outputFile, "utf8");
ok(outputs.includes("score=83"), "GITHUB_OUTPUT carries the score");
ok(outputs.includes("passed=false"), "GITHUB_OUTPUT marks the run as not passed");
ok(outputs.includes("threshold=70"), "GITHUB_OUTPUT carries the threshold");
ok(
  outputs.includes(`findingCount=${result.findings.length}`),
  "GITHUB_OUTPUT carries the finding count"
);
ok(fs.readFileSync(summaryFile, "utf8").includes("**83/100**"), "job summary carries the report");

/* 5b. The composite wiring: inputs arrive as INPUT_* env, no flags ------ */

fs.writeFileSync(outputFile, "");
const wired = spawnSync(process.execPath, [entry], {
  encoding: "utf8",
  env: {
    ...process.env,
    INPUT_REPOSITORY_PATH: fixture,
    INPUT_THRESHOLD: "70",
    INPUT_COMMENT: "false",
    SLOPCHECK_DRY_RUN: "1",
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: summaryFile,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REPOSITORY: "example/repo",
  },
});
ok(wired.status === 1, `INPUT_* env only, threshold 70, exits 1 (got ${wired.status})`);
ok(wired.stdout.includes("83/100"), "the action path scans the INPUT_REPOSITORY_PATH fixture");
ok(fs.readFileSync(outputFile, "utf8").includes("score=83"), "the composite wiring produces the score output");

const passing = runMain(90);
ok(passing.status === 0, `run at threshold 90 exits 0 (got ${passing.status})`);

const missing = spawnSync(process.execPath, [entry, "--path", path.join(tmp, "nope"), "--dry-run"], {
  encoding: "utf8",
});
ok(missing.status === 2, "a missing repository path exits 2");

fs.rmSync(tmp, { recursive: true, force: true });

/* 6. Comment create-vs-update is decided by the marker ------------ */

import { EventEmitter } from "node:events";
import https from "node:https";
import { upsertComment } from "../src/github.js";

const originalRequest = https.request;

function stubApi(responses, calls) {
  https.request = (options, callback) => {
    const req = new EventEmitter();
    req.write = (chunk) => {
      options.body = String(chunk);
    };
    req.destroy = () => {};
    req.end = () => {
      calls.push(options);
      const next = responses.shift() || { status: 200, payload: {} };
      const res = new EventEmitter();
      res.statusCode = next.status;
      callback(res);
      res.emit("data", Buffer.from(JSON.stringify(next.payload)));
      res.emit("end");
    };
    return req;
  };
}

const marker = MARKER;
const body = `${marker}\nreport`;
const calls = [];

stubApi(
  [
    { status: 200, payload: [{ id: 7, body: `${marker}\nold report`, user: { login: "github-actions[bot]", type: "Bot" } }] },
    { status: 200, payload: { id: 7 } },
  ],
  calls
);
const updated = await upsertComment({ token: "t0ken", owner: "o", repo: "r", issueNumber: 3, body, marker });
ok(updated.action === "updated" && updated.id === 7, "an existing marked bot comment is updated, not duplicated");
ok(calls[1].method === "PATCH" && calls[1].path === "/repos/o/r/issues/comments/7", "update PATCHes the existing comment id");
ok(calls[0].headers.Authorization === "Bearer t0ken", "the token is sent as a bearer header");
ok(!String(calls[1].body || "").includes("t0ken"), "the token is never written into the request body");
ok(calls.every((call) => call.hostname === "api.github.com"), "requests only go to api.github.com");

calls.length = 0;
stubApi([{ status: 200, payload: [] }, { status: 201, payload: { id: 9 } }], calls);
const created = await upsertComment({ token: "t0ken", owner: "o", repo: "r", issueNumber: 3, body, marker });
ok(created.action === "created" && created.id === 9, "a missing comment is created");
ok(calls[1].method === "POST" && calls[1].path === "/repos/o/r/issues/3/comments", "create POSTs to the issue comments endpoint");

calls.length = 0;
stubApi(
  [
    { status: 200, payload: [{ id: 11, body: `> quoting ${marker}\nquoted by a human`, user: { login: "maintainer", type: "User" } }] },
    { status: 200, payload: { login: "someone-else" } },
    { status: 201, payload: { id: 12 } },
  ],
  calls
);
await upsertComment({ token: "t0ken", owner: "o", repo: "r", issueNumber: 3, body, marker });
ok(calls[2].method === "POST", "a human comment that quotes the marker is never edited");

/* A personal access token posts as a user, not a bot. That comment is ours. */
calls.length = 0;
stubApi(
  [
    { status: 200, payload: [{ id: 13, body, user: { login: "pat-owner", type: "User" } }] },
    { status: 200, payload: { login: "pat-owner" } },
    { status: 200, payload: { id: 13 } },
  ],
  calls
);
const asUser = await upsertComment({ token: "t0ken-pat", owner: "o", repo: "r", issueNumber: 3, body, marker });
ok(asUser.action === "updated" && asUser.id === 13, "a marker comment by the token's own user is updated");
ok(calls[1].path === "/user", "the token's identity is resolved before creating a duplicate");
ok(calls[2].method === "PATCH", "the resolved-owner comment is PATCHed");

https.request = originalRequest;

console.log(`SMOKE TEST PASSED — ${checks} assertions, fixture score ${result.score}/100 (${result.grade.label})`);
console.log(`Findings: ${result.findings.map((f) => `${f.id}(${f.points})`).join(", ")}`);
