import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  buildCanonicalProofHash,
  validateSettlementBeforeConfirm,
  type ReceiverInstruction,
} from "./agentGuardClient.js";

export const USDC_BASE_MAINNET: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const SETTLEMENT_ENGINE_BASE_MAINNET: Address =
  "0x7B42A0697098bF734212c732c23213757f0d1a7a7d6388705fe4067";

export const ReasonCode = {
  None: 0,
  FamilyOrFriend: 1,
  GoodsAndServices: 2,
  EducationOrHealth: 3,
  SalaryOrWork: 4,
  AgentSettlement: 5,
} as const;

export type ReasonCodeValue = (typeof ReasonCode)[keyof typeof ReasonCode];

export const OrderStatus = {
  Pending: 0,
  Settled: 1,
  Cancelled: 2,
} as const;

export type OrderStatusValue = (typeof OrderStatus)[keyof typeof OrderStatus];

export type AmlAssessment = {
  allowed: boolean;
  riskScore: number;
  flags: string[];
};

const ERC20_ABI = [
  {
    name: "approve",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

const ENGINE_ABI = [
  {
    name: "createOrder",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_orderId", type: "bytes32" },
      { name: "_amount", type: "uint256" },
      { name: "_fee", type: "uint256" },
      { name: "_reason", type: "uint8" },
      { name: "_corridor", type: "string" },
    ],
    outputs: [],
  },
  {
    name: "confirmSettlement",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_orderId", type: "bytes32" },
      { name: "_paymentProofHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    name: "cancelOrder",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "_orderId", type: "bytes32" }],
    outputs: [],
  },
  {
    name: "orders",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "_orderId", type: "bytes32" }],
    outputs: [
      { name: "senderAgent", type: "address" },
      { name: "receiverAgent", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "fee", type: "uint256" },
      { name: "reason", type: "uint8" },
      { name: "corridor", type: "string" },
      { name: "status", type: "uint8" },
    ],
  },
] as const;

export class SettlementSDK {
  private walletClient;
  private publicClient;
  private engineAddress: Address;
  private usdcAddress: Address;
  private maxSingleOrderUsdc: number;

  constructor(
    privateKey: Hex,
    engineAddress: Address = SETTLEMENT_ENGINE_BASE_MAINNET,
    rpcUrl?: string,
    usdcAddress: Address = USDC_BASE_MAINNET,
    maxSingleOrderUsdc = 10_000
  ) {
    const account = privateKeyToAccount(privateKey);
    this.engineAddress = engineAddress;
    this.usdcAddress = usdcAddress;
    this.maxSingleOrderUsdc = maxSingleOrderUsdc;

    this.publicClient = createPublicClient({
      chain: base,
      transport: http(rpcUrl),
    });

    this.walletClient = createWalletClient({
      account,
      chain: base,
      transport: http(rpcUrl),
    });
  }

  evaluateAmlRisk(params: {
    amountUsdc: string;
    reason: Exclude<ReasonCodeValue, 0>;
    corridor: string;
    maxSingleOrderUsdc?: number;
  }): AmlAssessment {
    const flags: string[] = [];
    let riskScore = 0;

    const numericAmount = Number(params.amountUsdc);
    const limit = params.maxSingleOrderUsdc ?? this.maxSingleOrderUsdc;

    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      flags.push("MONTANTE_INVALIDO");
      riskScore += 100;
    } else if (numericAmount > limit) {
      flags.push("ACIMA_LIMITE_ORDEM");
      riskScore += 80;
    } else if (numericAmount >= limit * 0.8) {
      flags.push("PROXIMO_LIMITE_FRACIONAMENTO");
      riskScore += 35;
    }

    if (!params.corridor.trim()) {
      flags.push("CORREDOR_AUSENTE");
      riskScore += 100;
    }

    if (params.reason === ReasonCode.AgentSettlement && numericAmount >= 1_000) {
      flags.push("LIQUIDACAO_AGENTE_ALTO_VALOR");
      riskScore += 25;
    }

