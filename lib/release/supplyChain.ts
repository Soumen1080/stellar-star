/**
 * lib/release/supplyChain.ts
 *
 * Supply-chain provenance, SBOM generation, lockfile enforcement,
 * dependency advisory scanning, and secret scanning (Issue #481).
 *
 * Pure module (all I/O handled by callers / scripts/supply-chain.ts) so
 * unit tests run deterministically against both in-memory fixtures and the repo.
 */

import crypto from "node:crypto";
import { canonicalJson, sha256 } from "./scorecard";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SbomHash {
  alg: "SHA-256" | "SHA-512";
  content: string;
}

export interface SbomComponent {
  type: "library" | "application";
  "bom-ref": string;
  name: string;
  version: string;
  purl: string;
  scope?: "required" | "optional" | "excluded";
  hashes?: SbomHash[];
  properties?: Array<{ name: string; value: string }>;
}

export interface CycloneDxSbom {
  bomFormat: "CycloneDX";
  specVersion: "1.5";
  serialNumber: string;
  version: number;
  metadata: {
    timestamp: string;
    tools: Array<{ vendor: string; name: string; version: string }>;
    component: SbomComponent;
    properties: Array<{ name: string; value: string }>;
  };
  components: SbomComponent[];
  dependencies: Array<{ ref: string; dependsOn: string[] }>;
}

export interface LockVerificationResult {
  valid: boolean;
  npmChecked: number;
  cargoChecked: number;
  findings: string[];
}

export interface DependencyAdvisory {
  ecosystem: "npm" | "cargo";
  packageName: string;
  version?: string;
  severity: "critical" | "high" | "moderate" | "low" | "info";
  id: string;
  title: string;
}

export interface DependencyScanResult {
  passed: boolean;
  counts: {
    critical: number;
    high: number;
    moderate: number;
    low: number;
    info: number;
  };
  blockingAdvisories: DependencyAdvisory[];
  advisories: DependencyAdvisory[];
  findings: string[];
}

export interface SecretFinding {
  file: string;
  line: number;
  ruleId: string;
  severity: "critical" | "high";
  redactedPreview: string;
  description: string;
}

export interface SecretScanResult {
  passed: boolean;
  scannedFiles: number;
  findings: SecretFinding[];
}

export interface ProvenanceMaterial {
  uri: string;
  digest: { sha256: string };
}

export interface SlsaProvenanceStatement {
  _type: "https://in-toto.io/Statement/v1";
  subject: Array<{
    name: string;
    digest: { sha256: string };
  }>;
  predicateType: "https://slsa.dev/provenance/v1";
  predicate: {
    buildDefinition: {
      buildType: string;
      externalParameters: {
        repository: string;
        ref: string;
        commit: string;
        target: string;
      };
      internalParameters: {
        nodeVersion: string;
        lockfileEnforced: boolean;
        sbomSpec: "CycloneDX-1.5";
      };
      resolvedDependencies: ProvenanceMaterial[];
    };
    runDetails: {
      builder: { id: string };
      metadata: {
        invocationId: string;
        startedOn: string;
        finishedOn: string;
      };
    };
  };
}

export interface SignedProvenanceEnvelope {
  schemaVersion: 1;
  algorithm: "ed25519";
  keyId: string;
  publicKeyPem: string;
  payloadDigestSha256: string;
  signature: string;
  statement: SlsaProvenanceStatement;
}

export interface CargoLockPackage {
  name: string;
  version: string;
  source?: string;
  checksum?: string;
  dependencies?: string[];
}

// ─── Cargo.toml / Cargo.lock Parsers ─────────────────────────────────────────

