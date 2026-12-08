// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "solady/src/tokens/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract FixedSupplyToken is ERC20 {
    error InvalidAddress();
    error PermitDisabled();

    string private tokenName;
    string private tokenSymbol;

    constructor(string memory name_, string memory symbol_, address recipient, uint256 supply) {
        tokenName = name_;
        tokenSymbol = symbol_;
        if (recipient == address(0)) revert InvalidAddress();
        _mint(recipient, supply);
    }

    function name() public view override returns (string memory) { return tokenName; }
    function symbol() public view override returns (string memory) { return tokenSymbol; }

    function approve(address spender, uint256 amount) public virtual override returns (bool) {
        if (spender == address(0)) revert InvalidAddress();
        return super.approve(spender, amount);
    }

    function permit(address, address, uint256, uint256, uint8, bytes32, bytes32) public pure override {
        revert PermitDisabled();
    }

    function _beforeTokenTransfer(address from, address to, uint256) internal pure override {
        // The constructor is the only call to _mint. Public transferFrom also rejects a zero sender.
        if (from != address(0) && to == address(0)) revert InvalidAddress();
    }

    function transferFrom(address from, address to, uint256 amount) public virtual override returns (bool) {
        if (from == address(0)) revert InvalidAddress();
        return super.transferFrom(from, to, amount);
    }

    function _givePermit2InfiniteAllowance() internal pure override returns (bool) { return false; }
}

interface IQuantumVerifier {
    function verify(address blob, bytes calldata message, bytes calldata signature) external view returns (bool);
}

