// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface ILiquidityPoolVault {
    function reserveLiquidity(uint256 amount) external;
    function releaseLiquidity(uint256 amount) external;
    function settleLiquidity(uint256 amount, address recipient, uint256 lpFeeEarned) external;
}

interface IFeeRouter {
    function calculateTierFee(uint256 _amount) external pure returns (uint256);
    function routeFees(uint256 _totalFee, address _agent) external returns (uint256 lpFee);
}

contract SettlementEngine is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum OrderStatus {
        Pending,
        Settled,
        Cancelled
    }

    enum ReasonCode {
        None,
        FamilyOrFriend,
        GoodsAndServices,
        EducationOrHealth,
        SalaryOrWork,
        AgentSettlement
    }

    struct Order {
        address senderAgent;
        address receiverAgent;
        uint256 amount;
        uint256 fee;
        ReasonCode reason;
        string corridor;
        OrderStatus status;
    }

    IERC20 public immutable stablecoin;
    ILiquidityPoolVault public immutable vault;
    IFeeRouter public immutable feeRouter;
    address public owner;

    // Limite máximo por ordem em USDC (6 decimais) — ex.: $10,000 por defeito
    uint256 public maxOrderAmount = 10_000 * 1e6;

    mapping(bytes32 => Order) public orders;
    mapping(bytes32 => bool) public usedProofHashes;

    event OrderCreated(
        bytes32 indexed orderId,
        address indexed senderAgent,
        uint256 amount,
        uint256 fee,
        ReasonCode indexed reason,
        string corridor
    );

    event OrderSettled(
        bytes32 indexed orderId,
        address indexed receiverAgent,
        bytes32 proofHash
    );

    event OrderCancelled(
        bytes32 indexed orderId,
        address indexed senderAgent,
        uint256 refundedAmount
    );

    event MaxOrderAmountUpdated(uint256 oldLimit, uint256 newLimit);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "Apenas owner");
        _;
    }

    constructor(address _stablecoin, address _vault, address _feeRouter) {
        require(
            _stablecoin != address(0) &&
            _vault != address(0) &&
            _feeRouter != address(0),
            "Endereco invalido"
        );
        stablecoin = IERC20(_stablecoin);
        vault = ILiquidityPoolVault(_vault);
        feeRouter = IFeeRouter(_feeRouter);
        owner = msg.sender;
    }

    function setMaxOrderAmount(uint256 _newMaxAmount) external onlyOwner {
        require(_newMaxAmount > 0, "Limite invalido");
        uint256 oldLimit = maxOrderAmount;
        maxOrderAmount = _newMaxAmount;
        emit MaxOrderAmountUpdated(oldLimit, _newMaxAmount);
    }

    function transferOwnership(address _newOwner) external onlyOwner {
        require(_newOwner != address(0), "Novo owner invalido");
        address oldOwner = owner;
        owner = _newOwner;
        emit OwnershipTransferred(oldOwner, _newOwner);
    }

    function createOrder(
        bytes32 _orderId,
        uint256 _amount,
        uint256 _fee,
        ReasonCode _reason,
        string calldata _corridor
    ) external nonReentrant {
        require(_amount > 0, "Montante invalido");
        require(_amount <= maxOrderAmount, "Excede limite maximo por ordem");
        require(_reason != ReasonCode.None, "Motivo obrigatorio");
        require(bytes(_corridor).length > 0, "Corredor obrigatorio");
        require(orders[_orderId].senderAgent == address(0), "Ordem ja existe");

        uint256 expectedFee = feeRouter.calculateTierFee(_amount);
        require(_fee == expectedFee, "Taxa invalida para a faixa");

        stablecoin.safeTransferFrom(msg.sender, address(this), _amount + _fee);
        vault.reserveLiquidity(_amount);

        orders[_orderId] = Order({
            senderAgent: msg.sender,
            receiverAgent: address(0),
            amount: _amount,
            fee: _fee,
            reason: _reason,
            corridor: _corridor,
            status: OrderStatus.Pending
        });

        emit OrderCreated(_orderId, msg.sender, _amount, _fee, _reason, _corridor);
    }

    function confirmSettlement(bytes32 _orderId, bytes32 _proofHash) external nonReentrant {
        Order storage order = orders[_orderId];
        require(order.senderAgent != address(0), "Ordem inexistente");
        require(order.status == OrderStatus.Pending, "Ordem nao pendente");
        require(_proofHash != bytes32(0), "Prova invalida");
        require(!usedProofHashes[_proofHash], "Prova de pagamento duplicada");

        usedProofHashes[_proofHash] = true;
        order.receiverAgent = msg.sender;
        order.status = OrderStatus.Settled;

        stablecoin.forceApprove(address(feeRouter), order.fee);
        uint256 lpFee = feeRouter.routeFees(order.fee, msg.sender);

        // Repõe o principal no vault e liquida a reserva para o agente executor
        stablecoin.safeTransfer(address(vault), order.amount);
        vault.settleLiquidity(order.amount, msg.sender, lpFee);

        emit OrderSettled(_orderId, msg.sender, _proofHash);
    }

    function cancelOrder(bytes32 _orderId) external nonReentrant {
        Order storage order = orders[_orderId];
        require(order.senderAgent != address(0), "Ordem inexistente");
        require(order.status == OrderStatus.Pending, "Ordem nao pendente");
        require(msg.sender == order.senderAgent || msg.sender == owner, "Sem permissao");

        order.status = OrderStatus.Cancelled;
        uint256 totalRefund = order.amount + order.fee;

        vault.releaseLiquidity(order.amount);
        stablecoin.safeTransfer(order.senderAgent, totalRefund);

        emit OrderCancelled(_orderId, order.senderAgent, totalRefund);
    }
}