    return {
      allowed: riskScore < 80,
      riskScore,
      flags,
    };
  }

  async getOrder(orderId: Hex) {
    const [senderAgent, receiverAgent, amount, fee, reason, corridor, status] =
      await this.publicClient.readContract({
        address: this.engineAddress,
        abi: ENGINE_ABI,
        functionName: "orders",
        args: [orderId],
      });

    return {
      orderId,
      senderAgent,
      receiverAgent,
      amount,
      fee,
      reason,
      corridor,
      status,
    };
  }

  async createOrder(
    rawOrderId: string,
    amountUsdc: string,
    feeUsdc: string,
    corridor: string,
    reason: Exclude<ReasonCodeValue, 0> = ReasonCode.FamilyOrFriend
  ) {
    const account = this.walletClient.account;
    if (!account) {
      throw new Error("Conta nao inicializada no walletClient.");
    }

    const numericFee = Number(feeUsdc);
    if (!Number.isFinite(numericFee) || numericFee < 0) {
      throw new Error("Taxa de operacao (feeUsdc) invalida.");
    }

    const cleanCorridor = corridor.trim();
    const aml = this.evaluateAmlRisk({
      amountUsdc,
      reason,
      corridor: cleanCorridor,
    });

    if (!aml.allowed) {
      throw new Error(
        `Operacao bloqueada pela verificacao AML (score ${aml.riskScore}): ${aml.flags.join(", ")}`
      );
    }

    const orderId = keccak256(toHex(rawOrderId));
    const amount = parseUnits(amountUsdc, 6);
    const fee = parseUnits(feeUsdc, 6);
    const totalToApprove = amount + fee;

    const approveTxHash = await this.walletClient.writeContract({
      account,
      chain: base,
      address: this.usdcAddress,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [this.engineAddress, totalToApprove],
    });
    await this.publicClient.waitForTransactionReceipt({ hash: approveTxHash });

    const createTxHash = await this.walletClient.writeContract({
      account,
      chain: base,
      address: this.engineAddress,
      abi: ENGINE_ABI,
      functionName: "createOrder",
      args: [orderId, amount, fee, reason, cleanCorridor],
    });
    await this.publicClient.waitForTransactionReceipt({ hash: createTxHash });

    return { approveTxHash, createTxHash, orderId, aml };
  }

  async confirmSettlement(
    orderId: Hex,
    localReceiptId: string,
    guard?: {
      receiver: ReceiverInstruction;
      receiverAgentCode: string;
      receiverAgentWallet: Address;
      minCollateralRaw: bigint;
      isEligibleAgent: (wallet: `0x${string}`, minCollateral: bigint) => Promise<boolean>;
      usedProofHashes: Set<string>;
    }
  ) {
    const account = this.walletClient.account;
    if (!account) {
      throw new Error("Conta nao inicializada no walletClient.");
    }

    let proofHash: Hex;

    if (guard) {
      const candidateHash = buildCanonicalProofHash({
        receiver: guard.receiver,
        receiverAgentCode: guard.receiverAgentCode,
        receiverAgentWallet: guard.receiverAgentWallet,
        externalReceiptRef: localReceiptId,
      });

      proofHash = await validateSettlementBeforeConfirm({
        input: {
          orderId: guard.receiver.orderId,
          receiver: guard.receiver,
          receiverAgentCode: guard.receiverAgentCode,
          receiverAgentWallet: guard.receiverAgentWallet,
          externalReceiptRef: localReceiptId,
          submittedProofHash: candidateHash,
          minCollateralRaw: guard.minCollateralRaw,
        },
        isEligibleAgent: guard.isEligibleAgent,
        usedProofHashes: guard.usedProofHashes,
      });
    } else {
      proofHash = keccak256(toHex(localReceiptId));
    }

    const settleTxHash = await this.walletClient.writeContract({
      account,
      chain: base,
      address: this.engineAddress,
      abi: ENGINE_ABI,
      functionName: "confirmSettlement",
      args: [orderId, proofHash],
    });
    await this.publicClient.waitForTransactionReceipt({ hash: settleTxHash });

    return { settleTxHash, proofHash };
  }

  async cancelOrder(orderId: Hex) {
    const account = this.walletClient.account;
    if (!account) {
      throw new Error("Conta nao inicializada no walletClient.");
    }

    const cancelTxHash = await this.walletClient.writeContract({
      account,
      chain: base,
      address: this.engineAddress,
      abi: ENGINE_ABI,
      functionName: "cancelOrder",
      args: [orderId],
    });
    await this.publicClient.waitForTransactionReceipt({ hash: cancelTxHash });

    return { cancelTxHash, orderId };
  }
}