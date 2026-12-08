// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Verifier} from "./Custody.sol";
import {UnifiedV3Router, ZeroExAllowanceHolder, ZeroExRegistry} from "./UnifiedMarketplaceVault.sol";

interface NativeSwapVault {
    function verifier() external view returns (Verifier);
    function keyBlob() external view returns (address);
    function nonce() external view returns (uint256);
    function payout(address payable recipient,uint256 amount,uint256 deadline,bytes calldata proof) external;
    function moveERC20(IERC20 token,address recipient,uint256 amount,uint256 deadline,bytes calldata proof) external;
}

interface WrappedVaultETH is IERC20 {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

contract NativeVaultSwap {
    using SafeERC20 for IERC20;

    struct Trade {
        address token;
        uint256 amountIn;
        uint256 minimumOut;
        uint256 deadline;
        uint24 fee;
        bool ethIn;
        address settler;
    }

    ZeroExAllowanceHolder private constant HOLDER =
        ZeroExAllowanceHolder(0x0000000000001fF3684f28c67538d4D072C22734);
    ZeroExRegistry private constant SETTLERS =
        ZeroExRegistry(0x00000000000004533Fe15556B1E086BB1A72cEae);
    bytes32 private constant AUTHORIZATION = keccak256(
        "NativeVaultSwap(uint256 chainId,address executor,address vault,uint256 nonce,address token,uint256 amountIn,uint256 minimumOut,uint256 deadline,uint24 fee,bool ethIn,address settler,bytes32 quoteHash)"
    );

    NativeSwapVault public immutable vault;
    WrappedVaultETH public immutable weth;
    UnifiedV3Router public immutable router;
    bool transient private entered;

    error InvalidSwap();
    event NativeSwapSettled(address indexed token,bool indexed ethIn,uint256 amountIn,uint256 amountOut);

    constructor(NativeSwapVault vault_, WrappedVaultETH weth_, UnifiedV3Router router_) {
        vault = vault_;
        weth = weth_;
        router = router_;
    }

    receive() external payable {
        if (msg.sender != address(vault) && msg.sender != address(weth)) revert InvalidSwap();
    }

    modifier guarded() {
        if (entered) revert InvalidSwap();
        entered = true;
        _;
        entered = false;
    }

    function swapDigest(Trade calldata trade, bytes calldata quote, uint256 sequence) public view returns (bytes32) {
        return keccak256(abi.encode(AUTHORIZATION, block.chainid, address(this), address(vault), sequence,
            trade.token, trade.amountIn, trade.minimumOut, trade.deadline, trade.fee, trade.ethIn, trade.settler,
            keccak256(quote)));
    }

    function execute(Trade calldata trade, bytes calldata quote, bytes calldata fundingProof, bytes calldata swapProof)
        external guarded returns (uint256 amountOut)
    {
        if (trade.token.code.length == 0 || trade.token == address(weth) || trade.amountIn == 0 ||
            trade.minimumOut == 0 || block.timestamp > trade.deadline ||
            !vault.verifier().verify(vault.keyBlob(), abi.encodePacked(swapDigest(trade, quote, vault.nonce())), swapProof))
            revert InvalidSwap();

        IERC20 input = trade.ethIn ? IERC20(address(weth)) : IERC20(trade.token);
        IERC20 output = trade.ethIn ? IERC20(trade.token) : IERC20(address(weth));
        uint256 initialInput = input.balanceOf(address(this));
        uint256 initialOutput = output.balanceOf(address(this));

        if (trade.ethIn) {
            vault.payout(payable(address(this)), trade.amountIn, trade.deadline, fundingProof);
            weth.deposit{value:trade.amountIn}();
        } else {
            vault.moveERC20(input, address(this), trade.amountIn, trade.deadline, fundingProof);
        }
        if (input.balanceOf(address(this)) != initialInput + trade.amountIn) revert InvalidSwap();

        _swap(trade, quote, input, output);
        if (input.balanceOf(address(this)) != initialInput) revert InvalidSwap();
        amountOut = output.balanceOf(address(this)) - initialOutput;
        if (amountOut < trade.minimumOut) revert InvalidSwap();
        if (trade.ethIn) {
            uint256 vaultBefore = output.balanceOf(address(vault));
            output.safeTransfer(address(vault), amountOut);
            if (output.balanceOf(address(vault)) - vaultBefore != amountOut) revert InvalidSwap();
        } else {
            weth.withdraw(amountOut);
            _sendETH(amountOut);
        }
        emit NativeSwapSettled(trade.token, trade.ethIn, trade.amountIn, amountOut);
    }

    function _swap(Trade calldata trade, bytes calldata quote, IERC20 input, IERC20 output) private {
        if (trade.settler == address(0)) {
            if (quote.length != 0) revert InvalidSwap();
            input.forceApprove(address(router), trade.amountIn);
            router.exactInputSingle(UnifiedV3Router.ExactInputSingleParams({
                tokenIn:address(input),tokenOut:address(output),fee:trade.fee,recipient:address(this),
                amountIn:trade.amountIn,amountOutMinimum:trade.minimumOut,sqrtPriceLimitX96:0
            }));
            input.forceApprove(address(router), 0);
        } else {
            address current = SETTLERS.ownerOf(2);
            if ((trade.settler != current && trade.settler != SETTLERS.prev(2)) ||
                trade.fee != 0 || quote.length < 4 || bytes4(quote[:4]) != 0x1fff991f) revert InvalidSwap();
            input.forceApprove(address(HOLDER), trade.amountIn);
            HOLDER.exec(trade.settler,address(input),trade.amountIn,payable(trade.settler),quote);
            input.forceApprove(address(HOLDER), 0);
        }
    }

    // Anyone can recover an accidental deposit. It always goes back to the vault.
    function returnStranded(address token) external guarded {
        if (token == address(0)) _sendETH(address(this).balance);
        else IERC20(token).safeTransfer(address(vault), IERC20(token).balanceOf(address(this)));
    }

    function _sendETH(uint256 amount) private {
        (bool ok,) = payable(address(vault)).call{value:amount}("");
        if (!ok) revert InvalidSwap();
    }
}

contract NativeVaultSwapFactory {
    WrappedVaultETH public immutable weth;
    UnifiedV3Router public immutable router;

    constructor(WrappedVaultETH weth_, UnifiedV3Router router_) {
        require(address(weth_).code.length != 0 && address(router_).code.length != 0);
        weth = weth_;
        router = router_;
    }

    function predict(address vault) public view returns (address) {
        bytes32 hash = keccak256(abi.encodePacked(type(NativeVaultSwap).creationCode, abi.encode(vault, weth, router)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff),address(this),_salt(vault),hash)))));
    }

    function ensure(address vault) public returns (NativeVaultSwap adapter) {
        address predicted = predict(vault);
        if (predicted.code.length != 0) return NativeVaultSwap(payable(predicted));
        require(vault.code.length != 0);
        adapter = new NativeVaultSwap{salt:_salt(vault)}(NativeSwapVault(vault), weth, router);
    }

    function execute(address vault, NativeVaultSwap.Trade calldata trade, bytes calldata quote,
        bytes calldata fundingProof, bytes calldata swapProof) external returns (uint256)
    {
        return ensure(vault).execute(trade, quote, fundingProof, swapProof);
    }

    function _salt(address vault) private pure returns (bytes32) {
        return bytes32(uint256(uint160(vault)));
    }
}
