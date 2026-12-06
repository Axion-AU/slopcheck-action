/* Ship Readiness analysis engine.
 *
 * Pure, dependency-free ES module. No DOM, no network, no Node APIs.
 * Runs unchanged in the browser and under `node --test`.
 *
 * Public API:
 *   parseRepo(input)                 -> { owner, repo } | null
 *   pickFiles(paths)                 -> string[] (deterministic, max 40)
 *   analyse({ meta, paths, files })  -> { findings, score, grade, coverage }
 *   gradeFor(score)                  -> { label, tone, line }
 */

export const MAX_FILES = 40;

const SOURCE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|rb|go|php|java|kt|swift|cs|rs)$/i;
const DOC_EXT = /\.(?:md|markdown|txt|rst)$/i;

const PRIORITY = [
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  ".eslintrc",
  ".eslintrc.json",
  "eslint.config.js",
  "eslint.config.mjs",
  "next.config.js",
  "next.config.ts",
  "vite.config.ts",
  "vite.config.js",
  "README.md",
  "wrangler.toml",
  "wrangler.jsonc",
  "docker-compose.yml",
  "Dockerfile",
  ".gitignore",
];

const BUILD_DIRS = ["node_modules", "dist", "build", ".next", "coverage"];

// Lockfiles grouped by the manager that owns them; two formats from one manager
// are a migration, not a disagreement.
const LOCKFILE_MANAGERS = new Map([
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["Cargo.lock", "cargo"],
  ["go.sum", "go"],
]);

// A file is a test when it lives under a test directory or is named like one.
// Covers pytest's default test_*.py and unittest's test_*.py as well as Jest,
// Vitest, Go, Ruby and Rust conventions.
const TEST_PATH =
  /(^|\/)(?:__tests__|tests?|spec|fixtures)\/|\.(?:test|spec)\.[^./]+$|(^|\/)(?:test_[^/]+\.py|[^/]*_test\.(?:py|go|rb|rs))$/i;

/* ------------------------------------------------------------------ */
/* Repository input                                                    */
/* ------------------------------------------------------------------ */

export function parseRepo(input) {
  if (typeof input !== "string") return null;

  let s = input.trim();
  if (!s || /\s/.test(s)) return null;

  s = s
    .replace(/^git@github\.com:/i, "")
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");

  const parts = s.split(/[/\s]+/).filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1];
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(owner) || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo)) return null;

  return { owner, repo };
}

/* ------------------------------------------------------------------ */
/* File sampling                                                       */
/* ------------------------------------------------------------------ */

function isSource(path) {
  return SOURCE_EXT.test(path);
}

function basename(path) {
  const parts = path.split("/");
  return parts[parts.length - 1];
}

function depthOf(path) {
  return path.split("/").length;
}

