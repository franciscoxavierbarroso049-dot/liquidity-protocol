import { keccak256, stringToBytes, encodePacked } from "viem";

export const RECHARGE_WINDOW_HOURS = 48;
export const RECHARGE_WINDOW_MS = RECHARGE_WINDOW_HOURS * 60 * 60 * 1000;

export type RechargeStatus = "ACTIVE" | "SPENT" | "EXPIRED_REFUNDABLE" | "REFUNDED";

export interface RechargeOrderRecord {
  rechargeId: string;
  codeHash: `0x${string}`;
  senderAgentCode: string;
  senderAgentWallet: `0x${string}`;
  clientRef: string;
  grossLocalAmount: string;
  entryFeeDeducted: string;
  spendableBalance: string;
  createdAtMs: number;
  expiresAtMs: number;
  status: RechargeStatus;
  usedOnce: boolean;
  noticeText: string;
}

export interface ReceiverInstruction {
  orderId: string;
  countryCode: string;
  channel: "MOBILE_MONEY" | "PIX" | "BANK_TRANSFER" | "CASH_PICKUP";
  provider?: string;
  recipientIdentifier: string;
  recipientName?: string;
  netDestinationAmount: string;
  destinationCurrency: string;
}

export interface SettlementConfirmationInput {
  orderId: string;
  receiver: ReceiverInstruction;
  receiverAgentCode: string;
  receiverAgentWallet: `0x${string}`;
  externalReceiptRef: string;
  submittedProofHash: `0x${string}`;
  minCollateralRaw: bigint;
}

export function buildRechargeNotice(rechargeId: string, expiresAtMs: number): string {
  const expiryIso = new Date(expiresAtMs).toISOString();
  return [
    "ATENCAO - CODIGO SECRETO DE USO UNICO (DESCARTAVEL)",
    `Ordem de recarga: ${rechargeId}`,
    "Este codigo e de uso unico e descartavel (queimado apos utilizacao).",
    "SO ENTREGUE ESTE CODIGO AO SENDER AGENT APOS A EXPIRACAO DO PRAZO DE 48H",
    "para recuperar o saldo nao enviado (descontadas as taxas ja cobradas).",
    `Prazo limite de envio: ${expiryIso} (48h). Nao partilhe antes do prazo.`,
  ].join("\n");
}

export function generateDisposableRechargeCode(seed: string): string {
  const digest = keccak256(stringToBytes(`RECHARGE_CODE:${seed}:${Date.now()}`));
  return digest.replace(/^0x/, "").slice(0, 12).toUpperCase();
}

export function hashRechargeCode(rechargeId: string, plainCode: string): `0x${string}` {
  return keccak256(
    encodePacked(
      ["bytes32", "bytes32"],
      [
        keccak256(stringToBytes(rechargeId.trim())),
        keccak256(stringToBytes(plainCode.trim().toUpperCase())),
      ]
    )
  );
}

export function createRechargeOrderRecord(params: {
  rechargeId: string;
  plainCode: string;
  senderAgentCode: string;
  senderAgentWallet: `0x${string}`;
  clientRef: string;
  grossLocalAmount: string;
  entryFeeDeducted: string;
  spendableBalance: string;
  createdAtMs?: number;
}): RechargeOrderRecord {
  const createdAtMs = params.createdAtMs ?? Date.now();
  const expiresAtMs = createdAtMs + RECHARGE_WINDOW_MS;

  return {
    rechargeId: params.rechargeId,
    codeHash: hashRechargeCode(params.rechargeId, params.plainCode),
    senderAgentCode: params.senderAgentCode,
    senderAgentWallet: params.senderAgentWallet,
    clientRef: params.clientRef,
    grossLocalAmount: params.grossLocalAmount,
    entryFeeDeducted: params.entryFeeDeducted,
    spendableBalance: params.spendableBalance,
    createdAtMs,
    expiresAtMs,
    status: "ACTIVE",
    usedOnce: false,
    noticeText: buildRechargeNotice(params.rechargeId, expiresAtMs),
  };
}