export function parseCargoLock(content: string): CargoLockPackage[] {
  const packages: CargoLockPackage[] = [];
  const blocks = content.split(/(?:^|\r?\n)\[\[package\]\]\r?\n/);

  for (const block of blocks) {
    if (!block.trim()) continue;
    const nameMatch = block.match(/^name\s*=\s*"([^"]+)"/m);
    const versionMatch = block.match(/^version\s*=\s*"([^"]+)"/m);
    if (!nameMatch || !versionMatch) continue;

    const sourceMatch = block.match(/^source\s*=\s*"([^"]+)"/m);
    const checksumMatch = block.match(/^checksum\s*=\s*"([^"]+)"/m);
    const depsMatch = block.match(/^dependencies\s*=\s*\[([\s\S]*?)\]/m);
    const dependencies: string[] = [];
    if (depsMatch) {
      for (const line of depsMatch[1].matchAll(/"([^"]+)"/g)) {
        dependencies.push(line[1].split(/\s+/)[0]);
      }
    }

    packages.push({
      name: nameMatch[1],
      version: versionMatch[1],
      ...(sourceMatch ? { source: sourceMatch[1] } : {}),
      ...(checksumMatch ? { checksum: checksumMatch[1] } : {}),
      dependencies,
    });
  }
  return packages;
}

export function parseCargoTomlDependencies(content: string): Array<{ name: string; version?: string; isPath: boolean }> {
  const deps: Array<{ name: string; version?: string; isPath: boolean }> = [];
  let section: "none" | "deps" = "none";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      const sec = header[1].trim();
      section = sec === "dependencies" || sec === "dev-dependencies" || sec === "build-dependencies" ? "deps" : "none";
      continue;
    }
    if (section !== "deps") continue;

    const assign = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!assign) continue;
    const name = assign[1];
    const rhs = assign[2].trim();
    const isPath = /\bpath\s*=/.test(rhs);
    const verMatch = rhs.match(/^"([^"]+)"/) ?? rhs.match(/version\s*=\s*"([^"]+)"/);
    deps.push({ name, version: verMatch?.[1], isPath });
  }
  return deps;
}

// ─── Lockfile Enforcement (npm + Cargo) ──────────────────────────────────────

const FLOATING_NPM_RANGE = /^(\*|latest|x|)$|^(>=?|\|\|)/i;

function sriToCycloneDxHash(integrity?: string): SbomHash[] {
  if (!integrity) return [];
  const sha512 = integrity.match(/^sha512-(.+)$/);
  if (sha512) {
    return [{ alg: "SHA-512", content: Buffer.from(sha512[1], "base64").toString("hex") }];
  }
  const sha256Match = integrity.match(/^sha256-(.+)$/);
  if (sha256Match) {
    return [{ alg: "SHA-256", content: Buffer.from(sha256Match[1], "base64").toString("hex") }];
  }
  return [];
}

