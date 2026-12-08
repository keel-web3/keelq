// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Verifier, Registry, Market} from "./Custody.sol";
import {MarketplaceCustody} from "./MarketplaceCustody.sol";
import {VaultPublicKey} from "./BrowserMarketplaceVault.sol";
import {HashVaultPublicKey} from "./HashBrowserMarketplaceVault.sol";

interface UnifiedV3Router {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external returns (uint256 amountOut);
}

interface ZeroExAllowanceHolder {
    function exec(address operator,address token,uint256 amount,address payable target,bytes calldata data)
        external payable returns (bytes memory);
}

interface ZeroExRegistry {
    function ownerOf(uint256 feature) external view returns (address);
    function prev(uint128 feature) external view returns (address);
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

contract UnifiedMarketplaceVault is MarketplaceCustody, IERC1155Receiver {
    using SafeERC20 for IERC20;

    address public immutable creator;
    UnifiedV3Router public immutable router;
    uint256 private immutable proofLength;
    UnifiedSwapModule private immutable swapModule;

    event SwapExecuted(address indexed tokenIn, address indexed tokenOut, address indexed recipient,
        uint256 amountIn, uint256 amountOut);

    constructor(address owner, Verifier verifier_, Registry registry_, Market market_, address key,
        UnifiedV3Router router_, UnifiedSwapModule swapModule_, uint256 proofLength_)
        MarketplaceCustody(verifier_, registry_, market_, key)
    {
        creator = owner;
        router = router_;
        proofLength = proofLength_;
        swapModule = swapModule_;
    }

    function _signatureLength() internal view override returns (uint256) {
        return proofLength;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC165).interfaceId || interfaceId == type(IERC1155Receiver).interfaceId;
    }

