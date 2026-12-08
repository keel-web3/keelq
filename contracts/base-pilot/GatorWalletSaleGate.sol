// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {OrderStatusQuantumGate, IGatorApprovals, IOrderStatus, IQuantumGateVerifier} from "./OrderStatusQuantumGate.sol";

interface ILimitBreakPolicy {
    function getCollectionSecurityPolicy(address collection) external view returns (bool, bool, uint8, uint120, bool, uint16);
    function isAccountWhitelistedByCollection(address collection, address operator) external view returns (bool);
}

contract GatorWalletSaleGate is OrderStatusQuantumGate {
    ILimitBreakPolicy public immutable originalValidator;
    address public immutable router;
    uint120 public immutable policyList;

    constructor(
        IGatorApprovals nft, address owner, uint256 id, IOrderStatus market,
        IQuantumGateVerifier checker, address publicKey, ILimitBreakPolicy validator, address approvedRouter, uint120 list
    ) OrderStatusQuantumGate(nft, owner, id, market, checker, publicKey) {
        originalValidator = validator;
        router = approvedRouter;
        policyList = list;
        if (approvedRouter.code.length == 0 || !_routerAllowed()) revert TransferDenied();
    }

    function applyCollectionTransferPolicy(address operator, address from, address to) public view override {
        if (msg.sender != address(collection)) revert TransferDenied();
        // Keep the pilot seller out of the custody route while this gate is
        // installed. A token sold through the sole allowed seller-to-buyer
        // transition cannot return to that seller with a filled seal.
        if (operator == router && from != seller && to != seller && _routerAllowed()) return;
        super.applyCollectionTransferPolicy(operator, from, to);
    }

    function _acceptOrder(IOrderStatus.Components calldata order) internal pure override returns (bool) {
        return (order.orderType == 0 && order.zone == address(0)) || super._acceptOrder(order);
    }

    function _routerAllowed() private view returns (bool) {
        (bool disabled, bool wildcard, uint8 level, uint120 list, bool freezing, uint16 tokenType) =
            originalValidator.getCollectionSecurityPolicy(address(collection));
        return !disabled && wildcard && level == 4 && list == policyList && !freezing && tokenType == 0
            && originalValidator.isAccountWhitelistedByCollection(address(collection), router);
    }
}
