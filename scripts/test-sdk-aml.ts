import { ReasonCode, SettlementSDK } from "../sdk/settlementClient.ts";

// Chave de teste local (nao envia transacoes quando chamamos apenas evaluateAmlRisk ou bloqueia antes de assinar)
const DUMMY_TEST_KEY =
  "0x0123456789012345678901234567890123456789012345678901234567890123" as const;

async function main() {
  const sdk = new SettlementSDK(DUMMY_TEST_KEY);

  const highAmountCheck = sdk.evaluateAmlRisk({
    amountUsdc: "50000",
    reason: ReasonCode.FamilyOrFriend,
    corridor: "MZ-BASE-AML",
  });
  console.log("1) Teste montante alto (50000 USDC):", highAmountCheck);

  const emptyCorridorCheck = sdk.evaluateAmlRisk({
    amountUsdc: "10",
    reason: ReasonCode.GoodsAndServices,
    corridor: "   ",
  });
  console.log("2) Teste corredor vazio:", emptyCorridorCheck);

  const validCheck = sdk.evaluateAmlRisk({
    amountUsdc: "0.01",
    reason: ReasonCode.FamilyOrFriend,
    corridor: "MZ-BASE-AML",
  });
  console.log("3) Teste operacao valida (0.01 USDC):", validCheck);

  let blockedByCreateOrder = false;
  try {
    await sdk.createOrder(
      "order-bloqueada-aml",
      "50000",
      "1",
      "MZ-BASE-AML",
      ReasonCode.FamilyOrFriend
    );
  } catch (err) {
    blockedByCreateOrder = true;
    console.log(
      "4) createOrder bloqueou corretamente antes de enviar tx:",
      (err as Error).message
    );
  }

  if (
    highAmountCheck.allowed ||
    emptyCorridorCheck.allowed ||
    !validCheck.allowed ||
    !blockedByCreateOrder
  ) {
    throw new Error("Falha nas assercoes do teste AML.");
  }

  console.log("=== 2.º Teste AML: OK (0 ETH gasto) ===");
}

main().catch((err) => {
  console.error("Erro no teste AML:", err);
  process.exitCode = 1;
});