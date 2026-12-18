#!/usr/bin/env node
/**
 * scripts/supply-chain.mjs
 *
 * Supply-chain provenance, SBOM generation, lockfile enforcement,
 * dependency vulnerability gating, and secret scanning (Issue #481).
 *
 * Zero external dependencies: uses Node.js built-in crypto, fs, path, and child_process.
 *
 * Commands:
 *   node scripts/supply-chain.mjs sbom [--out-dir release/supply-chain]
 *   node scripts/supply-chain.mjs verify-locks
 *   node scripts/supply-chain.mjs scan-secrets [--root .] [--evidence-out release/evidence/secret-scan.json]
 *   node scripts/supply-chain.mjs scan-deps [--npm-audit <file>] [--cargo-audit <file>]
 *   node scripts/supply-chain.mjs provenance [--out-dir release/supply-chain] [--evidence-out release/evidence/supply-chain-provenance.json]
 *   node scripts/supply-chain.mjs verify [--bundle-dir release/supply-chain]
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, "..");

const FLOATING_NPM_RANGE = /^(\*|latest|x|)$|^(>=?|\|\||http:\/\/|git\+ssh:\/\/|git:\/\/)/i;
const FLOATING_CARGO_RANGE = /^(\*|\s*)$/;

// ─── Utilities ────────────────────────────────────────────────────────────────

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function sha256Text(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function resolveGitCommit(root) {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function argValue(args, name) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 ? args[idx + 1] : undefined;
}

export function writeEvidenceEnvelope(outPath, name, source, data, now = new Date(), commit = undefined) {
  const envelope = {
    name,
    collectedAt: now.toISOString(),
    source,
    ...(commit && commit !== "unknown" ? { commit } : {}),
    data,
  };
  const resolved = path.resolve(outPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, JSON.stringify(envelope, null, 2) + "\n", "utf8");
  return envelope;
}

// ─── Lockfile Parsers & Enforcement ───────────────────────────────────────────

export function parseCargoLock(lockText) {
  const versionMatch = lockText.match(/^version\s*=\s*(\d+)/m);
  const lockVersion = versionMatch ? Number(versionMatch[1]) : 0;
  const blocks = lockText.split(/^\[\[package\]\]\s*$/m).slice(1);
  const packages = [];

  for (const block of blocks) {
    const name = (block.match(/^name\s*=\s*"([^"]+)"/m) || [])[1];
    const version = (block.match(/^version\s*=\s*"([^"]+)"/m) || [])[1];
    const source = (block.match(/^source\s*=\s*"([^"]+)"/m) || [])[1] || null;
    const checksum = (block.match(/^checksum\s*=\s*"([^"]+)"/m) || [])[1] || null;
    if (name && version) {
      packages.push({ name, version, source, checksum });
    }
  }

  return { lockVersion, packages };
}

export function parseCargoTomlDeps(tomlText) {
  const deps = [];
  const lines = tomlText.split(/\r?\n/);
  let section = "";

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch) {
      section = secMatch[1].trim();
      continue;
    }
    if (section !== "dependencies" && section !== "dev-dependencies") continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const name = line.slice(0, eq).trim();
    const spec = line.slice(eq + 1).trim();
    let versionSpec = null;
    const quoted = spec.match(/^"([^"]*)"$/);
    if (quoted) {
      versionSpec = quoted[1];
    } else {
      const inlineVer = spec.match(/version\s*=\s*"([^"]*)"/);
      if (inlineVer) versionSpec = inlineVer[1];
    }
    deps.push({ name, section, spec, versionSpec });
  }

  return deps;
}

export function verifyLockfiles({ root = DEFAULT_ROOT } = {}) {
  const findings = [];
  let npmPackageCount = 0;
  let cargoPackageCount = 0;

  // 1. npm lockfile enforcement
  const pkgPath = path.join(root, "package.json");
  const lockPath = path.join(root, "package-lock.json");

  if (!fs.existsSync(pkgPath)) {
    findings.push("package.json is missing.");
  } else if (!fs.existsSync(lockPath)) {
    findings.push("package-lock.json is missing; reproducible npm installs are not enforced.");
  } else {
    let pkg;
    let lock;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    } catch (err) {
      findings.push(`Invalid JSON in package.json or package-lock.json: ${err.message}`);
    }

    if (pkg && lock) {
      if ((lock.lockfileVersion ?? 0) < 2) {
        findings.push(`package-lock.json lockfileVersion ${lock.lockfileVersion ?? "?"} must be >= 2.`);
      }
      const packages = lock.packages || {};
      for (const section of ["dependencies", "devDependencies"]) {
        for (const [name, range] of Object.entries(pkg[section] || {})) {
          if (typeof range !== "string" || FLOATING_NPM_RANGE.test(range.trim())) {
            findings.push(`npm ${section}.${name} uses an unpinned or unsafe range "${range}".`);
          }
          const locked = packages[`node_modules/${name}`];
          if (!locked) {
            findings.push(`npm ${section}.${name} is declared in package.json but missing from package-lock.json.`);
          } else if (!locked.integrity && !/^(file|link):/.test(String(range))) {
            findings.push(`npm package ${name} is locked without an integrity hash.`);
          }
        }
      }

      for (const [pkgKey, meta] of Object.entries(packages)) {
        if (pkgKey === "") continue;
        npmPackageCount += 1;
        if (!meta.link) {
          if (!meta.integrity) {
            findings.push(`Locked npm entry '${pkgKey}' is missing an integrity digest.`);
          }
          if (!meta.resolved || !/^https:\/\//i.test(meta.resolved)) {
            findings.push(`Locked npm entry '${pkgKey}' has non-HTTPS or missing resolved URL: ${meta.resolved ?? "none"}.`);
          }
        }
      }
    }
  }

  // 2. Cargo lockfile enforcement
  const cargoTomlPath = path.join(root, "contract", "Cargo.toml");
  const cargoLockPath = path.join(root, "contract", "Cargo.lock");

  if (!fs.existsSync(cargoTomlPath)) {
    findings.push("contract/Cargo.toml is missing.");
  } else if (!fs.existsSync(cargoLockPath)) {
    findings.push("contract/Cargo.lock is missing; Rust/Soroban dependency versions are unpinned.");
  } else {
    const tomlDeps = parseCargoTomlDeps(fs.readFileSync(cargoTomlPath, "utf8"));
    const { lockVersion, packages: cargoPackages } = parseCargoLock(fs.readFileSync(cargoLockPath, "utf8"));
    cargoPackageCount = cargoPackages.length;

    if (lockVersion < 3) {
      findings.push(`contract/Cargo.lock version ${lockVersion} must be >= 3.`);
    }

    const lockNames = new Set(cargoPackages.map((p) => p.name));
    for (const dep of tomlDeps) {
      if (dep.versionSpec !== null && FLOATING_CARGO_RANGE.test(dep.versionSpec)) {
        findings.push(`Cargo ${dep.section}.${dep.name} uses an unbounded version spec "${dep.versionSpec}".`);
      }
      if (!lockNames.has(dep.name)) {
        findings.push(`Cargo ${dep.section}.${dep.name} is declared in Cargo.toml but missing from Cargo.lock.`);
      }
    }

    for (const pkg of cargoPackages) {
      if (pkg.source && pkg.source.startsWith("registry+")) {
        if (!pkg.checksum || !/^[0-9a-f]{64}$/i.test(pkg.checksum)) {
          findings.push(`Cargo crate ${pkg.name}@${pkg.version} is missing a valid SHA-256 checksum in Cargo.lock.`);
        }
      } else if (pkg.source && pkg.source.startsWith("git+") && !/#[0-9a-f]{7,40}$/i.test(pkg.source)) {
        findings.push(`Cargo git dependency ${pkg.name}@${pkg.version} is not pinned to a commit SHA.`);
      }
    }
  }

  return {
    passed: findings.length === 0,
    npmPackageCount,
    cargoPackageCount,
    findings,
  };
}

// ─── SBOM Generation (CycloneDX 1.5 & SPDX 2.3) ───────────────────────────────

function parseIntegrityToCdxHash(integrity) {
  if (!integrity || typeof integrity !== "string") return [];
  const dash = integrity.indexOf("-");
  if (dash === -1) return [];
  const algRaw = integrity.slice(0, dash).toLowerCase();
  const b64 = integrity.slice(dash + 1);
  const algMap = { sha512: "SHA-512", sha384: "SHA-384", sha256: "SHA-256", sha1: "SHA-1" };
  const alg = algMap[algRaw];
  if (!alg) return [];
  return [{ alg, content: Buffer.from(b64, "base64").toString("hex") }];
}

function npmPackageNameFromPath(pkgKey) {
  const parts = pkgKey.split("node_modules/");
  return parts[parts.length - 1];
}

function npmPurl(name, version) {
  if (name.startsWith("@")) {
    const [scope, pkg] = name.split("/");
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${encodeURIComponent(version)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

export function generateSboms({ root = DEFAULT_ROOT, outDir = path.join(DEFAULT_ROOT, "release", "supply-chain"), now = new Date() } = {}) {
  const pkgPath = path.join(root, "package.json");
  const lockPath = path.join(root, "package-lock.json");
  const cargoTomlPath = path.join(root, "contract", "Cargo.toml");
  const cargoLockPath = path.join(root, "contract", "Cargo.lock");

  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const cargoLock = parseCargoLock(fs.readFileSync(cargoLockPath, "utf8"));
  const cargoTomlRaw = fs.existsSync(cargoTomlPath) ? fs.readFileSync(cargoTomlPath, "utf8") : "";
  const cargoRootVersion = (cargoTomlRaw.match(/^version\s*=\s*"([^"]+)"/m) || [])[1] || "0.2.0";

  const timestamp = now.toISOString();
  const components = [];
  const spdxPackages = [
    {
      name: pkg.name || "stellar-star",
      SPDXID: "SPDXRef-Root-NPM",
      versionInfo: pkg.version || "0.1.0",
      downloadLocation: "NOASSERTION",
      filesAnalyzed: false,
      externalRefs: [
        {
          referenceCategory: "PACKAGE-MANAGER",
          referenceType: "purl",
          referenceLocator: npmPurl(pkg.name || "stellar-star", pkg.version || "0.1.0"),
        },
      ],
    },
    {
      name: "settlex-contract",
      SPDXID: "SPDXRef-Root-Cargo",
      versionInfo: cargoRootVersion,
      downloadLocation: "NOASSERTION",
      filesAnalyzed: false,
      externalRefs: [
        {
          referenceCategory: "PACKAGE-MANAGER",
          referenceType: "purl",
          referenceLocator: `pkg:cargo/settlex-contract@${encodeURIComponent(cargoRootVersion)}`,
        },
      ],
    },
  ];
  const spdxRelationships = [
    { spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: "SPDXRef-Root-NPM" },
    { spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: "SPDXRef-Root-Cargo" },
  ];

  let npmPackageCount = 0;
  for (const [pkgKey, meta] of Object.entries(lock.packages || {})) {
    if (pkgKey === "" || !meta.version) continue;
    const name = npmPackageNameFromPath(pkgKey);
    const purl = npmPurl(name, meta.version);
    const hashes = parseIntegrityToCdxHash(meta.integrity);
    npmPackageCount += 1;

    components.push({
      type: "library",
      "bom-ref": `${purl}#${npmPackageCount}`,
      name,
      version: meta.version,
      scope: meta.dev ? "excluded" : "required",
      purl,
      ...(meta.license ? { licenses: [{ license: { id: String(meta.license) } }] } : {}),
      ...(hashes.length > 0 ? { hashes } : {}),
    });

    const spdxId = `SPDXRef-npm-${npmPackageCount}`;
    spdxPackages.push({
      name,
      SPDXID: spdxId,
      versionInfo: meta.version,
      downloadLocation: meta.resolved || "NOASSERTION",
      filesAnalyzed: false,
      ...(hashes.length > 0 ? { checksums: hashes.map((h) => ({ algorithm: h.alg.replace("-", ""), checksumValue: h.content })) } : {}),
      externalRefs: [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: purl }],
    });
    spdxRelationships.push({
      spdxElementId: "SPDXRef-Root-NPM",
      relationshipType: meta.dev ? "DEV_DEPENDENCY_OF" : "DEPENDS_ON",
      relatedSpdxElement: spdxId,
    });
  }

  let cargoPackageCount = 0;
  for (const crate of cargoLock.packages) {
    if (crate.name === "settlex-contract") continue;
    cargoPackageCount += 1;
    const purl = `pkg:cargo/${encodeURIComponent(crate.name)}@${encodeURIComponent(crate.version)}`;
    components.push({
      type: "library",
      "bom-ref": `${purl}#cargo-${cargoPackageCount}`,
      name: crate.name,
      version: crate.version,
      scope: "required",
      purl,
      ...(crate.checksum ? { hashes: [{ alg: "SHA-256", content: crate.checksum }] } : {}),
    });

    const spdxId = `SPDXRef-cargo-${cargoPackageCount}`;
    spdxPackages.push({
      name: crate.name,
      SPDXID: spdxId,
      versionInfo: crate.version,
      downloadLocation: crate.source || "NOASSERTION",
      filesAnalyzed: false,
      ...(crate.checksum ? { checksums: [{ algorithm: "SHA256", checksumValue: crate.checksum }] } : {}),
      externalRefs: [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: purl }],
    });
    spdxRelationships.push({
      spdxElementId: "SPDXRef-Root-Cargo",
      relationshipType: "DEPENDS_ON",
      relatedSpdxElement: spdxId,
    });
  }

  const cdxSbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: [{ type: "application", name: "stellar-star-supply-chain", version: "1.0.0" }],
      },
      component: {
        type: "application",
        "bom-ref": `pkg:npm/${pkg.name || "stellar-star"}@${pkg.version || "0.1.0"}`,
        name: pkg.name || "stellar-star",
        version: pkg.version || "0.1.0",
      },
    },
    components,
  };

  const spdxSbom = {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: `${pkg.name || "stellar-star"}-sbom`,
    documentNamespace: `https://stellarstar.app/spdx/${crypto.randomUUID()}`,
    creationInfo: {
      created: timestamp,
      creators: ["Tool: stellar-star-supply-chain-1.0.0"],
    },
    packages: spdxPackages,
    relationships: spdxRelationships,
  };

  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const cdxPath = path.join(resolvedOutDir, "sbom.cdx.json");
  const spdxPath = path.join(resolvedOutDir, "sbom.spdx.json");
  fs.writeFileSync(cdxPath, JSON.stringify(cdxSbom, null, 2) + "\n", "utf8");
  fs.writeFileSync(spdxPath, JSON.stringify(spdxSbom, null, 2) + "\n", "utf8");

  return {
    cdxPath,
    spdxPath,
    cdxSha256: sha256File(cdxPath),
    spdxSha256: sha256File(spdxPath),
    npmPackageCount,
    cargoPackageCount,
    totalComponents: components.length,
  };
}

// ─── Secret Scanning ──────────────────────────────────────────────────────────

const SECRET_RULES = [
  {
    id: "PEM_PRIVATE_KEY",
    severity: "critical",
    description: "Private key material detected",
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/,
    exemptTests: false,
  },
  {
    id: "AWS_ACCESS_KEY",
    severity: "critical",
    description: "AWS access key ID detected",
    regex: /\bAKIA[0-9A-Z]{16}\b/,
    exemptTests: false,
  },
  {
    id: "GITHUB_TOKEN",
    severity: "critical",
    description: "GitHub personal/OAuth/app token detected",
    regex: /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/,
    exemptTests: false,
  },
  {
    id: "STRIPE_LIVE_KEY",
    severity: "critical",
    description: "Stripe live secret key detected",
    regex: /\bsk_live_[0-9a-zA-Z]{16,}\b/,
    exemptTests: false,
  },
  {
    id: "STELLAR_SECRET_SEED",
    severity: "critical",
    description: "Stellar secret seed (S...) detected outside test fixtures",
    regex: /\bS[A-Z2-7]{55}\b/,
    exemptTests: true,
  },
  {
    id: "HARDCODED_JWT_TOKEN",
    severity: "critical",
    description: "Hardcoded signed JWT token detected outside test fixtures",
    regex: /\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/,
    exemptTests: true,
  },
];

const IGNORED_PATH_SEGMENTS = [
  ".git/",
  "node_modules/",
  ".next/",
  "contract/target/",
  "public/ocr/",
  "release/out/",
  "release/supply-chain/",
  "backups/",
];

const IGNORED_FILENAMES = new Set([
  "package-lock.json",
  "Cargo.lock",
  ".env.local.example",
  "jest-output.json",
]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".pdf", ".wasm", ".gz", ".zip",
]);

function collectFilesToScan(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    return out
      .split("\0")
      .filter(Boolean)
      .map((rel) => rel.replace(/\\/g, "/"));
  } catch {
    const results = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full).replace(/\\/g, "/");
        if (entry.isDirectory()) {
          if (IGNORED_PATH_SEGMENTS.some((seg) => (rel + "/").startsWith(seg))) continue;
          walk(full);
        } else if (entry.isFile()) {
          results.push(rel);
        }
      }
    };
    walk(root);
    return results;
  }
}

export function scanSecrets({ root = DEFAULT_ROOT } = {}) {
  const files = collectFilesToScan(root);
  const findings = [];
  let scannedFiles = 0;

  for (const rel of files) {
    if (IGNORED_PATH_SEGMENTS.some((seg) => rel.startsWith(seg))) continue;
    const base = path.basename(rel);
    if (IGNORED_FILENAMES.has(base)) continue;
    if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;

    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 1_500_000) continue;

    const content = fs.readFileSync(abs, "utf8");
    scannedFiles += 1;
    const isTestFixture = rel.startsWith("__tests__/") || rel.startsWith("e2e/");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes("secret-scan: allow")) continue;

      for (const rule of SECRET_RULES) {
        if (rule.exemptTests && isTestFixture) continue;
        if (rule.regex.test(line)) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            file: rel,
            line: i + 1,
            description: rule.description,
          });
        }
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === "critical").length;
  return {
    passed: criticalCount === 0,
    criticalCount,
    findingsCount: findings.length,
    scannedFiles,
    findings,
  };
}

// ─── Dependency Vulnerability Scan Evaluation ─────────────────────────────────

export function evaluateDependencyAudit({ npmAudit = null, cargoAudit = null } = {}) {
  const findings = [];
  const summary = {
    npm: { critical: 0, high: 0, moderate: 0, low: 0 },
    cargo: { critical: 0, high: 0, total: 0 },
  };

  if (npmAudit) {
    const vulns = npmAudit.metadata?.vulnerabilities || {};
    summary.npm.critical = Number(vulns.critical || 0);
    summary.npm.high = Number(vulns.high || 0);
    summary.npm.moderate = Number(vulns.moderate || 0);
    summary.npm.low = Number(vulns.low || 0);

    if (summary.npm.critical > 0) {
      findings.push(`npm audit reported ${summary.npm.critical} critical advisory(ies).`);
    }
    if (summary.npm.high > 0) {
      findings.push(`npm audit reported ${summary.npm.high} high advisory(ies).`);
    }
  }

  if (cargoAudit) {
    const list = Array.isArray(cargoAudit.vulnerabilities?.list) ? cargoAudit.vulnerabilities.list : [];
    summary.cargo.total = list.length;
    for (const item of list) {
      const cvss = Number(item.advisory?.cvss ?? 0);
      if (cvss >= 9.0) summary.cargo.critical += 1;
      else if (cvss >= 7.0) summary.cargo.high += 1;
      else summary.cargo.high += 1; // treat un-scored RustSec vulnerabilities as blocking high
    }
    if (summary.cargo.critical > 0 || summary.cargo.high > 0) {
      findings.push(`cargo audit reported ${list.length} RustSec vulnerability(ies).`);
    }
  }

  const criticalCount = summary.npm.critical + summary.cargo.critical;
  const highCount = summary.npm.high + summary.cargo.high;
  return {
    passed: criticalCount === 0 && highCount === 0,
    criticalCount,
    highCount,
    summary,
    findings,
  };
}

// ─── SLSA v1.0 Provenance & DSSE Signing / Verification ──────────────────────

function dssePae(payloadType, payloadBytes) {
  return Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${payloadBytes.length} `, "utf8");
}

function collectBuildSubjects({ root, sbomResult }) {
  const candidateRelPaths = [
    "package.json",
    "package-lock.json",
    "contract/Cargo.toml",
    "contract/Cargo.lock",
    "contract/target/wasm32v1-none/release/settlex_contract.wasm",
  ];

  const subjects = [];
  for (const rel of candidateRelPaths) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    subjects.push({
      name: rel,
      digest: { sha256: sha256File(abs) },
    });
  }

  if (sbomResult) {
    subjects.push({
      name: path.basename(sbomResult.cdxPath),
      digest: { sha256: sbomResult.cdxSha256 },
    });
    subjects.push({
      name: path.basename(sbomResult.spdxPath),
      digest: { sha256: sbomResult.spdxSha256 },
    });
  }

  return subjects;
}

export function generateAndSignProvenance({
  root = DEFAULT_ROOT,
  outDir = path.join(DEFAULT_ROOT, "release", "supply-chain"),
  now = new Date(),
  privateKeyPem = process.env.PROVENANCE_SIGNING_PRIVATE_KEY_PEM || null,
} = {}) {
  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const lockResult = verifyLockfiles({ root });
  if (!lockResult.passed) {
    throw new Error(`Lockfile enforcement failed:\n  - ${lockResult.findings.join("\n  - ")}`);
  }

  const sbomResult = generateSboms({ root, outDir: resolvedOutDir, now });
  const commit = resolveGitCommit(root);
  const subjects = collectBuildSubjects({ root, sbomResult });

  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: subjects,
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        buildType: "https://stellarstar.app/supply-chain/v1",
        externalParameters: {
          repository: process.env.GITHUB_REPOSITORY || "Soumen1080/stellar-star",
          ref: process.env.GITHUB_REF || "refs/heads/main",
          commit,
          targetNetwork: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "TESTNET",
        },
        internalParameters: {
          nodeVersion: process.version,
          platform: process.platform,
        },
        resolvedDependencies: subjects.map((s) => ({
          uri: `repo://${s.name}`,
          digest: s.digest,
        })),
      },
      runDetails: {
        builder: {
          id: process.env.GITHUB_ACTIONS
            ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID || "local"}`
            : "https://stellarstar.app/builders/local-node",
        },
        metadata: {
          invocationId: process.env.GITHUB_RUN_ID || crypto.randomUUID(),
          startedOn: now.toISOString(),
          finishedOn: new Date().toISOString(),
        },
      },
    },
  };

  let privateKey;
  let publicKeyPem;
  if (privateKeyPem) {
    privateKey = crypto.createPrivateKey(privateKeyPem);
    publicKeyPem = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
  } else {
    const pair = crypto.generateKeyPairSync("ed25519");
    privateKey = pair.privateKey;
    publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  }

  const keyId = sha256Text(publicKeyPem).slice(0, 16);
  const payloadType = "application/vnd.in-toto+json";
  const payloadBytes = Buffer.from(JSON.stringify(statement), "utf8");
  const paeInput = Buffer.concat([dssePae(payloadType, payloadBytes), payloadBytes]);
  const signature = crypto.sign(null, paeInput, privateKey).toString("base64");

  const dsseEnvelope = {
    payloadType,
    payload: payloadBytes.toString("base64"),
    signatures: [
      {
        keyid: keyId,
        sig: signature,
        alg: "ed25519",
      },
    ],
  };

  const slsaPath = path.join(resolvedOutDir, "provenance.slsa.json");
  const dssePath = path.join(resolvedOutDir, "provenance.dsse.json");
  const pubKeyPath = path.join(resolvedOutDir, "provenance.pub.pem");

  fs.writeFileSync(slsaPath, JSON.stringify(statement, null, 2) + "\n", "utf8");
  fs.writeFileSync(dssePath, JSON.stringify(dsseEnvelope, null, 2) + "\n", "utf8");
  fs.writeFileSync(pubKeyPath, publicKeyPem, "utf8");

  const verified = verifyProvenanceBundle({ root, bundleDir: resolvedOutDir });

  return {
    passed: verified.verified && lockResult.passed,
    sbomGenerated: true,
    provenanceSigned: true,
    signatureVerified: verified.signatureVerified,
    locksEnforced: lockResult.passed,
    npmPackagesCount: sbomResult.npmPackageCount,
    cargoPackagesCount: sbomResult.cargoPackageCount,
    totalComponents: sbomResult.totalComponents,
    keyId,
    commit,
    subjectCount: subjects.length,
    subjectDigests: Object.fromEntries(subjects.map((s) => [s.name, s.digest.sha256])),
    artifacts: {
      cdxSbom: sbomResult.cdxPath,
      spdxSbom: sbomResult.spdxPath,
      slsaStatement: slsaPath,
      dsseEnvelope: dssePath,
      publicKey: pubKeyPath,
    },
  };
}

export function verifyProvenanceBundle({ root = DEFAULT_ROOT, bundleDir = path.join(DEFAULT_ROOT, "release", "supply-chain") } = {}) {
  const resolvedBundle = path.resolve(bundleDir);
  const dssePath = path.join(resolvedBundle, "provenance.dsse.json");
  const slsaPath = path.join(resolvedBundle, "provenance.slsa.json");
  const pubKeyPath = path.join(resolvedBundle, "provenance.pub.pem");

  if (!fs.existsSync(dssePath) || !fs.existsSync(pubKeyPath)) {
    throw new Error(`Missing DSSE envelope or public key in ${resolvedBundle}`);
  }

  const envelope = JSON.parse(fs.readFileSync(dssePath, "utf8"));
  const publicKeyPem = fs.readFileSync(pubKeyPath, "utf8");
  const publicKey = crypto.createPublicKey(publicKeyPem);
  const expectedKeyId = sha256Text(publicKeyPem).slice(0, 16);

  if (!Array.isArray(envelope.signatures) || envelope.signatures.length === 0) {
    throw new Error("DSSE envelope contains no signatures.");
  }

  const payloadBytes = Buffer.from(envelope.payload, "base64");
  const paeInput = Buffer.concat([dssePae(envelope.payloadType, payloadBytes), payloadBytes]);

  let signatureVerified = false;
  for (const sigEntry of envelope.signatures) {
    if (sigEntry.keyid !== expectedKeyId) continue;
    const ok = crypto.verify(null, paeInput, publicKey, Buffer.from(sigEntry.sig, "base64"));
    if (ok) {
      signatureVerified = true;
      break;
    }
  }
  if (!signatureVerified) {
    throw new Error("DSSE provenance signature verification failed.");
  }

  const statement = JSON.parse(payloadBytes.toString("utf8"));
  if (fs.existsSync(slsaPath)) {
    const fileStatement = JSON.parse(fs.readFileSync(slsaPath, "utf8"));
    if (sha256Text(JSON.stringify(fileStatement)) !== sha256Text(JSON.stringify(statement))) {
      throw new Error("provenance.slsa.json does not match signed DSSE payload.");
    }
  }

  const verifiedSubjects = [];
  for (const subject of statement.subject || []) {
    const bundleCandidate = path.join(resolvedBundle, subject.name);
    const rootCandidate = path.join(root, subject.name);
    const targetPath = fs.existsSync(bundleCandidate) ? bundleCandidate : rootCandidate;
    if (!fs.existsSync(targetPath)) {
      throw new Error(`Signed subject file missing: ${subject.name}`);
    }
    const actualSha = sha256File(targetPath);
    if (actualSha !== subject.digest?.sha256) {
      throw new Error(`Digest mismatch for signed subject '${subject.name}': expected ${subject.digest?.sha256}, got ${actualSha}`);
    }
    verifiedSubjects.push(subject.name);
  }

  return {
    verified: true,
    signatureVerified: true,
    keyId: expectedKeyId,
    verifiedSubjects,
  };
}

// ─── CLI Entrypoint ──────────────────────────────────────────────────────────

function main() {
  const [command, ...args] = process.argv.slice(2);
  const root = path.resolve(argValue(args, "root") || DEFAULT_ROOT);
  const outDir = argValue(args, "out-dir") || path.join(root, "release", "supply-chain");
  const evidenceOut = argValue(args, "evidence-out");
  const jsonOnly = args.includes("--json");
  const commit = resolveGitCommit(root);

  switch (command) {
    case "verify-locks": {
      const res = verifyLockfiles({ root });
      if (evidenceOut) {
        writeEvidenceEnvelope(evidenceOut, "lockfiles", "scripts/supply-chain.mjs verify-locks", res, new Date(), commit);
      }
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.passed) {
        console.log(`✓ Lockfiles verified (${res.npmPackageCount} npm packages, ${res.cargoPackageCount} cargo crates).`);
      } else {
        console.error("✗ Lockfile enforcement failed:");
        res.findings.forEach((f) => console.error(`  - ${f}`));
      }
      return res.passed ? 0 : 1;
    }

    case "sbom": {
      const res = generateSboms({ root, outDir });
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`✓ Generated CycloneDX (${res.cdxPath}) and SPDX (${res.spdxPath}) SBOMs (${res.totalComponents} components).`);
      }
      return 0;
    }

    case "scan-secrets": {
      const res = scanSecrets({ root });
      if (evidenceOut) {
        writeEvidenceEnvelope(evidenceOut, "secret-scan", "scripts/supply-chain.mjs scan-secrets", res, new Date(), commit);
      }
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.passed) {
        console.log(`✓ Secret scan passed (${res.scannedFiles} files scanned, 0 critical findings).`);
      } else {
        console.error(`✗ Secret scan failed with ${res.criticalCount} critical finding(s):`);
        res.findings.forEach((f) => console.error(`  - [${f.severity}] ${f.file}:${f.line} (${f.ruleId})`));
      }
      return res.passed ? 0 : 1;
    }

    case "scan-deps": {
      const npmPath = argValue(args, "npm-audit");
      const cargoPath = argValue(args, "cargo-audit");
      const npmAudit = npmPath && fs.existsSync(npmPath) ? JSON.parse(fs.readFileSync(npmPath, "utf8")) : null;
      const cargoAudit = cargoPath && fs.existsSync(cargoPath) ? JSON.parse(fs.readFileSync(cargoPath, "utf8")) : null;
      const res = evaluateDependencyAudit({ npmAudit, cargoAudit });
      if (evidenceOut) {
        writeEvidenceEnvelope(evidenceOut, "dependency-scan", "scripts/supply-chain.mjs scan-deps", res, new Date(), commit);
      }
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else if (res.passed) {
        console.log("✓ Dependency vulnerability scan passed (0 critical/high advisories).");
      } else {
        console.error("✗ Dependency vulnerability gate failed:");
        res.findings.forEach((f) => console.error(`  - ${f}`));
      }
      return res.passed || args.includes("--report-only") ? 0 : 1;
    }

    case "provenance": {
      const res = generateAndSignProvenance({ root, outDir });
      if (evidenceOut) {
        writeEvidenceEnvelope(
          evidenceOut,
          "supply-chain-provenance",
          "scripts/supply-chain.mjs provenance",
          {
            passed: res.passed,
            sbomGenerated: res.sbomGenerated,
            provenanceSigned: res.provenanceSigned,
            signatureVerified: res.signatureVerified,
            locksEnforced: res.locksEnforced,
            npmPackagesCount: res.npmPackagesCount,
            cargoPackagesCount: res.cargoPackagesCount,
            totalComponents: res.totalComponents,
            keyId: res.keyId,
            subjectCount: res.subjectCount,
            subjectDigests: res.subjectDigests,
          },
          new Date(),
          commit,
        );
      }
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `✓ Signed SLSA v1.0 provenance (key ${res.keyId}, ${res.subjectCount} subjects) and verified SBOMs in ${outDir}.`,
        );
      }
      return res.passed ? 0 : 1;
    }

    case "verify": {
      const bundleDir = argValue(args, "bundle-dir") || outDir;
      const res = verifyProvenanceBundle({ root, bundleDir });
      if (jsonOnly) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`✓ Provenance bundle verified (${res.verifiedSubjects.length} subjects, key ${res.keyId}).`);
      }
      return 0;
    }

    default:
      console.error("Usage: node scripts/supply-chain.mjs <sbom|verify-locks|scan-secrets|scan-deps|provenance|verify>");
      return 2;
  }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  try {
    process.exit(main());
  } catch (err) {
    console.error(`✗ Supply-chain check failed: ${err?.message ?? err}`);
    process.exit(1);
  }
}