export function verifyLockfiles(input: {
  packageJsonRaw: string;
  packageLockRaw: string;
  cargoTomlRaw?: string;
  cargoLockRaw?: string;
}): LockVerificationResult {
  const findings: string[] = [];
  let npmChecked = 0;
  let cargoChecked = 0;

  let pkg: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  let lock: {
    lockfileVersion?: number;
    packages?: Record<string, { version?: string; integrity?: string }>;
  };

  try {
    pkg = JSON.parse(input.packageJsonRaw);
    lock = JSON.parse(input.packageLockRaw);
  } catch {
    return {
      valid: false,
      npmChecked: 0,
      cargoChecked: 0,
      findings: ["package.json or package-lock.json is not valid JSON."],
    };
  }

  if ((lock.lockfileVersion ?? 0) < 2) {
    findings.push(`package-lock.json lockfileVersion ${lock.lockfileVersion ?? "?"} must be >= 2.`);
  }

  const packages = lock.packages ?? {};
  for (const section of ["dependencies", "devDependencies"] as const) {
    for (const [name, range] of Object.entries(pkg[section] ?? {})) {
      npmChecked += 1;
      if (FLOATING_NPM_RANGE.test(range.trim())) {
        findings.push(`npm ${section}.${name} uses an unbounded range "${range}".`);
      }
      const locked = packages[`node_modules/${name}`];
      if (!locked || !locked.version) {
        findings.push(`npm ${section}.${name} is not locked in package-lock.json.`);
      } else if (!locked.integrity && !/^(file|link):/.test(range)) {
        findings.push(`npm ${name}@${locked.version} is missing an SRI integrity hash in package-lock.json.`);
      }
    }
  }

  if (input.cargoTomlRaw !== undefined || input.cargoLockRaw !== undefined) {
    if (!input.cargoTomlRaw) findings.push("contract/Cargo.toml is missing.");
    if (!input.cargoLockRaw) findings.push("contract/Cargo.lock is missing.");

    if (input.cargoTomlRaw && input.cargoLockRaw) {
      const tomlDeps = parseCargoTomlDependencies(input.cargoTomlRaw);
      const lockPkgs = parseCargoLock(input.cargoLockRaw);
      const lockByName = new Map<string, CargoLockPackage[]>();
      for (const p of lockPkgs) {
        const list = lockByName.get(p.name) ?? [];
        list.push(p);
        lockByName.set(p.name, list);
      }

      for (const dep of tomlDeps) {
        cargoChecked += 1;
        if (dep.version && /(\*|>=)/.test(dep.version)) {
          findings.push(`Cargo dependency '${dep.name}' uses unbounded version '${dep.version}'.`);
        }
        const matches = lockByName.get(dep.name) ?? [];
        if (matches.length === 0) {
          findings.push(`Cargo dependency '${dep.name}' is declared in Cargo.toml but missing from Cargo.lock.`);
        } else if (!dep.isPath) {
          for (const m of matches) {
            if (m.source && (!m.checksum || !/^[0-9a-f]{64}$/i.test(m.checksum))) {
              findings.push(`Cargo package '${m.name}@${m.version}' in Cargo.lock lacks a valid SHA-256 checksum.`);
            }
          }
        }
      }
    }
  }

  return {
    valid: findings.length === 0,
    npmChecked,
    cargoChecked,
    findings,
  };
}

// ─── SBOM Generation (CycloneDX 1.5) ─────────────────────────────────────────

export function generateCycloneDxSbom(input: {
  packageJsonRaw: string;
  packageLockRaw: string;
  cargoTomlRaw?: string;
  cargoLockRaw?: string;
  commit?: string;
  now?: Date;
}): CycloneDxSbom {
  const now = input.now ?? new Date();
  const pkg = JSON.parse(input.packageJsonRaw) as {
    name?: string;
    version?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const lock = JSON.parse(input.packageLockRaw) as {
    packages?: Record<string, { version?: string; integrity?: string; dev?: boolean; dependencies?: Record<string, string> }>;
  };

  const appName = pkg.name ?? "stellar-star";
  const appVersion = pkg.version ?? "0.1.0";
  const rootRef = `pkg:npm/${encodeURIComponent(appName)}@${appVersion}`;

  const components: SbomComponent[] = [];
  const seenRefs = new Set<string>();
  const rootDeps: string[] = [];

  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath.startsWith("node_modules/")) continue;
    const name = pkgPath.slice("node_modules/".length).replace(/^.*node_modules\//, "");
    if (!meta.version) continue;
    const purl = `pkg:npm/${name.startsWith("@") ? name.replace("/", "%2F") : name}@${meta.version}`;
    if (seenRefs.has(purl)) continue;
    seenRefs.add(purl);

    if (pkg.dependencies?.[name] || pkg.devDependencies?.[name]) {
      rootDeps.push(purl);
    }

    components.push({
      type: "library",
      "bom-ref": purl,
      name,
      version: meta.version,
      purl,
      scope: meta.dev ? "optional" : "required",
      hashes: sriToCycloneDxHash(meta.integrity),
      properties: [{ name: "ecosystem", value: "npm" }],
    });
  }

  if (input.cargoLockRaw) {
    const cargoPkgs = parseCargoLock(input.cargoLockRaw);
    for (const cp of cargoPkgs) {
      const purl = `pkg:cargo/${cp.name}@${cp.version}`;
      if (seenRefs.has(purl)) continue;
      seenRefs.add(purl);
      if (cp.name !== "settlex-contract") {
        rootDeps.push(purl);
      }
      components.push({
        type: cp.name === "settlex-contract" ? "application" : "library",
        "bom-ref": purl,
        name: cp.name,
        version: cp.version,
        purl,
        scope: "required",
        hashes: cp.checksum ? [{ alg: "SHA-256", content: cp.checksum }] : [],
        properties: [{ name: "ecosystem", value: "cargo" }],
      });
    }
  }

  components.sort((a, b) => a["bom-ref"].localeCompare(b["bom-ref"]));

  const serialSeed = sha256(
    `${appName}:${appVersion}:${input.commit ?? "local"}:${sha256(input.packageLockRaw)}`,
  );
  const uuid = [
    serialSeed.slice(0, 8),
    serialSeed.slice(8, 12),
    `4${serialSeed.slice(13, 16)}`,
    `8${serialSeed.slice(17, 20)}`,
    serialSeed.slice(20, 32),
  ].join("-");

  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    metadata: {
      timestamp: now.toISOString(),
      tools: [{ vendor: "stellar-star", name: "supply-chain-sbom", version: "1.0.0" }],
      component: {
        type: "application",
        "bom-ref": rootRef,
        name: appName,
        version: appVersion,
        purl: rootRef,
      },
      properties: [
        { name: "git.commit", value: input.commit ?? "unknown" },
        { name: "lockfile.npm.sha256", value: sha256(input.packageLockRaw) },
        ...(input.cargoLockRaw ? [{ name: "lockfile.cargo.sha256", value: sha256(input.cargoLockRaw) }] : []),
      ],
    },
    components,
    dependencies: [{ ref: rootRef, dependsOn: [...new Set(rootDeps)].sort() }],
  };
}

