
# Decentralized Settlement Protocol

Cross-border settlement protocol backed by 6-decimal stablecoins (such as USDC/mUSDC) and **30-day or 60-day** liquidity pools, connecting **Sender Agents** and **Receiver Agents** across local payment rails and custom corridors.

Full technical specification available in [WHITEPAPER.md](./WHITEPAPER.md).

---

## Architecture Overview

* **Smart Contracts (`contracts/`):**
  * `SettlementEngine.sol`: Manages order creation (`createOrder`), settlement confirmation (`confirmSettlement`), and order cancellation/refunds (`cancelOrder`).
  * `LiquidityPoolVault.sol`: Holds LP deposits for 30 or 60 days, tracks `totalLiquidity` and `reservedLiquidity`, enforces lock expiration (`block.timestamp >= unlockTime`), and handles liquidity reservation, release, and settlement.
  * `FeeRouter.sol`: Routes order fees on a `10000 bps` basis (**50%** LP pool / **35%** receiver agent / **15%** `owner`).
  * `AgentRegistry.sol`: Registers agents with unique codes and display names, handles 6-decimal USDC collateral deposits, and checks agent eligibility.
  * `MockUSDC.sol`: 6-decimal ERC-20 test/stablecoin contract.
* **TypeScript / Viem SDK (`sdk/`):**
  * `sdk/settlementClient.ts`: Abstracts contract reads (fee tiers, order state, liquidity, balances) and writes (LP deposit/withdraw, order creation, settlement confirmation, order cancellation).
  * `sdk/agentGuardClient.ts`: Handles disposable recharge codes, 48-hour refund window validation, and canonical `proofHash` generation.
* **Scripts (`scripts/`):** Includes `deploy-base.ts`, `agent-flow.ts`, `agent-ranking.ts`, `test-sdk-base.ts`, `test-sdk-aml.ts`, `test-sdk-settle-base.ts`, and `e2e-test-base.ts`.
* **Tests (`test/`):** Automated Hardhat (`node:test` + Viem) suites (`test/SettlementFlow.test.ts` and `test/AgentFlow.test.ts`) covering authorization, fee tiers, liquidity reservation, 50/35/15 fee routing, duplicate `proofHash` rejection, cancellation refunds, agent registration/collateral, and address normalization.

---

## Base Mainnet Deployment

* **Network:** Base Mainnet (`chainId: 8453`)
* **Deployer / Owner:** `0x88bAC284930DC1c9bC1C34984E09c474eE882026`
* **Official USDC (`USDC_ADDRESS`):** `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
* **LiquidityPoolVault:** `0x2B043B6E5C984906bFF5EBFfBC7993ca3e63ae28`
* **FeeRouter:** `0x5F5cd38E90FA089AC1d14ddb8A35023A6994dd197`
* **SettlementEngine:** `0xd99dc10926c7b4Aab6f9bbE8C92C8B587369aE3C`
* **AgentRegistry (`AGENT_REGISTRY_ADDRESS`):** `0x8d16C08c7E2A8988c06282bESabaFab671744a6d`

Deployment addresses are recorded in `deployments/base-mainnet.json`.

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
* **Sender Agents:** Fund an EVM wallet with sufficient 6-decimal stablecoins, register in `AgentRegistry` with collateral when required, set explicit `approve` allowance for `amount + fee` (or collateral amount), pass valid order parameters and `ReasonCode` (`1` = FamilyOrFriend, `2` = GoodsAndServices, `3` = EducationOrHealth, `4` = SalaryOrWork, `5` = AgentSettlement), and use `cancelOrder` cleanly to release reserved liquidity and refund `amount + fee`.
* **Receiver Agents:** Complete payouts on the destination rail before calling `confirmSettlement(orderId, proofHash)`, always use a unique `proofHash` (reused proofs revert), and keep reconciliation records for principal + **35%** agent fee share.

---

## Setup, Tests, and Deployment

1. **Install dependencies:**
   ```bash
   npm install

 * Configure environment variables:
   * Keep .env and .env.* locally for RPC URLs, private keys, and deployment parameters such as DEPLOYER_PRIVATE_KEY, BASE_RPC_URL, USDC_ADDRESS, and AGENT_REGISTRY_ADDRESS (excluded via .gitignore; never commit secrets).
 * Run automated tests:
   npx hardhat test

 * Deploy and run scripts:
   * After deployment, call setSettlementEngine(engine.address) from the owner account on both LiquidityPoolVault and FeeRouter.
   * Run deployment and flow scripts under scripts/ according to your target network:
     npx tsx scripts/deploy-base.ts
npx tsx scripts/agent-flow.ts

Architecture & Flow Diagram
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
       └──(recharge + disposable code)──> [48h Window: deliver or refund after 48h] ────┴──> 15% Owner


