// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

interface IQuantumVerifier {
    function verify(address key, bytes calldata digest, bytes calldata proof) external view returns (bool);
}
interface IQuantumKeySource {
    function keyBlob() external view returns (address);
}
interface IQuantumKeyRegistry {
    function verifier() external view returns (IQuantumVerifier);
    function protectedAccount(address source) external view returns (bool);
}
interface IQuantumSeaport {
    struct Item {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
    }
    struct Payment {
        uint8 itemType;
        address token;
        uint256 identifierOrCriteria;
        uint256 startAmount;
        uint256 endAmount;
        address recipient;
    }
    struct Order {
        address offerer;
        address zone;
        Item[] offer;
        Payment[] consideration;
        uint8 orderType;
        uint256 startTime;
        uint256 endTime;
        bytes32 zoneHash;
        uint256 salt;
        bytes32 conduitKey;
        uint256 counter;
    }
    function getCounter(address owner) external view returns (uint256);
    function getOrderHash(Order calldata order) external view returns (bytes32);
    function getOrderStatus(bytes32 hash) external view returns (bool, bool, uint256, uint256);
}

/// @notice ERC-721 with mandatory quantum transfer authorization while quantum mode is on.
contract ERC721QStrict is ERC721, EIP712 {
    error UnauthorizedAdmin();
    error QuantumProofRequired();
    error InvalidPolicy();
    error InvalidOrder();

    bytes32 private constant ADMIN_ACTION = keccak256(
        "AdminAction(address admin,bytes4 selector,bytes32 argumentsHash,uint256 nonce,uint256 epoch,uint256 deadline)"
    );
    bytes32 private constant GRANT = keccak256(
        "Grant(address owner,address operator,bool collectionWide,uint256 tokenId,uint256 moveNonce,uint256 nonce,uint256 epoch,uint256 operatorRevision,uint256 deadline)"
    );
    bytes32 private constant MOVE = keccak256(
        "Move(address owner,address operator,address destination,uint256 tokenId,uint256 nonce,uint256 epoch,uint256 operatorRevision,uint256 deadline)"
    );
    bytes32 private constant ACTIVATE = keccak256("Activate(address wallet,address source,address key,uint256 deadline)");
    bytes32 private constant LIST = keccak256(
        "MarketplaceOrder(address owner,uint256 tokenId,bytes32 orderHash,uint256 moveNonce,uint256 nonce,uint256 epoch,uint256 operatorRevision)"
    );

    struct EpochApproval {
        address operator;
        uint256 epoch;
        uint256 revision;
    }

    struct OperatorApproval {
        uint256 epoch;
        uint256 revision;
    }

    struct MarketOrder {
        bytes32 orderHash;
        uint256 endTime;
        uint256 epoch;
    }

    IQuantumKeyRegistry public immutable keyRegistry;
    IQuantumVerifier public immutable verifier;
    IQuantumSeaport public immutable seaport;
    address public immutable conduit;
    bytes32 public immutable conduitKey;
    address public immutable signedZone;
    address public admin;
    address public adminKey;
    bool public quantumEnabled = true;
    bool public listingSealRequired = true;
    uint256 public policyEpoch = 1;
    uint256 public adminNonce;
    string private metadataBase;
    string public contractURI;
    mapping(address => address) public keyOf;
    mapping(address => uint256) public approvalNonce;
    mapping(uint256 => uint256) public moveNonce;
    mapping(uint256 => EpochApproval) private tokenApprovals;
    mapping(address => mapping(address => OperatorApproval)) private operatorApprovals;
    mapping(address => bool) public blockedOperators;
    mapping(address => uint256) public operatorRevision;
    mapping(uint256 => MarketOrder) private orders;

    event QuantumModeChanged(bool enabled, uint256 indexed epoch);
    event ListingSealRequirementChanged(bool required, uint256 indexed epoch);
    event OperatorPolicyChanged(address indexed operator, bool blocked, uint256 revision);
    event AdminChanged(address indexed admin, address indexed quantumKey);
    event MetadataChanged();
    event WalletActivated(address indexed wallet, address indexed keyBlob);
    event MarketplaceOrderSealed(uint256 indexed tokenId, bytes32 indexed orderHash, address indexed holder);

    constructor(
        string memory name_, string memory symbol_, IQuantumKeyRegistry registry, address firstAdmin, address adminSource,
        IQuantumSeaport market, address settlementConduit, bytes32 settlementConduitKey, address settlementZone
    ) ERC721(name_, symbol_) EIP712("KeelQ Strict ERC721", "1") {
        if (
            firstAdmin == address(0) || address(registry).code.length == 0 || address(market).code.length == 0 ||
            settlementConduit.code.length == 0 || settlementConduitKey == bytes32(0) || settlementZone.code.length == 0
        ) revert InvalidPolicy();
        keyRegistry = registry;
        verifier = registry.verifier();
        seaport = market;
        conduit = settlementConduit;
        conduitKey = settlementConduitKey;
        signedZone = settlementZone;
        admin = firstAdmin;
        adminKey = _registeredKey(adminSource);
        emit AdminChanged(admin, adminKey);
    }

    function requiresQuantumForAdmin(bytes4 selector) external view returns (bool) {
        return quantumEnabled && (
            selector == this.setQuantumMode.selector || selector == this.setAdmin.selector ||
            selector == this.setBaseURI.selector || selector == this.setContractURI.selector ||
            selector == this.mint.selector || selector == this.setListingSealRequired.selector ||
            selector == this.setOperatorBlocked.selector
        );
    }

    function adminDigest(bytes4 selector, bytes32 argumentsHash, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            ADMIN_ACTION, admin, selector, argumentsHash, adminNonce, policyEpoch, deadline
        )));
    }

    function _admin(bytes32 argumentsHash, uint256 deadline, bytes calldata proof) private {
        if (msg.sender != admin) revert UnauthorizedAdmin();
        if (quantumEnabled) _verify(adminKey, adminDigest(msg.sig, argumentsHash, deadline), deadline, proof);
        ++adminNonce;
    }

    function setQuantumMode(bool enabled, uint256 deadline, bytes calldata proof) external {
        _admin(keccak256(abi.encode(enabled)), deadline, proof);
        if (enabled == quantumEnabled) revert InvalidPolicy();
        quantumEnabled = enabled;
        if (enabled) listingSealRequired = true;
        // No approval, listing, or outstanding proof can cross a policy change.
        ++policyEpoch;
        emit QuantumModeChanged(enabled, policyEpoch);
    }

    function setListingSealRequired(bool required, uint256 deadline, bytes calldata proof) external {
        if (!quantumEnabled || required == listingSealRequired) revert InvalidPolicy();
        _admin(keccak256(abi.encode(required)), deadline, proof);
        listingSealRequired = required;
        ++policyEpoch;
        emit ListingSealRequirementChanged(required, policyEpoch);
    }

    function setOperatorBlocked(address operator, bool blocked, uint256 deadline, bytes calldata proof) external {
        if (!quantumEnabled || operator == address(0) || blockedOperators[operator] == blocked) revert InvalidPolicy();
        _admin(keccak256(abi.encode(operator, blocked)), deadline, proof);
        blockedOperators[operator] = blocked;
        emit OperatorPolicyChanged(operator, blocked, ++operatorRevision[operator]);
    }

    function setAdmin(address next, address nextSource, uint256 deadline, bytes calldata proof) external {
        _admin(keccak256(abi.encode(next, nextSource)), deadline, proof);
        if (next == address(0)) revert InvalidPolicy();
        admin = next;
        adminKey = _registeredKey(nextSource);
        emit AdminChanged(admin, adminKey);
    }

    function setBaseURI(string calldata uri, uint256 deadline, bytes calldata proof) external {
        _admin(keccak256(abi.encode(uri)), deadline, proof);
        metadataBase = uri;
        emit MetadataChanged();
    }

    function setContractURI(string calldata uri, uint256 deadline, bytes calldata proof) external {
        _admin(keccak256(abi.encode(uri)), deadline, proof);
        contractURI = uri;
        emit MetadataChanged();
    }

    function mint(address recipient, uint256 tokenId, uint256 deadline, bytes calldata proof) external {
        _admin(keccak256(abi.encode(recipient, tokenId)), deadline, proof);
        _safeMint(recipient, tokenId);
    }

    function _baseURI() internal view override returns (string memory) { return metadataBase; }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        if (bytes(metadataBase).length != 0) return super.tokenURI(tokenId);
        return string.concat("data:application/json;base64,", Base64.encode(abi.encodePacked(
            '{"name":"KeelQ Strict ERC-721Q #', Strings.toString(tokenId),
            '","description":"KeelQ pilot with quantum authorization for every protected transfer."}'
        )));
    }

    function activationDigest(address owner, address source, address key, uint256 deadline) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(ACTIVATE, owner, source, key, deadline)));
    }

    function activate(address source, uint256 deadline, bytes calldata proof) external {
        if (!quantumEnabled || keyOf[msg.sender] != address(0)) revert InvalidPolicy();
        address key = _registeredKey(source);
        _verify(key, activationDigest(msg.sender, source, key, deadline), deadline, proof);
        keyOf[msg.sender] = key;
        emit WalletActivated(msg.sender, key);
    }

    function approvalDigest(address owner, address operator, bool all, uint256 tokenId, uint256 deadline)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(
            GRANT, owner, operator, all, tokenId, all ? 0 : moveNonce[tokenId], approvalNonce[owner], policyEpoch, operatorRevision[operator], deadline
        )));
    }

    function grantOperator(address operator, bool all, uint256 tokenId, uint256 deadline, bytes calldata proof) external {
        if (operator == address(0) || (all ? tokenId != 0 : ownerOf(tokenId) != msg.sender)) revert InvalidPolicy();
        if (quantumEnabled) _verify(keyOf[msg.sender], approvalDigest(msg.sender, operator, all, tokenId, deadline), deadline, proof);
        ++approvalNonce[msg.sender];
        if (all) {
            _setApprovalForAll(msg.sender, operator, true);
        } else {
            delete orders[tokenId];
            _approve(operator, tokenId, msg.sender);
        }
    }

    function approve(address operator, uint256 tokenId) public override {
        if (quantumEnabled && operator != address(0)) revert QuantumProofRequired();
        // Revocations also invalidate a previously signed grant or listing.
        ++approvalNonce[ownerOf(tokenId)];
        delete orders[tokenId];
        super.approve(operator, tokenId);
    }

    function setApprovalForAll(address operator, bool approved) public override {
        if (quantumEnabled && approved) revert QuantumProofRequired();
        ++approvalNonce[msg.sender];
        super.setApprovalForAll(operator, approved);
    }

    function moveDigest(address from, address to, address operator, uint256 tokenId, uint256 deadline)
        public view returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(
            MOVE, from, operator, to, tokenId, moveNonce[tokenId], policyEpoch, operatorRevision[operator], deadline
        )));
    }

    function moveWithQuantum(address from, address to, uint256 tokenId, uint256 deadline, bytes calldata proof) external {
        _checkAuthorized(ownerOf(tokenId), msg.sender, tokenId);
        if (quantumEnabled) _verify(keyOf[from], moveDigest(from, to, msg.sender, tokenId, deadline), deadline, proof);
        _safeTransfer(from, to, tokenId);
    }

    function marketplaceDigest(address owner, uint256 tokenId, bytes32 orderHash) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            LIST, owner, tokenId, orderHash, moveNonce[tokenId], approvalNonce[owner], policyEpoch, operatorRevision[conduit]
        )));
    }

    function marketplaceOrders(uint256 tokenId) external view returns (bytes32 orderHash, uint256 endTime) {
        MarketOrder storage order = orders[tokenId];
        return order.epoch == policyEpoch && _getApproved(tokenId) == conduit ? (order.orderHash, order.endTime) : (bytes32(0), 0);
    }

    function supportsOpenMarketplaceOrders() external pure returns (bool) {
        return true;
    }

    function sealMarketplaceOrder(IQuantumSeaport.Order calldata order, bytes calldata proof) external {
        bool open = order.orderType == 0 && order.zone == address(0);
        bool restricted = order.orderType == 2 && order.zone == signedZone;
        if (
            order.offerer != msg.sender || (!open && !restricted) ||
            order.conduitKey != conduitKey || order.counter != seaport.getCounter(msg.sender) ||
            order.endTime <= block.timestamp || order.startTime >= order.endTime ||
            order.offer.length != 1 || order.consideration.length == 0
        ) revert InvalidOrder();

        IQuantumSeaport.Item calldata item = order.offer[0];
        if (
            item.token != address(this) || item.itemType != 2 || item.startAmount != 1 ||
            item.endAmount != 1 || ownerOf(item.identifierOrCriteria) != msg.sender
        ) revert InvalidOrder();

        for (uint256 i; i < order.consideration.length; ++i) {
            IQuantumSeaport.Payment calldata payment = order.consideration[i];
            if (
                payment.itemType != 0 || payment.token != address(0) || payment.identifierOrCriteria != 0 ||
                payment.startAmount == 0 || payment.startAmount != payment.endAmount || payment.recipient == address(0)
            ) revert InvalidOrder();
        }
        uint256 tokenId = item.identifierOrCriteria;
        bytes32 hash = seaport.getOrderHash(order);
        if (quantumEnabled) _verify(keyOf[msg.sender], marketplaceDigest(msg.sender, tokenId, hash), order.endTime, proof);
        ++approvalNonce[msg.sender];
        orders[tokenId] = MarketOrder(hash, order.endTime, policyEpoch);
        _approve(conduit, tokenId, msg.sender);
        emit MarketplaceOrderSealed(tokenId, hash, msg.sender);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address previous) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && quantumEnabled && auth != address(0)) {
            // Stock ERC-721 calls can settle only through the configured Seaport conduit.
            // The explicit move entry point verifies its own transfer-specific proof.
            if (auth == from || (listingSealRequired && auth != conduit)) revert QuantumProofRequired();
        }
        if (from != address(0) && quantumEnabled && listingSealRequired && auth != address(0)) {
            MarketOrder storage order = orders[tokenId];
            if (order.epoch != policyEpoch || order.orderHash == bytes32(0)) revert QuantumProofRequired();
            if (to == address(0) || to == from || block.timestamp >= order.endTime || _getApproved(tokenId) != conduit) {
                revert InvalidOrder();
            }
            (, bool canceled, uint256 filled, uint256 size) = seaport.getOrderStatus(order.orderHash);
            if (canceled || size == 0 || filled != size) revert InvalidOrder();
        }
        previous = super._update(to, tokenId, auth);
        if (from != address(0)) {
            delete orders[tokenId];
            ++moveNonce[tokenId];
        }
    }

    function _getApproved(uint256 tokenId) internal view override returns (address) {
        EpochApproval storage approval = tokenApprovals[tokenId];
        return approval.epoch == policyEpoch && approval.revision == operatorRevision[approval.operator] &&
            !(quantumEnabled && blockedOperators[approval.operator]) ? approval.operator : address(0);
    }

    function isApprovedForAll(address owner, address operator) public view override returns (bool) {
        OperatorApproval storage approval = operatorApprovals[owner][operator];
        return approval.epoch == policyEpoch && approval.revision == operatorRevision[operator] &&
            !(quantumEnabled && blockedOperators[operator]);
    }

    function _approve(address operator, uint256 tokenId, address auth, bool emitEvent) internal override {
        if (emitEvent || auth != address(0)) {
            address owner = _requireOwned(tokenId);
            if (auth != address(0) && owner != auth && !isApprovedForAll(owner, auth)) revert ERC721InvalidApprover(auth);
            if (emitEvent) emit Approval(owner, operator, tokenId);
        }
        if (operator == address(0)) delete tokenApprovals[tokenId];
        else {
            if (quantumEnabled && blockedOperators[operator]) revert InvalidPolicy();
            tokenApprovals[tokenId] = EpochApproval(operator, policyEpoch, operatorRevision[operator]);
        }
    }

    function _setApprovalForAll(address owner, address operator, bool approved) internal override {
        if (operator == address(0)) revert ERC721InvalidOperator(operator);
        if (approved) {
            if (quantumEnabled && blockedOperators[operator]) revert InvalidPolicy();
            operatorApprovals[owner][operator] = OperatorApproval(policyEpoch, operatorRevision[operator]);
        } else delete operatorApprovals[owner][operator];
        emit ApprovalForAll(owner, operator, approved);
    }

    function _registeredKey(address source) private view returns (address key) {
        if (!keyRegistry.protectedAccount(source)) revert InvalidPolicy();
        key = IQuantumKeySource(source).keyBlob();
        if (key.code.length == 0) revert InvalidPolicy();
    }

    function _proofLength() internal pure virtual returns (uint256) {
        return 2420;
    }

    function _verify(address key, bytes32 digest, uint256 deadline, bytes calldata proof) private view {
        if (key == address(0) || deadline < block.timestamp || proof.length != _proofLength() ||
            !verifier.verify(key, abi.encodePacked(digest), proof)) revert QuantumProofRequired();
    }
}
