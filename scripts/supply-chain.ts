/**
 * scripts/supply-chain.ts
 *
 * Supply-chain provenance, SBOM generation, lockfile enforcement,
 * dependency advisory scanning, and secret scanning CLI (Issue #481).
 *
 * Commands:
 *   npx tsx scripts/supply-chain.ts sbom [--out release/out/sbom.cdx.json]
 *   npx tsx scripts/supply-chain.ts provenance [--sbom release/out/sbom.cdx.json] [--out release/out/provenance.intoto.json]
 *   npx tsx scripts/supply-chain.ts verify-provenance --file release/out/provenance.intoto.json
 *   npx tsx scripts/supply-chain.ts scan [--audit-json <file>] [--offline]
 *   npx tsx scripts/supply-chain.ts check [--out-dir release/out] [--evidence-out release/evidence/supply-chain.json] [--offline]
 */

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeEvidenceEnvelope, sha256 } from "../lib/release/scorecard";
import {
  generateCycloneDxSbom,
  generateEphemeralProvenanceKeyPair,
  generateSignedProvenance,
  scanDependencyAdvisories,
  scanRepositorySecrets,
  verifyLockfiles,
  verifySignedProvenance,
  type SignedProvenanceEnvelope,
} from "../lib/release/supplyChain";

const ROOT = path.resolve(__dirname, "..");

function arg(args: string[], name: string): string | undefined {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.resolve(ROOT, rel), "utf8");
}

function readOptionalRepoFile(rel: string): string | undefined {
  try {
    return fs.readFileSync(path.resolve(ROOT, rel), "utf8");
  } catch {
    return undefined;
  }
}

