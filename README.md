# Decentralized Settlement Protocol

Cross-border settlement protocol backed by 6-decimal stablecoins (such as USDC/mUSDC) and **30-day or 60-day** liquidity pools, connecting **Sender Agents** and **Receiver Agents** across local payment rails and custom corridors.

Full technical specification available in [WHITEPAPER.md](./WHITEPAPER.md).

---

## Architecture Overview

* **Smart Contracts (`contracts/`):**
  * `SettlementEngine.sol`: Manages order creation (`createOrder`), settlement confirmation (`confirmSettlement`), and order cancellation/refunds (`cancelOrder`).
  * `LiquidityPoolVault.sol`: Holds LP deposits for 30 or 60 days, tracks `totalLiquidity` and `reservedLiquidity`, enforces lock expiration (`block.timestamp >= unlockTime`), and handles liquidity reservation, release, and settlement.
  * `FeeRouter.sol`: Routes order fees on a `10000 bps` basis (**50%** LP pool / **35%** receiver agent / **15%** `owner`).
  * `MockUSDC.sol`: 6-decimal ERC-20 test/stablecoin contract.
* **TypeScript / Viem SDK (`sdk/settlementClient.ts`):** Abstracts contract reads (fee tiers, order state, liquidity, balances) and writes (LP deposit/withdraw, order creation, settlement confirmation, order cancellation).
* **Scripts (`scripts/`):** Includes `deploy-base.ts`, `test-sdk-base.ts`, `test-sdk-aml.ts`, `test-sdk-settle-base.ts`, and `e2e-test-base.ts`.
* **Tests (`test/SettlementFlow.test.ts`):** Automated Hardhat (`node:test` + Viem) suite covering authorization, fee tiers, liquidity reservation, 50/35/15 fee routing, duplicate `proofHash` rejection, cancellation refunds, and address normalization.

---

## Fee Tiers and 50 / 35 / 15 Split

### Fixed Fee Tiers (6 Decimals)
* **Up to $100** (`TIER_1_MAX`): **$0.25** (`250_000`)
* **Up to $1,000** (`TIER_2_MAX`): **$1.00** (`1_000_000`)
* **Above $1,000**: **$2.00** (`2_000_000`)

### Fee Distribution (`10000 bps`)
* **50%** (`5000 bps`): Liquidity Providers (`LiquidityPoolVault`)
* **35%** (`3500 bps`): Executing / Receiver Agent
* **15%** (`1500 bps`): Protocol `owner`

---

## Role Boundaries and Agent Criteria

* **Protocol Owner (Governance & 15% Fee Share Only):** Access is restricted to `owner`-scoped administrative functions (such as `setSettlementEngine` on authorized contracts) and receiving the **15%** fee allocation routed through `FeeRouter`. The `owner` has no arbitrary access to drain user funds, LP deposits, or active order liquidity outside contract rules.
* **Sender Agents:** Fund an EVM wallet with sufficient 6-decimal stablecoins, set explicit `approve` allowance for `amount + fee`, pass valid order parameters and `ReasonCode` (`1` = FamilyOrFriend, `2` = GoodsAndServices, `3` = EducationOrHealth, `4` = SalaryOrWork, `5` = AgentSettlement), and use `cancelOrder` cleanly to release reserved liquidity and refund `amount + fee`.
* **Receiver Agents:** Complete payouts on the destination rail before calling `confirmSettlement(orderId, proofHash)`, always use a unique `proofHash` (reused proofs revert), and keep reconciliation records for principal + **35%** agent fee share.

---

## Setup, Tests, and Deployment

1. **Install dependencies:**
   ```bash
   npm install

 * Configure environment variables:
   * Keep .env and .env.* locally for RPC URLs, private keys, and deployment parameters (excluded via .gitignore; never commit secrets).
 * Run automated tests:
   npx hardhat test

 * Deploy and run scripts:
   * After deployment, call setSettlementEngine(engine.address) from the owner account on both LiquidityPoolVault and FeeRouter.
   * Run scripts under scripts/ (such as scripts/deploy-base.ts or scripts/e2e-test-base.ts) according to your target network.
Flow Summary
[LP (30/60d)] ──(approve + deposit)──> [LiquidityPoolVault]
                                              ▲       │
                                              │       │ settleLiquidity (principal + lpFee)
                                              │       ▼
[Sender Agent] ──(createOrder)───────> [SettlementEngine] ──(routeFees 50/35/15)──> [FeeRouter]
       ▲                                      ▲                                        │
       │                                      │                                        ├──> 50% Vault (LP)
       │ (cancelOrder -> refund + release)      └──(confirmSettlement: orderId, proofHash)──> 35% Receiver Agent
       └──────────────────────────────────────┴────────────────────────────────────────┴──> 15% Owner (owner wallet only)
