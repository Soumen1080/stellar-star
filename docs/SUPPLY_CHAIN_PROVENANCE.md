# Supply-Chain Provenance & Dependency Controls (#481)

Stellar-star enforces reproducible build inputs, Software Bill of Materials (SBOM) generation, cryptographically signed SLSA v1.0 provenance, lockfile integrity, dependency/secret scanning, and automated reviewed dependency updates before any financial release is promoted.

## 1. Controls Overview

| Control | Implementation | Gate / Enforcement |
| :--- | :--- | :--- |
| **SBOM Generation** | `npm run supply-chain:sbom` | Produces CycloneDX 1.5 (`sbom.cdx.json`) and SPDX 2.3 (`sbom.spdx.json`) covering `npm` (`package-lock.json`) and `cargo` (`contract/Cargo.lock`) components. |
| **Signed Provenance** | `npm run supply-chain:provenance` & `actions/attest-build-provenance@v2` | Produces an in-toto / SLSA v1.0 provenance statement (`provenance.slsa.json`) signed via Ed25519 DSSE (`provenance.dsse.json`), plus Sigstore GitHub Artifact Attestations on releases. |
| **Lockfile Enforcement** | `npm run supply-chain:locks`, `npm ci`, `cargo test --locked` | Rejects unbounded ranges (`*`, `latest`, `>=`), missing `integrity` hashes, non-HTTPS npm tarballs, and unpinned Cargo crates (`DEP-01`, `DEP-03`). |
| **Dependency Vulnerability Gate** | `npm audit --omit=dev --json` + `npm run supply-chain:deps` | Critical and high severity advisories fail `DEP-02` and block `PUBLIC` promotion. |
| **Secret Scanning** | `npm run supply-chain:secrets` | Scans tracked source files for PEM private keys, Stellar secret seeds, AWS keys, GitHub tokens, live payment keys, and hardcoded JWTs (`SEC-03`). |
| **Automated Reviewed Updates** | [`.github/dependabot.yml`](../.github/dependabot.yml) + [`.github/CODEOWNERS`](../.github/CODEOWNERS) + [`dependency-compatibility.yml`](../.github/workflows/dependency-compatibility.yml) | Weekly Dependabot PRs for npm, Cargo (`contract/`), and GitHub Actions run full compatibility scans and require maintainer approval. |

## 2. Generating & Verifying Artifacts Locally

```bash
# 1. Enforce npm and Cargo lockfiles
npm run supply-chain:locks

# 2. Scan repository for exposed secrets
npm run supply-chain:secrets

# 3. Generate SBOMs (CycloneDX 1.5 + SPDX 2.3) and signed SLSA provenance
npm run supply-chain:provenance -- --out-dir release/supply-chain

# 4. Verify DSSE Ed25519 signature and all subject SHA-256 digests
npm run supply-chain:verify -- --bundle-dir release/supply-chain
```

## 3. Retrieving & Verifying CI Release Artifacts

Every CI and `Production Check` workflow run uploads retrievable artifacts (90-day retention):
- `release-scorecard-<run>-<attempt>` / `ci-supply-chain-<run>`: contains `release/supply-chain/sbom.cdx.json`, `sbom.spdx.json`, `provenance.slsa.json`, `provenance.dsse.json`, `provenance.pub.pem`, and scorecard evidence envelopes.
- `dependency-compatibility-artifacts-<run>`: uploaded for every dependency/lockfile PR.

To verify a downloaded bundle locally:

```bash
node scripts/supply-chain.mjs verify --bundle-dir path/to/supply-chain
```

For GitHub Sigstore attestations generated on push/promotion runs:

```bash
gh attestation verify release/supply-chain/provenance.slsa.json --repo Soumen1080/stellar-star
```
