import { formatUnits } from "viem";
import {
  type RechargeOrderRecord,
  type ReceiverInstruction,
  buildCanonicalProofHash,
} from "../sdk/agentGuardClient.js";

export interface AgentMetricsInput {
  agentCode: string;
  displayName: string;
  wallet: `0x${string}`;
  status: "ACTIVE" | "SUSPENDED" | "NONE";
  collateralRaw: bigint; // 6 decimais (USDC)
  completedOrders: number;
  disputedOrders: number;
  corridors: string[]; // ex.: ["MZ->PT", "BR->MZ"]
}

export interface RankedAgent extends AgentMetricsInput {
  collateralUsdc: number;
  score: number;
  eligible: boolean;
}

export interface SettlementAuditItem {
  orderId: string;
  receiver: ReceiverInstruction;
  receiverAgentCode: string;
  receiverAgentWallet: `0x${string}`;
  externalReceiptRef: string;
  recordedProofHash: `0x${string}`;
}

export function computeAgentScore(agent: AgentMetricsInput, minCollateralRaw: bigint): RankedAgent {
  const collateralUsdc = Number(formatUnits(agent.collateralRaw, 6));
  const eligible = agent.status === "ACTIVE" && agent.collateralRaw >= minCollateralRaw;

  // Score base: caução em USDC + peso de ordens concluídas - forte penalização por disputas
  const rawScore =
    collateralUsdc * 1.0 + agent.completedOrders * 15.0 - agent.disputedOrders * 40.0;

  return {
    ...agent,
    collateralUsdc,
    score: eligible ? Number(rawScore.toFixed(2)) : -9999,
    eligible,
  };
}

export function rankAgentsForCorridor(
  agents: AgentMetricsInput[],
  corridor: string,
  minCollateralRaw: bigint
): RankedAgent[] {
  return agents
    .filter((a) => a.corridors.includes(corridor))
    .map((a) => computeAgentScore(a, minCollateralRaw))
    .filter((a) => a.eligible)
    .sort((a, b) => b.score - a.score);
}

export function reconcileOrdersAndProofs(params: {
  recharges: RechargeOrderRecord[];
  settlements: SettlementAuditItem[];
}): {
  ok: boolean;
  issues: string[];
} {
  const issues: string[] = [];
  const seenProofHashes = new Set<string>();

  for (const rec of params.recharges) {
    if (rec.status === "REFUNDED" && !rec.usedOnce) {
      issues.push(`Recarga ${rec.rechargeId} marcada como REFUNDED mas usedOnce=false.`);
    }
    if (rec.usedOnce && rec.status !== "REFUNDED") {
      issues.push(`Recarga ${rec.rechargeId} tem usedOnce=true mas status=${rec.status}.`);
    }
    if (rec.expiresAtMs - rec.createdAtMs !== 48 * 60 * 60 * 1000) {
      issues.push(`Recarga ${rec.rechargeId} nao respeita a janela exata de 48h.`);
    }
  }

  for (const item of params.settlements) {
    const expectedProof = buildCanonicalProofHash({
      receiver: item.receiver,
      receiverAgentCode: item.receiverAgentCode,
      receiverAgentWallet: item.receiverAgentWallet,
      externalReceiptRef: item.externalReceiptRef,
    });

    if (expectedProof.toLowerCase() !== item.recordedProofHash.toLowerCase()) {
      issues.push(`Ordem ${item.orderId} tem proofHash divergente do esperado.`);
    }

    const key = item.recordedProofHash.toLowerCase();
    if (seenProofHashes.has(key)) {
      issues.push(`proofHash duplicado detetado na ordem ${item.orderId}: ${item.recordedProofHash}`);
    }
    seenProofHashes.add(key);
  }

  return {
    ok: issues.length === 0,
    issues,
  };
}

// Execução direta de demonstração quando corrido como script
if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const sampleAgents: AgentMetricsInput[] = [
    {
      agentCode: "SND-001",
      displayName: "Sender Matola 01",
      wallet: "0x1111111111111111111111111111111111111111",
      status: "ACTIVE",
      collateralRaw: 500_000000n,
      completedOrders: 42,
      disputedOrders: 0,
      corridors: ["MZ->BR", "MZ->PT"],
    },
    {
      agentCode: "SND-002",
      displayName: "Sender Maputo 02",
      wallet: "0x2222222222222222222222222222222222222222",
      status: "ACTIVE",
      collateralRaw: 150_000000n,
      completedOrders: 12,
      disputedOrders: 1,
      corridors: ["MZ->BR"],
    },
  ];

  const ranked = rankAgentsForCorridor(sampleAgents, "MZ->BR", 100_000000n);
  console.log("Ranking corredor MZ->BR:", ranked);
}