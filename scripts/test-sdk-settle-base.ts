import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  formatEther,
  formatUnits,
  getAddress,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { ReasonCode, SettlementSDK } from "../sdk/settlementClient.ts";
import "dotenv/config";

const feeRouterAbi = parseAbi([
  "function calculateTierFee(uint256 _amount) view returns (uint256)",
]);

type DeploymentAddresses = {
  chainId: number;
  usdc: `0x${string}`;
  liquidityPoolVault: `0x${string}`;
  feeRouter: `0x${string}`;
  settlementEngine: `0x${string}`;
};

async function main() {
  const deploymentsPath = path.resolve(process.cwd(), "deployments", "base-mainnet.json");
  if (!fs.existsSync(deploymentsPath)) {
    throw new Error("Ficheiro deployments/base-mainnet.json nao encontrado.");
  }

  const deployments = JSON.parse(fs.readFileSync(deploymentsPath, "utf8")) as DeploymentAddresses;
  if (deployments.chainId !== 8453) {
    throw new Error(`Chain ID inesperado em base-mainnet.json: ${deployments.chainId}`);
  }

  const rawKey = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
    throw new Error("DEPLOYER_PRIVATE_KEY invalida no .env.");
  }

  const rpcUrl = (process.env.BASE_RPC_URL || "https://mainnet.base.org").trim();
  const account = privateKeyToAccount(rawKey as `0x${string}`);

  const publicClient = createPublicClient({
    chain: base,
    transport: http(rpcUrl),
  });

  const sdk = new SettlementSDK(
    rawKey as `0x${string}`,
    getAddress(deployments.settlementEngine),
    rpcUrl,
    getAddress(deployments.usdc)
  );

  const amountUsdc6 = 10_000n; // 0.01 USDC
  const feeWei = await publicClient.readContract({
    address: getAddress(deployments.feeRouter),
    abi: feeRouterAbi,
    functionName: "calculateTierFee",
    args: [amountUsdc6],
  });

  const amountUsdc = formatUnits(amountUsdc6, 6);
  const feeUsdc = formatUnits(feeWei, 6);
  const corridor = "MZ-BASE-SETTLE";
  const rawOrderId = `sdk-settle-${Date.now()}`;

  const startEth = await publicClient.getBalance({ address: account.address });

  console.log("=== Teste SDK confirmSettlement (Base Mainnet): Inicio ===");
  console.log("Carteira:", account.address);
  console.log("ETH inicial:", formatEther(startEth), "ETH");
  console.log("Montante:", amountUsdc, "USDC | Taxa FeeRouter:", feeUsdc, "USDC");

  // 1) Criar ordem via SDK
  const created = await sdk.createOrder(
    rawOrderId,
    amountUsdc,
    feeUsdc,
    corridor,
    ReasonCode.FamilyOrFriend
  );
  console.log("1) CreateOrder concluido.");
  console.log("   OrderId:", created.orderId);
  console.log("   Approve tx:", created.approveTxHash);
  console.log("   Create tx:", created.createTxHash);

  const orderPending = await sdk.getOrder(created.orderId);
  console.log("   Estado apos criacao (0=Pending):", orderPending.status);

  // 2) Confirmar liquidacao via SDK
  const settled = await sdk.confirmSettlement(created.orderId, `recibo-${Date.now()}`);
  console.log("2) ConfirmSettlement concluido.");
  console.log("   Settle tx:", settled.settleTxHash);
  console.log("   ProofHash:", settled.proofHash);

  const orderSettled = await sdk.getOrder(created.orderId);
  const endEth = await publicClient.getBalance({ address: account.address });
  const spentEth = startEth > endEth ? startEth - endEth : 0n;

  console.log("=== Teste SDK confirmSettlement (Base Mainnet): Fim ===");
  console.log("Estado final da ordem (0=Pending, 1=Settled, 2=Cancelled):", orderSettled.status);
  console.log("ETH final:", formatEther(endEth), "ETH");
  console.log("Total ETH gasto no teste:", formatEther(spentEth), "ETH");
}

main().catch((error) => {
  console.error("Erro no teste de confirmSettlement:", error);
  process.exitCode = 1;
});