/**
 * __tests__/release/supplyChain.test.ts
 *
 * Verification suite for supply-chain provenance (#481):
 *   - CycloneDX 1.5 SBOM generation across npm + Cargo lockfiles
 *   - Ed25519 SLSA provenance signing and tamper rejection
 *   - npm & Cargo lockfile enforcement
 *   - Critical/high dependency advisory gating
 *   - Secret scanning with zero false positives on repo & redaction of findings
 *   - End-to-end CLI execution
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  generateCycloneDxSbom,
  generateEphemeralProvenanceKeyPair,
  generateSignedProvenance,
  parseCargoLock,
  scanDependencyAdvisories,
  scanRepositorySecrets,
  verifyLockfiles,
  verifySignedProvenance,
} from "@/lib/release/supplyChain";

const ROOT = path.resolve(__dirname, "../..");

describe("Supply-Chain Provenance & Security Controls (Issue #481)", () => {
  const packageJsonRaw = fs.readFileSync(path.join(ROOT, "package.json"), "utf8");
  const packageLockRaw = fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8");
  const cargoTomlRaw = fs.readFileSync(path.join(ROOT, "contract/Cargo.toml"), "utf8");
  const cargoLockRaw = fs.readFileSync(path.join(ROOT, "contract/Cargo.lock"), "utf8");

  it("generates a CycloneDX 1.5 SBOM covering both npm and Cargo locked components", () => {
    const sbom = generateCycloneDxSbom({
      packageJsonRaw,
      packageLockRaw,
      cargoTomlRaw,
      cargoLockRaw,
      commit: "deadbeef1234",
      now: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(sbom.bomFormat).toBe("CycloneDX");
    expect(sbom.specVersion).toBe("1.5");
    expect(sbom.components.some((c) => c.purl.startsWith("pkg:npm/"))).toBe(true);
    expect(sbom.components.some((c) => c.purl.startsWith("pkg:cargo/soroban-sdk@"))).toBe(true);
    expect(sbom.metadata.properties.some((p) => p.name === "lockfile.npm.sha256")).toBe(true);
    expect(sbom.metadata.properties.some((p) => p.name === "lockfile.cargo.sha256")).toBe(true);
  });

  it("enforces both npm package-lock.json and Rust contract/Cargo.lock integrity", () => {
    const res = verifyLockfiles({
      packageJsonRaw,
      packageLockRaw,
      cargoTomlRaw,
      cargoLockRaw,
    });
    expect(res.valid).toBe(true);
    expect(res.npmChecked).toBeGreaterThan(10);
    expect(res.cargoChecked).toBeGreaterThanOrEqual(2);
    expect(res.findings).toEqual([]);
  });

  it("rejects missing Cargo.lock checksums or unbounded npm/Cargo ranges", () => {
    const badPkg = JSON.stringify({ dependencies: { foo: "*" } });
    const badLock = JSON.stringify({ lockfileVersion: 3, packages: {} });
    const badCargoToml = `[package]\nname = "x"\n[dependencies]\nsoroban-sdk = ">=21.0.0"\n`;
    const badCargoLock = `[[package]]\nname = "soroban-sdk"\nversion = "21.7.6"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`;

    const res = verifyLockfiles({
      packageJsonRaw: badPkg,
      packageLockRaw: badLock,
      cargoTomlRaw: badCargoToml,
      cargoLockRaw: badCargoLock,
    });

    expect(res.valid).toBe(false);
    expect(res.findings.join("\n")).toMatch(/unbounded range/);
    expect(res.findings.join("\n")).toMatch(/not locked in package-lock\.json/);
    expect(res.findings.join("\n")).toMatch(/unbounded version/);
    expect(res.findings.join("\n")).toMatch(/lacks a valid SHA-256 checksum/);
  });

  it("signs SLSA provenance with Ed25519 and rejects tampered statements or wrong keys", () => {
    const keys = generateEphemeralProvenanceKeyPair();
    const otherKeys = generateEphemeralProvenanceKeyPair();

    const envelope = generateSignedProvenance({
      subjectName: "stellar-star-release",
      subjectDigestSha256: "a".repeat(64),
      repository: "Soumen1080/stellar-star",
      ref: "refs/heads/main",
      commit: "abc123",
      nodeVersion: "v20.18.0",
      builderId: "https://github.com/actions/runner",
      invocationId: "run-42",
      materials: [{ uri: "git+package-lock.json", digest: { sha256: "b".repeat(64) } }],
      privateKeyPem: keys.privateKeyPem,
      publicKeyPem: keys.publicKeyPem,
      keyId: keys.keyId,
    });

    expect(verifySignedProvenance(envelope, keys.publicKeyPem)).toEqual({ valid: true, errors: [] });
    expect(verifySignedProvenance(envelope, otherKeys.publicKeyPem).valid).toBe(false);

    const tampered = structuredClone(envelope);
    tampered.statement.predicate.buildDefinition.externalParameters.commit = "evil999";
    const tamperedCheck = verifySignedProvenance(tampered, keys.publicKeyPem);
    expect(tamperedCheck.valid).toBe(false);
    expect(tamperedCheck.errors.join("\n")).toMatch(/digest mismatch/i);
  });

  it("gates releases on critical or high dependency advisories while allowing low/moderate", () => {
    const clean = scanDependencyAdvisories({
      npmAuditJsonRaw: JSON.stringify({
        metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 2, low: 1, info: 0 } },
        vulnerabilities: { minimist: { severity: "moderate", via: [{ title: "Prototype Pollution", source: 123 }] } },
      }),
    });
    expect(clean.passed).toBe(true);
    expect(clean.blockingAdvisories).toEqual([]);

    const critical = scanDependencyAdvisories({
      npmAuditJsonRaw: JSON.stringify({
        metadata: { vulnerabilities: { critical: 1, high: 0, moderate: 0, low: 0, info: 0 } },
        vulnerabilities: {
          "bad-pkg": { severity: "critical", via: [{ title: "RCE", source: 999 }] },
        },
      }),
      cargoAdvisories: [
        {
          ecosystem: "cargo",
          packageName: "example-crate",
          version: "0.1.0",
          severity: "high",
          id: "RUSTSEC-2026-0001",
          title: "Memory safety bug",
        },
      ],
    });
    expect(critical.passed).toBe(false);
    expect(critical.blockingAdvisories).toHaveLength(2);
    expect(critical.findings).toHaveLength(2);
  });

  it("detects leaked secrets with redaction and ignores documented placeholders and test fixtures", () => {
    const fakePem = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
    const fakeSeed = "S" + "B".repeat(55); // repeated char placeholder -> ignored
    const realLookingSeed = "SBQWY35432523626263636363636363636363636363636363636ABCD";
    const fakeGh = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";

    const res = scanRepositorySecrets([
      { path: "lib/leak.ts", content: `const k = "${fakePem}";\nconst s = "${realLookingSeed}";\nconst g = "${fakeGh}";` },
      { path: "__tests__/fixture.test.ts", content: `const seed = "${realLookingSeed}";` },
      { path: "docs/example.md", content: `Example: ${fakeSeed}` },
    ]);

    expect(res.passed).toBe(false);
    expect(res.findings.map((f) => f.ruleId).sort()).toEqual([
      "SEC-GITHUB-TOKEN",
      "SEC-PEM-PRIVATE-KEY",
      "SEC-STELLAR-SEED",
    ]);
    for (const f of res.findings) {
      expect(f.redactedPreview).not.toContain(realLookingSeed);
      expect(f.redactedPreview).not.toContain(fakeGh);
    }
  });

  it("parses Cargo.lock packages accurately", () => {
    const pkgs = parseCargoLock(cargoLockRaw);
    expect(pkgs.some((p) => p.name === "settlex-contract")).toBe(true);
    expect(pkgs.some((p) => p.name === "soroban-sdk")).toBe(true);
  });

  it("runs scripts/supply-chain.ts check CLI offline and writes retrievable SBOM, provenance, and evidence", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stellar-star-sc-cli-"));
    const evidencePath = path.join(tmpDir, "supply-chain.json");
    try {
      execFileSync(
        "npx",
        [
          "tsx",
          path.join(ROOT, "scripts/supply-chain.ts"),
          "check",
          "--offline",
          "--out-dir",
          tmpDir,
          "--evidence-out",
          evidencePath,
        ],
        { cwd: ROOT, stdio: "pipe" },
      );

      const sbom = JSON.parse(fs.readFileSync(path.join(tmpDir, "sbom.cdx.json"), "utf8"));
      const prov = JSON.parse(fs.readFileSync(path.join(tmpDir, "provenance.intoto.json"), "utf8"));
      const ev = JSON.parse(fs.readFileSync(evidencePath, "utf8"));

      expect(sbom.bomFormat).toBe("CycloneDX");
      expect(verifySignedProvenance(prov).valid).toBe(true);
      expect(ev.name).toBe("supply-chain");
      expect(ev.data.passed).toBe(true);
      expect(ev.data.lockfilesEnforced).toBe(true);
      expect(ev.data.secretFindingsCount).toBe(0);

      // verify-provenance must fail closed without a trusted public key
      expect(() =>
        execFileSync(
          "npx",
          ["tsx", path.join(ROOT, "scripts/supply-chain.ts"), "verify-provenance", "--file", path.join(tmpDir, "provenance.intoto.json")],
          { cwd: ROOT, stdio: "pipe" },
        ),
      ).toThrow();

      // verify-provenance must reject provenance signed by an untrusted key
      const untrustedPub = path.join(tmpDir, "untrusted.pub.pem");
      fs.writeFileSync(untrustedPub, generateEphemeralProvenanceKeyPair().publicKeyPem, "utf8");
      expect(() =>
        execFileSync(
          "npx",
          [
            "tsx",
            path.join(ROOT, "scripts/supply-chain.ts"),
            "verify-provenance",
            "--file",
            path.join(tmpDir, "provenance.intoto.json"),
            "--public-key",
            untrustedPub,
          ],
          { cwd: ROOT, stdio: "pipe" },
        ),
      ).toThrow();

      // verify-provenance passes when given the matching trusted public key
      const trustedPub = path.join(tmpDir, "trusted.pub.pem");
      fs.writeFileSync(trustedPub, prov.publicKeyPem, "utf8");
      expect(() =>
        execFileSync(
          "npx",
          [
            "tsx",
            path.join(ROOT, "scripts/supply-chain.ts"),
            "verify-provenance",
            "--file",
            path.join(tmpDir, "provenance.intoto.json"),
            "--public-key",
            trustedPub,
          ],
          { cwd: ROOT, stdio: "pipe" },
        ),
      ).not.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