// ─── Dependency Advisory Scanner ─────────────────────────────────────────────

export function scanDependencyAdvisories(input: {
  npmAuditJsonRaw?: string | null;
  cargoAdvisories?: DependencyAdvisory[];
  failOnHigh?: boolean;
}): DependencyScanResult {
  const failOnHigh = input.failOnHigh ?? true;
  const findings: string[] = [];
  const advisories: DependencyAdvisory[] = [...(input.cargoAdvisories ?? [])];
  const counts = { critical: 0, high: 0, moderate: 0, low: 0, info: 0 };

  if (input.npmAuditJsonRaw !== undefined && input.npmAuditJsonRaw !== null) {
    let parsed: {
      metadata?: { vulnerabilities?: Partial<typeof counts> };
      vulnerabilities?: Record<string, { severity?: string; via?: Array<string | { title?: string; source?: number; url?: string }> }>;
    };
    try {
      parsed = JSON.parse(input.npmAuditJsonRaw);
    } catch {
      return {
        passed: false,
        counts,
        blockingAdvisories: [],
        advisories: [],
        findings: ["npm audit output is not valid JSON."],
      };
    }

    const metaVulns = parsed.metadata?.vulnerabilities;
    if (metaVulns) {
      counts.critical += Number(metaVulns.critical ?? 0);
      counts.high += Number(metaVulns.high ?? 0);
      counts.moderate += Number(metaVulns.moderate ?? 0);
      counts.low += Number(metaVulns.low ?? 0);
      counts.info += Number(metaVulns.info ?? 0);
    }

    for (const [pkgName, info] of Object.entries(parsed.vulnerabilities ?? {})) {
      const sev = (info.severity ?? "info").toLowerCase();
      const severity: DependencyAdvisory["severity"] =
        sev === "critical" || sev === "high" || sev === "moderate" || sev === "low" ? sev : "info";
      const firstVia = (info.via ?? []).find((v) => typeof v === "object") as
        | { title?: string; source?: number }
        | undefined;
      advisories.push({
        ecosystem: "npm",
        packageName: pkgName,
        severity,
        id: firstVia?.source ? `GHSA-${firstVia.source}` : `NPM-${pkgName}`,
        title: firstVia?.title ?? `Advisory in ${pkgName}`,
      });
    }
  }

  for (const adv of input.cargoAdvisories ?? []) {
    counts[adv.severity] += 1;
  }

  const blockingAdvisories = advisories.filter(
    (a) => a.severity === "critical" || (failOnHigh && a.severity === "high"),
  );

  if (counts.critical > 0) {
    findings.push(`Found ${counts.critical} critical dependency vulnerability(ies).`);
  }
  if (failOnHigh && counts.high > 0) {
    findings.push(`Found ${counts.high} high dependency vulnerability(ies).`);
  }

  return {
    passed: findings.length === 0,
    counts,
    blockingAdvisories,
    advisories,
    findings,
  };
}

