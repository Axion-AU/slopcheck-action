# Contributing to slopcheck-action

Thanks for looking. This repository is a zero-dependency Node 20+ composite
GitHub Action. There is nothing to install and no build step.

## Prerequisites

- Node 20 or newer (`node --version`). The action's own `engines` field and
  the workflow guard require major version 20 or above.

## Running the tests

```bash
npm test
```

That runs `node --test` over `test/` and then the smoke test in
`script/smoke-test.mjs`, which scans `test/fixtures/risky` end to end and
pins its documented score. No network, token, or `npm install` is needed.

Useful single checks while working:

```bash
node --test test/fixtures.test.js
node script/smoke-test.mjs
node src/main.js --path . --dry-run
```

## Synthetic fixtures only

Everything under `test/fixtures/` must be synthetic:

- Invented package names, placeholder lockfiles, and one-line source files
  written for the fixture. Never copy a real repository, a customer's code,
  or a private codebase into a fixture.
- Never commit real secrets, tokens, or key-shaped strings outside the
  deliberate `risky` fixture, which exists to trigger the secret-pattern
  finding. Its `.env` holds a fake value on purpose; keep it obviously fake.
- A "clean" fixture should scan with zero findings. If a change to the
  analysis rules makes one score above zero, decide whether the rule or the
  fixture is wrong, and say so in the pull request.

Current fixtures:

- `python-clean`: `pyproject.toml`, `uv.lock`, `src/app.py`,
  `tests/test_core.py`.
- `go-clean`: `go.mod`, `go.sum`, `main.go`, `main_test.go`.
- `risky`: the TypeScript sample the smoke test pins at score 83.

## Guidelines

- Keep the zero-dependency rule. `src/analysis.js` is pure and shared with
  the website scanner, so it must stay free of Node APIs, DOM, and network.
- Deterministic output matters: findings are sorted by points, and tests pin
  scores and finding ids rather than prose.
- Small, single-purpose pull requests with the test output in the
  description are easiest to review.
