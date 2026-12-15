// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

contract AgentRegistry {
    enum AgentStatus {
        NONE,
        ACTIVE,
        SUSPENDED
    }

    struct AgentProfile {
        string agentCode;
        string displayName;
        address wallet;
        uint256 collateral; // 6 decimais (USDC)
        uint256 completedOrders;
        uint256 disputedOrders;
        AgentStatus status;
        bool exists;
    }

    IERC20 public immutable collateralToken;
    address public owner;

    mapping(address => AgentProfile) private _agents;
    mapping(bytes32 => address) private _codeToWallet;
    mapping(bytes32 => address) private _nameToWallet;

    event AgentRegistered(address indexed wallet, string agentCode, string displayName);
    event CollateralDeposited(address indexed wallet, uint256 amount, uint256 newTotal);
    event CollateralWithdrawn(address indexed wallet, uint256 amount, uint256 newTotal);
    event AgentStatusUpdated(address indexed wallet, AgentStatus status);
    event AgentStatsUpdated(address indexed wallet, uint256 completedOrders, uint256 disputedOrders);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    constructor(address _collateralToken) {
        require(_collateralToken != address(0), "Zero token address");
        collateralToken = IERC20(_collateralToken);
        owner = msg.sender;
    }

    function registerAgent(string calldata agentCode, string calldata displayName) external {
        require(!_agents[msg.sender].exists, "Wallet already registered");
        require(bytes(agentCode).length > 0, "Empty agentCode");
        require(bytes(displayName).length > 0, "Empty displayName");

        bytes32 codeHash = keccak256(bytes(agentCode));
        bytes32 nameHash = keccak256(bytes(displayName));

        require(_codeToWallet[codeHash] == address(0), "agentCode already taken");
        require(_nameToWallet[nameHash] == address(0), "displayName already taken");

        _codeToWallet[codeHash] = msg.sender;
        _nameToWallet[nameHash] = msg.sender;

        _agents[msg.sender] = AgentProfile({
            agentCode: agentCode,
            displayName: displayName,
            wallet: msg.sender,
            collateral: 0,
            completedOrders: 0,
            disputedOrders: 0,
            status: AgentStatus.ACTIVE,
            exists: true
        });

        emit AgentRegistered(msg.sender, agentCode, displayName);
    }

    function depositCollateral(uint256 amount) external {
        require(_agents[msg.sender].exists, "Agent not registered");
        require(_agents[msg.sender].status == AgentStatus.ACTIVE, "Agent not active");
        require(amount > 0, "Amount must be > 0");

        require(
            collateralToken.transferFrom(msg.sender, address(this), amount),
            "Collateral transferFrom failed"
        );

        _agents[msg.sender].collateral += amount;
        emit CollateralDeposited(msg.sender, amount, _agents[msg.sender].collateral);
    }

    function withdrawCollateral(uint256 amount) external {
        AgentProfile storage agent = _agents[msg.sender];
        require(agent.exists, "Agent not registered");
        require(amount > 0 && amount <= agent.collateral, "Invalid withdraw amount");

        agent.collateral -= amount;
        require(collateralToken.transfer(msg.sender, amount), "Collateral transfer failed");

        emit CollateralWithdrawn(msg.sender, amount, agent.collateral);
    }

    function setAgentStatus(address wallet, AgentStatus newStatus) external onlyOwner {
        require(_agents[wallet].exists, "Agent not registered");
        require(newStatus != AgentStatus.NONE, "Invalid status");
        _agents[wallet].status = newStatus;
        emit AgentStatusUpdated(wallet, newStatus);
    }

    function recordOrderOutcome(address wallet, bool completed, bool disputed) external onlyOwner {
        AgentProfile storage agent = _agents[wallet];
        require(agent.exists, "Agent not registered");
        if (completed) {
            agent.completedOrders += 1;
        }
        if (disputed) {
            agent.disputedOrders += 1;
        }
        emit AgentStatsUpdated(wallet, agent.completedOrders, agent.disputedOrders);
    }

    function getAgent(address wallet) external view returns (AgentProfile memory) {
        return _agents[wallet];
    }

    function isEligibleAgent(address wallet, uint256 minCollateral) external view returns (bool) {
        AgentProfile memory agent = _agents[wallet];
        return agent.exists && agent.status == AgentStatus.ACTIVE && agent.collateral >= minCollateral;
    }
}