// ─── Secret Scanner ──────────────────────────────────────────────────────────

interface SecretRule {
  id: string;
  severity: "critical" | "high";
  description: string;
  pattern: RegExp;
  isPlaceholder?: (match: string, line: string, filePath: string) => boolean;
}

const SECRET_RULES: SecretRule[] = [
  {
    id: "SEC-PEM-PRIVATE-KEY",
    severity: "critical",
    description: "Unencrypted private key material (PEM header) detected",
    pattern: /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+)?PRIVATE\s+KEY-----/,
    isPlaceholder: (_m, line) => /EXAMPLE|PLACEHOLDER|TEST_FIXTURE/i.test(line),
  },
  {
    id: "SEC-STELLAR-SEED",
    severity: "critical",
    description: "Raw Stellar secret seed (S...) detected in source",
    pattern: /\bS[A-Z2-7]{55}\b/g,
    isPlaceholder: (m, _line, filePath) =>
      /^(?:__tests__|e2e)\//.test(filePath) ||
      /^S[A-Z]X{10,}/.test(m) ||
      /(.)\1{10,}/.test(m) ||
      /^SD{2,}X+/.test(m) ||
      /^S[A-Z0-9]*EXAMPLE/i.test(m),
  },
  {
    id: "SEC-AWS-ACCESS-KEY",
    severity: "critical",
    description: "AWS Access Key ID detected",
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    isPlaceholder: (m) => /EXAMPLE|XXXX/.test(m),
  },
  {
    id: "SEC-GITHUB-TOKEN",
    severity: "critical",
    description: "GitHub personal access or OAuth token detected",
    pattern: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|gho_[A-Za-z0-9]{36})\b/g,
  },
  {
    id: "SEC-STRIPE-LIVE",
    severity: "critical",
    description: "Stripe live secret key detected",
    pattern: /\bsk_live_[0-9a-zA-Z]{24,}\b/g,
  },
];

function redactMatch(secret: string): string {
  if (secret.length <= 8) return "***";
  return `${secret.slice(0, 4)}***${secret.slice(-4)}`;
}

export function scanRepositorySecrets(
  files: Array<{ path: string; content: string }>,
): SecretScanResult {
  const findings: SecretFinding[] = [];

  for (const file of files) {
    const normalizedPath = file.path.replace(/\\/g, "/");
    const lines = file.content.split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      for (const rule of SECRET_RULES) {
        rule.pattern.lastIndex = 0;
        const matches = line.match(rule.pattern);
        if (!matches) continue;
        for (const match of matches) {
          if (rule.isPlaceholder?.(match, line, normalizedPath)) continue;
          findings.push({
            file: normalizedPath,
            line: idx + 1,
            ruleId: rule.id,
            severity: rule.severity,
            redactedPreview: redactMatch(match),
            description: rule.description,
          });
        }
      }
    }
  }

  return {
    passed: findings.length === 0,
    scannedFiles: files.length,
    findings,
  };
}

// ─── Signed SLSA Provenance ──────────────────────────────────────────────────

export function generateEphemeralProvenanceKeyPair(): {
  keyId: string;
  privateKeyPem: string;
  publicKeyPem: string;
} {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const keyId = `ed25519-${sha256(publicKeyPem).slice(0, 16)}`;
  return { keyId, privateKeyPem, publicKeyPem };
}

