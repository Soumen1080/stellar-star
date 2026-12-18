# Soroban Release Governance (#482)

Contract interface, storage layout, multisig/timelock upgrades, WASM digests, and deployed contract IDs are governed across both the Soroban smart contracts (`contract/src/`) and the off-chain settlement client (`lib/stellar/`).

## 1. Interface & Storage Versioning

- **`SettleXContract`** ([`contract/src/lib.rs`](../contract/src/lib.rs)):
  - Exposes `get_interface_version()`, `get_version()`, `get_release_info()`, and `migrate()`.
  - `INTERFACE_VERSION = 3`, `CONTRACT_VERSION = 3`, `MIN_SUPPORTED_STORAGE_VERSION = 2`.
  - Unmigrated storage (`v2`) blocks `record_payment` with `ContractError::VersionMismatch (#9)` until `migrate()` promotes storage to `v3`.
- **`SettlementPoolContract`** ([`contract/src/pool.rs`](../contract/src/pool.rs)):
  - Exposes `get_interface_version()`, `get_version()`, `get_release_info()`, and `migrate(member)`.
  - `INTERFACE_VERSION = 2`, `CONTRACT_VERSION = 2`, `MIN_SUPPORTED_VERSION = 1`.

## 2. Multisig & Timelock Upgrade / Revert Governance

- `SettleXContract` provides on-chain governance methods:
  - `configure_release_governance(signers, threshold, timelock_secs, active_wasm_hash)`
  - `propose_upgrade(proposer, target_wasm_hash, target_interface_version, target_storage_version, migration_required)`
  - `approve_upgrade(signer, proposal_id)`
  - `execute_upgrade(executor, proposal_id, apply_wasm)`
  - `cancel_upgrade(signer, proposal_id)`
  - `propose_revert(proposer)`
- Breaking ABI or storage proposals (`target_interface_version != INTERFACE_VERSION` or `target_storage_version != CONTRACT_VERSION`) are rejected with `ContractError::MigrationRequired (#25)` unless `migration_required = true`.
- Execution requires both multisig quorum (`InsufficientApprovals #22`) and timelock expiry (`TimelockNotElapsed #23`), recording `PreviousWasmHash` so `propose_revert` can roll back under the same multisig + timelock controls.

## 3. Release Metadata & Runtime Payment Guard

- [`contract/release-metadata.json`](../contract/release-metadata.json) records canonical ABI & storage SHA-256 checksums, network deployment IDs (`TESTNET`, `PUBLIC`), approved WASM SHA-256 digest, multisig approvals, and migration rehearsal metadata.
- `npm run contract:govern` ([`scripts/govern-soroban-release.mjs`](../scripts/govern-soroban-release.mjs)) verifies:
  1. Rust `INTERFACE_VERSION`, `CONTRACT_VERSION`, `DataKey`/`PoolDataKey`, `ATTESTATION_DOMAIN`, and public method signatures match `contract/release-metadata.json`.
  2. Breaking ABI/storage changes carry a rehearsed migration plan.
  3. Multisig threshold, timelock, and WASM digest approvals pass.
  4. Deployed WASM SHA-256 and contract IDs match `docs/SECURITY_AUDIT_REPORT.md` and release metadata.
  5. Upgrade and revert governance simulation passes (`CON-03`).
- [`lib/stellar/releaseGuard.ts`](../lib/stellar/releaseGuard.ts) and [`lib/stellar/contract.ts`](../lib/stellar/contract.ts) enforce `checkContractReleaseConfig()` before `recordPaymentOnChain`, `recordNetSettlementOnChain`, and `depositPoolBalance`, blocking unsafe payments on any contract ID, pool ID, ABI, storage version, or WASM hash mismatch.