function comparePaths(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Deterministic selection of at most 40 paths worth reading. */
export function pickFiles(paths) {
  const input = Array.isArray(paths) ? paths : [];
  const unique = [];
  const seenInput = new Set();

  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const path = raw.replace(/^\.?\//, "");
    if (!path || seenInput.has(path)) continue;
    seenInput.add(path);
    unique.push(path);
  }

  const chosen = [];
  const seen = new Set();

  const add = (path) => {
    if (!path || seen.has(path) || chosen.length >= MAX_FILES) return false;
    seen.add(path);
    chosen.push(path);
    return true;
  };

  const available = new Set(unique);

  // Root-level configuration and documentation first, in a fixed order.
  for (const name of PRIORITY) {
    if (available.has(name)) add(name);
  }

  // A couple of workflow files, so CI configuration can be observed.
  unique
    .filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(p))
    .sort(comparePaths)
    .slice(0, 2)
    .forEach(add);

  // Then source files: shallow first, spread across top-level folders.
  const sources = unique
    .filter(isSource)
    .filter((p) => !/^(?:node_modules|vendor|dist|build|\.next|coverage)\//i.test(p))
    .filter((p) => !/(?:^|\/)(?:node_modules|vendor|dist|build|\.next|coverage)\//i.test(p))
    .sort((a, b) => {
      const da = depthOf(a);
      const db = depthOf(b);
      if (da !== db) return da - db;
      if (a.length !== b.length) return a.length - b.length;
      return comparePaths(a, b);
    });

  const byRoot = new Map();
  for (const path of sources) {
    const root = path.includes("/") ? path.split("/")[0] : "_root";
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(path);
  }

  const roots = [...byRoot.keys()].sort(comparePaths);
  let round = 0;
  while (chosen.length < MAX_FILES) {
    let added = false;
    for (const root of roots) {
      if (chosen.length >= MAX_FILES) break;
      const list = byRoot.get(root);
      if (round < list.length && add(list[round])) added = true;
    }
    if (!added) break;
    round++;
  }

  return chosen;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function safeJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function severityRank(severity) {
  return severity === "high" ? 3 : severity === "medium" ? 2 : 1;
}

/**
 * Remove comments and string/template literals so a count of code constructs
 * does not include prose or example text.
 */
function stripCommentsAndStrings(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``")
    .replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''");
}

function isTypeScript(path) {
  return /\.(?:ts|tsx|mts|cts)$/i.test(path);
}

function uniq(list) {
  return [...new Set(list)];
}

function joinWords(words) {
  if (words.length <= 1) return words[0] || "";
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/* ------------------------------------------------------------------ */
/* Grades                                                              */
/* ------------------------------------------------------------------ */

export function gradeFor(score) {
  if (score < 15) {
    return {
      label: "Clean enough",
      tone: "ok",
      line: "Nothing structural stands out in the sample. That is not a clean bill of health — it means the usual failure patterns are absent.",
    };
  }
  if (score < 30) {
    return {
      label: "Ship with fixes",
      tone: "ok",
      line: "A handful of fixable gaps. Clear the high-severity items before a real customer depends on this.",
    };
  }
  if (score < 50) {
    return {
      label: "Fix before customers",
      tone: "medium",
      line: "The code works, but it is carrying debt that will slow every change and hide every bug.",
    };
  }
  if (score < 70) {
    return {
      label: "Risky",
      tone: "medium",
      line: "Several patterns that make production incidents likely and diagnosis slow. Budget for remediation, not just fixes.",
    };
  }
  return {
    label: "Do not ship this yet",
    tone: "high",
    line: "The sample shows multiple high-severity patterns at once. This needs a stop-and-fix pass before it takes customer data or money.",
  };
}

/* ------------------------------------------------------------------ */
/* Analysis                                                            */
/* ------------------------------------------------------------------ */

export function analyse(input) {
  const raw = input || {};
  const meta = raw.meta && typeof raw.meta === "object" ? raw.meta : {};
  const paths = Array.isArray(raw.paths) ? raw.paths : [];
  const files = raw.files && typeof raw.files === "object" ? raw.files : {};

  const allPaths = uniq(paths.filter((p) => typeof p === "string" && p.length > 0));

  const fileEntries = Object.entries(files).filter(
    ([path, text]) => typeof path === "string" && typeof text === "string"
  );

  const sourceEntries = fileEntries.filter(([path]) => isSource(path));
  const sourceText = sourceEntries.map(([, text]) => text).join("\n");
  const sourcePaths = allPaths.filter(
    (path) =>
      isSource(path) &&
      !TEST_PATH.test(path) &&
      !path.split("/").some((segment) => BUILD_DIRS.includes(segment.toLowerCase()))
  );
  const sourceCount = sourcePaths.length;

  const testFiles = allPaths.filter((p) => TEST_PATH.test(p));

  const pkgText = typeof files["package.json"] === "string" ? files["package.json"] : null;
  const pkg = pkgText ? safeJSON(pkgText) : null;
  const testScript =
    pkg && pkg.scripts && typeof pkg.scripts.test === "string" ? pkg.scripts.test : "";
  const hasRealTestScript =
    !!testScript && !/no test specified|^echo\b.*\bno test\b/i.test(testScript);

  const findings = [];
  const push = (finding) => findings.push(finding);

  if (allPaths.length === 0 && fileEntries.length === 0) {
    return {
      findings: [],
      score: 0,
      grade: gradeFor(0),
      coverage: {
        sampledFiles: 0,
        sampledSourceFiles: 0,
        treeFiles: 0,
        sourceFiles: 0,
        testFiles: 0,
        truncated: !!(meta && meta.truncated),
      },
    };
  }

  /* 1. no-tests ---------------------------------------------------- */
  if (testFiles.length === 0) {
    const truncated = !!(meta && meta.truncated);
    push({
      id: "no-tests",
      severity: "high",
      points: 16,
      title: truncated ? "No test files in the visible tree" : "No test files in the repository",
      checked:
        "Looked for test files across the whole file tree and for a real test script in package.json.",
      why: hasRealTestScript
        ? "A test script is declared, but there are no test files for it to run. Every change is still verified by clicking, not by the suite."
        : "Without tests, every change is verified by clicking. Regressions reach customers and each fix risks another.",
      confidence: truncated ? "low" : "high",
      limitation: truncated
        ? "GitHub truncated the tree listing, so test files may exist outside the visible tree. This absence is not established."
        : "Presence only. A test file or test script does not prove the tests assert anything, and a test convention this scan does not recognise (for example a custom script) will look like an absence.",
      evidence: testFiles.slice(0, 5),
    });
  }

  /* 2. thin-tests -------------------------------------------------- */
  if (testFiles.length > 0 && testFiles.length < 3 && sourceCount > 15) {
    push({
      id: "thin-tests",
      severity: "medium",
      points: 7,
      title: "Tests cover almost none of the codebase",
      checked:
        "Counted test files in the tree and source files, then compared the two totals.",
      why: `${testFiles.length} test file${testFiles.length === 1 ? "" : "s"} against ${sourceCount} source files. Most changes have no test that would notice them breaking.`,
      confidence: "medium",
      limitation:
        "File counts only. One large test file can cover more than ten small ones, and this says nothing about assertion quality.",
      evidence: testFiles.slice(0, 5),
    });
  }

  /* 3. type-escapes ------------------------------------------------ */
  const tsEntries = sourceEntries.filter(([path]) => isTypeScript(path));
  const tsRawText = tsEntries.map(([, text]) => text).join("\n");
  const tsText = tsEntries.map(([, text]) => stripCommentsAndStrings(text)).join("\n");
  // @ts-ignore only works inside a comment, so it is counted in raw text;
  // `as any` is a code construct and is counted after comments/strings go.
  const tsEscapes = countMatches(tsRawText, /@ts-(?:ignore|expect-error)\b/g);
  const asAny = countMatches(tsText, /\bas\s+any\b/g);
  const escapeCount = tsEscapes + asAny;
  if (escapeCount > 0) {
    const points = escapeCount >= 15 ? 10 : escapeCount >= 4 ? 6 : 3;
    push({
      id: "type-escapes",
      severity: points >= 6 ? "medium" : "low",
      points,
      title: "TypeScript is being told to stop checking",
      checked:
        "Counted @ts-ignore and @ts-expect-error markers and `as any` casts in the sampled source files.",
      why: `${tsEscapes} suppression marker${tsEscapes === 1 ? "" : "s"} and ${asAny} \`as any\` cast${asAny === 1 ? "" : "s"} in the sample. Each one is a place where the compiler was silenced instead of the type being fixed.`,
      confidence: "high",
      limitation:
        "Counts TypeScript files in the 40-file sample, after removing comments and string literals. A marker in an unsampled file is invisible, and one suppression can be entirely reasonable.",
      evidence: tsEntries
        .filter(([, text]) => /@ts-(?:ignore|expect-error)\b|\bas\s+any\b/.test(stripCommentsAndStrings(text)))
        .map(([path]) => path)
        .slice(0, 5),
    });
  }

  /* 4. strict-off -------------------------------------------------- */
  const tsconfig =
    typeof files["tsconfig.json"] === "string" ? safeJSON(files["tsconfig.json"]) : null;
  if (tsconfig && typeof tsconfig === "object") {
    const options = tsconfig.compilerOptions;
    const strictOff = !options || options.strict === false || options.strict === undefined;
    if (strictOff) {
      push({
        id: "strict-off",
        severity: "medium",
        points: 6,
        title: "TypeScript strict mode is off",
        checked:
          "Read tsconfig.json and inspected compilerOptions.strict for `true`.",
        why: "Without `strict`, null checks and implicit any are not enforced. This is the difference between TypeScript as a type system and TypeScript as decoration.",
        confidence: tsconfig.extends ? "medium" : "high",
        limitation: tsconfig.extends
          ? "The config extends another file that may set strict. Only the local tsconfig was read."
          : "Only the root tsconfig.json was read; another config could apply to part of the build.",
        evidence: ["tsconfig.json"],
      });
    }
  }

  /* 5. committed-env ----------------------------------------------- */
  const envFiles = allPaths.filter((path) => {
    const base = basename(path);
    if (!/^\.env(?:\.|$)/i.test(base)) return false;
    if (/\.(?:example|sample|template|dist)$/i.test(base)) return false;
    // A fixture .env is test data, not a credential in the application tree.
    return !/(^|\/)(?:test|tests|__tests__|spec|fixtures)\//i.test(path);
  });
  if (envFiles.length > 0) {
    push({
      id: "committed-env",
      severity: "high",
      points: 18,
      title: "Environment files are committed",
      checked:
        "Scanned the file tree for .env files, excluding .env.example, .env.sample and .env.template.",
      why: "A real .env file in the tree usually means a real credential in the history. Even an empty one is a habit that ends badly.",
      confidence: "high",
      limitation:
        "Presence only. The file may be empty or hold non-secret local settings; values were not treated as live without a key-shaped match.",
      evidence: envFiles.slice(0, 5),
    });
  }

  /* 6. secret-pattern ---------------------------------------------- */
  const secretPatterns = [
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  ];
  const assignedSecret =
    /(?:api[_-]?key|apikey|secret|token|password|passwd)\s*[:=]\s*['"]([A-Za-z0-9_\-.]{16,})['"]/gi;

  const secretHits = [];
  for (const [path, text] of fileEntries) {
    if (DOC_EXT.test(path)) continue;
    if (secretPatterns.some((re) => re.test(text))) {
      secretHits.push(path);
      continue;
    }
    for (const match of text.matchAll(assignedSecret)) {
      const value = match[1].toLowerCase();
      if (/your|example|placeholder|changeme|xxxx|redacted|process\.env|<|\$\{/.test(value)) continue;
      secretHits.push(path);
      break;
    }
  }
  const uniqueSecretHits = uniq(secretHits);
  if (uniqueSecretHits.length > 0) {
    push({
      id: "secret-pattern",
      severity: "high",
      points: 26,
      title: "A key-shaped string is committed in the repo",
      checked:
        "Matched sampled non-documentation files against common API-key, token and private-key patterns.",
      why: "A credential pattern was found in a file that is part of the repository. If it is live, rotate it now. Deleting the line does not remove it from git history.",
      confidence: "medium",
      limitation:
        "Pattern matching, not verification. A value can be a test fixture or already revoked, and a real secret in an unusual format will be missed.",
      evidence: uniqueSecretHits.slice(0, 5),
    });
  }

  /* 7. committed-build --------------------------------------------- */
  const buildHits = new Map();
  for (const path of allPaths) {
    const segments = path.toLowerCase().split("/");
    for (const dir of BUILD_DIRS) {
      if (!buildHits.has(dir) && segments.includes(dir)) buildHits.set(dir, path);
    }
  }
  if (buildHits.size > 0) {
    push({
      id: "committed-build",
      severity: "medium",
      points: 8,
      title: "Build output or dependencies are committed",
      checked:
        "Looked in the tree for node_modules/, dist/, build/, .next/ and coverage/ directories.",
      why: "Generated files and installed packages belong in .gitignore. Committed build output drifts from source and makes review unreliable.",
      confidence: "medium",
      limitation:
        "Directory-name match only. A source folder that happens to be called build would look identical, and the files themselves were not compared to source. Go and PHP vendor/ directories are not flagged: they are a legitimate way to pin dependencies.",
      evidence: uniq([...buildHits.values()]).slice(0, 5),
    });
  }

  /* 8. no-lockfile ------------------------------------------------- */
  const packagePaths = allPaths.filter((p) => basename(p) === "package.json");
  const lockfilePaths = allPaths.filter((p) => LOCKFILE_MANAGERS.has(basename(p)));
  if (packagePaths.length > 0 && lockfilePaths.length === 0) {
    push({
      id: "no-lockfile",
      severity: "medium",
      points: 6,
      title: "No lockfile",
      checked:
        "Found package.json in the tree and looked for a package-manager lockfile beside it.",
      why: "Dependencies are not pinned. Two installs a week apart can produce different applications, and a broken transitive release lands without warning.",
      confidence: "high",
      limitation:
        "The lockfile may be intentionally excluded from the default branch, or ignored for a library that does not deploy its own install.",
      evidence: packagePaths.slice(0, 5),
    });
  }

  /* 9. mixed-lockfiles --------------------------------------------- */
  const lockfileManagers = uniq(lockfilePaths.map((p) => LOCKFILE_MANAGERS.get(basename(p))));
  if (lockfileManagers.length > 1) {
    push({
      id: "mixed-lockfiles",
      severity: "low",
      points: 3,
      title: "More than one package manager lockfile",
      checked:
        "Collected lockfile names in the tree and grouped them by the package manager that owns them.",
      why: `Lockfiles for ${joinWords(lockfileManagers)} are present. Mixed lockfiles mean the team is not agreed on the toolchain, and a clean install is not reproducible.`,
      confidence: "high",
      limitation:
        "Two managers can be a deliberate migration in progress; the tree cannot say which one is current.",
      evidence: lockfilePaths.slice(0, 5),
    });
  }

  /* 10. unsafe-html ------------------------------------------------ */
  const unsafePattern = /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|(?:^|[^.\w])eval\(|new Function\(/g;
  const unsafeCount = countMatches(sourceText, unsafePattern);
  if (unsafeCount > 0) {
    push({
      id: "unsafe-html",
      severity: unsafeCount >= 4 ? "high" : "medium",
      points: unsafeCount >= 4 ? 14 : 9,
      title: "Unsafe HTML or dynamic code execution",
      checked:
        "Searched the sampled source for dangerouslySetInnerHTML, .innerHTML assignment, eval( and new Function(.",
      why: `${unsafeCount} use${unsafeCount === 1 ? "" : "s"} of raw HTML injection or eval-style execution. With any user-controlled input this becomes cross-site scripting. With none, it is still a trap for the next change.`,
      confidence: "medium",
      limitation:
        "Matches syntax, not data flow. The value may be a constant or already sanitised, and code in unsampled files is not seen.",
      evidence: sourceEntries
        .filter(([, text]) => {
          const re = /dangerouslySetInnerHTML|\.(?:inner|outer)HTML\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|(?:^|[^.\w])eval\(|new Function\(/;
          return re.test(text);
        })
        .map(([path]) => path)
        .slice(0, 5),
    });
  }

  /* 11. huge-file -------------------------------------------------- */
  const lineCount = (text) => {
    const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
    return normalized.split("\n").length;
  };
  const hugeFiles = sourceEntries
    .filter(([, text]) => lineCount(text) > 900)
    .map(([path]) => path);
  if (hugeFiles.length > 0) {
    push({
      id: "huge-file",
      severity: "low",
      points: 4,
      title: "Very large source files",
      checked: "Counted lines in each sampled source file and flagged any over 900.",
      why: "One file with hundreds of lines is normal. One file with thousands usually means several concerns that cannot be tested or reviewed separately.",
      confidence: "high",
      limitation:
        "Line count is a proxy for cohesion. A generated file or a large data table can be long without being hard to own.",
      evidence: hugeFiles.slice(0, 5),
    });
  }

  findings.sort(
    (a, b) =>
      b.points - a.points ||
      severityRank(b.severity) - severityRank(a.severity) ||
      comparePaths(a.id, b.id)
  );

  const total = findings.reduce((sum, finding) => sum + finding.points, 0);
  const score = Math.min(100, total);
  const grade = gradeFor(score);

  // A green ring over a committed credential is indefensible. Any high-severity
  // finding floors the tone at "medium", whatever the weighted total says.
  const hasHigh = findings.some((finding) => finding.severity === "high");
  const gatedGrade = hasHigh && grade.tone === "ok" ? { ...grade, tone: "medium" } : grade;

  const coverage = {
    sampledFiles: fileEntries.length,
    sampledSourceFiles: sourceEntries.length,
    treeFiles: allPaths.length,
    sourceFiles: sourceCount,
    testFiles: testFiles.length,
    truncated: !!(meta && meta.truncated),
  };

  return {
    findings,
    score,
    grade: gatedGrade,
    coverage,
  };
}
