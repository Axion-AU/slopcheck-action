#!/usr/bin/env node
/* Entry point for slopcheck-action.
 *
 * Runs the local scan, renders the report, posts/updates the PR comment, writes
 * the job summary and outputs, then exits 1 only when the score is at or above
 * the configured threshold.
 *
 * Inputs come from composite-action env (INPUT_REPOSITORY_PATH, INPUT_IGNORE_PATHS,
 * INPUT_THRESHOLD, INPUT_GITHUB_TOKEN, INPUT_COMMENT) or from flags, which makes local dry runs
 * possible:
 *
 *   node src/main.js --path /some/repo --threshold 70 --dry-run
 */

import fs from "node:fs";

import { scanDirectory } from "./scan.js";
import { MARKER, gate, renderComment } from "./report.js";
import { upsertComment } from "./github.js";

const SITE_URL = "https://slopcheck.axionventures.com.au/";

function parseArgs(argv) {
  const flags = { json: false, dryRun: false, path: null, threshold: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--path") flags.path = argv[++i];
    else if (arg.startsWith("--path=")) flags.path = arg.slice(7);
    else if (arg === "--threshold") flags.threshold = argv[++i];
    else if (arg.startsWith("--threshold=")) flags.threshold = arg.slice(12);
  }
  return flags;
}

function readEvent() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) return { name: process.env.GITHUB_EVENT_NAME || "", payload: {} };
  try {
    return {
      name: process.env.GITHUB_EVENT_NAME || "",
      payload: JSON.parse(fs.readFileSync(eventPath, "utf8")),
    };
  } catch {
    return { name: process.env.GITHUB_EVENT_NAME || "", payload: {} };
  }
}

function setOutput(key, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const text = String(value == null ? "" : value);
  const delimiter = `slopcheck_${Date.now()}`;
  if (text.includes("\n")) {
    fs.appendFileSync(file, `${key}<<${delimiter}\n${text}\n${delimiter}\n`);
  } else {
    fs.appendFileSync(file, `${key}=${text}\n`);
  }
}

function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${markdown}\n`);
  } catch (error) {
    console.log(`::warning::Could not write the job summary: ${error.message}`);
  }
}

function warning(message) {
  console.log(`::warning::${String(message).replace(/\r?\n/g, " ")}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const event = readEvent();

  const targetPath =
    args.path || process.env.INPUT_REPOSITORY_PATH || process.env.SLOPCHECK_PATH || ".";
  const rawThreshold = args.threshold || process.env.INPUT_THRESHOLD || "70";
  const threshold = Number(rawThreshold);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    console.error(`::error::threshold must be a number between 0 and 100, got "${rawThreshold}"`);
    process.exit(2);
  }

  const token = process.env.INPUT_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "";
  const commentEnabled = (process.env.INPUT_COMMENT || "true").toLowerCase() !== "false";
  const dryRun = args.dryRun || process.env.SLOPCHECK_DRY_RUN === "1";

  const [owner, repo] = String(process.env.GITHUB_REPOSITORY || "").split("/");
  const prNumber =
    event.payload && event.payload.pull_request ? event.payload.pull_request.number : null;
  const runUrl =
    process.env.GITHUB_RUN_ID && process.env.GITHUB_REPOSITORY
      ? `${process.env.GITHUB_SERVER_URL || "https://github.com"}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : "";

  // --json is meant to be pipeable, so progress lines go to stderr there.
  const log = args.json ? console.error : console.log;
  log(`Slopcheck: scanning ${targetPath} (threshold ${threshold})`);

  const nodeMajor = Number(String(process.versions.node).split(".")[0]);
  if (nodeMajor < 20) {
    warning(`Node ${process.versions.node} is older than the supported Node 20 runtime.`);
  }

  const result = scanDirectory(targetPath, process.env.INPUT_IGNORE_PATHS);
  const status = gate(result.score, threshold);

  const markdown = renderComment(result, {
    threshold,
    prNumber,
    runUrl,
    repository: process.env.GITHUB_REPOSITORY,
  });

  if (args.json) {
    console.log(JSON.stringify({ ...result, threshold, failing: status.failing }, null, 2));
  } else {
    console.log("");
    console.log(markdown);
    console.log(`Slopcheck: score ${result.score}/100 — ${result.grade.label}`);
  }

  writeSummary(markdown);
  setOutput("score", result.score);
  setOutput("grade", result.grade.label);
  setOutput("tone", result.grade.tone);
  setOutput("threshold", threshold);
  setOutput("passed", status.failing ? "false" : "true");
  setOutput("findingCount", result.findings.length);

  if (!dryRun && commentEnabled && prNumber && owner && repo && token) {
    try {
      const { action, id } = await upsertComment({
        token,
        owner,
        repo,
        issueNumber: prNumber,
        body: markdown,
        marker: MARKER,
      });
      console.log(`Slopcheck: comment ${action} on PR #${prNumber} (id ${id})`);
    } catch (error) {
      // A read-only token (fork pull requests) cannot comment. That must not
      // turn an advisory scan into a failed build.
      warning(`Could not post the Slopcheck comment: ${error.message}`);
      console.log(`Slopcheck: report is available in the job summary instead — ${SITE_URL}`);
    }
  } else if (!dryRun) {
    const reason = !prNumber
      ? "no pull request in this event"
      : !commentEnabled
        ? "comment input is false"
        : !token
          ? "no token available"
          : "missing repository information";
    console.log(`Slopcheck: comment skipped (${reason})`);
  }

  if (status.failing) {
    console.log(
      `::error::Slopcheck score ${result.score} is at or above the threshold of ${threshold}. See the report above or ${SITE_URL}`
    );
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`::error::Slopcheck failed: ${error && error.message ? error.message : error}`);
  process.exitCode = 2;
});
