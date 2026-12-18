# Dependency Maintenance & Obsolete Transitive Dependency Audit (#512)

This document records the parent dependency trace, small-group upgrades, lockfile/audit comparisons, and remaining blocked indirect dependencies for Stellar-star (`package.json` and `package-lock.json`), addressing Issue #512 and section 15 of [`repiar.md`](../repiar.md).

---

## 1. Scope & Lifecycle Classification

Indirect dependency warnings are grouped by the **direct dependency** in [`package.json`](../package.json) that introduces them and classified by runtime exposure:

| Direct Dependency | Lifecycle Scope | Deprecated / Vulnerable Indirect Package(s) | Dependency Chain (Baseline) |
| :--- | :--- | :--- | :--- |
| `jest` (`^29.7.0`) | **Test-only** (`devDependencies`) | `inflight@1.0.6`, `glob@7.2.3` (4 nested copies) | `jest@29.7.0` → `@jest/core@29.7.0` → `@jest/reporters@29.7.0` / `jest-config@29.7.0` / `jest-runtime@29.7.0` → `glob@7.2.3` → `inflight@1.0.6`<br>`jest@29.7.0` → `@jest/core@29.7.0` → `@jest/transform@29.7.0` → `babel-plugin-istanbul@6.1.1` → `test-exclude@6.0.0` → `glob@7.2.3` → `inflight@1.0.6` |
| `jest-environment-jsdom` (`^30.3.0`) | **Test-only** (`devDependencies`) | `whatwg-encoding@3.1.1` | `jest-environment-jsdom@30.3.0` → `jsdom@26.1.0` → `whatwg-encoding@3.1.1`<br>`jest-environment-jsdom@30.3.0` → `jsdom@26.1.0` → `html-encoding-sniffer@4.0.0` → `whatwg-encoding@3.1.1` |
| `eslint` (`^9`) | **Build / lint-time** (`devDependencies`) | `cross-spawn@7.0.6` (critical Windows command/arg injection advisories) | `eslint@9.39.4` → `cross-spawn@7.0.6` (also via `execa@5.1.1`) |
| `@stellar/freighter-api` (`^6.0.1`) | **Shipped to users** (`dependencies`) | `@stellar/freighter-api@6.0.1` (deprecated on npm), `semver@7.7.1` / `7.8.5` (`GHSA-rfgr-cjwv-66j6`, moderate) | Direct prod dependency (`@stellar/freighter-api@6.0.1` deprecated in favor of `@stellar/varial-sdk`; pins `"semver": "7.7.1"`) |

---

## 2. Candidate Upgrades Applied

Compatible parents were upgraded in small groups and resolved against `package-lock.json` without introducing blind `overrides`.

### Group 1 — Jest Test-Runner & Type Alignment (`devDependencies`, test-only)

- **Package changes:**
  - `jest`: `^29.7.0` (locked `29.7.0`) → `^30.5.2` (locked `30.5.2`)
  - `@types/jest`: `^29.5.12` (locked `29.5.14`) → `^30.0.0` (locked `30.0.0`)
  - `jest-environment-jsdom`: `^30.3.0` (locked `30.3.0`) → `^30.5.2` (locked `30.5.2`)
  - `ts-jest`: remains `^29.4.9` (locked `29.4.15`, which declares peer dependency `"jest": "^29.0.0 || ^30.0.0"`)
- **Rationale:** `package.json` previously mixed `jest-environment-jsdom@^30.3.0` with `jest@^29.7.0` and `@types/jest@^29.5.12`. Aligning the Jest stack to `30.5.2` resolves the major-version skew cleanly.
- **Warnings / packages resolved:**
  - Completely removes `inflight@1.0.6` (along with legacy transitive helpers `once@1.4.0`, `wrappy@1.0.2`, `fs.realpath@1.0.0`, `path-is-absolute@1.0.1`, `inherits@2.0.4`).
  - Eliminates all four `glob@7.2.3` copies (`@jest/reporters`, `jest-config`, `jest-runtime`, `test-exclude`).
- **Behavior most likely to change:**
  - Jest 30 test discovery and module resolution (`@jest/core`, `jest-config`, `jest-haste-map`, `jest-runtime` `29.7.0` → `30.5.x`), `@sinonjs/fake-timers` (`10.3.0` → `15.5.0`), and coverage instrumentation (`babel-plugin-istanbul` `6.1.1` → `8.0.0`).
  - Source scan of `__tests__/` confirmed zero usages of Jest 29 removed assertion aliases (`toThrowError`, `toBeCalled`, `toReturn`, `lastCalledWith`, `nthCalledWith`, `lastReturnedWith`, `nthReturnedWith`, `addMatchers`, `resetModuleRegistry`, `runTimersToTime`) and zero `--testPathPattern` CLI invocations.

### Group 2 — Lockfile-Only Security Patch Updates (`package-lock.json`)

- **Package changes (within existing semver ranges):**
  - `cross-spawn`: `7.0.6` → `7.1.2` (`devDependencies`, via `eslint` / `execa`)
  - `semver`: hoisted `7.8.5` → `7.8.6` (`dependencies`) and nested `6.3.1` → `6.3.2` (`devDependencies`)