/// Draft direct-wallet extension. Enrollment leaves balances at the holder's original address.
contract DirectWalletToken is FixedSupplyToken {
    address public immutable quantumFactory;
    mapping(address holder => address account) public quantumAccount;

    event QuantumAccountLinked(address indexed holder, address indexed account);
    error QuantumAuthorizationRequired();

    constructor(string memory name_, string memory symbol_, address recipient, uint256 supply, address factory_)
        FixedSupplyToken(name_, symbol_, recipient, supply)
    {
        if (factory_.code.length == 0) revert InvalidAddress();
        quantumFactory = factory_;
    }

    function linkQuantumAccount(address holder, address account) external {
        if (msg.sender != quantumFactory || quantumAccount[holder] != address(0)) revert QuantumAuthorizationRequired();
        quantumAccount[holder] = account;
        emit QuantumAccountLinked(holder, account);
    }

    function approve(address spender, uint256 amount) public override returns (bool) {
        if (quantumAccount[msg.sender] != address(0)) revert QuantumAuthorizationRequired();
        return super.approve(spender, amount);
    }

    function allowance(address holder, address spender) public view override returns (uint256) {
        address account = quantumAccount[holder];
        if (account != address(0) && spender != account) return 0;
        return super.allowance(holder, spender);
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (amount != 0 && quantumAccount[msg.sender] != address(0)) revert QuantumAuthorizationRequired();
        return super.transfer(to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) public override returns (bool) {
        address account = quantumAccount[from];
        if (amount != 0 && account != address(0) && msg.sender != account) revert QuantumAuthorizationRequired();
        return super.transferFrom(from, to, amount);
    }

    function approveFromQuantumAccount(address holder, uint256 amount) external {
        _requireAccount(holder);
        _approve(holder, msg.sender, amount);
    }

    function transferFromQuantumAccount(address holder, address recipient, uint256 amount) external {
        _requireAccount(holder);
        _transfer(holder, recipient, amount);
    }

    function _requireAccount(address holder) private view {
        if (quantumAccount[holder] != msg.sender) revert QuantumAuthorizationRequired();
    }
}

interface IV3SwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// A holder's account for one input token and the factory's fixed SwapRouter02.
contract QuantumTokenAccount is EIP712, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct SwapApproval {
        address executor;
        address tokenOut;
        address recipient;
        uint24 fee;
        uint256 allowance;
        uint256 minOutPerTokenIn;
        uint256 expiry;
    }

    struct ExactSwap {
        address tokenIn;
        address tokenOut;
        address recipient;
        uint24 fee;
        uint256 amountIn;
        uint256 minAmountOut;
        uint256 deadline;
    }

    bytes32 private constant SEND_TYPEHASH =
        keccak256("Send(address recipient,uint256 amount,uint256 nonce,uint256 deadline)");
    bytes32 private constant SWAP_APPROVAL_TYPEHASH = keccak256(
        "SwapApproval(address executor,address tokenOut,address recipient,uint24 fee,uint256 allowance,uint256 minOutPerTokenIn,uint256 expiry,uint256 nonce,uint256 deadline)"
    );
    bytes32 private constant REVOKE_TYPEHASH = keccak256("Revoke(uint256 nonce,uint256 deadline)");
    bytes32 private constant EXACT_SWAP_TYPEHASH = keccak256(
        "ExactSwap(address tokenIn,address tokenOut,address recipient,uint24 fee,uint256 amountIn,uint256 minAmountOut,uint256 deadline,uint256 nonce)"
    );
    uint256 private constant RATE_SCALE = 1e18;

    IERC20 public immutable token;
    IV3SwapRouter public immutable router;
    IQuantumVerifier public immutable verifier;
    address public immutable keyBlob;
    address public immutable directHolder;
    address public immutable owner;
    uint256 public nonce;
    mapping(IERC20 asset => SwapApproval) private approvals;
    mapping(IERC20 asset => uint256) private remaining;

    error InvalidAuthorization();
    error InvalidSwap();
    event SwapExecuted(
        address indexed tokenIn, address indexed tokenOut, address indexed recipient, uint256 amountIn, uint256 amountOut
    );

    constructor(IERC20 token_, IV3SwapRouter router_, IQuantumVerifier verifier_, address keyBlob_, address owner_, bool direct)
        EIP712("ERC-20Q Account", "1")
    {
        token = token_;
        router = router_;
        verifier = verifier_;
        keyBlob = keyBlob_;
        owner = owner_;
        directHolder = direct ? owner_ : address(0);
    }

    function exactSwapDigest(ExactSwap calldata trade) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(EXACT_SWAP_TYPEHASH, trade, nonce)));
    }

    function exactSwapWithQuantum(ExactSwap calldata trade, bytes calldata proof)
        external nonReentrant returns (uint256)
    {
        if (msg.sender != owner || trade.recipient == address(0) || trade.amountIn == 0 ||
            trade.minAmountOut == 0 || trade.tokenIn.code.length == 0 || trade.tokenOut.code.length == 0 ||
            trade.tokenIn == trade.tokenOut || (directHolder != address(0) && trade.tokenIn != address(token))) {
            revert InvalidSwap();
        }
        _authorize(exactSwapDigest(trade), trade.deadline, proof);
        return _executeSwap(trade, true);
    }

    function swapApproval() external view returns (SwapApproval memory) { return approvals[token]; }
    function remainingAllowance() external view returns (uint256) { return remaining[token]; }
    function assetApproval(IERC20 asset) external view returns (SwapApproval memory, uint256) {
        return (approvals[asset], remaining[asset]);
    }

    function vaultActionDigest(IERC20 asset, bytes32 action, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            keccak256("VaultAction(address asset,bytes32 action,uint256 nonce,uint256 deadline)"),
            asset, action, nonce, deadline
        )));
    }

    function sendVaultAsset(IERC20 asset, address recipient, uint256 amount, uint256 deadline, bytes calldata proof)
        external nonReentrant
    {
        _requireVaultAsset(asset);
        if (recipient == address(0)) revert InvalidAuthorization();
        _authorize(vaultActionDigest(asset, keccak256(abi.encode("send", recipient, amount)), deadline), deadline, proof);
        asset.safeTransfer(recipient, amount);
    }

    function authorizeVaultSwaps(IERC20 asset, SwapApproval calldata approval, uint256 deadline, bytes calldata proof)
        external nonReentrant
    {
        _requireVaultAsset(asset);
        _checkApproval(asset, approval);
        _authorize(vaultActionDigest(asset, keccak256(abi.encode("approve", approval)), deadline), deadline, proof);
        _recordApproval(asset, approval);
    }

    function revokeVaultSwaps(IERC20 asset, uint256 deadline, bytes calldata proof) external nonReentrant {
        _requireVaultAsset(asset);
        _authorize(vaultActionDigest(asset, keccak256(abi.encode("revoke")), deadline), deadline, proof);
        _clearApproval(asset);
    }

    function swapVaultAsset(IERC20 asset, uint256 amountIn, uint256 minAmountOut)
        external nonReentrant returns (uint256)
    {
        _requireVaultAsset(asset);
        return _swap(asset, amountIn, minAmountOut);
    }

    function clearExpiredVaultApproval(IERC20 asset) external nonReentrant {
        _requireVaultAsset(asset);
        _clearExpiredApproval(asset);
    }

    function _requireVaultAsset(IERC20 asset) private view {
        if (directHolder != address(0) || address(asset).code.length == 0) revert InvalidAuthorization();
    }

    function sendDigest(address recipient, uint256 amount, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(SEND_TYPEHASH, recipient, amount, nonce, deadline)));
    }

    function approvalDigest(SwapApproval calldata approval, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(SWAP_APPROVAL_TYPEHASH, approval, nonce, deadline)));
    }

    function revokeDigest(uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(REVOKE_TYPEHASH, nonce, deadline)));
    }

    function send(address recipient, uint256 amount, uint256 deadline, bytes calldata proof) external nonReentrant {
        if (recipient == address(0)) revert InvalidAuthorization();
        _authorize(sendDigest(recipient, amount, deadline), deadline, proof);
        if (directHolder == address(0)) token.safeTransfer(recipient, amount);
        else DirectWalletToken(address(token)).transferFromQuantumAccount(directHolder, recipient, amount);
    }

    function authorizeSwaps(SwapApproval calldata approval, uint256 deadline, bytes calldata proof)
        external nonReentrant
    {
        _checkApproval(token, approval);
        _authorize(approvalDigest(approval, deadline), deadline, proof);
        _recordApproval(token, approval);
    }

    function _checkApproval(IERC20 asset, SwapApproval calldata approval) private view {
        if (
            approval.executor == address(0) || approval.tokenOut.code.length == 0 ||
            approval.tokenOut == address(asset) || approval.recipient == address(0) ||
            approval.allowance == 0 || approval.minOutPerTokenIn == 0 || approval.expiry <= block.timestamp
        ) revert InvalidSwap();
    }

    function _recordApproval(IERC20 asset, SwapApproval calldata approval) private {
        approvals[asset] = approval;
        remaining[asset] = approval.allowance;
        _setAllowance(asset, approval.allowance);
    }

    function swap(uint256 amountIn, uint256 minAmountOut) external nonReentrant returns (uint256) {
        return _swap(token, amountIn, minAmountOut);
    }

    function _swap(IERC20 asset, uint256 amountIn, uint256 minAmountOut) private returns (uint256 amountOut) {
        SwapApproval memory approval = approvals[asset];
        uint256 budget = remaining[asset];
        if (
            msg.sender != approval.executor || block.timestamp >= approval.expiry ||
            amountIn == 0 || amountIn > budget
        ) {
            revert InvalidSwap();
        }

        // Price is output base units per input base unit, scaled by 1e18.
        uint256 floor = Math.mulDiv(amountIn, approval.minOutPerTokenIn, RATE_SCALE, Math.Rounding.Ceil);
        uint256 minimum = Math.max(floor, minAmountOut);
        if (budget != type(uint256).max) remaining[asset] = budget - amountIn;
        return _executeSwap(ExactSwap(address(asset), approval.tokenOut, approval.recipient, approval.fee,
            amountIn, minimum, approval.expiry), false);
    }

    function _executeSwap(ExactSwap memory trade, bool singleUse) private returns (uint256 amountOut) {
        IERC20 asset = IERC20(trade.tokenIn);
        IERC20 outputToken = IERC20(trade.tokenOut);
        address payer = directHolder == address(0) ? address(this) : directHolder;
        uint256 balance = asset.balanceOf(payer);
        uint256 recipientBalance = outputToken.balanceOf(trade.recipient);
        if (trade.amountIn > balance) revert InvalidSwap();
        uint256 accountBalance;
        uint256 priorAllowance;
        if (directHolder != address(0)) {
            accountBalance = asset.balanceOf(address(this));
            if (singleUse) DirectWalletToken(trade.tokenIn).transferFromQuantumAccount(payer, address(this), trade.amountIn);
            else asset.safeTransferFrom(payer, address(this), trade.amountIn);
            asset.forceApprove(address(router), trade.amountIn);
        } else if (singleUse) {
            priorAllowance = asset.allowance(address(this), address(router));
            asset.forceApprove(address(router), trade.amountIn);
        }
        router.exactInputSingle(IV3SwapRouter.ExactInputSingleParams({
            tokenIn: trade.tokenIn,
            tokenOut: trade.tokenOut,
            fee: trade.fee,
            recipient: trade.recipient,
            amountIn: trade.amountIn,
            amountOutMinimum: trade.minAmountOut,
            sqrtPriceLimitX96: 0
        }));
        if (directHolder != address(0)) {
            asset.forceApprove(address(router), 0);
            if (asset.balanceOf(address(this)) != accountBalance) revert InvalidSwap();
        } else if (singleUse) asset.forceApprove(address(router), priorAllowance);
        if (asset.balanceOf(payer) != balance - trade.amountIn) revert InvalidSwap();
        uint256 receivedBalance = outputToken.balanceOf(trade.recipient);
        if (receivedBalance < recipientBalance || receivedBalance - recipientBalance < trade.minAmountOut) revert InvalidSwap();
        amountOut = receivedBalance - recipientBalance;
        emit SwapExecuted(trade.tokenIn, trade.tokenOut, trade.recipient, trade.amountIn, amountOut);
    }

    function revokeSwaps(uint256 deadline, bytes calldata proof) external nonReentrant {
        _authorize(revokeDigest(deadline), deadline, proof);
        _clearApproval(token);
    }

    function clearExpiredApproval() external nonReentrant {
        _clearExpiredApproval(token);
    }

    function _clearExpiredApproval(IERC20 asset) private {
        uint256 expiry = approvals[asset].expiry;
        if (expiry == 0 || block.timestamp < expiry) revert InvalidSwap();
        _clearApproval(asset);
    }

    function _clearApproval(IERC20 asset) private {
        delete approvals[asset];
        delete remaining[asset];
        _setAllowance(asset, 0);
    }

    function _setAllowance(IERC20 asset, uint256 amount) private {
        if (directHolder == address(0)) asset.forceApprove(address(router), amount);
        else DirectWalletToken(address(asset)).approveFromQuantumAccount(directHolder, amount);
    }

    function _authorize(bytes32 digest, uint256 deadline, bytes calldata proof) private {
        if (block.timestamp > deadline || proof.length != 2420 ||
            !verifier.verify(keyBlob, abi.encodePacked(digest), proof)) revert InvalidAuthorization();
        ++nonce;
    }
}

