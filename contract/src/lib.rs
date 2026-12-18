#![no_std]

pub mod attest;
pub mod pool;

use crate::attest::{verify_claim, Attestation, Claim};
use crate::pool::SettlementPoolContractClient;
use soroban_sdk::{
    contract, contractimpl, contracterror, contracttype, panic_with_error, symbol_short,
    Address, BytesN, Env, String, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ContractError {
    InvalidAmount      = 1,
    AlreadyPaid        = 2,
    EmptyId            = 3,
    AlreadyInitialized = 4,
    NotInitialized     = 5,
    InvalidActor       = 6,
    IdTooLong          = 7,
    AmountTooLarge     = 8,
    VersionMismatch    = 9,
    TxHashTooLong      = 10,
    /// The attestation's `expires_at` is in the past.
    AttestationExpired = 11,
    /// The attestation's nonce has already been burned by an earlier call.
    AttestationReplayed = 12,
    /// `expires_at` is further out than `MAX_ATTESTATION_TTL_SECS` allows.
    AttestationTtlTooLong = 13,
    /// The attested asset is not this deployment's settlement asset.
    AssetMismatch      = 14,
    /// Storage carries a version newer than this code knows how to read.
    UnknownStorageVersion = 15,
    InvalidSignerSet = 16,
    /// Release governance multisig/timelock has not been configured.
    GovernanceNotConfigured = 17,
    /// Timelock duration is below the minimum safe delay.
    InvalidTimelock = 18,
    /// No upgrade proposal matches the requested proposal ID.
    ProposalNotFound = 19,
    /// Upgrade proposal was already executed or cancelled.
    ProposalAlreadyFinalized = 20,
    /// Governance signer already approved this proposal.
    DuplicateApproval = 21,
    /// Proposal lacks the required multisig approval threshold.
    InsufficientApprovals = 22,
    /// Proposal timelock window has not elapsed yet.
    TimelockNotElapsed = 23,
    /// Caller is not in the configured governance signer set.
    UnauthorizedGovernanceSigner = 24,
    /// Breaking ABI/storage upgrade requires an explicit migration plan flag.
    MigrationRequired = 25,
    /// No previous WASM hash is recorded for rollback.
    NoRollbackTarget = 26,
}

#[contracttype]
#[derive(Clone)]
pub struct PaymentRecord {
    pub expense_id: String,
    pub payer:      Address,
    pub member:     Address,
    pub amount:     i128,
    pub tx_hash:    String,
    pub timestamp:  u64,
}

#[contracttype]
#[derive(Clone)]
pub struct PaymentEventV1 {
    pub version:     u32,
    pub expense_id:  String,
    pub payer:       Address,
    pub member:      Address,
    pub amount:      i128,
    pub tx_hash:     String,
    pub timestamp:   u64,
}

#[contracttype]
#[derive(Clone)]
pub struct PoolConfigEventV1 {
    pub version:      u32,
    pub pool_contract: Address,
    pub updated_by:   Address,
    pub timestamp:    u64,
}

#[contracttype]
#[derive(Clone)]
pub struct OracleConfigEventV1 {
    pub version:    u32,
    pub signer_count: u32,
    pub threshold: u32,
    pub updated_by: Address,
    pub timestamp:  u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContractReleaseInfo {
    pub interface_version:             u32,
    pub storage_version:               u32,
    pub min_supported_storage_version: u32,
    pub active_wasm_hash:              BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GovernanceConfig {
    pub signers:       Vec<Address>,
    pub threshold:     u32,
    pub timelock_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpgradeProposal {
    pub id:                       u64,
    pub target_wasm_hash:         BytesN<32>,
    pub target_interface_version: u32,
    pub target_storage_version:   u32,
    pub migration_required:       bool,
    pub approvals:                Vec<Address>,
    pub execute_after:            u64,
    pub rollback_wasm_hash:       BytesN<32>,
    pub executed:                 bool,
    pub cancelled:                bool,
}

#[contracttype]
#[derive(Clone)]
pub struct MigrationEventV1 {
    pub from_version: u32,
    pub to_version:   u32,
    pub timestamp:    u64,
}

#[contracttype]
#[derive(Clone)]
pub struct UpgradeProposedEventV1 {
    pub proposal_id:              u64,
    pub target_interface_version: u32,
    pub target_storage_version:   u32,
    pub execute_after:            u64,
    pub migration_required:       bool,
}

#[contracttype]
#[derive(Clone)]
pub struct UpgradeExecutedEventV1 {
    pub proposal_id:              u64,
    pub target_wasm_hash:         BytesN<32>,
    pub rollback_wasm_hash:       BytesN<32>,
    pub executed_by:              Address,
    pub timestamp:                u64,
}

#[contracttype]
pub enum DataKey {
    TripPayments(String),
    ExpensePaid(String, Address),
    Admin,
    PoolContract,
    Version,
    /// Public keys authorised to attest settlement claims.
    OracleSigners,
    OracleThreshold,
    /// The asset this deployment settles in.
    ///
    /// The *pool* is multi-asset as of #145, so a balance can no longer be
    /// debited in the wrong denomination. This contract still pins one
    /// settlement asset, because the attestation oracle signs claims for one
    /// asset and widening that is a separate change; what #145 fixed is that
    /// the debit now follows the attested asset rather than the pool's default.
    SettlementAsset,
    /// Burned attestation nonces. Presence == already consumed.
    UsedNonce(BytesN<32>),
    /// Multisig addresses authorised to govern contract upgrades and rollbacks.
    GovernanceSigners,
    GovernanceThreshold,
    GovernanceTimelockSecs,
    PendingUpgrade,
    NextProposalId,
    ActiveWasmHash,
    PreviousWasmHash,
}

const LEDGERS_PER_DAY:             u32 = 17_280;
const STORAGE_BUMP_THRESHOLD:      u32 = LEDGERS_PER_DAY * 30;
const STORAGE_BUMP_AMOUNT:         u32 = LEDGERS_PER_DAY * 365;
/// Bumped from 1: `record_payment` gained a mandatory attestation argument and
/// instance storage gained the oracle key and settlement asset.
const CONTRACT_VERSION:            u32 = 3;
const INTERFACE_VERSION:           u32 = 3;
const MIN_SUPPORTED_STORAGE_VERSION: u32 = 2;
const MIN_GOVERNANCE_TIMELOCK_SECS: u64 = 60;
const MAX_ID_LEN:             u32 = 64;
const MAX_TX_HASH_LEN:        u32 = 128;
const MAX_AMOUNT_STROOPS:     i128 = 10_000_000_000_000_000;

/// Upper bound on an attestation's validity window.
///
/// Bounding this is what limits the blast radius of a stolen oracle key: an
/// attacker who signs a batch of claims still has only this long to land them
/// before every one of them is dead, and rotating the keys via governance.
/// kills them immediately.
const MAX_ATTESTATION_TTL_SECS: u64 = 900;

/// Nonces must outlive any attestation that could still reference them, or a
/// replay would succeed after the burn record expired. A full storage bump is
/// wildly more than `MAX_ATTESTATION_TTL_SECS` requires, which is the point.
const NONCE_BUMP_AMOUNT: u32 = STORAGE_BUMP_AMOUNT;

#[contract]
pub struct SettleXContract;

#[contractimpl]
impl SettleXContract {

    pub fn init(
        env:              Env,
        admin:            Address,
        pool_contract:    Address,
        oracle_signers:   Vec<BytesN<32>>,
        oracle_threshold: u32,
        settlement_asset: Address,
    ) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(&env, ContractError::AlreadyInitialized);
        }

        if admin == pool_contract {
            panic_with_error!(&env, ContractError::InvalidActor);
        }
        Self::validate_signer_set(&env, &oracle_signers, oracle_threshold);

        admin.require_auth();
        env.storage().instance().set(&DataKey::Version, &CONTRACT_VERSION);
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::PoolContract, &pool_contract);
        env.storage().instance().set(&DataKey::OracleSigners, &oracle_signers);
        env.storage().instance().set(&DataKey::OracleThreshold, &oracle_threshold);
        env.storage().instance().set(&DataKey::SettlementAsset, &settlement_asset);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish((symbol_short!("stx_ini"),), CONTRACT_VERSION);
    }

    /// Updates the approved signer set. During rotation, first install an
    /// overlapping old+new set with a threshold met by both quorums; after
    /// the transition window, remove retired keys and set the final threshold.
    ///
    /// This is the compromise response: every attestation signed by the old key
    /// stops verifying on the next ledger, without touching any recorded
    /// payment. Deliberately admin-gated and deliberately not the oracle's own
    /// privilege — a compromised oracle must not be able to re-anchor trust in
    /// itself.
    pub fn set_oracle_signers(env: Env, signers: Vec<BytesN<32>>, threshold: u32) {
        let admin = Self::require_admin(&env);
        Self::validate_signer_set(&env, &signers, threshold);
        env.storage().instance().set(&DataKey::OracleSigners, &signers);
        env.storage().instance().set(&DataKey::OracleThreshold, &threshold);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish(
            (symbol_short!("orcl_cfg"),),
            OracleConfigEventV1 {
                version: CONTRACT_VERSION,
                signer_count: signers.len(),
                threshold,
                updated_by: admin,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    pub fn get_oracle_signers(env: Env) -> Vec<BytesN<32>> {
        Self::require_version(&env);
        env.storage()
            .instance()
            .get(&DataKey::OracleSigners)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized))
    }

    pub fn get_oracle_threshold(env: Env) -> u32 {
        Self::require_version(&env);
        env.storage().instance().get(&DataKey::OracleThreshold)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized))
    }

    fn validate_signer_set(env: &Env, signers: &Vec<BytesN<32>>, threshold: u32) {
        if signers.len() == 0 || threshold == 0 || threshold > signers.len() {
            panic_with_error!(env, ContractError::InvalidSignerSet);
        }
        for i in 0..signers.len() {
            let key = signers.get(i).unwrap();
            for j in 0..i {
                if key == signers.get(j).unwrap() {
                    panic_with_error!(env, ContractError::InvalidSignerSet);
                }
            }
        }
    }

    pub fn get_settlement_asset(env: Env) -> Address {
        Self::require_version(&env);
        env.storage()
            .instance()
            .get(&DataKey::SettlementAsset)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized))
    }

    /// True once the attestation's nonce has been burned, so a client can tell
    /// "my submission landed" from "my submission never arrived" after a
    /// timeout, without guessing.
    pub fn is_nonce_used(env: Env, nonce: BytesN<32>) -> bool {
        env.storage().persistent().has(&DataKey::UsedNonce(nonce))
    }

    /// Checks the stored layout version, accepting anything this code can read.
    ///
    /// Exact equality — what this used to demand — means a newly deployed wasm
    /// traps at every entry point when it meets older storage, leaving no way
    /// in to fix it. Older versions are refused here rather than migrated
    /// because a v1 settlement contract has no oracle key and no settlement
    /// asset, so there is nothing to migrate *from*: it must be re-initialised.
    /// A version from the future is refused because its layout is unknowable.
    fn require_version(env: &Env) {
        let version: u32 = env
            .storage()
            .instance()
            .get(&DataKey::Version)
            .unwrap_or_else(|| panic_with_error!(env, ContractError::NotInitialized));
        if version > CONTRACT_VERSION {
            panic_with_error!(env, ContractError::UnknownStorageVersion);
        }
        if version != CONTRACT_VERSION {
            panic_with_error!(env, ContractError::VersionMismatch);
        }
    }

    /// Checks the version, loads the admin, and requires its authorisation.
    fn require_admin(env: &Env) -> Address {
        Self::require_version(env);
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .unwrap_or_else(|| panic_with_error!(env, ContractError::NotInitialized));
        admin.require_auth();
        admin
    }

    pub fn set_pool_contract(env: Env, pool_contract: Address) {
        let admin = Self::require_admin(&env);

        if pool_contract == admin {
            panic_with_error!(&env, ContractError::InvalidActor);
        }

        env.storage().instance().set(&DataKey::PoolContract, &pool_contract);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish(
            (symbol_short!("pool_cfg"),),
            PoolConfigEventV1 {
                version: CONTRACT_VERSION,
                pool_contract,
                updated_by: admin,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    pub fn get_pool_contract(env: Env) -> Address {
        Self::require_version(&env);

        let pool = env.storage()
            .instance()
            .get(&DataKey::PoolContract)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized));

        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);
        pool
    }

    /// Records a settlement, and will only do so against a valid attestation.
    ///
    /// The `attestation` argument is mandatory. Without it there is no way for
    /// this contract to distinguish a real payment from a string a caller made
    /// up, which was the entire trust hole: `stellar contract invoke` with a
    /// fabricated `tx_hash` used to succeed. It cannot now — the oracle's
    /// signature covers every argument below, so a tampered field produces a
    /// different message and the signature stops verifying.
    ///
    /// Ordering matters here. Attestation checks and the nonce burn happen
    /// *before* the inter-contract pool withdraw, so an unattested call can
    /// never move a member's pool credit, not even transiently.
    pub fn record_payment(
        env:         Env,
        trip_id:     String,
        expense_id:  String,
        payer:       Address,
        member:      Address,
        amount:      i128,
        tx_hash:     String,
        attestation: Attestation,
    ) {
        member.require_auth();

        if amount <= 0 {
            panic_with_error!(&env, ContractError::InvalidAmount);
        }
        if amount > MAX_AMOUNT_STROOPS {
            panic_with_error!(&env, ContractError::AmountTooLarge);
        }
        if payer == member {
            panic_with_error!(&env, ContractError::InvalidActor);
        }
        if trip_id.len() == 0 || expense_id.len() == 0 || tx_hash.len() == 0 {
            panic_with_error!(&env, ContractError::EmptyId);
        }
        if trip_id.len() > MAX_ID_LEN || expense_id.len() > MAX_ID_LEN {
            panic_with_error!(&env, ContractError::IdTooLong);
        }
        if tx_hash.len() > MAX_TX_HASH_LEN {
            panic_with_error!(&env, ContractError::TxHashTooLong);
        }

        Self::require_version(&env);

        let paid_key = DataKey::ExpensePaid(expense_id.clone(), member.clone());
        if env.storage().persistent().has(&paid_key) {
            panic_with_error!(&env, ContractError::AlreadyPaid);
        }

        // ── Attestation gate ──────────────────────────────────────────────────
        // Everything below this comment must pass before any state changes or
        // value moves.

        // Single-asset deployment: the attested asset must be the one this
        // contract settles in, otherwise an attestation minted for some other
        // asset would authorise a debit denominated in this one. Multi-asset
        // routing is #43; until then the check is an equality, not a lookup.
        let settlement_asset = Self::get_settlement_asset(env.clone());
        if attestation.asset != settlement_asset {
            panic_with_error!(&env, ContractError::AssetMismatch);
        }

        let now = env.ledger().timestamp();
        if attestation.expires_at <= now {
            panic_with_error!(&env, ContractError::AttestationExpired);
        }
        if attestation.expires_at - now > MAX_ATTESTATION_TTL_SECS {
            panic_with_error!(&env, ContractError::AttestationTtlTooLong);
        }

        // Rebuilt from the call's own arguments, never from anything the
        // caller could restate independently of what gets stored.
        let claim = Claim {
            trip_id:    &trip_id,
            expense_id: &expense_id,
            payer:      &payer,
            member:     &member,
            amount,
            tx_hash:    &tx_hash,
            asset:      &attestation.asset,
            nonce:      &attestation.nonce,
            expires_at: attestation.expires_at,
        };
        let signers = Self::get_oracle_signers(env.clone());
        let threshold = Self::get_oracle_threshold(env.clone());
        if !verify_claim(&env, &signers, threshold, &claim, &attestation.signatures) {
            panic_with_error!(&env, ContractError::InvalidSignerSet);
        }

        // Burn the nonce. `has`-then-`set` is atomic with respect to other
        // submissions because it happens inside one ledger entry's footprint:
        // two transactions racing on the same nonce conflict, and the loser is
        // re-simulated against the burned entry and rejected here. This holds
        // regardless of how many oracle instances minted attestations, since
        // the contract — not the oracle — is what makes consumption final.
        let nonce_key = DataKey::UsedNonce(attestation.nonce.clone());
        if env.storage().persistent().has(&nonce_key) {
            panic_with_error!(&env, ContractError::AttestationReplayed);
        }
        env.storage().persistent().set(&nonce_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&nonce_key, STORAGE_BUMP_THRESHOLD, NONCE_BUMP_AMOUNT);

        // ── Attested from here on. ────────────────────────────────────────────

        // Inter-contract call: settlement contract consumes member funds from
        // pool balance, denominated in the attested asset.
        //
        // This is the fix for #145. It used to call `withdraw`, which was
        // hard-wired to the pool's single `cfg.token` — so a settlement in one
        // asset would debit a balance in another. `withdraw_asset` keys the
        // debit by the asset the attestation names, and that asset was already
        // checked against this deployment's settlement asset above.
        let pool_contract = Self::get_pool_contract(env.clone());
        let pool_client = SettlementPoolContractClient::new(&env, &pool_contract);
        pool_client.withdraw_asset(&member, &attestation.asset, &amount);

        let record = PaymentRecord {
            expense_id: expense_id.clone(),
            payer: payer.clone(),
            member:    member.clone(),
            amount,
            tx_hash: tx_hash.clone(),
            timestamp: env.ledger().timestamp(),
        };

        let trip_key = DataKey::TripPayments(trip_id.clone());
        let mut payments: Vec<PaymentRecord> = env
            .storage()
            .persistent()
            .get(&trip_key)
            .unwrap_or_else(|| Vec::new(&env));
        payments.push_back(record);
        env.storage().persistent().set(&trip_key, &payments);
        env.storage()
            .persistent()
            .extend_ttl(&trip_key, STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.storage().persistent().set(&paid_key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&paid_key, STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish(
            (symbol_short!("pmt_rec"), trip_id),
            PaymentEventV1 {
                version: CONTRACT_VERSION,
                expense_id,
                payer,
                member,
                amount,
                tx_hash,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    pub fn get_payments(env: Env, trip_id: String) -> Vec<PaymentRecord> {
        let key = DataKey::TripPayments(trip_id);
        env.storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn is_paid(env: Env, expense_id: String, member: Address) -> bool {
        let key = DataKey::ExpensePaid(expense_id, member);
        env.storage().persistent().has(&key)
    }

    // ── Release Versioning, Migration & Multisig/Timelock Governance (#482) ──

    pub fn get_version(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::Version)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NotInitialized))
    }

    pub fn get_interface_version(_env: Env) -> u32 {
        INTERFACE_VERSION
    }

    pub fn get_release_info(env: Env) -> ContractReleaseInfo {
        let storage_version = Self::get_version(env.clone());
        let active_wasm_hash = env
            .storage()
            .instance()
            .get(&DataKey::ActiveWasmHash)
            .unwrap_or_else(|| BytesN::from_array(&env, &[0u8; 32]));
        ContractReleaseInfo {
            interface_version: INTERFACE_VERSION,
            storage_version,
            min_supported_storage_version: MIN_SUPPORTED_STORAGE_VERSION,
            active_wasm_hash,
        }
    }

    /// Migrates storage from supported prior layout versions (`v2`) to `CONTRACT_VERSION`.
    /// Idempotent when already at `CONTRACT_VERSION`. Rejects un-migratable (`< v2`) or
    /// future (`> CONTRACT_VERSION`) layouts so unsafe storage mismatches never proceed silently.
    pub fn migrate(env: Env) {
        let current = Self::get_version(env.clone());
        if current > CONTRACT_VERSION {
            panic_with_error!(&env, ContractError::UnknownStorageVersion);
        }
        if current < MIN_SUPPORTED_STORAGE_VERSION {
            panic_with_error!(&env, ContractError::VersionMismatch);
        }
        if current == CONTRACT_VERSION {
            return;
        }

        // Verify required v2/v3 instance entries are present before promoting storage version.
        let has_admin = env.storage().instance().has(&DataKey::Admin);
        let has_pool = env.storage().instance().has(&DataKey::PoolContract);
        let has_signers = env.storage().instance().has(&DataKey::OracleSigners);
        let has_asset = env.storage().instance().has(&DataKey::SettlementAsset);
        if !has_admin || !has_pool || !has_signers || !has_asset {
            panic_with_error!(&env, ContractError::NotInitialized);
        }

        env.storage().instance().set(&DataKey::Version, &CONTRACT_VERSION);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);
        env.events().publish(
            (symbol_short!("stx_mig"),),
            MigrationEventV1 {
                from_version: current,
                to_version: CONTRACT_VERSION,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    fn validate_governance_signers(env: &Env, signers: &Vec<Address>, threshold: u32) {
        if signers.len() == 0 || threshold == 0 || threshold > signers.len() {
            panic_with_error!(env, ContractError::InvalidSignerSet);
        }
        for i in 0..signers.len() {
            let s = signers.get(i).unwrap();
            for j in 0..i {
                if s == signers.get(j).unwrap() {
                    panic_with_error!(env, ContractError::InvalidSignerSet);
                }
            }
        }
    }

    pub fn configure_release_governance(
        env:              Env,
        signers:          Vec<Address>,
        threshold:        u32,
        timelock_secs:    u64,
        active_wasm_hash: BytesN<32>,
    ) {
        let _admin = Self::require_admin(&env);
        Self::validate_governance_signers(&env, &signers, threshold);
        if timelock_secs < MIN_GOVERNANCE_TIMELOCK_SECS {
            panic_with_error!(&env, ContractError::InvalidTimelock);
        }

        env.storage().instance().set(&DataKey::GovernanceSigners, &signers);
        env.storage().instance().set(&DataKey::GovernanceThreshold, &threshold);
        env.storage().instance().set(&DataKey::GovernanceTimelockSecs, &timelock_secs);
        env.storage().instance().set(&DataKey::ActiveWasmHash, &active_wasm_hash);
        if !env.storage().instance().has(&DataKey::NextProposalId) {
            env.storage().instance().set(&DataKey::NextProposalId, &1_u64);
        }
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);
    }

    pub fn get_governance_config(env: Env) -> GovernanceConfig {
        Self::require_version(&env);
        let signers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::GovernanceSigners)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::GovernanceNotConfigured));
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::GovernanceThreshold)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::GovernanceNotConfigured));
        let timelock_secs: u64 = env
            .storage()
            .instance()
            .get(&DataKey::GovernanceTimelockSecs)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::GovernanceNotConfigured));
        GovernanceConfig {
            signers,
            threshold,
            timelock_secs,
        }
    }

    fn require_governance_signer(env: &Env, actor: &Address) -> GovernanceConfig {
        let cfg = Self::get_governance_config(env.clone());
        if !cfg.signers.iter().any(|s| s == *actor) {
            panic_with_error!(env, ContractError::UnauthorizedGovernanceSigner);
        }
        actor.require_auth();
        cfg
    }

    pub fn propose_upgrade(
        env:                      Env,
        proposer:                 Address,
        target_wasm_hash:         BytesN<32>,
        target_interface_version: u32,
        target_storage_version:   u32,
        migration_required:       bool,
    ) -> u64 {
        let cfg = Self::require_governance_signer(&env, &proposer);
        let breaking =
            target_interface_version != INTERFACE_VERSION || target_storage_version != CONTRACT_VERSION;
        if breaking && !migration_required {
            panic_with_error!(&env, ContractError::MigrationRequired);
        }

        let proposal_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextProposalId)
            .unwrap_or(1_u64);
        let rollback_wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveWasmHash)
            .unwrap_or_else(|| BytesN::from_array(&env, &[0u8; 32]));
        let execute_after = env.ledger().timestamp() + cfg.timelock_secs;

        let mut approvals = Vec::new(&env);
        approvals.push_back(proposer);

        let proposal = UpgradeProposal {
            id: proposal_id,
            target_wasm_hash,
            target_interface_version,
            target_storage_version,
            migration_required,
            approvals,
            execute_after,
            rollback_wasm_hash,
            executed: false,
            cancelled: false,
        };

        env.storage().instance().set(&DataKey::PendingUpgrade, &proposal);
        env.storage().instance().set(&DataKey::NextProposalId, &(proposal_id + 1));
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish(
            (symbol_short!("upg_prop"), proposal_id),
            UpgradeProposedEventV1 {
                proposal_id,
                target_interface_version,
                target_storage_version,
                execute_after,
                migration_required,
            },
        );

        proposal_id
    }

    pub fn approve_upgrade(env: Env, signer: Address, proposal_id: u64) -> u32 {
        let _cfg = Self::require_governance_signer(&env, &signer);
        let mut proposal: UpgradeProposal = env
            .storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ProposalNotFound));

        if proposal.id != proposal_id {
            panic_with_error!(&env, ContractError::ProposalNotFound);
        }
        if proposal.executed || proposal.cancelled {
            panic_with_error!(&env, ContractError::ProposalAlreadyFinalized);
        }
        if proposal.approvals.iter().any(|s| s == signer) {
            panic_with_error!(&env, ContractError::DuplicateApproval);
        }

        proposal.approvals.push_back(signer);
        let count = proposal.approvals.len();
        env.storage().instance().set(&DataKey::PendingUpgrade, &proposal);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);
        count
    }

    pub fn execute_upgrade(env: Env, executor: Address, proposal_id: u64, apply_wasm: bool) {
        let cfg = Self::require_governance_signer(&env, &executor);
        let mut proposal: UpgradeProposal = env
            .storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ProposalNotFound));

        if proposal.id != proposal_id {
            panic_with_error!(&env, ContractError::ProposalNotFound);
        }
        if proposal.executed || proposal.cancelled {
            panic_with_error!(&env, ContractError::ProposalAlreadyFinalized);
        }
        if proposal.approvals.len() < cfg.threshold {
            panic_with_error!(&env, ContractError::InsufficientApprovals);
        }
        if env.ledger().timestamp() < proposal.execute_after {
            panic_with_error!(&env, ContractError::TimelockNotElapsed);
        }

        let prev_wasm: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::ActiveWasmHash)
            .unwrap_or_else(|| BytesN::from_array(&env, &[0u8; 32]));

        env.storage().instance().set(&DataKey::PreviousWasmHash, &prev_wasm);
        env.storage().instance().set(&DataKey::ActiveWasmHash, &proposal.target_wasm_hash);
        proposal.executed = true;
        env.storage().instance().set(&DataKey::PendingUpgrade, &proposal);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);

        env.events().publish(
            (symbol_short!("upg_exec"), proposal_id),
            UpgradeExecutedEventV1 {
                proposal_id,
                target_wasm_hash: proposal.target_wasm_hash.clone(),
                rollback_wasm_hash: prev_wasm,
                executed_by: executor,
                timestamp: env.ledger().timestamp(),
            },
        );

        if apply_wasm {
            env.deployer().update_current_contract_wasm(proposal.target_wasm_hash);
        }
    }

    pub fn cancel_upgrade(env: Env, signer: Address, proposal_id: u64) {
        let _cfg = Self::require_governance_signer(&env, &signer);
        let mut proposal: UpgradeProposal = env
            .storage()
            .instance()
            .get(&DataKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::ProposalNotFound));

        if proposal.id != proposal_id {
            panic_with_error!(&env, ContractError::ProposalNotFound);
        }
        if proposal.executed || proposal.cancelled {
            panic_with_error!(&env, ContractError::ProposalAlreadyFinalized);
        }

        proposal.cancelled = true;
        env.storage().instance().set(&DataKey::PendingUpgrade, &proposal);
        env.storage().instance().extend_ttl(STORAGE_BUMP_THRESHOLD, STORAGE_BUMP_AMOUNT);
    }

    pub fn propose_revert(env: Env, proposer: Address) -> u64 {
        let previous_wasm: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::PreviousWasmHash)
            .unwrap_or_else(|| panic_with_error!(&env, ContractError::NoRollbackTarget));
        if previous_wasm == BytesN::from_array(&env, &[0u8; 32]) {
            panic_with_error!(&env, ContractError::NoRollbackTarget);
        }

        Self::propose_upgrade(
            env,
            proposer,
            previous_wasm,
            INTERFACE_VERSION,
            CONTRACT_VERSION,
            false,
        )
    }

    pub fn get_pending_upgrade(env: Env) -> Option<UpgradeProposal> {
        env.storage().instance().get(&DataKey::PendingUpgrade)
    }
}