export function validateRechargeRefundAfter48h(
  record: RechargeOrderRecord,
  submittedPlainCode: string,
  nowMs: number = Date.now()
): { valid: true } | { valid: false; reason: string } {
  if (record.usedOnce || record.status === "REFUNDED") {
    return { valid: false, reason: "Codigo descartavel ja utilizado ou reembolsado." };
  }
  if (record.status === "SPENT") {
    return { valid: false, reason: "Saldo ja gasto num envio." };
  }
  if (nowMs < record.expiresAtMs) {
    return { valid: false, reason: "O prazo de 48h ainda nao expirou." };
  }

  const submittedHash = hashRechargeCode(record.rechargeId, submittedPlainCode);
  if (submittedHash !== record.codeHash) {
    return { valid: false, reason: "Codigo de recarga invalido para esta ordem." };
  }

  return { valid: true };
}

export function markRechargeAsRefunded(
  record: RechargeOrderRecord,
  submittedPlainCode: string,
  nowMs: number = Date.now()
): RechargeOrderRecord {
  const check = validateRechargeRefundAfter48h(record, submittedPlainCode, nowMs);
  if (!check.valid) {
    throw new Error(check.reason);
  }

  return {
    ...record,
    status: "REFUNDED",
    usedOnce: true,
  };
}

export function buildCanonicalProofHash(params: {
  receiver: ReceiverInstruction;
  receiverAgentCode: string;
  receiverAgentWallet: `0x${string}`;
  externalReceiptRef: string;
}): `0x${string}` {
  return keccak256(
    encodePacked(
      [
        "bytes32",
        "bytes32",
        "bytes32",
        "bytes32",
        "bytes32",
        "bytes32",
        "address",
        "bytes32",
      ],
      [
        keccak256(stringToBytes(params.receiver.orderId.trim())),
        keccak256(stringToBytes(params.receiver.countryCode.trim().toUpperCase())),
        keccak256(stringToBytes(params.receiver.channel.trim().toUpperCase())),
        keccak256(stringToBytes(params.receiver.recipientIdentifier.trim())),
        keccak256(stringToBytes(params.receiver.netDestinationAmount.trim())),
        keccak256(stringToBytes(params.receiverAgentCode.trim())),
        params.receiverAgentWallet,
        keccak256(stringToBytes(params.externalReceiptRef.trim())),
      ]
    )
  );
}

export async function validateSettlementBeforeConfirm(params: {
  input: SettlementConfirmationInput;
  isEligibleAgent: (wallet: `0x${string}`, minCollateral: bigint) => Promise<boolean>;
  usedProofHashes: Set<string>;
}): Promise<`0x${string}`> {
  const { input, isEligibleAgent, usedProofHashes } = params;

  const eligible = await isEligibleAgent(input.receiverAgentWallet, input.minCollateralRaw);
  if (!eligible) {
    throw new Error(
      `Agente recetor ${input.receiverAgentWallet} inelegivel ou sem caucao minima.`
    );
  }

  const expectedProof = buildCanonicalProofHash({
    receiver: input.receiver,
    receiverAgentCode: input.receiverAgentCode,
    receiverAgentWallet: input.receiverAgentWallet,
    externalReceiptRef: input.externalReceiptRef,
  });

  if (expectedProof.toLowerCase() !== input.submittedProofHash.toLowerCase()) {
    throw new Error(`proofHash invalido para a ordem ${input.orderId}.`);
  }

  const normalizedProof = expectedProof.toLowerCase();
  if (usedProofHashes.has(normalizedProof)) {
    throw new Error(`Prova duplicada bloqueada na ordem ${input.orderId}.`);
  }

  usedProofHashes.add(normalizedProof);
  return expectedProof;
}