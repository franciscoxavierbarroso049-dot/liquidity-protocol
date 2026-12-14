// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

contract FeeRouter {
    using SafeERC20 for IERC20;

    IERC20 public immutable stablecoin;
    address public owner;
    address public vault;
    address public settlementEngine;

    // Faixas de montante (USDC com 6 decimais)
    uint256 public constant TIER_1_MAX = 100 * 1e6;    // $100
    uint256 public constant TIER_2_MAX = 1000 * 1e6;   // $1,000

    // Taxas fixas por faixa (USDC com 6 decimais)
    uint256 public constant TIER_1_FEE = 250_000;      // $0.25
    uint256 public constant TIER_2_FEE = 1_000_000;    // $1.00
    uint256 public constant TIER_3_FEE = 2_000_000;    // $2.00

    // Repartição das taxas (soma = 10000 bps = 100%)
    uint256 public lpShareBps = 5000;                  // 50% para LPs
    uint256 public agentShareBps = 3500;               // 35% para Agente Executor
    uint256 public ownerShareBps = 1500;               // 15% para Owner

    event SettlementEngineUpdated(address indexed oldEngine, address indexed newEngine);
    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event FeesRouted(
        address indexed agent,
        uint256 totalFee,
        uint256 lpFee,
        uint256 agentFee,
        uint256 ownerFee
    );

    modifier onlyOwner() {
        require(msg.sender == owner, "Apenas owner");
        _;
    }

    modifier onlyEngine() {
        require(msg.sender == settlementEngine, "Apenas SettlementEngine");
        _;
    }

    constructor(address _stablecoin, address _vault) {
        require(_stablecoin != address(0) && _vault != address(0), "Endereco invalido");
        stablecoin = IERC20(_stablecoin);
        vault = _vault;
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

    function calculateTierFee(uint256 _amount) public pure returns (uint256) {
        if (_amount <= TIER_1_MAX) {
            return TIER_1_FEE;
        } else if (_amount <= TIER_2_MAX) {
            return TIER_2_FEE;
        } else {
            return TIER_3_FEE;
        }
    }

    function routeFees(uint256 _totalFee, address _agent) external onlyEngine returns (uint256 lpFee) {
        require(_totalFee > 0, "Taxa zero");
        require(_agent != address(0), "Agente invalido");

        uint256 agentFee = (_totalFee * agentShareBps) / 10000;
        uint256 ownerFee = (_totalFee * ownerShareBps) / 10000;
        lpFee = _totalFee - agentFee - ownerFee;

        stablecoin.safeTransferFrom(msg.sender, _agent, agentFee);
        stablecoin.safeTransferFrom(msg.sender, owner, ownerFee);
        stablecoin.safeTransferFrom(msg.sender, vault, lpFee);

        emit FeesRouted(_agent, _totalFee, lpFee, agentFee, ownerFee);
    }
}