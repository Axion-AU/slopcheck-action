/* Markdown rendering for the PR comment and the job summary.
 *
 * Pure functions: no I/O, no network. `renderComment` is also what the smoke
 * test asserts against.
 */

export const MARKER = "<!-- slopcheck-report -->";
export const SITE_URL = "https://slopcheck.axionventures.com.au/";
export const MAX_ROWS = 25;

const SEVERITY_ICON = { high: "🔴 high", medium: "🟠 medium", low: "🟡 low" };

function cell(text) {
  return String(text == null ? "" : text)
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .trim();
}

function evidenceCell(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return "—";
  return paths
    .slice(0, 5)
    .map((p) => `\`${cell(p)}\``)
    .join("<br>");
}

export function gate(score, threshold) {
  const failing = score >= threshold;
  return {
    threshold,
    failing,
    line: failing
      ? `❌ **Failing** — score ${score} is at or above the threshold of ${threshold}.`
      : `✅ **Passing** — score ${score} is below the threshold of ${threshold}.`,
  };
}

/**
 * @param {object} result  return value of scanDirectory/analyse
 * @param {object} ctx     { threshold, runUrl, repository, prNumber }
 */
export function renderComment(result, ctx = {}) {
  const threshold = Number.isFinite(ctx.threshold) ? ctx.threshold : 70;
  const findings = Array.isArray(result.findings) ? result.findings : [];
  const score = result.score;
  const grade = result.grade || { label: "", tone: "ok", line: "" };
  const status = gate(score, threshold);

  const lines = [];
  lines.push(MARKER);
  lines.push(`### Slopcheck: **${score}/100** — ${grade.label}`);
  lines.push("");
  if (grade.line) {
    lines.push(`> ${grade.line}`);
    lines.push("");
  }

  if (findings.length === 0) {
    lines.push("No findings in the sampled files. That is not a clean bill of health — it means the usual failure patterns were absent.");
  } else {
    lines.push("| Severity | Finding | Pts | Evidence |");
    lines.push("| --- | --- | ---: | --- |");
    for (const finding of findings.slice(0, MAX_ROWS)) {
      const icon = SEVERITY_ICON[finding.severity] || finding.severity;
      lines.push(
        `| ${icon} | ${cell(finding.title)} | ${finding.points} | ${evidenceCell(finding.evidence)} |`
      );
    }
    if (findings.length > MAX_ROWS) {
      lines.push(`| | _+${findings.length - MAX_ROWS} more findings_ | | |`);
    }
  }

  lines.push("");
  lines.push(status.line);

  const coverage = result.coverage || {};
  const meta = result.meta || {};
  const treeFiles = meta.treeFiles != null ? meta.treeFiles : coverage.treeFiles;
  const sampled = meta.sampledFiles != null ? meta.sampledFiles : coverage.sampledFiles;
  const bits = [`Read ${sampled} of ${treeFiles} files`];
  if (coverage.testFiles != null) bits.push(`${coverage.testFiles} test file${coverage.testFiles === 1 ? "" : "s"}`);
  if (meta.ignoredFiles) bits.push(`${meta.ignoredFiles} file${meta.ignoredFiles === 1 ? "" : "s"} ignored`);
  if (meta.treeTruncated) bits.push("file listing truncated");
  lines.push(`<sub>${bits.join(" · ")}. Every finding is a heuristic with its own confidence and limitation.</sub>`);
  lines.push("");
  lines.push(`[Full report and what each check means](${SITE_URL}) — this comment is an advisory scan, not a security audit.`);
  lines.push("");
  lines.push(`For a deeper whole-repository assessment, Axion Ventures offers the paid SlopCheck report (A$79): ${SITE_URL}report/`);
  lines.push("");

  const footer = [];
  if (ctx.prNumber) footer.push(`PR #${ctx.prNumber}`);
  if (ctx.runUrl) footer.push(`[run log](${ctx.runUrl})`);
  if (footer.length > 0) lines.push(`<sub>${footer.join(" · ")} · slopcheck-action</sub>`);

  return `${lines.join("\n").trimEnd()}\n`;
}