function gitCommit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function gitRef(): string {
  if (process.env.GITHUB_REF) return process.env.GITHUB_REF;
  try {
    return execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function writeOut(outPath: string, content: string): string {
  const abs = path.resolve(ROOT, outPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
  return abs;
}

function listTrackedTextFiles(): Array<{ path: string; content: string }> {
  let tracked: string[] = [];
  try {
    const raw = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" });
    tracked = raw.split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }

  const textExt = /\.(ts|tsx|js|jsx|mjs|cjs|json|yml|yaml|toml|rs|sh|sql|md|env|example)$/i;
  const results: Array<{ path: string; content: string }> = [];
  for (const rel of tracked) {
    if (!textExt.test(rel) && !path.basename(rel).startsWith(".env")) continue;
    const abs = path.join(ROOT, rel);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 1_000_000) continue;
      results.push({ path: rel, content: fs.readFileSync(abs, "utf8") });
    } catch {
      // ignore missing/unreadable
    }
  }
  return results;
}

function runNpmAuditJson(auditJsonPath?: string, offline = false): string | null {
  if (auditJsonPath) {
    return fs.readFileSync(path.resolve(ROOT, auditJsonPath), "utf8");
  }
  if (offline) {
    return JSON.stringify({
      metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0, info: 0 } },
      vulnerabilities: {},
    });
  }
  try {
    return execFileSync("npm", ["audit", "--omit=dev", "--json"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err: unknown) {
    // npm audit exits 1 when vulnerabilities are found, still printing JSON on stdout
    const stdout = (err as { stdout?: string | Buffer })?.stdout;
    if (stdout) {
      const text = typeof stdout === "string" ? stdout : stdout.toString("utf8");
      if (text.trim().startsWith("{")) return text;
    }
    throw new Error("npm audit failed without returning valid JSON output; refusing to assume zero vulnerabilities.");
  }
}

function cmdSbom(args: string[]): number {
  const out = arg(args, "out") ?? "release/out/sbom.cdx.json";
  const sbom = generateCycloneDxSbom({
    packageJsonRaw: readRepoFile("package.json"),
    packageLockRaw: readRepoFile("package-lock.json"),
    cargoTomlRaw: readOptionalRepoFile("contract/Cargo.toml"),
    cargoLockRaw: readOptionalRepoFile("contract/Cargo.lock"),
    commit: gitCommit(),
  });
  const json = JSON.stringify(sbom, null, 2) + "\n";
  writeOut(out, json);
  console.log(`✓ Generated CycloneDX 1.5 SBOM (${sbom.components.length} components) -> ${out}`);
  return 0;
}

function cmdProvenance(
  args: string[],
  signingKeys?: { privateKeyPem?: string; publicKeyPem?: string; keyId?: string },
): number {
  const sbomPath = arg(args, "sbom") ?? "release/out/sbom.cdx.json";
  const out = arg(args, "out") ?? "release/out/provenance.intoto.json";
  const target = arg(args, "target") ?? "PUBLIC";

  let sbomRaw = readOptionalRepoFile(sbomPath);
  if (!sbomRaw) {
    const sbom = generateCycloneDxSbom({
      packageJsonRaw: readRepoFile("package.json"),
      packageLockRaw: readRepoFile("package-lock.json"),
      cargoTomlRaw: readOptionalRepoFile("contract/Cargo.toml"),
      cargoLockRaw: readOptionalRepoFile("contract/Cargo.lock"),
      commit: gitCommit(),
    });
    sbomRaw = JSON.stringify(sbom, null, 2) + "\n";
    writeOut(sbomPath, sbomRaw);
  }

  const pkgLockRaw = readRepoFile("package-lock.json");
  const cargoLockRaw = readOptionalRepoFile("contract/Cargo.lock");
  const materials = [
    { uri: "git+package-lock.json", digest: { sha256: sha256(pkgLockRaw) } },
    { uri: `artifact+${sbomPath}`, digest: { sha256: sha256(sbomRaw) } },
    ...(cargoLockRaw ? [{ uri: "git+contract/Cargo.lock", digest: { sha256: sha256(cargoLockRaw) } }] : []),
  ];

  const envelope = generateSignedProvenance({
    subjectName: "stellar-star-release",
    subjectDigestSha256: sha256(sbomRaw),
    repository: process.env.GITHUB_REPOSITORY ?? "Soumen1080/stellar-star",
    ref: gitRef(),
    commit: gitCommit(),
    target,
    nodeVersion: process.version,
    builderId: process.env.GITHUB_ACTIONS
      ? "https://github.com/actions/runner"
      : "local://stellar-star-supply-chain",
    invocationId: process.env.GITHUB_RUN_ID ?? `local-${Date.now()}`,
    materials,
    privateKeyPem: signingKeys?.privateKeyPem ?? process.env.PROVENANCE_SIGNING_PRIVATE_KEY,
    publicKeyPem: signingKeys?.publicKeyPem ?? process.env.PROVENANCE_SIGNING_PUBLIC_KEY,
    keyId: signingKeys?.keyId,
  });

  writeOut(out, JSON.stringify(envelope, null, 2) + "\n");
  console.log(`✓ Generated signed SLSA provenance (${envelope.algorithm}, key=${envelope.keyId}) -> ${out}`);
  return 0;
}

function cmdVerifyProvenance(args: string[], trustedPublicKeyPem?: string): number {
  const file = arg(args, "file") ?? "release/out/provenance.intoto.json";
  const pubKeyPath = arg(args, "public-key");
  const raw = readOptionalRepoFile(file);
  if (!raw) {
    console.error(`✗ Provenance file not found: ${file}`);
    return 1;
  }
  const pubKey =
    trustedPublicKeyPem ??
    (pubKeyPath ? fs.readFileSync(path.resolve(ROOT, pubKeyPath), "utf8") : process.env.PROVENANCE_SIGNING_PUBLIC_KEY);
  if (!pubKey) {
    console.error("✗ Trusted public key required: pass --public-key <path> or set PROVENANCE_SIGNING_PUBLIC_KEY.");
    return 1;
  }
  const envelope = JSON.parse(raw) as SignedProvenanceEnvelope;
  const result = verifySignedProvenance(envelope, pubKey);
  if (!result.valid) {
    console.error(`✗ Provenance verification failed:`);
    result.errors.forEach((e) => console.error(`  - ${e}`));
    return 1;
  }
  console.log(`✓ Provenance signature verified (${envelope.keyId}, digest=${envelope.payloadDigestSha256.slice(0, 16)}...)`);
  return 0;
}

function runScans(args: string[]): {
  passed: boolean;
  lockResult: ReturnType<typeof verifyLockfiles>;
  depResult: ReturnType<typeof scanDependencyAdvisories>;
  secretResult: ReturnType<typeof scanRepositorySecrets>;
} {
  const offline = args.includes("--offline");
  const auditJsonPath = arg(args, "audit-json");

  const lockResult = verifyLockfiles({
    packageJsonRaw: readRepoFile("package.json"),
    packageLockRaw: readRepoFile("package-lock.json"),
    cargoTomlRaw: readOptionalRepoFile("contract/Cargo.toml"),
    cargoLockRaw: readOptionalRepoFile("contract/Cargo.lock"),
  });

  let depResult: ReturnType<typeof scanDependencyAdvisories>;
  try {
    const npmAuditRaw = runNpmAuditJson(auditJsonPath, offline);
    depResult = scanDependencyAdvisories({
      npmAuditJsonRaw: npmAuditRaw,
      failOnHigh: true,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    depResult = {
      passed: false,
      counts: { critical: 0, high: 0, moderate: 0, low: 0, info: 0 },
      blockingAdvisories: [],
      advisories: [],
      findings: [message],
    };
  }

  const secretResult = scanRepositorySecrets(listTrackedTextFiles());

  const passed = lockResult.valid && depResult.passed && secretResult.passed;
  return { passed, lockResult, depResult, secretResult };
}

function cmdScan(args: string[]): number {
  const { passed, lockResult, depResult, secretResult } = runScans(args);
  console.log(
    `Lockfiles: npm=${lockResult.npmChecked}, cargo=${lockResult.cargoChecked}, valid=${lockResult.valid}`,
  );
  lockResult.findings.forEach((f) => console.error(`  ✗ [LOCK] ${f}`));

  console.log(
    `Dependencies: critical=${depResult.counts.critical}, high=${depResult.counts.high}, moderate=${depResult.counts.moderate}, passed=${depResult.passed}`,
  );
  depResult.findings.forEach((f) => console.error(`  ✗ [DEP] ${f}`));

  console.log(`Secrets: scannedFiles=${secretResult.scannedFiles}, findings=${secretResult.findings.length}`);
  secretResult.findings.forEach((f) =>
    console.error(`  ✗ [${f.ruleId}] ${f.file}:${f.line} (${f.redactedPreview}) — ${f.description}`),
  );

  return passed ? 0 : 1;
}

function resolveTrustedKeyPair(args: string[]): {
  privateKeyPem?: string;
  publicKeyPem: string;
  keyId?: string;
} {
  const pubKeyPath = arg(args, "public-key");
  const envPriv = process.env.PROVENANCE_SIGNING_PRIVATE_KEY;
  const envPub = pubKeyPath
    ? fs.readFileSync(path.resolve(ROOT, pubKeyPath), "utf8")
    : process.env.PROVENANCE_SIGNING_PUBLIC_KEY;

  if (envPub) {
    return { privateKeyPem: envPriv, publicKeyPem: envPub };
  }
  if (envPriv) {
    const derivedPub = crypto.createPublicKey(envPriv).export({ type: "spki", format: "pem" }).toString();
    return { privateKeyPem: envPriv, publicKeyPem: derivedPub };
  }
  return generateEphemeralProvenanceKeyPair();
}

function cmdCheck(args: string[]): number {
  const outDir = arg(args, "out-dir") ?? "release/out";
  const evidenceOut = arg(args, "evidence-out");
  const sbomPath = `${outDir.replace(/\/+$/, "")}/sbom.cdx.json`;
  const provPath = `${outDir.replace(/\/+$/, "")}/provenance.intoto.json`;

  const signingKeys = resolveTrustedKeyPair(args);
  cmdSbom(["--out", sbomPath]);
  cmdProvenance(["--sbom", sbomPath, "--out", provPath], signingKeys);
  const verifyRc = cmdVerifyProvenance(["--file", provPath], signingKeys.publicKeyPem);
  const { passed, lockResult, depResult, secretResult } = runScans(args);
  const scanRc = passed ? 0 : 1;

  const sbomRaw = readRepoFile(sbomPath);
  const provRaw = readRepoFile(provPath);
  const sbom = JSON.parse(sbomRaw) as { components: unknown[] };
  const prov = JSON.parse(provRaw) as SignedProvenanceEnvelope;

  const allPassed = verifyRc === 0 && scanRc === 0;

  if (evidenceOut) {
    const envelope = makeEvidenceEnvelope(
      "supply-chain",
      "scripts/supply-chain.ts check",
      {
        passed: allPassed,
        sbomGenerated: true,
        sbomSha256: sha256(sbomRaw),
        sbomComponents: sbom.components.length,
        provenanceSigned: true,
        provenanceVerified: verifyRc === 0,
        provenanceKeyId: prov.keyId,
        provenanceDigestSha256: prov.payloadDigestSha256,
        lockfilesEnforced: lockResult.valid,
        npmLockedCount: lockResult.npmChecked,
        cargoLockedCount: lockResult.cargoChecked,
        criticalVulnerabilities: depResult.counts.critical,
        highVulnerabilities: depResult.counts.high,
        secretFindingsCount: secretResult.findings.length,
      },
      new Date(),
      gitCommit(),
    );
    writeOut(evidenceOut, JSON.stringify(envelope, null, 2) + "\n");
    console.log(`✓ Supply-chain evidence written to ${evidenceOut}`);
  }

  if (!allPassed) {
    console.error("✗ Supply-chain gate FAILED: resolve critical/high findings or lockfile violations.");
    return 1;
  }
  console.log("✓ Supply-chain provenance and security gate PASSED.");
  return 0;
}

function main(): number {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "sbom":
      return cmdSbom(args);
    case "provenance":
      return cmdProvenance(args);
    case "verify-provenance":
      return cmdVerifyProvenance(args);
    case "scan":
      return cmdScan(args);
    case "check":
      return cmdCheck(args);
    default:
      console.error("Usage: scripts/supply-chain.ts <sbom|provenance|verify-provenance|scan|check>");
      return 2;
  }
}

process.exit(main());
