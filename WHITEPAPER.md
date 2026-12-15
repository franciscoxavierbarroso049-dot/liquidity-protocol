
# Technical Whitepaper — Decentralized Settlement Protocol

## 1. Overview and Participation
The protocol enables cross-border settlements backed by 6-decimal stablecoins (such as USDC/mUSDC) and liquidity pools with **30-day or 60-day** lock periods, connecting sender and receiver agents across local payment rails (such as PIX, e-Mola, M-Pesa, or custom corridors configured per order).

### How to Participate
* **Liquidity Providers (LPs):** Deposit stablecoins into `LiquidityPoolVault` for 30 or 60 days to support order liquidity and earn the LP share of routing fees.
* **Settlement Agents (Senders & Receivers):** Register in `AgentRegistry` when required, deposit collateral where applicable, create orders, execute local rail settlement on the target corridor, submit settlement proofs on-chain, and earn the agent execution fee share.
* **Protocol Owner (Governance / Fee Share Only):** Access is strictly limited to `owner`-scoped administrative functions (such as wiring `setSettlementEngine` on authorized contracts) and receiving the **15%** protocol fee allocation routed through `FeeRouter`. The `owner` has no arbitrary access to drain user funds, LP deposits, or active order liquidity outside the rules enforced by the smart contracts.
* **Integrators & Developers:** Integrate the SDK and smart contracts into wallets, payment apps, or operational pipelines, and contribute tests, scripts, or audits.

### Base Mainnet Deployment (Chain ID: 8453)
* **Owner / Deployer:** `0x88bAC284930DC1c9bC1C34984E09c474eE882026`
* **Official USDC (`USDC_ADDRESS`):** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
* **LiquidityPoolVault:** `0x2B043B6E5C984906bFF5EBFfBC7993ca3e63ae28`
* **FeeRouter:** `0x5F5cd38E90FA089AC1d14ddb8A35023A6994dd197`
* **SettlementEngine:** `0xd99dc10926c7b4Aab6f9bbE8C92C8B587369aE3C`
* **AgentRegistry (`AGENT_REGISTRY_ADDRESS`):** `0x8d16C08c7E2A8988c06282bESabaFab671744a6d`

Deployment addresses are recorded in `deployments/base-mainnet.json`.

### Eligibility and Operational Criteria for Settlement Agents

#### Sender Agents (Order Initiators)
* **Wallet & Allowance Readiness:** Maintain an active EVM wallet on the target network with sufficient stablecoin balance (6 decimals) and explicit `approve` allowance covering both the order principal and the applicable tier fee (`amount + fee`), as well as collateral deposits in `AgentRegistry` when required.
* **Agent Registration & Eligibility:** Register with a unique agent code and display name in `AgentRegistry`, maintaining active standing and sufficient 6-decimal USDC collateral for eligibility checks.
* **Corridor & Reason Accuracy:** Specify a valid `orderId`, accurate amount, matching fee tier, a valid `ReasonCode` (`1` = FamilyOrFriend, `2` = GoodsAndServices, `3` = EducationOrHealth, `4` = SalaryOrWork, `5` = AgentSettlement), and a supported payment corridor identifier.
* **Recharge Codes, 48h Window & Refund Discipline:** When issuing recharges with a one-time disposable code and 48-hour delivery deadline, deliver within the window or process refunds of unspent balance (after already-deducted entry fees) after 48 hours only when the code remains unused, marking it as used (`usedOnce = true`) to prevent replay.
* **Liquidity & Cancellation Discipline:** Only initiate orders when target corridor liquidity is viable; if cancelling a pending order, call `cancelOrder` cleanly so `reservedLiquidity` is released in `LiquidityPoolVault` and principal plus fee are refunded.
* **Compliance & Anti-Fraud Hygiene:** Ensure orders originate from legitimate payment flows, follow local corridor rules, and avoid submitting malformed, duplicate, or abusive orders.

#### Receiver Agents (Settlement Executors)
* **Local Rail Execution Capability:** Operate reliable payout channels on the destination corridor (such as local mobile money, instant bank rails, or cash/agent settlement networks) capable of completing payouts accurately and on time.
* **On-Chain Confirmation & Canonical Proof Integrity:** Call `confirmSettlement(orderId, proofHash)` only after local payout completion, using a unique, verifiable `proofHash` (such as one built canonically via `buildCanonicalProofHash` from receiver payout instructions, receiver agent identity/wallet, and external receipt reference) that has never been used on another order (duplicate proofs revert).
* **Fee & Liquidity Awareness:** Account for receiving the order principal via `LiquidityPoolVault` plus the **35%** agent share of the order fee via `FeeRouter`, while ensuring operational records match on-chain `orderId` and `proofHash` entries.
* **Reliability & Dispute Prevention:** Maintain consistent settlement turnaround, avoid false or premature confirmations, and preserve audit trails (receipts, timestamps, corridor references) for reconciliation.

### Fee Tiers and 50 / 35 / 15 Split
* **Amount tiers (6 decimals):**
  * Up to **$100** (`TIER_1_MAX`): **$0.25** (`250_000`)
  * Up to **$1,000** (`TIER_2_MAX`): **$1.00** (`1_000_000`)
  * Above **$1,000**: **$2.00** (`2_000_000`)
* **Fee distribution (`10000 bps`):**
  * **50%** (`5000 bps`) to Liquidity Providers (`LiquidityPoolVault`)
  * **35%** (`3500 bps`) to the executing/receiving agent
  * **15%** (`1500 bps`) to the protocol `owner`

---

