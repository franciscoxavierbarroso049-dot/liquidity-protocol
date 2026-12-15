import "dotenv/config";
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  getAddress,
  http,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  generateDisposableRechargeCode,
  createRechargeOrderRecord,
  markRechargeAsRefunded,
  buildCanonicalProofHash,
  type ReceiverInstruction,
} from "../sdk/agentGuardClient.js";

const DEFAULT_BASE_USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const DEFAULT_AGENT_REGISTRY = getAddress("0x8d16c0c7E2A898BC062B2bE5abAfaB671744aa6d");

const ERC20_ABI = [
  {
    name: "balanceOf",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "allowance",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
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

const REGISTRY_ABI = [
  {
    name: "getAgent",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "_wallet", type: "address" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "agentCode", type: "string" },
          { name: "displayName", type: "string" },
          { name: "wallet", type: "address" },
          { name: "collateral", type: "uint256" },
          { name: "completedOrders", type: "uint256" },
          { name: "disputedOrders", type: "uint256" },
          { name: "status", type: "uint8" },
          { name: "exists", type: "bool" },
        ],
      },
    ],
  },
  {
    name: "registerAgent",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_agentCode", type: "string" },
      { name: "_displayName", type: "string" },
    ],
    outputs: [],
  },
  {
    name: "depositCollateral",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [{ name: "_amount", type: "uint256" }],
    outputs: [],
  },
  {
    name: "isEligibleAgent",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "_wallet", type: "address" },
      { name: "_minCollateral", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

function parsePrivateKey(envName: string): Hex {
  const raw = (process.env[envName] || "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(`${envName} invalida ou em falta no .env.`);
  }
  return raw as Hex;
}

async function main() {
  const rpcUrl = (process.env.BASE_RPC_URL || "https://mainnet.base.org").trim();
  const registryAddress = getAddress(
    (process.env.AGENT_REGISTRY_ADDRESS || DEFAULT_AGENT_REGISTRY).trim()
  );
  const usdcAddress = getAddress((process.env.USDC_ADDRESS || DEFAULT_BASE_USDC).trim());

  const senderAccount = privateKeyToAccount(parsePrivateKey("DEPLOYER_PRIVATE_KEY"));
  const receiverAddress: Address = getAddress(
    (process.env.RECEIVER_AGENT_ADDRESS || senderAccount.address).trim()
  );

  const publicClient = createPublicClient({
    chain: base,
    transport: http(rpcUrl),
  });

  const senderWalletClient = createWalletClient({
    account: senderAccount,
    chain: base,
    transport: http(rpcUrl),
  });

  // 1. Registo e caução do Sender Agent (6 decimais)
  const senderCode = "SND-001";
  const senderName = "Sender Matola 01";
  const minCollateral = parseUnits("100", 6); // 100 USDC

  const existingSender = await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "getAgent",
    args: [senderAccount.address],
  });

  if (!existingSender.exists) {
    const regHash = await senderWalletClient.writeContract({
      chain: base,
      address: registryAddress,
      abi: REGISTRY_ABI,
      functionName: "registerAgent",
      args: [senderCode, senderName],
    });
    await publicClient.waitForTransactionReceipt({ hash: regHash });
    console.log(`Agente Sender registado: ${senderCode} (${senderName}) | tx: ${regHash}`);
  }

  const usdcBalance = await publicClient.readContract({
    address: usdcAddress,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [senderAccount.address],
  });

  if (existingSender.collateral < minCollateral && usdcBalance >= minCollateral) {
    const missingCollateral = minCollateral - existingSender.collateral;
    const approveHash = await senderWalletClient.writeContract({
      chain: base,
      address: usdcAddress,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [registryAddress, missingCollateral],
    });
    await publicClient.waitForTransactionReceipt({ hash: approveHash });

    const depositHash = await senderWalletClient.writeContract({
      chain: base,
      address: registryAddress,
      abi: REGISTRY_ABI,
      functionName: "depositCollateral",
      args: [missingCollateral],
    });
    await publicClient.waitForTransactionReceipt({ hash: depositHash });
    console.log(`Caucao depositada: ${formatUnits(missingCollateral, 6)} USDC | tx: ${depositHash}`);
  } else if (existingSender.collateral < minCollateral) {
    console.log(
      `Aviso: saldo USDC insuficiente para depositar caucao (${formatUnits(usdcBalance, 6)} USDC disponiveis).`
    );
  }

  const eligibleSender = await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "isEligibleAgent",
    args: [senderAccount.address, minCollateral],
  });
  console.log("Sender Agent elegível com caução mínima:", eligibleSender);

  // 2. Simulação da recarga no app com código único descartável e janela de 48h
  const rechargeId = "REC-2026-0001";
  const plainCode = generateDisposableRechargeCode(rechargeId);
  const rechargeRecord = createRechargeOrderRecord({
    rechargeId,
    plainCode,
    senderAgentCode: senderCode,
    senderAgentWallet: senderAccount.address,
    clientRef: "CLI-8821",
    grossLocalAmount: "5000.00 MZN",
    entryFeeDeducted: "50.00 MZN",
    spendableBalance: "4950.00 MZN",
  });

  console.log("\n--- Recibo / Aviso Gerado na Recarga ---");
  console.log("Código descartável (entregar ao cliente):", plainCode);
  console.log(rechargeRecord.noticeText);

  const after49hMs = rechargeRecord.createdAtMs + 49 * 60 * 60 * 1000;
  const refundedRecord = markRechargeAsRefunded(rechargeRecord, plainCode, after49hMs);
  console.log(
    "Estado após reembolso válido às 49h:",
    refundedRecord.status,
    "| usado:",
    refundedRecord.usedOnce
  );

  // 3. Exemplo de prova canónica para entrega pelo Receiver Agent
  const receiverInstruction: ReceiverInstruction = {
    orderId: "ORD-2026-0001",
    countryCode: "BR",
    channel: "PIX",
    provider: "PIX",
    recipientIdentifier: "destinatario@exemplo.com",
    recipientName: "Maria Silva",
    netDestinationAmount: "380.00 BRL",
    destinationCurrency: "BRL",
  };

  const proofHash = buildCanonicalProofHash({
    receiver: receiverInstruction,
    receiverAgentCode: "RCV-010",
    receiverAgentWallet: receiverAddress,
    externalReceiptRef: "PIX-E2E-994821",
  });

  const senderProfile = await publicClient.readContract({
    address: registryAddress,
    abi: REGISTRY_ABI,
    functionName: "getAgent",
    args: [senderAccount.address],
  });

  console.log("\n--- Resumo do Agente e Prova ---");
  console.log("Caução atual do Sender (USDC):", formatUnits(senderProfile.collateral, 6));
  console.log("proofHash canónico gerado:", proofHash);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});