- **Warnings / advisories resolved:**
  - Resolves the `1 critical` advisory on `cross-spawn` (`7.0.0 - 7.1.0`: `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`).
  - Clears the hoisted `node_modules/semver` node from `GHSA-rfgr-cjwv-66j6`.
- **Behavior most likely to change:**
  - Windows shell/argument quoting in `cross-spawn` when invoked by ESLint/tooling subprocesses; ReDoS-hardened range parsing in hoisted `semver`.

---

## 3. Before / After Fresh Installation & Audit Comparison

### Lockfile Tree Comparison (`package-lock.json`)

| Metric | Baseline (`HEAD`) | After Upgrades | Delta |
| :--- | :---: | :---: | :---: |
| Total locked npm packages | `914` | `870` | `-44` (`119` removed, `90` updated, `75` added) |
| Production packages (`prod`) | `167` | `168` | `+1` |
| Development packages (`dev`) | `709` | `665` | `-44` |
| `inflight@1.0.6` instances | `1` | `0` | Removed |
| `glob@7.2.3` instances | `4` | `0` | Removed |
| `whatwg-encoding@3.1.1` instances | `1` | `1` | Blocked upstream |

### Dependency Audit Comparison

| Audit Command | Baseline (`HEAD`) | After Upgrades | Gate Result |
| :--- | :--- | :--- | :--- |
| `npm audit --omit=dev --json` | `0 critical`, `0 high`, `2 moderate` (`node_modules/semver`, `node_modules/@stellar/freighter-api/node_modules/semver`, `@stellar/freighter-api`) | `0 critical`, `0 high`, `2 moderate` (only nested `node_modules/@stellar/freighter-api/node_modules/semver@7.7.1` + `@stellar/freighter-api`) | Passes `DEP-02` (`supply-chain:deps`: 0 critical/high) |
| `npm audit --json` (all dependencies) | `22` total (`21 moderate`, `1 critical`) | `20` total (`20 moderate`, `0 critical`) | Critical `cross-spawn` advisory eliminated |

### Verification Evidence

- **Executed locally (lockfile-only, no `node_modules` installed):**
  - `node scripts/supply-chain.mjs verify-locks` → passed (`870` npm packages, `162` cargo crates).
  - `node scripts/supply-chain.mjs scan-deps` (against live `npm audit --omit=dev --json`) → passed (`0` critical/high advisories).
  - `node scripts/supply-chain.mjs scan-secrets` → passed (`994` files scanned, `0` critical findings).
- **Required in CI / clean `npm ci` environment:**
  - `npm ci` (fresh lockfile install)
  - `npx tsc --noEmit` & `npm run lint`
  - `npm test -- --runInBand` (verifies Jest 30 test discovery and jsdom tests)
  - `npm run build` & `npm run test:security-build` (verifies Next.js browser production build)

---

## 4. Remaining Dependencies, Owners & Blocking Upgrades

| Remaining Package | Scope | Direct Owner in `package.json` | Blocking Reason / Required Migration |
| :--- | :--- | :--- | :--- |
| `whatwg-encoding@3.1.1` (deprecated) | Test-only (`dev`) | `jest-environment-jsdom` (`^30.5.2`) | `jest-environment-jsdom@30.5.2` pins `jsdom@^26.1.0`, which depends on `whatwg-encoding@^3.1.1` and `html-encoding-sniffer@^4.0.0`. Removal requires an upstream `jest-environment-jsdom` release (Jest 31+) targeting `jsdom >= 27` (which uses `@exodus/bytes`). Do not force a `jsdom` override across Jest 30. |
| `glob@13.0.7` (deprecated) | Test-only (`dev`) | `jest` (`^30.5.2`) | `@jest/reporters@30.5.2`, `jest-config@30.5.2`, and `jest-runtime@30.5.2` require `glob@^13.0.6`, which the package author marked deprecated in favor of `glob@15`. Blocked until upstream Jest upgrades to `glob >= 15` or removes `glob`. (`inflight` is no longer pulled in.) |
| `glob@10.5.0` (deprecated) | Test-only (`dev`) | `jest` (`^30.5.2`) | `@jest/transform@30.5.2` → `babel-plugin-istanbul@8.0.0` → `test-exclude@7.0.2` requires `glob@^10.4.1`. Blocked until upstream `test-exclude` / `babel-plugin-istanbul` upgrades its `glob` range. (`inflight` is no longer pulled in.) |
| `@stellar/freighter-api@6.0.1` (deprecated) & nested `semver@7.7.1` (`GHSA-rfgr-cjwv-66j6`, moderate) | Shipped to users (`prod`) | `@stellar/freighter-api` (`^6.0.1`) | Latest `6.0.2` still pins `"semver": "7.7.1"` and carries the same deprecation notice recommending `@stellar/varial-sdk`. Removal requires a planned wallet SDK migration from `@stellar/freighter-api` to `@stellar/varial-sdk`. |
| `@typescript-eslint/*@6.15.0` peer mismatch (`eslint@9.39.4`) | Build / lint-time (`dev`) | `eslint-config-next` (`^15.5.26`) | Tracked separately in [`repiar.md`](../repiar.md) §13; resolving requires migrating `next` / `eslint-config-next` to 16.x or aligning ESLint peer packages as a dedicated lint/framework change. |
