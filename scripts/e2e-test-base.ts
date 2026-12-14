import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  formatUnits,
  getAddress,
  http,
  keccak256,
  parseAbi,
  stringToBytes,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import "dotenv/config";

const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);

const routerAbi = parseAbi([
  "function calculateTierFee(uint256 _amount) view returns (uint256)",
]);

const vaultAbi = parseAbi([
  "function totalLiquidity() view returns (uint256)",
  "function reservedLiquidity() view returns (uint256)",
]);

const engineAbi = parseAbi([
  "function createOrder(bytes32 _orderId, uint256 _amount, uint256 _fee, uint8 _reason, string calldata _corridor) external",
  "function confirmSettlement(bytes32 _orderId, bytes32 _proofHash) external",
  "function cancelOrder(bytes32 _orderId) external",
  "function orders(bytes32 _orderId) view returns (address senderAgent, address receiverAgent, uint256 amount, uint256 fee, uint8 reason, string corridor, uint8 status)",
]);

type DeploymentAddresses = {
  network: string;
  chainId: number;
  owner?: `0x${string}`;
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

  const walletClient = createWalletClient({
    account,
    chain: base,
    transport: http(rpcUrl),
  });

  const usdcAddress = getAddress(deployments.usdc);
  const vaultAddress = getAddress(deployments.liquidityPoolVault);
  const routerAddress = getAddress(deployments.feeRouter);
  const engineAddress = getAddress(deployments.settlementEngine);

  // 0.01 USDC (USDC na Base tem 6 casas decimais)
  const microUsdc = 10_000n;
  const reasonCode = 1; // 1 = ReasonCode.FamilyOrFriend
  const corridor = "MZ-BASE-E2E";
  const nonce = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const orderId = keccak256(stringToBytes(`e2e-settle-order-${nonce}`));
  const proofHash = keccak256(stringToBytes(`e2e-proof-${nonce}`));

  const startEth = await publicClient.getBalance({ address: account.address });
  const startUsdc = await publicClient.readContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });

  const expectedFee = await publicClient.readContract({
    address: routerAddress,
    abi: routerAbi,
    functionName: "calculateTierFee",
    args: [microUsdc],
  });

  const totalRequiredUsdc = microUsdc + expectedFee;

  const totalLiq = await publicClient.readContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "totalLiquidity",
  });
  const reservedBefore = await publicClient.readContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "reservedLiquidity",
  });

  console.log("=== E2E Liquidacao Base Mainnet: Inicio ===");
  console.log("Carteira:", account.address);
  console.log("ETH inicial:", formatEther(startEth), "ETH");
  console.log("USDC inicial:", formatUnits(startUsdc, 6), "USDC");
  console.log("Fee calculada (0.01 USDC):", formatUnits(expectedFee, 6), "USDC");
  console.log("Total USDC necessario (amount + fee):", formatUnits(totalRequiredUsdc, 6), "USDC");
  console.log("Vault liquidez total / reservada inicial:", formatUnits(totalLiq, 6), "/", formatUnits(reservedBefore, 6));
  console.log("OrderId:", orderId);
  console.log("ProofHash:", proofHash);

  if (startUsdc < totalRequiredUsdc) {
    throw new Error("Saldo USDC insuficiente para cobrir microUsdc + fee.");
  }

  if (totalLiq - reservedBefore < microUsdc) {
    throw new Error("Liquidez disponivel no Vault insuficiente para reservar 0.01 USDC.");
  }

  // 1) Aprovar (microUsdc + expectedFee) para o SettlementEngine
  const approveTx = await walletClient.writeContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: "approve",
    args: [engineAddress, totalRequiredUsdc],
  });
  console.log("1) Approve tx:", approveTx);
  const approveReceipt = await publicClient.waitForTransactionReceipt({ hash: approveTx });
  console.log("   Confirmada no bloco:", approveReceipt.blockNumber.toString());

  // 2) Criar ordem no SettlementEngine
  const createTx = await walletClient.writeContract({
    address: engineAddress,
    abi: engineAbi,
    functionName: "createOrder",
    args: [orderId, microUsdc, expectedFee, reasonCode, corridor],
  });
  console.log("2) CreateOrder tx:", createTx);
  const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createTx });
  console.log("   Confirmada no bloco:", createReceipt.blockNumber.toString());

  // Garante saldo de microUsdc no SettlementEngine caso confirmSettlement transfira order.amount para o Vault
  const engineUsdcBalance = await publicClient.readContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [engineAddress],
  });
  if (engineUsdcBalance < microUsdc) {
    const topUpTx = await walletClient.writeContract({
      address: usdcAddress,
      abi: erc20Abi,
      functionName: "transfer",
      args: [engineAddress, microUsdc - engineUsdcBalance],
    });
    console.log("2b) Top-up SettlementEngine USDC tx:", topUpTx);
    const topUpReceipt = await publicClient.waitForTransactionReceipt({ hash: topUpTx });
    console.log("   Confirmada no bloco:", topUpReceipt.blockNumber.toString());
  }

  // 3) Confirmar liquidacao da ordem
  const settleTx = await walletClient.writeContract({
    address: engineAddress,
    abi: engineAbi,
    functionName: "confirmSettlement",
    args: [orderId, proofHash],
  });
  console.log("3) ConfirmSettlement tx:", settleTx);
  const settleReceipt = await publicClient.waitForTransactionReceipt({ hash: settleTx });
  console.log("   Confirmada no bloco:", settleReceipt.blockNumber.toString());

  const orderData = await publicClient.readContract({
    address: engineAddress,
    abi: engineAbi,
    functionName: "orders",
    args: [orderId],
  });
  // Enum OrderStatus no Solidity: 0 = Pending, 1 = Settled, 2 = Cancelled
  const orderStatus = orderData[6];

  const endEth = await publicClient.getBalance({ address: account.address });
  const endUsdc = await publicClient.readContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });
  const finalVaultReserved = await publicClient.readContract({
    address: vaultAddress,
    abi: vaultAbi,
    functionName: "reservedLiquidity",
  });

  const spentEth = startEth > endEth ? startEth - endEth : 0n;

  console.log("=== E2E Liquidacao Base Mainnet: Fim ===");
  console.log("Estado final da ordem (0=Pending, 1=Settled, 2=Cancelled):", orderStatus);
  console.log("ETH final:", formatEther(endEth), "ETH");
  console.log("USDC final:", formatUnits(endUsdc, 6), "USDC");
  console.log("Liquidez reservada final no Vault:", formatUnits(finalVaultReserved, 6), "USDC");
  console.log("Total ETH gasto no teste:", formatEther(spentEth), "ETH");
}

main().catch((error) => {
  console.error("Erro no teste E2E:", error);
  process.exitCode = 1;
});