export function generateSignedProvenance(input: {
  subjectName: string;
  subjectDigestSha256: string;
  repository: string;
  ref: string;
  commit: string;
  target?: string;
  nodeVersion: string;
  builderId: string;
  invocationId: string;
  materials: ProvenanceMaterial[];
  privateKeyPem?: string;
  publicKeyPem?: string;
  keyId?: string;
  startedAt?: Date;
  finishedAt?: Date;
}): SignedProvenanceEnvelope {
  const startedAt = input.startedAt ?? new Date();
  const finishedAt = input.finishedAt ?? new Date();

  let privateKeyPem = input.privateKeyPem;
  let publicKeyPem = input.publicKeyPem;
  let keyId = input.keyId;

  if (!privateKeyPem) {
    const generated = generateEphemeralProvenanceKeyPair();
    privateKeyPem = generated.privateKeyPem;
    publicKeyPem = generated.publicKeyPem;
    keyId = keyId ?? generated.keyId;
  } else if (!publicKeyPem) {
    const pub = crypto.createPublicKey(privateKeyPem);
    publicKeyPem = pub.export({ type: "spki", format: "pem" }).toString();
    keyId = keyId ?? `ed25519-${sha256(publicKeyPem).slice(0, 16)}`;
  }

  const statement: SlsaProvenanceStatement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: [
      {
        name: input.subjectName,
        digest: { sha256: input.subjectDigestSha256 },
      },
    ],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {
      buildDefinition: {
        buildType: "https://stellar-star.app/supply-chain/v1",
        externalParameters: {
          repository: input.repository,
          ref: input.ref,
          commit: input.commit,
          target: input.target ?? "PUBLIC",
        },
        internalParameters: {
          nodeVersion: input.nodeVersion,
          lockfileEnforced: true,
          sbomSpec: "CycloneDX-1.5",
        },
        resolvedDependencies: [...input.materials].sort((a, b) => a.uri.localeCompare(b.uri)),
      },
      runDetails: {
        builder: { id: input.builderId },
        metadata: {
          invocationId: input.invocationId,
          startedOn: startedAt.toISOString(),
          finishedOn: finishedAt.toISOString(),
        },
      },
    },
  };

  const payloadCanonical = canonicalJson(statement);
  const payloadDigestSha256 = sha256(payloadCanonical);
  const signature = crypto
    .sign(null, Buffer.from(payloadCanonical, "utf8"), privateKeyPem)
    .toString("base64");

  return {
    schemaVersion: 1,
    algorithm: "ed25519",
    keyId: keyId ?? `ed25519-${sha256(publicKeyPem!).slice(0, 16)}`,
    publicKeyPem: publicKeyPem!,
    payloadDigestSha256,
    signature,
    statement,
  };
}

export function verifySignedProvenance(
  envelope: SignedProvenanceEnvelope,
  expectedPublicKeyPem?: string,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (envelope.algorithm !== "ed25519") {
    errors.push(`Unsupported provenance signature algorithm: ${envelope.algorithm}`);
    return { valid: false, errors };
  }

  const publicKeyPem = expectedPublicKeyPem ?? envelope.publicKeyPem;
  if (!publicKeyPem) {
    errors.push("Missing public key for provenance signature verification.");
    return { valid: false, errors };
  }

  if (expectedPublicKeyPem && envelope.publicKeyPem && expectedPublicKeyPem.trim() !== envelope.publicKeyPem.trim()) {
    errors.push("Provenance envelope public key does not match expected trusted key.");
  }

  const canonicalPayload = canonicalJson(envelope.statement);
  const computedDigest = sha256(canonicalPayload);
  if (computedDigest !== envelope.payloadDigestSha256) {
    errors.push("Provenance payload SHA-256 digest mismatch (statement modified).");
  }

  try {
    const ok = crypto.verify(
      null,
      Buffer.from(canonicalPayload, "utf8"),
      publicKeyPem,
      Buffer.from(envelope.signature, "base64"),
    );
    if (!ok) {
      errors.push("Ed25519 cryptographic signature verification failed.");
    }
  } catch (err) {
    errors.push(`Signature verification error: ${err instanceof Error ? err.message : String(err)}`);
  }

  return { valid: errors.length === 0, errors };
}