## 2. SDK Architecture and Scripts
The TypeScript/Viem SDK layer (`sdk/settlementClient.ts`, `sdk/agentGuardClient.ts`, and scripts under `scripts/`) abstracts reads and writes across `SettlementEngine`, `LiquidityPoolVault`, `FeeRouter`, `AgentRegistry`, and the stablecoin contract.

* **Settlement SDK Client (`sdk/settlementClient.ts`):** Provides read methods (fee tiers, order records, total/reserved liquidity, balances) and write methods (LP deposits and withdrawals, order creation, settlement confirmation, and order cancellation).
* **Agent Guard Client (`sdk/agentGuardClient.ts`):** Handles disposable recharge code generation, recharge order records with 48-hour delivery notices, post-48h refund validation (`usedOnce` enforcement), and canonical `proofHash` construction (`buildCanonicalProofHash`).
* **Deployment, Flow, and Test Scripts (`scripts/`):** Includes `deploy-base.ts`, `agent-flow.ts`, `agent-ranking.ts`, `test-sdk-base.ts`, `test-sdk-aml.ts`, `test-sdk-settle-base.ts`, and `e2e-test-base.ts` to run deployments, agent flows, end-to-end tests, and operational checks.

---

## 3. Summary of Tests Completed
Automated tests in `test/SettlementFlow.test.ts` and `test/AgentFlow.test.ts` (run with Hardhat, `node:test`, and Viem) verified the core settlement lifecycle and agent flow:

* **Cross-contract authorization (`onlyEngine`):** Confirmed that `LiquidityPoolVault` and `FeeRouter` require `setSettlementEngine(engine.address)` called by the `owner` before engine-restricted calls succeed.
* **Fee tier calculation:** Verified fixed fees across $100 ($0.25), $200 ($1.00), and $1,500 ($2.00).
* **Liquidity reservation and 50/35/15 routing:** Tested a 30-day LP deposit, a $200 order reserving liquidity in the vault, settlement confirmation, and exact fee splitting on a $1.00 fee ($0.50 to LP pool accounting, $0.35 to receiver agent, and $0.15 to owner).
* **Agent registry, collateral & recharge/proof flow:** Verified agent registration, collateral handling and eligibility checks, disposable recharge code issuance, 48-hour refund rules, and canonical `proofHash` generation.
* **Duplicate proof blocking:** Confirmed that reusing an already confirmed `proofHash` on another order reverts.
* **Cancellation and refund:** Verified pending order cancellation releases `reservedLiquidity` and refunds the full principal plus fee to the sender agent.
* **Address normalization:** Standardized address comparisons with `.toLowerCase()` to prevent strict assertion mismatches between EIP-55 checksum and lowercase strings.

---

## 4. Operating and Integration Rules
* **Post-deploy engine wiring:** Call `setSettlementEngine(engine.address)` on both `LiquidityPoolVault` and `FeeRouter` from the `owner` account after deploying the contracts.
* **Owner scope boundaries:** Restrict `owner` actions to administrative configuration and collecting the **15%** fee share; do not rely on or grant `owner` privileges to move user balances or LP liquidity outside contract logic.
* **Token approvals (`approve`):** Ensure sufficient `allowance` before `deposit` on `LiquidityPoolVault`, before `depositCollateral` on `AgentRegistry`, and before `createOrder` on `SettlementEngine` (`amount + fee`).
* **LP withdrawal conditions:** `withdraw` requires `block.timestamp >= unlockTime` (30 or 60 days) and available liquidity (`totalLiquidity - reservedLiquidity >= amount`).
* **Unique proof hashes:** Each `proofHash` can only be settled once; duplicate proofs are rejected.
* **Secrets and Git hygiene:** Keep `.env`, `.env.*`, `node_modules/`, `cache/`, and `artifacts/` excluded in `.gitignore` and never commit private keys or secrets.

---

## 5. Explanatory Flow Diagram

```text
[LP (30/60d)] ──(approve + deposit)──> [LiquidityPoolVault]
                                              ▲       │
                                              │       │ settleLiquidity (principal + lpFee)
                                              │       ▼
[Sender Agent] ──(register/collateral)─> [AgentRegistry]
       │
       ├──(createOrder)──────────────> [SettlementEngine] ──(routeFees 50/35/15)──> [FeeRouter]
       │                                      ▲                                        │
       │ (cancelOrder -> refund + release)    └──(confirmSettlement: orderId, proofHash)──> 35% Receiver Agent
       │                                                                               ├──> 50% Vault (LP)
       └──(recharge + disposable code)──> [48h Window: deliver or refund after 48h] ────┴──> 15% Owner (owner wallet only)

1. LP Deposit: Liquidity is locked in LiquidityPoolVault for 30 or 60 days (totalLiquidity increases).
2. Agent Registration & Collateral: Agents register in AgentRegistry and deposit 6-decimal USDC collateral for eligibility.
3. Recharge & 48h Window: Recharges generate a disposable code and notice with a 48h delivery deadline and refund validation after 48h if unused.
4. Order Creation (createOrder): Sender agent approves and transfers principal + fee to SettlementEngine; LiquidityPoolVault reserves reservedLiquidity.
5. Settlement Confirmation (confirmSettlement): Receiver agent submits a unique canonical proofHash; SettlementEngine settles principal through LiquidityPoolVault and routes the fee (50% LP / 35% receiver agent / 15% owner wallet) via FeeRouter.
6. Order Cancellation (cancelOrder): Cancelling a pending order releases reservedLiquidity in LiquidityPoolVault and refunds principal + fee to the sender agent.