contract QuantumAccountFactory {
    IV3SwapRouter public immutable router;
    IQuantumVerifier public immutable verifier;
    mapping(address holder => mapping(address token => QuantumTokenAccount)) public accountOf;

    mapping(address holder => QuantumTokenAccount vault) public vaultOf;

    error InvalidAccount();
    error InvalidKey();

    constructor(IV3SwapRouter router_, IQuantumVerifier verifier_) {
        router = router_;
        verifier = verifier_;
    }

    function create(IERC20 token, address keyBlob, bytes calldata proof) external returns (QuantumTokenAccount account) {
        if (address(vaultOf[msg.sender]) != address(0)) revert InvalidAccount();
        account = _create(token, keyBlob, false, proof);
        vaultOf[msg.sender] = account;
    }

    function createDirect(IERC20 token, address keyBlob, bytes calldata proof)
        external returns (QuantumTokenAccount account)
    {
        if (DirectWalletToken(address(token)).quantumFactory() != address(this)) revert InvalidAccount();
        account = _create(token, keyBlob, true, proof);
        DirectWalletToken(address(token)).linkQuantumAccount(msg.sender, address(account));
    }

    function _create(IERC20 token, address keyBlob, bool direct, bytes calldata proof)
        private returns (QuantumTokenAccount account)
    {
        if ((direct && address(accountOf[msg.sender][address(token)]) != address(0)) ||
            address(token).code.length == 0) revert InvalidAccount();

        // The holder chooses the key. The test prepares and independently verifies its canonical
        // blob. Length and possession alone do not certify arbitrary third-party key blobs.
        if (keyBlob.code.length != 20545 || proof.length != 2420 ||
            !verifier.verify(keyBlob, abi.encodePacked(enrollmentDigest(msg.sender, token, keyBlob, direct)), proof)) {
            revert InvalidKey();
        }

        account = new QuantumTokenAccount(token, router, verifier, keyBlob, msg.sender, direct);
        if (direct) accountOf[msg.sender][address(token)] = account;
    }

    function enrollmentDigest(address holder, IERC20 token, address keyBlob, bool direct) public view returns (bytes32) {
        return keccak256(abi.encode("ERC-20Q enrollment", block.chainid, address(this), holder, token, keyBlob, direct));
    }
}
