/**
 * __tests__/security/supplyChainProvenance.test.ts
 *
 * Verification suite for supply-chain provenance, SBOM generation,
 * lockfile enforcement, secret scanning, and dependency gating (Issue #481).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(ROOT, "scripts/supply-chain.mjs");

function runSupplyChain(args: string[], cwd = ROOT): string {
  return execFileSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 20_000,
  });
}

describe("Supply-Chain Provenance & Dependency Controls (Issue #481)", () => {
  it("enforces npm and Cargo lockfiles on the repository", () => {
    const out = runSupplyChain(["verify-locks", "--json"]);
    const parsed = JSON.parse(out);
    expect(parsed.passed).toBe(true);
    expect(parsed.npmPackageCount).toBeGreaterThan(100);
    expect(parsed.cargoPackageCount).toBeGreaterThan(20);
    expect(parsed.findings).toEqual([]);
  });

  it("rejects unpinned ranges and missing Cargo checksums in isolated fixtures", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-lock-fail-"));
    try {
      fs.mkdirSync(path.join(tmpDir, "contract"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "bad-app", version: "1.0.0", dependencies: { lodash: "*" } }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "node_modules/lodash": { version: "4.17.21", resolved: "https://registry.npmjs.org/lodash/-/lodash-4.17.21.tgz" },
          },
        }),
      );
      fs.writeFileSync(
        path.join(tmpDir, "contract", "Cargo.toml"),
        '[package]\nname = "bad"\nversion = "0.1.0"\n[dependencies]\nsoroban-sdk = "*"\n',
      );
      fs.writeFileSync(
        path.join(tmpDir, "contract", "Cargo.lock"),
        'version = 4\n\n[[package]]\nname = "soroban-sdk"\nversion = "21.7.6"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
      );

      expect(() => runSupplyChain(["verify-locks", "--root", tmpDir])).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("generates CycloneDX 1.5 and SPDX 2.3 SBOMs covering npm and Cargo packages", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-sbom-"));
    try {
      const out = runSupplyChain(["sbom", "--out-dir", tmpDir, "--json"]);
      const summary = JSON.parse(out);
      expect(summary.npmPackageCount).toBeGreaterThan(100);
      expect(summary.cargoPackageCount).toBeGreaterThan(20);

      const cdx = JSON.parse(fs.readFileSync(path.join(tmpDir, "sbom.cdx.json"), "utf8"));
      expect(cdx.bomFormat).toBe("CycloneDX");
      expect(cdx.specVersion).toBe("1.5");
      expect(cdx.components.some((c: { purl: string }) => c.purl.startsWith("pkg:npm/"))).toBe(true);
      expect(cdx.components.some((c: { purl: string }) => c.purl.startsWith("pkg:cargo/soroban-sdk@"))).toBe(true);

      const spdx = JSON.parse(fs.readFileSync(path.join(tmpDir, "sbom.spdx.json"), "utf8"));
      expect(spdx.spdxVersion).toBe("SPDX-2.3");
      expect(spdx.dataLicense).toBe("CC0-1.0");
      expect(spdx.packages.length).toBeGreaterThan(120);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("generates and verifies signed SLSA v1.0 provenance and rejects tampered bundles", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-prov-"));
    const bundleDir = path.join(tmpDir, "bundle");
    const evidencePath = path.join(tmpDir, "supply-chain-provenance.json");

    try {
      const provOut = runSupplyChain([
        "provenance",
        "--out-dir",
        bundleDir,
        "--evidence-out",
        evidencePath,
        "--json",
      ]);
      const prov = JSON.parse(provOut);
      expect(prov.passed).toBe(true);
      expect(prov.sbomGenerated).toBe(true);
      expect(prov.provenanceSigned).toBe(true);
      expect(prov.signatureVerified).toBe(true);
      expect(prov.locksEnforced).toBe(true);

      const verifyOut = runSupplyChain(["verify", "--bundle-dir", bundleDir, "--json"]);
      const verified = JSON.parse(verifyOut);
      expect(verified.verified).toBe(true);
      expect(verified.signatureVerified).toBe(true);
      expect(verified.verifiedSubjects).toContain("package-lock.json");
      expect(verified.verifiedSubjects).toContain("contract/Cargo.lock");
      expect(verified.verifiedSubjects).toContain("sbom.cdx.json");

      const envelope = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
      expect(envelope.name).toBe("supply-chain-provenance");
      expect(envelope.data.passed).toBe(true);

      // Tamper with SBOM after signing -> verification must fail closed
      const cdxPath = path.join(bundleDir, "sbom.cdx.json");
      const originalCdx = fs.readFileSync(cdxPath, "utf8");
      fs.writeFileSync(cdxPath, originalCdx + "\n// tampered\n");
      expect(() => runSupplyChain(["verify", "--bundle-dir", bundleDir])).toThrow();

      // Restore SBOM and tamper with DSSE signature -> verification must fail closed
      fs.writeFileSync(cdxPath, originalCdx);
      const dssePath = path.join(bundleDir, "provenance.dsse.json");
      const dsse = JSON.parse(fs.readFileSync(dssePath, "utf8"));
      const sigBuf = Buffer.from(dsse.signatures[0].sig, "base64");
      sigBuf[0] ^= 0xff;
      dsse.signatures[0].sig = sigBuf.toString("base64");
      fs.writeFileSync(dssePath, JSON.stringify(dsse, null, 2));
      expect(() => runSupplyChain(["verify", "--bundle-dir", bundleDir])).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("scans the repository with zero critical secret findings and gates exposed secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-secrets-"));
    const evidencePath = path.join(tmpDir, "secret-scan.json");

    try {
      const repoScanOut = runSupplyChain(["scan-secrets", "--evidence-out", evidencePath, "--json"]);
      const repoScan = JSON.parse(repoScanOut);
      expect(repoScan.passed).toBe(true);
      expect(repoScan.criticalCount).toBe(0);
      expect(repoScan.scannedFiles).toBeGreaterThan(100);

      const envelope = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
      expect(envelope.name).toBe("secret-scan");
      expect(envelope.data.passed).toBe(true);

      // Plant synthetic secrets in an isolated temp workspace
      const dirtyDir = path.join(tmpDir, "dirty-repo");
      fs.mkdirSync(dirtyDir, { recursive: true });
      const fakePemHeader = "-----BEGIN " + "PRIVATE KEY-----";
      const fakeGhToken = "ghp_" + "A1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q7R8";
      const fakeStellarSeed = "SB" + "A".repeat(54);
      fs.writeFileSync(
        path.join(dirtyDir, "leaked.ts"),
        `export const k = "${fakePemHeader}";\nexport const t = "${fakeGhToken}";\nexport const s = "${fakeStellarSeed}";\n`,
      );

      expect(() => runSupplyChain(["scan-secrets", "--root", dirtyDir])).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("gates releases on critical or high dependency advisories", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-depscan-"));
    const cleanAudit = path.join(tmpDir, "clean.json");
    const criticalAudit = path.join(tmpDir, "critical.json");

    try {
      fs.writeFileSync(cleanAudit, JSON.stringify({ metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 1 } } }));
      const cleanRes = JSON.parse(runSupplyChain(["scan-deps", "--npm-audit", cleanAudit, "--json"]));
      expect(cleanRes.passed).toBe(true);

      fs.writeFileSync(criticalAudit, JSON.stringify({ metadata: { vulnerabilities: { critical: 1, high: 0 } } }));
      expect(() => runSupplyChain(["scan-deps", "--npm-audit", criticalAudit])).toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("configures automated Dependabot updates, CODEOWNERS review, and release-policy gates", () => {
    expect(fs.existsSync(path.join(ROOT, ".github/dependabot.yml"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, ".github/CODEOWNERS"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, ".github/workflows/dependency-compatibility.yml"))).toBe(true);

    const policy = JSON.parse(fs.readFileSync(path.join(ROOT, "release/readiness-policy.json"), "utf8"));
    const ids = new Set(policy.requirements.map((r: { id: string }) => r.id));
    expect(ids.has("SEC-03")).toBe(true);
    expect(ids.has("DEP-03")).toBe(true);
    expect(ids.has("DEP-04")).toBe(true);
  });
});
