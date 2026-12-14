// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract LiquidityPoolVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable stablecoin;
    address public settlementEngine;
    address public owner;

    uint256 public constant LOCK_30_DAYS = 30 days;
    uint256 public constant LOCK_60_DAYS = 60 days;
    uint256 public constant ACC_PRECISION = 1e18;

    struct Deposit {
        uint256 amount;
        uint256 unlockTime;
        uint256 rewardDebt;
        bool withdrawn;
    }

    mapping(address => Deposit[]) public userDeposits;
    uint256 public totalLiquidity;
    uint256 public reservedLiquidity;
    uint256 public accRewardPerShare;

    event Deposited(
        address indexed lp,
        uint256 amount,
        uint256 lockDuration,
        uint256 depositId
    );
    event Withdrawn(
        address indexed lp,
        uint256 amount,
        uint256 reward,
        uint256 depositId
    );
    event SettlementEngineUpdated(address indexed oldEngine, address indexed newEngine);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event LiquidityReserved(uint256 amount);
    event LiquidityReleased(uint256 amount);
    event LiquiditySettled(address indexed recipient, uint256 amount, uint256 lpFeeEarned);

    modifier onlyEngine() {
        require(msg.sender == settlementEngine, "Apenas SettlementEngine");
        _;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Apenas owner");
        _;
    }

    constructor(address _stablecoin) {
        require(_stablecoin != address(0), "Stablecoin invalida");
        stablecoin = IERC20(_stablecoin);
        owner = msg.sender;
    }

    function setSettlementEngine(address _engine) external onlyOwner {
        require(_engine != address(0), "Engine invalido");
        address oldEngine = settlementEngine;
        settlementEngine = _engine;
        emit SettlementEngineUpdated(oldEngine, _engine);
    }

    function transferOwnership(address _newOwner) external onlyOwner {
        require(_newOwner != address(0), "Novo owner invalido");
        address oldOwner = owner;
        owner = _newOwner;
        emit OwnershipTransferred(oldOwner, _newOwner);
    }

    function deposit(uint256 _amount, uint256 _lockDays) external nonReentrant {
        require(_amount > 0, "Valor invalido");
        require(_lockDays == 30 || _lockDays == 60, "Prazo deve ser 30 ou 60 dias");

        uint256 duration = _lockDays == 30 ? LOCK_30_DAYS : LOCK_60_DAYS;
        stablecoin.safeTransferFrom(msg.sender, address(this), _amount);

        userDeposits[msg.sender].push(
            Deposit({
                amount: _amount,
                unlockTime: block.timestamp + duration,
                rewardDebt: (_amount * accRewardPerShare) / ACC_PRECISION,
                withdrawn: false
            })
        );

        totalLiquidity += _amount;
        emit Deposited(
            msg.sender,
            _amount,
            duration,
            userDeposits[msg.sender].length - 1
        );
    }

    function reserveLiquidity(uint256 _amount) external onlyEngine {
        require(_amount > 0, "Montante invalido");
        require(
            totalLiquidity - reservedLiquidity >= _amount,
            "Liquidez insuficiente"
        );
        reservedLiquidity += _amount;
        emit LiquidityReserved(_amount);
    }

    function releaseLiquidity(uint256 _amount) external onlyEngine {
        require(_amount > 0, "Montante invalido");
        require(reservedLiquidity >= _amount, "Reserva insuficiente");
        reservedLiquidity -= _amount;
        emit LiquidityReleased(_amount);
    }

    function settleLiquidity(
        uint256 _amount,
        address _recipient,
        uint256 _lpFeeEarned
    ) external onlyEngine {
        require(_amount > 0, "Montante invalido");
        require(_recipient != address(0), "Destinatario invalido");
        require(reservedLiquidity >= _amount, "Reserva insuficiente");

        reservedLiquidity -= _amount;

        stablecoin.safeTransfer(_recipient, _amount);

        if (_lpFeeEarned > 0 && totalLiquidity > 0) {
            accRewardPerShare += (_lpFeeEarned * ACC_PRECISION) / totalLiquidity;
        }

        emit LiquiditySettled(_recipient, _amount, _lpFeeEarned);
    }

    function withdraw(uint256 _depositId) external nonReentrant {
        require(_depositId < userDeposits[msg.sender].length, "Deposito inexistente");
        Deposit storage dep = userDeposits[msg.sender][_depositId];
        require(!dep.withdrawn, "Ja levantado");
        require(block.timestamp >= dep.unlockTime, "Periodo de bloqueio ativo");
        require(
            totalLiquidity - reservedLiquidity >= dep.amount,
            "Liquidez comprometida em ordens"
        );

        uint256 pendingReward = ((dep.amount * accRewardPerShare) / ACC_PRECISION) -
            dep.rewardDebt;

        dep.withdrawn = true;
        totalLiquidity -= dep.amount;

        stablecoin.safeTransfer(msg.sender, dep.amount + pendingReward);
        emit Withdrawn(msg.sender, dep.amount, pendingReward, _depositId);
    }
}