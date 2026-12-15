import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, getAddress, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import "dotenv/config";

const BASE_MAINNET_USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");

function readArtifact(contractFileName: string, contractName: string) {
  const artifactPath = path.resolve(
    process.cwd(),
    "artifacts",
    "contracts",
    contractFileName,
    `${contractName}.json`
  );
  const raw = fs.readFileSync(artifactPath, "utf8");
  const parsed = JSON.parse(raw) as {
    abi: readonly unknown[];
    bytecode: `0x${string}`;
  };
  return { abi: parsed.abi, bytecode: parsed.bytecode };
}

async function main() {
  const rawKey = (process.env.DEPLOYER_PRIVATE_KEY || "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
    throw new Error(
      "DEPLOYER_PRIVATE_KEY invalida no .env. Use formato 0x seguido de 64 caracteres hexadecimais."
    );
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

  const chainId = await publicClient.getChainId();
  const ethBalance = await publicClient.getBalance({ address: account.address });

  console.log(`Rede: base (Chain ID: ${chainId})`);
  console.log(`Deployer / Owner inicial: ${account.address}`);
  console.log(`Saldo ETH: ${ethBalance.toString()} wei`);
  console.log(`USDC (Base Mainnet): ${BASE_MAINNET_USDC}`);

  const vaultArtifact = readArtifact("LiquidityPoolVault.sol", "LiquidityPoolVault");
  const routerArtifact = readArtifact("FeeRouter.sol", "FeeRouter");
  const engineArtifact = readArtifact("SettlementEngine.sol", "SettlementEngine");
  const registryArtifact = readArtifact("AgentRegistry.sol", "AgentRegistry");

  // 1. Deploy LiquidityPoolVault
  const vaultHash = await walletClient.deployContract({
    abi: vaultArtifact.abi,
    bytecode: vaultArtifact.bytecode,
    args: [BASE_MAINNET_USDC],
  });
  const vaultReceipt = await publicClient.waitForTransactionReceipt({ hash: vaultHash });
  if (!vaultReceipt.contractAddress) {
    throw new Error("Falha ao obter endereco de LiquidityPoolVault.");
  }
  const vaultAddress = getAddress(vaultReceipt.contractAddress);
  console.log(`LiquidityPoolVault publicado em: ${vaultAddress}`);

  // 2. Deploy FeeRouter
  const routerHash = await walletClient.deployContract({
    abi: routerArtifact.abi,
    bytecode: routerArtifact.bytecode,
    args: [BASE_MAINNET_USDC, vaultAddress],
  });
  const routerReceipt = await publicClient.waitForTransactionReceipt({ hash: routerHash });
  if (!routerReceipt.contractAddress) {
    throw new Error("Falha ao obter endereco de FeeRouter.");
  }
  const routerAddress = getAddress(routerReceipt.contractAddress);
  console.log(`FeeRouter publicado em: ${routerAddress}`);

  // 3. Deploy SettlementEngine
  const engineHash = await walletClient.deployContract({
    abi: engineArtifact.abi,
    bytecode: engineArtifact.bytecode,
    args: [BASE_MAINNET_USDC, vaultAddress, routerAddress],
  });
  const engineReceipt = await publicClient.waitForTransactionReceipt({ hash: engineHash });
  if (!engineReceipt.contractAddress) {
    throw new Error("Falha ao obter endereco de SettlementEngine.");
  }
  const engineAddress = getAddress(engineReceipt.contractAddress);
  console.log(`SettlementEngine publicado em: ${engineAddress}`);

  // 4. Deploy AgentRegistry
  const registryHash = await walletClient.deployContract({
    abi: registryArtifact.abi,
    bytecode: registryArtifact.bytecode,
    args: [BASE_MAINNET_USDC],
  });
  const registryReceipt = await publicClient.waitForTransactionReceipt({ hash: registryHash });
  if (!registryReceipt.contractAddress) {
    throw new Error("Falha ao obter endereco de AgentRegistry.");
  }
  const registryAddress = getAddress(registryReceipt.contractAddress);
  console.log(`AgentRegistry publicado em: ${registryAddress}`);

  // 5. Ligar SettlementEngine no LiquidityPoolVault
  const txSetVaultEngine = await walletClient.writeContract({
    address: vaultAddress,
    abi: vaultArtifact.abi,
    functionName: "setSettlementEngine",
    args: [engineAddress],
  });
  await publicClient.waitForTransactionReceipt({ hash: txSetVaultEngine });
  console.log(`vault.setSettlementEngine concluido (tx: ${txSetVaultEngine})`);

  // 6. Ligar SettlementEngine no FeeRouter
  const txSetRouterEngine = await walletClient.writeContract({
    address: routerAddress,
    abi: routerArtifact.abi,
    functionName: "setSettlementEngine",
    args: [engineAddress],
  });
  await publicClient.waitForTransactionReceipt({ hash: txSetRouterEngine });
  console.log(`feeRouter.setSettlementEngine concluido (tx: ${txSetRouterEngine})`);

  console.log("\n--- Resumo do Deploy na Base Mainnet ---");
  console.log(
    JSON.stringify(
      {
        network: "base",
        chainId,
        owner: account.address,
        usdc: BASE_MAINNET_USDC,
        liquidityPoolVault: vaultAddress,
        feeRouter: routerAddress,
        settlementEngine: engineAddress,
        agentRegistry: registryAddress,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error("Erro no deploy:", error);
  process.exitCode = 1;
});