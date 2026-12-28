# Slopcheck Action

A GitHub Action that runs [Slopcheck](https://slopcheck.axionventures.com.au/?utm_source=github&utm_medium=referral&utm_campaign=slopcheck-action-readme&utm_content=free-scan-intro)
against the code in a pull request and posts the result as a single, updated PR
comment.

Slopcheck is a structural risk scan for fast-built (usually AI-assisted) code:
missing tests, TypeScript checks switched off, committed `.env` files and
key-shaped strings, committed build output, lockfile problems, unsafe HTML/eval
and oversized source files. It reports what it saw, the files that prove it, and
how much each finding is worth — not a vague grade.

This action is a thin CI wrapper around the same dependency-free analysis module
the website uses. Nothing is uploaded, and no code from the pull request is
executed.

For a deeper assessment of a whole repository, Axion Ventures offers the paid
SlopCheck report (A$79) at https://slopcheck.axionventures.com.au/report/. This
GitHub Action remains free and MIT-licensed.

## Usage

```yaml
name: Slopcheck

on:
  pull_request:
  workflow_dispatch:

permissions:
  contents: read
  pull-requests: write

jobs:
  slopcheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Axion-AU/slopcheck-action@v1
        with:
          repository-path: .
          threshold: 70
```

That is the whole setup. The scan reads the checked-out working tree; it does
not call the GitHub API for files, so private repositories and uncommitted
changes in the checkout are covered.

`@v1` is a moving major tag: it follows backwards-compatible fixes. Pin a full
commit sha instead if you want an exact version. `actions/checkout` must run
first, because the action scans the checkout rather than fetching code.

The step is a composite action that runs its own plain-Node script — there is no
`setup-node`, no `npm install` and no build artifact to wait for.

### Advisory only

The default threshold is `70`, and Slopcheck only scores 70+ when several
serious patterns are present at once. If you never want the step to fail the
job, add:

```yaml
      - uses: Axion-AU/slopcheck-action@v1
        continue-on-error: true
```

`threshold` is inclusive: `score >= threshold` fails. Set it to `100` to fail
only a perfect score, or `0` to fail every run (strict mode). A score under 70
already means the job passes, so the default is advisory in practice.

### Inputs

| Input | Default | Description |
| --- | --- | --- |
| `ignore-paths` | empty | Comma- or newline-separated paths relative to `repository-path`. For example, `vendor/, **/*.generated.js` excludes that directory and generated JS files before sampling. `*` matches within a component and `**` matches zero or more directories. Ignored files are counted in the report. |
| `repository-path` | `.` | Directory to scan, relative to the workspace (use for monorepos). |
| `threshold` | `70` | Fail at or above this score (0–100). |
| `github-token` | `${{ github.token }}` | Used only to write the PR comment. Needs `pull-requests: write`. |
| `comment` | `true` | `false` posts nothing; the report still goes to the job summary. |

### Outputs

| Output | Description |
| --- | --- |
| `score` | 0–100, higher is worse |
| `grade` | e.g. `Risky` |
| `findingCount` | Number of findings |
| `tone` | `ok`, `medium` or `high` |
| `passed` | `"true"` when below the threshold |

## What it does

1. Lists the working tree with `git ls-files --cached --others --exclude-standard`
   (so `.gitignore` applies, and newly added files are seen), or a plain `fs`
   walk when the path is not a git work tree. The step runs on the runner's
   Node 20 runtime — no `setup-node`, no build artifact.
2. Picks the same deterministic sample of at most 40 files that the website uses
   — root config and docs first, then shallow source files spread across
   top-level folders.
3. Reads those files with `fs` and runs `src/analysis.js`, copied byte-for-byte
   from the Slopcheck repository.
4. Renders a Markdown report and creates the PR comment, or edits the existing
   comment carrying the hidden `<!-- slopcheck-report -->` marker.
5. Writes the same report to the job summary, sets the outputs, and exits `1`
   only when `score >= threshold`.

## Limitations

Read these before trusting a green check.

- **It is a heuristic, not a security audit or a code review.** It reads at most
  40 files of 128 KB each. Code outside the sample is invisible.
- **A clean score means the known failure patterns were absent**, not that the
  code is good.
- **Secrets are matched by shape, not verified.** A hit can be a fixture or an
  already-revoked key; a real key in an unusual format will be missed. If a hit
  is live, rotate it — deleting the line does not remove it from git history.
- **The sample is chosen by file count, not by change.** A PR touching only
  files outside the 40-file sample can look unchanged.
- **`.gitignore` decides the tree.** A local `node_modules/` is not scanned, and
  neither is anything else ignored. Tracked-but-ignored paths are still listed by
  git and therefore still scanned.
- **The file listing is capped at 50,000 entries** for very large checkouts;
  beyond that the score is computed from a truncated tree.
- **Symlinks are skipped** rather than followed, so a symlink cannot pull host
  files into a public comment.
- **Fork pull requests cannot be commented on.** GitHub gives `pull_request`
  workflows from forks a read-only token. The action warns, writes the job
  summary and still applies the threshold, but no comment appears. Do not switch
  to `pull_request_target` just to get the comment: that would run with a
  write-scoped token on untrusted code.
- **`workflow_dispatch` has no pull request**, so there is no comment to write;
  use the job summary and outputs.
- **Scores are weighted opinions**, capped at 100. Treat the findings as the
  output and the number as a sorting aid.
- **No line-level annotations.** Findings cite files, not lines.

## Security

- No third-party npm dependencies; only Node built-ins (`fs`, `path`,
  `child_process` for the local `git ls-files`, `https` for the comment API).
- `src/analysis.js` has no network or process access, and the smoke test asserts
  that.
- The token is read from the action input and sent only to `api.github.com`. It
  is never logged or written to disk.
- Target code is never executed, installed or built — only read.

## Local use

Requires Node 20+. On GitHub hosted runners the action uses the Node found on
`PATH`, unchanged. When no Node is on `PATH`, it falls back to the highest
Node in `$RUNNER_TOOL_CACHE` (`node/*/x64/bin/node`, any major) and verifies
that the selected binary reports a major version of 20 or above before
running. When no supported Node exists it fails with a clear error and exit
code 2. Self-hosted runners without a tool cache need Node 20+ on `PATH`.

```bash
node script/smoke-test.mjs                       # fixture scan + assertions
node src/main.js --path /path/to/repo --dry-run  # print the report, no comment
node src/main.js --path . --threshold 50 --dry-run
```

`--json` prints the raw result object instead of Markdown.

Exit codes: `0` below threshold, `1` at or above threshold, `2` bad input or an
unexpected failure.

## Develop

```
src/analysis.js   copied verbatim from slopcheck/src/analysis.js
src/scan.js       git/file-tree listing and fs reads
src/report.js     Markdown rendering and threshold decision
src/github.js     minimal REST client for comment create/update
src/main.js       input parsing, outputs, summary, exit code
script/smoke-test.mjs
test/fixtures/risky/
```

`npm test` runs the path filtering tests and the smoke test. When the upstream analysis module changes, copy
it over again rather than editing it here, so CI and the website stay in sync.

The fixture under `test/fixtures/risky/` deliberately contains a committed
`.env`, a bare PEM private-key header and a `node_modules/` directory that is
tracked on purpose (the `.gitignore` re-includes it). Nothing in it is or ever
was a working credential; the fixture is what makes the checks testable.

## Contributions

Outside engineers have merged changes into this repository after independent review. Who
they are and what landed is listed at [axionventures.com.au/contributors](https://axionventures.com.au/contributors?utm_source=github&utm_medium=referral&utm_campaign=first-external-contributions).

## Commercial support

This Action is free and MIT-licensed. Axion Ventures also offers the paid [SlopCheck report](https://slopcheck.axionventures.com.au/report/) (A$79), [Tender Check](https://axionventures.com.au/tender-check) (A$490 ex GST), and an [Axion Assure](https://axionventures.com.au/assure) launch-readiness pass (A$990 ex GST).

MIT licensed. Maintained by Axion Ventures, Melbourne.