    function onERC1155Received(address,address,uint256,uint256,bytes calldata) external pure returns (bytes4) {
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address,address,uint256[] calldata,uint256[] calldata,bytes calldata)
        external pure returns (bytes4)
    {
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    function moveERC20(IERC20 token, address recipient, uint256 amount, uint256 deadline, bytes calldata proof)
        external guarded
    {
        if (recipient == address(0) || recipient == address(this) || amount == 0) revert Invalid();
        _authorize(keccak256(abi.encode("moveERC20", token, recipient, amount)), deadline, proof);
        token.safeTransfer(recipient, amount);
    }

    function moveERC1155(IERC1155 token, address recipient, uint256[] calldata ids, uint256[] calldata amounts,
        uint256 deadline, bytes calldata proof) external guarded
    {
        if (recipient == address(0) || recipient == address(this) || ids.length == 0 || ids.length != amounts.length)
            revert Invalid();
        _authorize(keccak256(abi.encode("moveERC1155", token, recipient, ids, amounts)), deadline, proof);
        token.safeBatchTransferFrom(address(this), recipient, ids, amounts, "");
    }

    function exactSwapDigest(ExactSwap calldata trade) external view returns (bytes32) {
        return actionDigest(_swapAction(trade), nonce, trade.deadline);
    }

    function exactSwapWithQuantum(ExactSwap calldata trade, bytes calldata proof)
        external guarded returns (uint256 amountOut)
    {
        return _executeSwap(trade, address(0), "", proof);
    }

    function openSeaSwapDigest(ExactSwap calldata trade, address settler, bytes calldata data)
        external view returns (bytes32)
    {
        return actionDigest(_openSeaSwapAction(trade, settler, data), nonce, trade.deadline);
    }

    function openSeaSwapWithQuantum(ExactSwap calldata trade, address settler, bytes calldata data, bytes calldata proof)
        external guarded returns (uint256)
    {
        if (settler == address(0)) revert Invalid();
        return _executeSwap(trade, settler, data, proof);
    }

    function _executeSwap(ExactSwap calldata trade, address settler, bytes memory data, bytes calldata proof)
        private returns (uint256 amountOut)
    {
        _authorize(settler == address(0) ? _swapAction(trade) : _openSeaSwapAction(trade, settler, data),
            trade.deadline, proof);
        (bool ok, bytes memory result) = address(swapModule).delegatecall(
            abi.encodeCall(UnifiedSwapModule.execute, (trade, settler, data))
        );
        if (!ok) revert Invalid();
        amountOut = abi.decode(result, (uint256));
        emit SwapExecuted(trade.tokenIn, trade.tokenOut, trade.recipient, trade.amountIn, amountOut);
    }

    function _openSeaSwapAction(ExactSwap calldata trade, address settler, bytes memory data) private pure returns (bytes32) {
        return keccak256(abi.encode("unifiedVaultOpenSeaSwap", trade, settler, keccak256(data)));
    }

    function _swapAction(ExactSwap calldata trade) private pure returns (bytes32) {
        return keccak256(abi.encode("unifiedVaultSwap", trade));
    }
}

// The vault selects this immutable module at construction. It uses no storage
// and can set only an exact, temporary ERC-20 allowance to a known router.
contract UnifiedSwapModule {
    using SafeERC20 for IERC20;
    error InvalidSwap();
    ZeroExAllowanceHolder private constant ALLOWANCE_HOLDER =
        ZeroExAllowanceHolder(0x0000000000001fF3684f28c67538d4D072C22734);
    ZeroExRegistry private constant ZERO_EX_REGISTRY =
        ZeroExRegistry(0x00000000000004533Fe15556B1E086BB1A72cEae);

    UnifiedV3Router private immutable router;

    constructor(UnifiedV3Router router_) { router = router_; }

    function execute(ExactSwap calldata trade, address settler, bytes calldata data) external returns (uint256 amountOut) {
        if (trade.tokenIn == trade.tokenOut || trade.recipient == address(0) ||
            trade.amountIn == 0 || trade.minAmountOut == 0) revert InvalidSwap();

        bool zeroEx = settler != address(0);
        if (zeroEx) {
            address current = ZERO_EX_REGISTRY.ownerOf(2);
            if ((settler != current && settler != ZERO_EX_REGISTRY.prev(2)) ||
                data.length < 4 || bytes4(data[:4]) != 0x1fff991f || trade.recipient != address(this)) revert InvalidSwap();
        }

        IERC20 input = IERC20(trade.tokenIn);
        IERC20 output = IERC20(trade.tokenOut);
        uint256 inputBefore = input.balanceOf(address(this));
        uint256 outputBefore = output.balanceOf(trade.recipient);
        if (inputBefore < trade.amountIn) revert InvalidSwap();

        address spender = zeroEx ? address(ALLOWANCE_HOLDER) : address(router);
        input.forceApprove(spender, trade.amountIn);
        if (zeroEx) {
            ALLOWANCE_HOLDER.exec(settler, trade.tokenIn, trade.amountIn, payable(settler), data);
        } else {
            router.exactInputSingle(UnifiedV3Router.ExactInputSingleParams({
                tokenIn: trade.tokenIn, tokenOut: trade.tokenOut, fee: trade.fee, recipient: trade.recipient,
                amountIn: trade.amountIn, amountOutMinimum: trade.minAmountOut, sqrtPriceLimitX96: 0
            }));
        }
        input.forceApprove(spender, 0);
        if (input.balanceOf(address(this)) != inputBefore - trade.amountIn) revert InvalidSwap();
        amountOut = output.balanceOf(trade.recipient) - outputBefore;
        if (amountOut < trade.minAmountOut) revert InvalidSwap();
    }
}

contract UnifiedVaultDeployment {
    address private immutable factory = msg.sender;
    bool private used;

    function deploy(bytes calldata creationCode) external returns (address vault) {
        require(msg.sender == factory && !used);
        used = true;
        bytes memory code = creationCode;
        assembly ("memory-safe") {
            vault := create(0, add(code, 32), mload(code))
        }
        require(vault != address(0));
    }
}

contract UnifiedVaultCreationCode {
    constructor() {
        bytes memory code = abi.encodePacked(hex"00", type(UnifiedMarketplaceVault).creationCode);
        assembly ("memory-safe") {
            return(add(code, 32), mload(code))
        }
    }
}

contract UnifiedVaultFactory is Registry {
    Verifier public immutable latticeVerifier;
    Verifier public immutable hashVerifier;
    Market public immutable market;
    UnifiedV3Router public immutable router;
    address private immutable creationCodeStore;
    UnifiedSwapModule private immutable swapModule;
    mapping(address => bool) public protectedAccount;

    event VaultCreated(address indexed owner, address indexed vault, address indexed keyBlob, bool hashBased);

    constructor(Verifier lattice, Verifier hash, Market market_, UnifiedV3Router router_) {
        require(address(lattice).code.length != 0 && address(hash).code.length != 0 &&
            address(market_).code.length != 0 && address(router_).code.length != 0);
        latticeVerifier = lattice;
        hashVerifier = hash;
        creationCodeStore = address(new UnifiedVaultCreationCode());
        swapModule = new UnifiedSwapModule(router_);
        market = market_;
        router = router_;
    }

    function predictVault(address owner) public view returns (address) {
        address deployment = address(uint160(uint256(keccak256(abi.encodePacked(
            bytes1(0xff), address(this), _salt(owner), keccak256(type(UnifiedVaultDeployment).creationCode)
        )))));
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", deployment, hex"01")))));
    }

    function enrollmentDigest(address owner, bool hashBased, bytes32 materialHash) public view returns (bytes32) {
        return keccak256(abi.encode("KeelQ unified vault enrollment", block.chainid, address(this), owner,
            predictVault(owner), hashBased, materialHash));
    }

    function createVault(bool hashBased, bytes calldata keyMaterial, bytes calldata proof)
        external returns (address vault)
    {
        address predicted = predictVault(msg.sender);
        require(!protectedAccount[predicted]);
        Verifier selected = hashBased ? hashVerifier : latticeVerifier;
        uint256 length = hashBased ? 7856 : 2420;
        address key = hashBased ? address(new HashVaultPublicKey(keyMaterial)) : address(new VaultPublicKey(keyMaterial));
        require(proof.length == length && selected.verify(key,
            abi.encodePacked(enrollmentDigest(msg.sender, hashBased, keccak256(keyMaterial))), proof));

        UnifiedVaultDeployment deployment = new UnifiedVaultDeployment{salt:_salt(msg.sender)}();
        vault = deployment.deploy(abi.encodePacked(_vaultCreationCode(),
            abi.encode(msg.sender, selected, Registry(address(this)), market, key, router, swapModule, length)));
        require(vault == predicted);
        protectedAccount[vault] = true;
        emit VaultCreated(msg.sender, vault, key, hashBased);
    }

    function _vaultCreationCode() private view returns (bytes memory code) {
        address store = creationCodeStore;
        uint256 length = store.code.length - 1;
        code = new bytes(length);
        assembly ("memory-safe") {
            extcodecopy(store, add(code, 32), 1, length)
        }
    }

    function _salt(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }
}
