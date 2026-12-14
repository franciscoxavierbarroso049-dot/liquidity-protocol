import { describe, it } from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import { parseUnits, keccak256, toHex } from "viem";

type OrderTuple = readonly [
  `0x${string}`,
  `0x${string}`,
  bigint,
  bigint,
  number,
  string,
  number,
];

// ReasonCode no SettlementEngine:
// 1 = FamilyOrFriend, 2 = GoodsAndServices, 3 = EducationOrHealth, 4 = SalaryOrWork, 5 = AgentSettlement
const REASON_FAMILY_OR_FRIEND = 1;
const REASON_GOODS_AND_SERVICES = 2;

describe("Protocolo de Liquidação - Fluxo Completo, Faixas e Cancelamento", function () {
  it("deve validar faixas, repartir 50/35/15, cancelar ordem pendente e bloquear prova duplicada", async function () {
    const { viem } = await hre.network.create();
    const publicClient = await viem.getPublicClient();
    const [owner, lp, senderAgent, receiverAgent] =
      await viem.getWalletClients();

    // 1. Deploy dos contratos
    const usdc = await viem.deployContract("MockUSDC");
    const vault = await viem.deployContract("LiquidityPoolVault", [
      usdc.address,
    ]);
    const feeRouter = await viem.deployContract("FeeRouter", [
      usdc.address,
      vault.address,
    ]);
    const engine = await viem.deployContract("SettlementEngine", [
      usdc.address,
      vault.address,
      feeRouter.address,
    ]);

    // Autorizar o SettlementEngine no Vault e no FeeRouter
    await vault.write.setSettlementEngine([engine.address], {
      account: owner.account,
    });
    await feeRouter.write.setSettlementEngine([engine.address], {
      account: owner.account,
    });

    // 2. Verificar cálculo das três faixas ($0.25 / $1.00 / $2.00)
    assert.equal(
      await feeRouter.read.calculateTierFee([parseUnits("100", 6)]),
      parseUnits("0.25", 6)
    );
    assert.equal(
      await feeRouter.read.calculateTierFee([parseUnits("200", 6)]),
      parseUnits("1", 6)
    );
    assert.equal(
      await feeRouter.read.calculateTierFee([parseUnits("1500", 6)]),
      parseUnits("2", 6)
    );

    // 3. LP deposita 3,000 mUSDC com prazo de 30 dias
    const lpDepositAmount = parseUnits("3000", 6);
    await usdc.write.mint([lp.account.address, lpDepositAmount]);
    await usdc.write.approve([vault.address, lpDepositAmount], {
      account: lp.account,
    });
    await vault.write.deposit([lpDepositAmount, 30n], {
      account: lp.account,
    });

    // 4. Ordem de $200 -> Taxa fixa da Faixa 2 = $1.00
    const orderAmount = parseUnits("200", 6);
    const orderFee = parseUnits("1", 6);
    const orderId = keccak256(toHex("ORD-2026-001"));

    await usdc.write.mint([
      senderAgent.account.address,
      orderAmount + orderFee,
    ]);
    await usdc.write.approve([engine.address, orderAmount + orderFee], {
      account: senderAgent.account,
    });

    await engine.write.createOrder(
      [
        orderId,
        orderAmount,
        orderFee,
        REASON_FAMILY_OR_FRIEND,
        "BRL_PIX-MZN_EMOLA",
      ],
      { account: senderAgent.account }
    );

    assert.equal(await vault.read.reservedLiquidity(), orderAmount);

    // 5. Confirmar liquidação e validar repartição 50/35/15:
    // Taxa = $1.00 -> LP = $0.50 (50%), ReceiverAgent = $0.35 (35%), Owner = $0.15 (15%)
    const ownerBalanceBefore = (await usdc.read.balanceOf([
      owner.account.address,
    ])) as bigint;
    const receiverBalanceBefore = (await usdc.read.balanceOf([
      receiverAgent.account.address,
    ])) as bigint;
    const proofHash = keccak256(toHex("RECIBO-EMOLA-987654"));

    await engine.write.confirmSettlement([orderId, proofHash], {
      account: receiverAgent.account,
    });

    const settledOrder = (await engine.read.orders([orderId])) as OrderTuple;
    assert.equal(
      settledOrder[1].toLowerCase(),
      receiverAgent.account.address.toLowerCase()
    );
    assert.equal(settledOrder[4], REASON_FAMILY_OR_FRIEND);
    assert.equal(settledOrder[6], 1); // OrderStatus.Settled
    assert.equal(await vault.read.reservedLiquidity(), 0n);

    const ownerBalanceAfter = (await usdc.read.balanceOf([
      owner.account.address,
    ])) as bigint;
    const receiverBalanceAfter = (await usdc.read.balanceOf([
      receiverAgent.account.address,
    ])) as bigint;

    assert.equal(ownerBalanceAfter - ownerBalanceBefore, parseUnits("0.15", 6));
    assert.equal(
      receiverBalanceAfter - receiverBalanceBefore,
      orderAmount + parseUnits("0.35", 6)
    );

    // 6. Testar Faixa 3 ($1,500 -> Taxa $2.00) e bloqueio de prova duplicada
    const largeAmount = parseUnits("1500", 6);
    const largeFee = parseUnits("2", 6);
    const secondOrderId = keccak256(toHex("ORD-2026-002"));

    await usdc.write.mint([
      senderAgent.account.address,
      largeAmount + largeFee,
    ]);
    await usdc.write.approve([engine.address, largeAmount + largeFee], {
      account: senderAgent.account,
    });

    await engine.write.createOrder(
      [
        secondOrderId,
        largeAmount,
        largeFee,
        REASON_GOODS_AND_SERVICES,
        "BRL_PIX-MZN_EMOLA",
      ],
      { account: senderAgent.account }
    );

    await assert.rejects(
      engine.write.confirmSettlement([secondOrderId, proofHash], {
        account: receiverAgent.account,
      }),
      /Prova de pagamento duplicada/
    );

    // 7. Cancelar a segunda ordem pendente e confirmar reembolso + libertação de reserva
    const senderBalanceBeforeCancel = (await usdc.read.balanceOf([
      senderAgent.account.address,
    ])) as bigint;

    await engine.write.cancelOrder([secondOrderId], {
      account: senderAgent.account,
    });

    const cancelledOrder = (await engine.read.orders([
      secondOrderId,
    ])) as OrderTuple;
    assert.equal(cancelledOrder[6], 2); // OrderStatus.Cancelled
    assert.equal(await vault.read.reservedLiquidity(), 0n);

    const senderBalanceAfterCancel = (await usdc.read.balanceOf([
      senderAgent.account.address,
    ])) as bigint;
    assert.equal(
      senderBalanceAfterCancel - senderBalanceBeforeCancel,
      largeAmount + largeFee
    );

    const blockNumber = await publicClient.getBlockNumber();
    assert.ok(blockNumber > 0n);
  });
});