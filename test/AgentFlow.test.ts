import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { parseUnits } from "viem";
import {
  generateDisposableRechargeCode,
  createRechargeOrderRecord,
  markRechargeAsRefunded,
  buildCanonicalProofHash,
  validateSettlementBeforeConfirm,
  type ReceiverInstruction,
} from "../sdk/agentGuardClient.js";
import {
  computeAgentScore,
  rankAgentsForCorridor,
  reconcileOrdersAndProofs,
  type AgentMetricsInput,
} from "../scripts/agent-ranking.js";

describe("Protocolo de Liquidação - Agentes, Recarga 48h, Prova e Ranking", async () => {
  const { viem } = await network.connect();
  const [deployer, senderAgent, receiverAgent, otherAgent] = await viem.getWalletClients();

  async function deployFixture() {
    const usdc = await viem.deployContract("MockUSDC");
    const registry = await viem.deployContract("AgentRegistry", [usdc.address]);
    return { usdc, registry };
  }

  it("deve registar agente com unicidade, gerir caução em USDC (6 decimais) e verificar elegibilidade", async () => {
    const { usdc, registry } = await deployFixture();
    const minCollateral = parseUnits("100", 6);

    await registry.write.registerAgent(["SND-001", "Sender Matola 01"], {
      account: senderAgent.account,
    });

    // Bloqueia duplicação de carteira, agentCode ou displayName
    await assert.rejects(
      registry.write.registerAgent(["SND-002", "Outro Nome"], {
        account: senderAgent.account,
      })
    );
    await assert.rejects(
      registry.write.registerAgent(["SND-001", "Nome Livre"], {
        account: receiverAgent.account,
      })
    );
    await assert.rejects(
      registry.write.registerAgent(["RCV-001", "Sender Matola 01"], {
        account: receiverAgent.account,
      })
    );

    // Sem caução ainda não é elegível
    const beforeDeposit = await registry.read.isEligibleAgent([
      senderAgent.account.address,
      minCollateral,
    ]);
    assert.equal(beforeDeposit, false);

    // Mint + approve + depósito de 100 USDC (6 decimais)
    await usdc.write.mint([senderAgent.account.address, parseUnits("250", 6)], {
      account: deployer.account,
    });
    await usdc.write.approve([registry.address, minCollateral], {
      account: senderAgent.account,
    });
    await registry.write.depositCollateral([minCollateral], {
      account: senderAgent.account,
    });

    const afterDeposit = await registry.read.isEligibleAgent([
      senderAgent.account.address,
      minCollateral,
    ]);
    assert.equal(afterDeposit, true);

    // Suspensão pelo owner torna o agente inelegível
    await registry.write.setAgentStatus([senderAgent.account.address, 2], {
      account: deployer.account,
    });
    const afterSuspend = await registry.read.isEligibleAgent([
      senderAgent.account.address,
      minCollateral,
    ]);
    assert.equal(afterSuspend, false);
  });

  it("deve bloquear reembolso antes de 48h, permitir após 48h e impedir reutilização do código descartável", () => {
    const rechargeId = "REC-2026-0001";
    const plainCode = generateDisposableRechargeCode(rechargeId);
    const record = createRechargeOrderRecord({
      rechargeId,
      plainCode,
      senderAgentCode: "SND-001",
      senderAgentWallet: senderAgent.account.address,
      clientRef: "CLI-8821",
      grossLocalAmount: "5000.00 MZN",
      entryFeeDeducted: "50.00 MZN",
      spendableBalance: "4950.00 MZN",
    });

    assert.equal(record.expiresAtMs - record.createdAtMs, 48 * 60 * 60 * 1000);
    assert.ok(record.noticeText.toLowerCase().includes("48"));

    // Antes de 48h (ex.: +24h) deve falhar
    const at24h = record.createdAtMs + 24 * 60 * 60 * 1000;
    assert.throws(() => markRechargeAsRefunded(record, plainCode, at24h));

    // Código incorreto após 48h deve falhar
    const at49h = record.createdAtMs + 49 * 60 * 60 * 1000;
    assert.throws(() => markRechargeAsRefunded(record, "CODIGO-INVALIDO", at49h));

    // Após 48h com código válido deve marcar como REFUNDED e usedOnce = true
    const refunded = markRechargeAsRefunded(record, plainCode, at49h);
    assert.equal(refunded.status, "REFUNDED");
    assert.equal(refunded.usedOnce, true);

    // Segunda tentativa com o mesmo código deve falhar
    assert.throws(() => markRechargeAsRefunded(refunded, plainCode, at49h + 1000));
  });

  it("deve gerar proofHash canónico determinístico, ordenar ranking e detetar duplicados na reconciliação", () => {
    const receiver: ReceiverInstruction = {
      orderId: "ORD-2026-0001",
      countryCode: "BR",
      channel: "PIX",
      provider: "PIX",
      recipientIdentifier: "destinatario@exemplo.com",
      recipientName: "Maria Silva",
      netDestinationAmount: "380.00 BRL",
      destinationCurrency: "BRL",
    };

    const proofA = buildCanonicalProofHash({
      receiver,
      receiverAgentCode: "RCV-010",
      receiverAgentWallet: receiverAgent.account.address,
      externalReceiptRef: "PIX-E2E-994821",
    });

    const proofB = buildCanonicalProofHash({
      receiver: { ...receiver, netDestinationAmount: "381.00 BRL" },
      receiverAgentCode: "RCV-010",
      receiverAgentWallet: receiverAgent.account.address,
      externalReceiptRef: "PIX-E2E-994821",
    });

    assert.notEqual(proofA, proofB);

    const agents: AgentMetricsInput[] = [
      {
        agentCode: "SND-002",
        displayName: "Sender Maputo 02",
        wallet: otherAgent.account.address,
        status: "ACTIVE",
        collateralRaw: 150_000000n,
        completedOrders: 10,
        disputedOrders: 2,
        corridors: ["MZ->BR"],
      },
      {
        agentCode: "SND-001",
        displayName: "Sender Matola 01",
        wallet: senderAgent.account.address,
        status: "ACTIVE",
        collateralRaw: 500_000000n,
        completedOrders: 30,
        disputedOrders: 0,
        corridors: ["MZ->BR"],
      },
    ];

    const ranked = rankAgentsForCorridor(agents, "MZ->BR", 100_000000n);
    assert.equal(ranked[0].agentCode, "SND-001");
    assert.ok(computeAgentScore(agents[1], 100_000000n).score > computeAgentScore(agents[0], 100_000000n).score);

    const audit = reconcileOrdersAndProofs({
      recharges: [],
      settlements: [
        {
          orderId: "ORD-1",
          receiver,
          receiverAgentCode: "RCV-010",
          receiverAgentWallet: receiverAgent.account.address,
          externalReceiptRef: "PIX-E2E-994821",
          recordedProofHash: proofA,
        },
        {
          orderId: "ORD-2",
          receiver,
          receiverAgentCode: "RCV-010",
          receiverAgentWallet: receiverAgent.account.address,
          externalReceiptRef: "PIX-E2E-994821",
          recordedProofHash: proofA,
        },
      ],
    });

    assert.equal(audit.ok, false);
    assert.ok(audit.issues.length > 0);
  });

  it("deve validar confirmação de liquidação e bloquear agente inelegível ou prova duplicada", async () => {
    const { usdc, registry } = await deployFixture();
    const minCollateral = parseUnits("100", 6);
    const usedProofHashes = new Set<string>();

    const receiver: ReceiverInstruction = {
      orderId: "ORD-2026-0002",
      countryCode: "BR",
      channel: "PIX",
      provider: "PIX",
      recipientIdentifier: "recebedor@exemplo.com",
      recipientName: "Carlos Souza",
      netDestinationAmount: "500.00 BRL",
      destinationCurrency: "BRL",
    };

    const validProof = buildCanonicalProofHash({
      receiver,
      receiverAgentCode: "RCV-010",
      receiverAgentWallet: receiverAgent.account.address,
      externalReceiptRef: "PIX-E2E-778899",
    });

    const isEligible = async (wallet: `0x${string}`, minCol: bigint): Promise<boolean> => {
      const result = await registry.read.isEligibleAgent([wallet, minCol]);
      return Boolean(result);
    };

    // Agente recetor ainda não registado/sem caução deve falhar
    await assert.rejects(
      validateSettlementBeforeConfirm({
        input: {
          orderId: receiver.orderId,
          receiver,
          receiverAgentCode: "RCV-010",
          receiverAgentWallet: receiverAgent.account.address,
          externalReceiptRef: "PIX-E2E-778899",
          submittedProofHash: validProof,
          minCollateralRaw: minCollateral,
        },
        isEligibleAgent: isEligible,
        usedProofHashes,
      })
    );

    // Regista e deposita caução para o receiverAgent
    await registry.write.registerAgent(["RCV-010", "Receiver BR 01"], {
      account: receiverAgent.account,
    });
    await usdc.write.mint([receiverAgent.account.address, parseUnits("200", 6)], {
      account: deployer.account,
    });
    await usdc.write.approve([registry.address, minCollateral], {
      account: receiverAgent.account,
    });
    await registry.write.depositCollateral([minCollateral], {
      account: receiverAgent.account,
    });

    // Primeira confirmação válida deve passar
    const confirmedProof = await validateSettlementBeforeConfirm({
      input: {
        orderId: receiver.orderId,
        receiver,
        receiverAgentCode: "RCV-010",
        receiverAgentWallet: receiverAgent.account.address,
        externalReceiptRef: "PIX-E2E-778899",
        submittedProofHash: validProof,
        minCollateralRaw: minCollateral,
      },
      isEligibleAgent: isEligible,
      usedProofHashes,
    });
    assert.equal(confirmedProof.toLowerCase(), validProof.toLowerCase());

    // Segunda confirmação com a mesma prova deve ser bloqueada
    await assert.rejects(
      validateSettlementBeforeConfirm({
        input: {
          orderId: receiver.orderId,
          receiver,
          receiverAgentCode: "RCV-010",
          receiverAgentWallet: receiverAgent.account.address,
          externalReceiptRef: "PIX-E2E-778899",
          submittedProofHash: validProof,
          minCollateralRaw: minCollateral,
        },
        isEligibleAgent: isEligible,
        usedProofHashes,
      })
    );
  });
});