# Round 86 — Patch a test-only page-reading component (audit WBNB-U002)

**Confirmed by Daniele on 16 December 2026** («Go ahead in your proposed order», after Claude's check of the three proposals and the recommendation «yes to the proposals»). Source: weekly audit finding `WBNB-U002` (medium); the audit pipeline held it for a Round because it changes dependencies. The private draft is `state/rounds/WBNB-U002-c1.md` in the private audit repository.

## Why

`css-what` 8.0.0 has three published moderate advisories. Fixed in 8.1.0. It reaches this repository only through `linkedom` → `css-select`, and `linkedom` is a devDependency used by test files under `scripts/`. No file the website or the server runs loads it, and there is no build step that could bundle it. GitHub's Dependabot PR #377 makes the same lockfile-only bump.

## What changes

Nothing visible. Only `package-lock.json` (the record of test-tool versions), plus one offline test.

## Does not touch

App code, database, settings, legal text. `package.json` and every direct pin stay as they are.

## Decisions (Daniele, 16 December 2026 — proposals accepted)

1. One-time lockfile refresh only; no `overrides` in `package.json`.
2. Add a small offline test that fails if any server or website file ever imports the test-only page tools.
3. No dependency scan in CI in this Round (the weekly audit runs it; CI changes are separate work).

## Phases

| Phase | Scope | Test gate (plus the whole suite) |
|---|---|---|
| 1 — Lockfile and guard | `css-what` → 8.1.0 in `package-lock.json` only; `npm ls` shows no other version change; `npm audit` clean for `css-what`; new `scripts/round86-test-tools-guard.test.mjs` | Guard test (fails if `api/`, `lib/`, root `*.js`/`*.html` import `linkedom`, `css-select`, `css-what`, `jsdom`, `playwright` or `@electric-sql/pglite`; `linkedom` stays a devDependency); full suite |
| 2 — Close | PR, `regression`, merge, deployment healthy, `npm run test:live`, CHANGELOG; Dependabot PR #377 closed as superseded | CI green, live smoke |