#[cfg(test)]
mod test {
    use super::*;
    use crate::attest::{claim_message, Attestation, Claim};
    use crate::pool::{SettlementPoolContract, SettlementPoolContractClient};
    use ed25519_dalek::{Signer, SigningKey};
    use soroban_sdk::{
        testutils::{Address as _, Ledger as _},
        Address, Bytes, BytesN, Env, String,
    };

    /// Deterministic stand-in for the off-chain oracle's signing key.
    fn oracle_signing_key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn secondary_signing_key() -> SigningKey { SigningKey::from_bytes(&[8u8; 32]) }

    fn oracle_public_key(env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &oracle_signing_key().verifying_key().to_bytes())
    }

    fn sign_message(env: &Env, key: &SigningKey, message: &Bytes) -> BytesN<64> {
        let mut buf = [0u8; 2048];
        let len = message.len() as usize;
        message.copy_into_slice(&mut buf[..len]);
        BytesN::from_array(env, &key.sign(&buf[..len]).to_bytes())
    }

    /// Everything a `record_payment` call needs, so tests can tamper with one
    /// field at a time and re-derive (or deliberately not re-derive) the
    /// signature.
    struct ClaimFixture {
        trip_id: String,
        expense_id: String,
        payer: Address,
        member: Address,
        amount: i128,
        tx_hash: String,
        asset: Address,
        nonce: BytesN<32>,
        expires_at: u64,
    }

    impl ClaimFixture {
        fn as_claim(&self) -> Claim<'_> {
            Claim {
                trip_id: &self.trip_id,
                expense_id: &self.expense_id,
                payer: &self.payer,
                member: &self.member,
                amount: self.amount,
                tx_hash: &self.tx_hash,
                asset: &self.asset,
                nonce: &self.nonce,
                expires_at: self.expires_at,
            }
        }
    }

    /// Signs the fixture *as the settlement contract would rebuild it*.
    ///
    /// `claim_message` reads `env.current_contract_address()`, so it has to run
    /// inside the contract's own context — hence `as_contract`.
    fn attest(
        env: &Env,
        contract_id: &Address,
        fixture: &ClaimFixture,
        key: &SigningKey,
    ) -> Attestation {
        attest_many(env, contract_id, fixture, &[key])
    }

    fn attest_many(env: &Env, contract_id: &Address, fixture: &ClaimFixture, keys: &[&SigningKey]) -> Attestation {
        let message = env.as_contract(contract_id, || {
            let message = claim_message(env, &fixture.as_claim());
            message
        });
        let mut signatures = Vec::new(env);
        for key in keys {
            let signature = sign_message(env, key, &message);
            let signer = BytesN::from_array(env, &key.verifying_key().to_bytes());
            signatures.push_back(crate::attest::OracleSignature { signer, signature });
        }

        Attestation {
            asset: fixture.asset.clone(),
            nonce: fixture.nonce.clone(),
            expires_at: fixture.expires_at,
            signatures,
        }
    }

    fn record(client: &SettleXContractClient, f: &ClaimFixture, a: &Attestation) {
        client.record_payment(
            &f.trip_id,
            &f.expense_id,
            &f.payer,
            &f.member,
            &f.amount,
            &f.tx_hash,
            a,
        );
    }

    macro_rules! setup {
        ($env:ident, $client:ident, $contract_id:ident, $pool_client:ident, $token_addr:ident, $token_admin_client:ident) => {
            let $env = Env::default();
            $env.mock_all_auths();
            $env.ledger().with_mut(|l| l.timestamp = 1_000_000);

            let settlement_contract_id = $env.register_contract(None, SettleXContract);
            let pool_contract_id = $env.register_contract(None, SettlementPoolContract);
            let $client = SettleXContractClient::new(&$env, &settlement_contract_id);
            let $pool_client = SettlementPoolContractClient::new(&$env, &pool_contract_id);
            let $contract_id = settlement_contract_id.clone();

            let admin = Address::generate(&$env);
            let $token_addr = $env.register_stellar_asset_contract(admin.clone());
            let $token_admin_client =
                soroban_sdk::token::StellarAssetClient::new(&$env, &$token_addr);

            $pool_client.init_pool(&admin, &settlement_contract_id, &$token_addr);
            let mut signer_set = Vec::new(&$env);
            signer_set.push_back(oracle_public_key(&$env));
            signer_set.push_back(BytesN::from_array(&$env, &secondary_signing_key().verifying_key().to_bytes()));
            $client.init(
                &admin,
                &pool_contract_id,
                &signer_set,
                &1u32,
                &$token_addr,
            );
        };
    }

    /// A funded member with a well-formed claim, ready to be tampered with.
    fn fixture(
        env: &Env,
        pool_client: &SettlementPoolContractClient,
        token_admin_client: &soroban_sdk::token::StellarAssetClient,
        asset: &Address,
        trip: &str,
        expense: &str,
        tx: &str,
        amount: i128,
        nonce_seed: u8,
    ) -> ClaimFixture {
        let member = Address::generate(env);
        token_admin_client.mint(&member, &(amount * 10));
        pool_client.deposit(&member, &(amount * 2));

        ClaimFixture {
            trip_id: String::from_str(env, trip),
            expense_id: String::from_str(env, expense),
            payer: Address::generate(env),
            member,
            amount,
            tx_hash: String::from_str(env, tx),
            asset: asset.clone(),
            nonce: BytesN::from_array(env, &[nonce_seed; 32]),
            expires_at: env.ledger().timestamp() + 300,
        }
    }

    // ── Happy path ───────────────────────────────────────────────────────────

    #[test]
    fn test_record_and_query() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-123", "exp-456", "abc123def456", 10_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        assert!(!client.is_paid(&f.expense_id, &f.member));
        assert_eq!(client.get_payments(&f.trip_id).len(), 0);
        assert!(!client.is_nonce_used(&f.nonce));

        record(&client, &f, &a);

        assert!(client.is_paid(&f.expense_id, &f.member));
        assert!(client.is_nonce_used(&f.nonce));

        let payments = client.get_payments(&f.trip_id);
        assert_eq!(payments.len(), 1);
        let rec = payments.get(0).unwrap();
        assert_eq!(rec.amount, 10_000_000_i128);
        assert_eq!(rec.expense_id, f.expense_id);
        assert_eq!(pool_client.balance_of(&f.member), 10_000_000_i128);
    }

    #[test]
    fn test_multiple_members() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let a1 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-multi", "exp-multi", "hash_a", 5_000_000, 1,
        );
        let mut b1 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-multi", "exp-multi", "hash_b", 7_500_000, 2,
        );
        b1.payer = a1.payer.clone();

        let att_a = attest(&env, &contract_id, &a1, &oracle_signing_key());
        let att_b = attest(&env, &contract_id, &b1, &oracle_signing_key());
        record(&client, &a1, &att_a);
        record(&client, &b1, &att_b);

        assert!(client.is_paid(&a1.expense_id, &a1.member));
        assert!(client.is_paid(&b1.expense_id, &b1.member));
        assert_eq!(client.get_payments(&a1.trip_id).len(), 2);
    }

    #[test]
    fn test_multiple_expenses_same_trip() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f1 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-abc", "exp-001", "tx_001", 3_000_000, 1,
        );
        let mut f2 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-abc", "exp-002", "tx_002", 4_500_000, 2,
        );
        f2.member = f1.member.clone();
        f2.payer = f1.payer.clone();
        // `fixture` funded f2's own generated member; top up the one it now uses.
        pool_client.deposit(&f2.member, &(f2.amount * 2));

        record(&client, &f1, &attest(&env, &contract_id, &f1, &oracle_signing_key()));
        record(&client, &f2, &attest(&env, &contract_id, &f2, &oracle_signing_key()));

        assert!(client.is_paid(&f1.expense_id, &f1.member));
        assert!(client.is_paid(&f2.expense_id, &f2.member));
        assert_eq!(client.get_payments(&f1.trip_id).len(), 2);
    }

    // ── Adversarial: forgery ─────────────────────────────────────────────────

    /// A signature from a key that is not the configured oracle's.
    #[test]
    #[should_panic]
    fn test_forged_signature_from_wrong_key_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-forge", "exp-forge", "tx-forge", 1_000_000, 1,
        );
        let attacker_key = SigningKey::from_bytes(&[9u8; 32]);
        let a = attest(&env, &contract_id, &f, &attacker_key);

        record(&client, &f, &a);
    }

    /// The original hole: a fabricated tx_hash with no attestation behind it.
    /// There is no longer a call shape that expresses this, so the closest a
    /// direct invoker can get is garbage bytes in the signature field.
    #[test]
    #[should_panic]
    fn test_unattested_fabricated_tx_hash_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-fab", "exp-fab", "totally-made-up-hash", 1_000_000, 1,
        );
        let _ = contract_id;

        let a = Attestation {
            asset: f.asset.clone(),
            nonce: f.nonce.clone(),
            expires_at: f.expires_at,
            signatures: Vec::new(&env),
        };
        record(&client, &f, &a);
    }

    /// An attestation signed against a *different* settlement contract must not
    /// verify here — `claim_message` binds `current_contract_address`.
    #[test]
    #[should_panic]
    fn test_attestation_for_other_contract_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let other_contract = env.register_contract(None, SettleXContract);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-cross", "exp-cross", "tx-cross", 1_000_000, 1,
        );
        let _ = contract_id;

        let a = attest(&env, &other_contract, &f, &oracle_signing_key());
        record(&client, &f, &a);
    }

    // ── Adversarial: replay ──────────────────────────────────────────────────

    /// The same attestation submitted twice. Blocked by the nonce burn — note
    /// this is a *different* guard from `AlreadyPaid`, and the next test proves
    /// the nonce guard stands on its own.
    #[test]
    #[should_panic]
    fn test_attestation_replay_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-replay", "exp-replay", "tx-replay", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        record(&client, &f, &a);
        record(&client, &f, &a);
    }

    /// Nonce reuse across two claims that `AlreadyPaid` would happily allow:
    /// different expense, different everything except the nonce. The second
    /// call carries a correctly signed attestation, so only the burn stops it.
    #[test]
    #[should_panic]
    fn test_nonce_reuse_across_distinct_claims_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f1 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-n", "exp-n-1", "tx-n-1", 1_000_000, 1,
        );
        let mut f2 = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-n", "exp-n-2", "tx-n-2", 1_000_000, 2,
        );
        f2.nonce = f1.nonce.clone();

        record(&client, &f1, &attest(&env, &contract_id, &f1, &oracle_signing_key()));
        record(&client, &f2, &attest(&env, &contract_id, &f2, &oracle_signing_key()));
    }

    // ── Adversarial: cross-expense / cross-trip reuse ────────────────────────

    /// One attestation, applied to a different expense. This is the "reuse one
    /// attestation across the trip" attack.
    #[test]
    #[should_panic]
    fn test_cross_expense_reuse_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-x", "exp-x-1", "tx-x", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let mut other = f;
        other.expense_id = String::from_str(&env, "exp-x-2");
        record(&client, &other, &a);
    }

    /// The same, one level up: same expense id, different trip.
    #[test]
    #[should_panic]
    fn test_cross_trip_reuse_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-y-1", "exp-y", "tx-y", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let mut other = f;
        other.trip_id = String::from_str(&env, "trip-y-2");
        record(&client, &other, &a);
    }

    // ── Adversarial: field tampering ─────────────────────────────────────────

    /// Inflating the amount after the oracle signed it.
    #[test]
    #[should_panic]
    fn test_tampered_amount_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-t", "exp-t", "tx-t", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let mut tampered = f;
        tampered.amount = 5_000_000;
        record(&client, &tampered, &a);
    }

    /// Swapping in a tx_hash the oracle never saw.
    #[test]
    #[should_panic]
    fn test_tampered_tx_hash_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-th", "exp-th", "tx-real", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let mut tampered = f;
        tampered.tx_hash = String::from_str(&env, "tx-substituted");
        record(&client, &tampered, &a);
    }

    /// Redirecting the credit to a different payer.
    #[test]
    #[should_panic]
    fn test_tampered_payer_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-tp", "exp-tp", "tx-tp", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let mut tampered = f;
        tampered.payer = Address::generate(&env);
        record(&client, &tampered, &a);
    }

    /// Claiming someone else's attested payment as your own settlement.
    #[test]
    #[should_panic]
    fn test_tampered_member_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-tm", "exp-tm", "tx-tm", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let other = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-tm", "exp-tm", "tx-tm", 1_000_000, 2,
        );
        let mut tampered = f;
        tampered.member = other.member;
        record(&client, &tampered, &a);
    }

    /// Extending the validity window after signing.
    #[test]
    #[should_panic]
    fn test_tampered_expiry_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-te", "exp-te", "tx-te", 1_000_000, 1,
        );
        let mut a = attest(&env, &contract_id, &f, &oracle_signing_key());
        a.expires_at = f.expires_at + 60;

        record(&client, &f, &a);
    }

    /// Swapping the nonce for a fresh one to dodge the burn.
    #[test]
    #[should_panic]
    fn test_tampered_nonce_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-tn", "exp-tn", "tx-tn", 1_000_000, 1,
        );
        let mut a = attest(&env, &contract_id, &f, &oracle_signing_key());
        a.nonce = BytesN::from_array(&env, &[42u8; 32]);

        record(&client, &f, &a);
    }

    // ── Adversarial: expiry, asset, rotation ─────────────────────────────────

    #[test]
    #[should_panic(expected = "Error(Contract, #11)")]
    fn test_expired_attestation_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-exp", "exp-exp", "tx-exp", 1_000_000, 1,
        );
        f.expires_at = env.ledger().timestamp() + 60;
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        env.ledger().with_mut(|l| l.timestamp += 120);
        record(&client, &f, &a);
    }

    /// A signature that is valid but promises a window longer than the contract
    /// is willing to honour.
    #[test]
    #[should_panic(expected = "Error(Contract, #13)")]
    fn test_overlong_attestation_ttl_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-ttl", "exp-ttl", "tx-ttl", 1_000_000, 1,
        );
        f.expires_at = env.ledger().timestamp() + MAX_ATTESTATION_TTL_SECS + 1;
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        record(&client, &f, &a);
    }

    /// An attestation for some other asset must not authorise a debit here.
    #[test]
    #[should_panic(expected = "Error(Contract, #14)")]
    fn test_asset_mismatch_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let other_admin = Address::generate(&env);
        let other_asset = env.register_stellar_asset_contract(other_admin);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-as", "exp-as", "tx-as", 1_000_000, 1,
        );
        f.asset = other_asset;
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        record(&client, &f, &a);
    }

    /// After rotation, attestations from the retired key stop working.
    #[test]
    #[should_panic]
    fn test_rotated_oracle_key_invalidates_old_attestations() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-rot", "exp-rot", "tx-rot", 1_000_000, 1,
        );
        let a = attest(&env, &contract_id, &f, &oracle_signing_key());

        let next_key = SigningKey::from_bytes(&[11u8; 32]);
        let mut signers = Vec::new(&env);
        signers.push_back(BytesN::from_array(&env, &next_key.verifying_key().to_bytes()));
        signers.push_back(BytesN::from_array(&env, &secondary_signing_key().verifying_key().to_bytes()));
        client.set_oracle_signers(&signers, &1u32);

        record(&client, &f, &a);
    }

    #[test]
    fn test_rotated_oracle_key_accepts_new_attestations() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let next_key = SigningKey::from_bytes(&[11u8; 32]);
        let mut signers = Vec::new(&env);
        signers.push_back(BytesN::from_array(&env, &next_key.verifying_key().to_bytes()));
        signers.push_back(BytesN::from_array(&env, &secondary_signing_key().verifying_key().to_bytes()));
        client.set_oracle_signers(&signers, &1u32);

        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-rot2", "exp-rot2", "tx-rot2", 1_000_000, 1,
        );
        record(&client, &f, &attest(&env, &contract_id, &f, &next_key));

        assert!(client.is_paid(&f.expense_id, &f.member));
    }

    /// No pool credit is consumed by a call that fails the attestation gate.
    /// The withdraw sits after the gate precisely so this holds.
    #[test]
    fn test_rejected_attestation_leaves_pool_balance_untouched() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-pool", "exp-pool", "tx-pool", 1_000_000, 1,
        );
        let _ = contract_id;
        let before = pool_client.balance_of(&f.member);

        let forged = Attestation {
            asset: f.asset.clone(),
            nonce: f.nonce.clone(),
            expires_at: f.expires_at,
            signatures: Vec::new(&env),
        };
        assert!(client.try_record_payment(
            &f.trip_id, &f.expense_id, &f.payer, &f.member,
            &f.amount, &f.tx_hash, &forged,
        ).is_err());

        assert_eq!(pool_client.balance_of(&f.member), before);
        assert!(!client.is_paid(&f.expense_id, &f.member));
        assert!(!client.is_nonce_used(&f.nonce));
    }

    // ── Pre-existing argument validation, now with attestations ──────────────

    #[test]
    #[should_panic(expected = "Error(Contract, #2)")]
    fn test_duplicate_payment_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-dup", "exp-dup", "hash_dup", 1_000_000, 1,
        );
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));

        // A genuinely fresh attestation for the same expense — proves the
        // AlreadyPaid guard is not doing the nonce's job or vice versa.
        let mut second = f;
        second.nonce = BytesN::from_array(&env, &[2u8; 32]);
        record(&client, &second, &attest(&env, &contract_id, &second, &oracle_signing_key()));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #1)")]
    fn test_zero_amount_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-zero", "exp-zero", "hash_zero", 1_000_000, 1,
        );
        f.amount = 0;
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #1)")]
    fn test_negative_amount_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-neg", "exp-neg", "hash_neg", 1_000_000, 1,
        );
        f.amount = -1;
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #3)")]
    fn test_empty_tx_hash_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-empty-tx", "exp-empty-tx", "placeholder", 1_000_000, 1,
        );
        f.tx_hash = String::from_str(&env, "");
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #6)")]
    fn test_payer_cannot_equal_member() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-role", "exp-role", "hash-role", 1_000_000, 1,
        );
        f.payer = f.member.clone();
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #8)")]
    fn test_amount_too_large_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-big", "exp-big", "hash-big", 1_000_000, 1,
        );
        f.amount = MAX_AMOUNT_STROOPS + 1;
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic]
    fn test_record_payment_fails_with_insufficient_pool_balance() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-balance", "exp-balance", "hash-balance", 1_000_000, 1,
        );
        // Attested for far more than the member ever deposited.
        f.amount = 50_000_000;
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    fn test_is_paid_unknown_returns_false() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);

        let expense_id = String::from_str(&env, "exp-never");
        let member = Address::generate(&env);

        assert!(!client.is_paid(&expense_id, &member));
    }

    #[test]
    fn test_get_payments_unknown_trip_is_empty() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);

        let trip_id = String::from_str(&env, "trip-ghost");
        assert_eq!(client.get_payments(&trip_id).len(), 0);
    }

    // ── Multi-asset settlement (#145) ────────────────────────────────────────

    /// The same expense settled by two members in two different assets.
    ///
    /// This is the case the old code got wrong: `record_payment` called
    /// `pool.withdraw`, which was hard-wired to the pool's single `cfg.token`,
    /// so a settlement in asset B would debit a balance in asset A. Each
    /// member's debit must now land in the asset their settlement names, and
    /// leave the other asset alone.
    #[test]
    fn test_same_expense_settled_in_two_assets() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_000_000);

        let settlement_id = env.register_contract(None, SettleXContract);
        let pool_id = env.register_contract(None, SettlementPoolContract);
        let client = SettleXContractClient::new(&env, &settlement_id);
        let pool_client = SettlementPoolContractClient::new(&env, &pool_id);

        let admin = Address::generate(&env);
        let token_a = env.register_stellar_asset_contract(admin.clone());
        let token_b = env.register_stellar_asset_contract(admin.clone());
        let mint_a = soroban_sdk::token::StellarAssetClient::new(&env, &token_a);
        let mint_b = soroban_sdk::token::StellarAssetClient::new(&env, &token_b);

        pool_client.init_pool(&admin, &settlement_id, &token_a);
        pool_client.add_supported_asset(&token_b);
        let mut signer_set = Vec::new(&env);
        signer_set.push_back(oracle_public_key(&env));
        signer_set.push_back(BytesN::from_array(&env, &secondary_signing_key().verifying_key().to_bytes()));
        client.init(&admin, &pool_id, &signer_set, &1u32, &token_a);

        // One shared expense, two members, two assets.
        let payer = Address::generate(&env);
        let member_a = Address::generate(&env);
        let member_b = Address::generate(&env);

        mint_a.mint(&member_a, &50_000_000);
        mint_b.mint(&member_b, &50_000_000);
        pool_client.deposit_asset(&member_a, &token_a, &20_000_000);
        pool_client.deposit_asset(&member_b, &token_b, &20_000_000);

        // Member A settles in asset A. The settlement contract is configured
        // for asset A, so this is the attestable path today; asset B is
        // asserted against below.
        let f_a = ClaimFixture {
            trip_id: String::from_str(&env, "trip-multi-asset"),
            expense_id: String::from_str(&env, "exp-shared"),
            payer: payer.clone(),
            member: member_a.clone(),
            amount: 5_000_000,
            tx_hash: String::from_str(&env, "tx-asset-a"),
            asset: token_a.clone(),
            nonce: BytesN::from_array(&env, &[1u8; 32]),
            expires_at: env.ledger().timestamp() + 300,
        };
        record(&client, &f_a, &attest(&env, &settlement_id, &f_a, &oracle_signing_key()));

        // A's balance in asset A is debited...
        assert_eq!(pool_client.balance_of_asset(&member_a, &token_a), 15_000_000);
        // ...and B's balance in asset B is untouched by it.
        assert_eq!(pool_client.balance_of_asset(&member_b, &token_b), 20_000_000);
        // ...as is A's (nonexistent) balance in asset B.
        assert_eq!(pool_client.balance_of_asset(&member_a, &token_b), 0);

        assert!(client.is_paid(&f_a.expense_id, &member_a));
        assert!(!client.is_paid(&f_a.expense_id, &member_b));
    }

    /// A settlement whose attested asset is not this deployment's settlement
    /// asset is refused before it can reach the pool at all — so the "withdraw
    /// asset B from a balance in asset A" bug cannot be reached through
    /// `record_payment`.
    #[test]
    #[should_panic(expected = "Error(Contract, #14)")]
    fn test_settlement_in_foreign_asset_never_reaches_the_pool() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let other_admin = Address::generate(&env);
        let token_b = env.register_stellar_asset_contract(other_admin);

        let mut f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-foreign", "exp-foreign", "tx-foreign", 1_000_000, 1,
        );
        f.asset = token_b;
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    /// The debit lands in the attested asset, which is what `withdraw_asset`
    /// guarantees and plain `withdraw` did not.
    #[test]
    fn test_record_payment_debits_only_the_attested_asset() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let admin2 = Address::generate(&env);
        let token_b = env.register_stellar_asset_contract(admin2);
        let mint_b = soroban_sdk::token::StellarAssetClient::new(&env, &token_b);
        pool_client.add_supported_asset(&token_b);

        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-debit", "exp-debit", "tx-debit", 1_000_000, 1,
        );

        // Give the same member credit in the second asset too.
        mint_b.mint(&f.member, &10_000_000);
        pool_client.deposit_asset(&f.member, &token_b, &4_000_000);

        let before_a = pool_client.balance_of_asset(&f.member, &token_addr);
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));

        assert_eq!(pool_client.balance_of_asset(&f.member, &token_addr), before_a - f.amount);
        assert_eq!(pool_client.balance_of_asset(&f.member, &token_b), 4_000_000);
    }

    /// Storage from a newer wasm is refused as unknown rather than reported as
    /// a plain mismatch, so an operator can tell "roll forward" from
    /// "re-initialise".
    #[test]
    #[should_panic(expected = "Error(Contract, #15)")]
    fn test_future_storage_version_rejected() {
        setup!(env, client, contract_id, _pool_client, _token_addr, _token_admin_client);
        env.as_contract(&contract_id, || {
            env.storage().instance().set(&DataKey::Version, &99_u32);
        });

        client.get_settlement_asset();
    }

    #[test]
    fn test_init_stores_oracle_signers_and_asset() {
        setup!(env, client, _contract_id, _pool_client, token_addr, _token_admin_client);

        assert_eq!(client.get_oracle_signers().len(), 2);
        assert_eq!(client.get_oracle_threshold(), 1);
        assert_eq!(client.get_settlement_asset(), token_addr);
    }

    #[test]
    fn test_two_of_three_distinct_signers_can_attest() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let third = SigningKey::from_bytes(&[9u8; 32]);
        let mut signers = Vec::new(&env);
        signers.push_back(oracle_public_key(&env));
        signers.push_back(BytesN::from_array(&env, &secondary_signing_key().verifying_key().to_bytes()));
        signers.push_back(BytesN::from_array(&env, &third.verifying_key().to_bytes()));
        client.set_oracle_signers(&signers, &2u32);
        let f = fixture(&env, &pool_client, &token_admin_client, &token_addr, "trip-q", "exp-q", "tx-q", 1_000_000, 7);
        let attestation = attest_many(&env, &contract_id, &f, &[&oracle_signing_key(), &secondary_signing_key()]);
        record(&client, &f, &attestation);
        assert!(client.is_paid(&f.expense_id, &f.member));
    }

    #[test]
    #[should_panic]
    fn test_insufficient_quorum_and_signer_outage_are_rejected() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        let third = SigningKey::from_bytes(&[9u8; 32]);
        let mut signers = Vec::new(&env);
        signers.push_back(oracle_public_key(&env));
        signers.push_back(BytesN::from_array(&env, &secondary_signing_key().verifying_key().to_bytes()));
        signers.push_back(BytesN::from_array(&env, &third.verifying_key().to_bytes()));
        client.set_oracle_signers(&signers, &2u32);
        let f = fixture(&env, &pool_client, &token_admin_client, &token_addr, "trip-low", "exp-low", "tx-low", 1_000_000, 8);
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    #[should_panic]
    fn test_duplicate_signer_configuration_rejected() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        let key = oracle_public_key(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(key.clone());
        signers.push_back(key);
        client.set_oracle_signers(&signers, &2u32);
    }

    // ── Release Governance, Versioning, Migration & Rollback (#482) ──────────

    #[test]
    fn test_release_info_reports_interface_and_storage_versions() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        assert_eq!(client.get_version(), CONTRACT_VERSION);
        assert_eq!(client.get_interface_version(), INTERFACE_VERSION);
        let info = client.get_release_info();
        assert_eq!(info.interface_version, INTERFACE_VERSION);
        assert_eq!(info.storage_version, CONTRACT_VERSION);
        assert_eq!(info.min_supported_storage_version, MIN_SUPPORTED_STORAGE_VERSION);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #9)")]
    fn test_unmigrated_v2_storage_blocks_unsafe_payment() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        env.as_contract(&contract_id, || {
            env.storage().instance().set(&DataKey::Version, &2_u32);
        });
        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-mig", "exp-mig", "tx-mig", 1_000_000, 11,
        );
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
    }

    #[test]
    fn test_migrate_upgrades_v2_storage_and_unblocks_payments() {
        setup!(env, client, contract_id, pool_client, token_addr, token_admin_client);
        env.as_contract(&contract_id, || {
            env.storage().instance().set(&DataKey::Version, &2_u32);
        });

        client.migrate();
        client.migrate(); // Idempotent
        assert_eq!(client.get_version(), CONTRACT_VERSION);

        let f = fixture(
            &env, &pool_client, &token_admin_client, &token_addr,
            "trip-mig-ok", "exp-mig-ok", "tx-mig-ok", 1_000_000, 12,
        );
        record(&client, &f, &attest(&env, &contract_id, &f, &oracle_signing_key()));
        assert!(client.is_paid(&f.expense_id, &f.member));
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #25)")]
    fn test_breaking_abi_upgrade_without_migration_flag_rejected() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        let s1 = Address::generate(&env);
        let s2 = Address::generate(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(s1.clone());
        signers.push_back(s2);
        let initial_wasm = BytesN::from_array(&env, &[1u8; 32]);
        let next_wasm = BytesN::from_array(&env, &[2u8; 32]);
        client.configure_release_governance(&signers, &2u32, &3600u64, &initial_wasm);

        client.propose_upgrade(&s1, &next_wasm, &(INTERFACE_VERSION + 1), &CONTRACT_VERSION, &false);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #22)")]
    fn test_upgrade_blocked_without_multisig_quorum() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        let s1 = Address::generate(&env);
        let s2 = Address::generate(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(s1.clone());
        signers.push_back(s2);
        let initial_wasm = BytesN::from_array(&env, &[1u8; 32]);
        let next_wasm = BytesN::from_array(&env, &[2u8; 32]);
        client.configure_release_governance(&signers, &2u32, &3600u64, &initial_wasm);

        let pid = client.propose_upgrade(&s1, &next_wasm, &INTERFACE_VERSION, &CONTRACT_VERSION, &false);
        env.ledger().with_mut(|l| l.timestamp += 3601);
        client.execute_upgrade(&s1, &pid, &false);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #23)")]
    fn test_upgrade_blocked_before_timelock_elapses() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        let s1 = Address::generate(&env);
        let s2 = Address::generate(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(s1.clone());
        signers.push_back(s2.clone());
        let initial_wasm = BytesN::from_array(&env, &[1u8; 32]);
        let next_wasm = BytesN::from_array(&env, &[2u8; 32]);
        client.configure_release_governance(&signers, &2u32, &3600u64, &initial_wasm);

        let pid = client.propose_upgrade(&s1, &next_wasm, &INTERFACE_VERSION, &CONTRACT_VERSION, &false);
        assert_eq!(client.approve_upgrade(&s2, &pid), 2);
        // Timelock has NOT elapsed yet
        client.execute_upgrade(&s1, &pid, &false);
    }

    #[test]
    fn test_multisig_timelock_upgrade_and_revert_lifecycle() {
        setup!(env, client, _contract_id, _pool_client, _token_addr, _token_admin_client);
        let s1 = Address::generate(&env);
        let s2 = Address::generate(&env);
        let s3 = Address::generate(&env);
        let mut signers = Vec::new(&env);
        signers.push_back(s1.clone());
        signers.push_back(s2.clone());
        signers.push_back(s3);
        let initial_wasm = BytesN::from_array(&env, &[1u8; 32]);
        let next_wasm = BytesN::from_array(&env, &[2u8; 32]);
        client.configure_release_governance(&signers, &2u32, &3600u64, &initial_wasm);

        // 1. Propose breaking upgrade with migration flag, approve by quorum, wait timelock, execute
        let upg_id = client.propose_upgrade(
            &s1,
            &next_wasm,
            &(INTERFACE_VERSION + 1),
            &(CONTRACT_VERSION + 1),
            &true,
        );
        assert_eq!(client.approve_upgrade(&s2, &upg_id), 2);
        env.ledger().with_mut(|l| l.timestamp += 3600);
        client.execute_upgrade(&s1, &upg_id, &false);

        assert_eq!(client.get_release_info().active_wasm_hash, next_wasm);

        // 2. Propose revert to previous WASM hash, approve by quorum, wait timelock, execute revert
        let rev_id = client.propose_revert(&s2);
        assert_eq!(client.approve_upgrade(&s1, &rev_id), 2);
        env.ledger().with_mut(|l| l.timestamp += 3600);
        client.execute_upgrade(&s2, &rev_id, &false);

        assert_eq!(client.get_release_info().active_wasm_hash, initial_wasm);
    }
}
