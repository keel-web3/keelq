// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

interface NFT {
    function ownerOf(uint256) external view returns (address);
    function approve(address,uint256) external;
    function safeTransferFrom(address,address,uint256) external;
}
interface GiftSettings { function giftInbox() external view returns(address); }
interface AddressGiftInbox {
    function collection() external view returns(address);
    function registry() external view returns(address);
    function recipientOf(uint256 id) external view returns(address);
}
interface GiftTransfer { function safeTransferFrom(address,address,uint256,bytes calldata) external; }
interface Verifier {
    function verify(address,bytes calldata,bytes calldata) external view returns (bool);
}
interface Registry { function protectedAccount(address) external view returns (bool); }

struct Item { uint8 itemType; address token; uint256 id; uint256 startAmount; uint256 endAmount; }
struct Payment { uint8 itemType; address token; uint256 id; uint256 startAmount; uint256 endAmount; address payable recipient; }
struct Components {
    address offerer; address zone; Item[] offer; Payment[] consideration; uint8 orderType;
    uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 counter;
}
struct Spent { uint8 itemType; address token; uint256 id; uint256 amount; }
struct Received { uint8 itemType; address token; uint256 id; uint256 amount; address payable recipient; }
struct ZoneData {
    bytes32 orderHash; address fulfiller; address offerer; Spent[] offer; Received[] consideration;
    bytes extraData; bytes32[] orderHashes; uint256 startTime; uint256 endTime; bytes32 zoneHash;
}
// Seaport's OrderParameters has totalOriginalConsiderationItems in the final slot,
/// while OrderComponents uses the counter there.
struct OrderParameters {
    address offerer; address zone; Item[] offer; Payment[] consideration; uint8 orderType;
    uint256 startTime; uint256 endTime; bytes32 zoneHash; uint256 salt; bytes32 conduitKey; uint256 totalOriginalConsiderationItems;
}
struct SeaportOrder { OrderParameters parameters; bytes signature; }
interface Market {
    function getOrderStatus(bytes32 orderHash) external view returns(bool,bool,uint256,uint256);
    function fulfillOrder(SeaportOrder calldata order,bytes32 fulfillerConduitKey) external payable returns(bool);
    function validate(SeaportOrder[] calldata orders) external returns(bool);
    function getOrderHash(Components calldata) external view returns(bytes32);
    function getCounter(address) external view returns(uint256);
    function incrementCounter() external returns(uint256);
    function information() external view returns(string memory,bytes32,address);
}

/// Each account owns original ERC-721s directly. No pooled balance sheet, generic executor or manager withdrawal.
contract Custody is EIP712 {
    bytes32 public constant RELEASE = keccak256("I AUTHORIZE RELEASE FROM POST-QUANTUM CUSTODY");
    bytes32 public constant PUBLIC_SALE = keccak256("I AUTHORIZE SALE TO ANY RECIPIENT INCLUDING ORDINARY WALLETS");
    Verifier public immutable verifier;
    Registry public immutable registry;
    Market public immutable market;
    address public immutable keyBlob;
    uint256 public nonce;
    bytes32 public activeOrder;
    bytes32 public activeDigest;
    address public listedToken;
    uint256 public listedId;
    bool transient private locked;
    event Released(address indexed collection,uint256 indexed id,address indexed recipient,bytes32 acknowledgment);
    event SaleArmed(bytes32 indexed orderHash,address indexed collection,uint256 id,bytes32 acknowledgment);
    event SaleDisarmed(bytes32 indexed orderHash);
    event RevokeCallFailed(address indexed collection,uint256 id);
    error Unauthorized(); error Invalid(); error Reentered();

    constructor(Verifier v, Registry r, Market m, address blob) EIP712("Kerf Custody","2") {
        verifier=v; registry=r; market=m; keyBlob=blob;
    }
    modifier guarded() {
        if (locked) revert Reentered();
        locked=true; _; locked=false;
    }
    receive() external payable {}
    function onERC721Received(address,address,uint256,bytes calldata) external pure returns(bytes4) {
        return this.onERC721Received.selector;
    }
    function actionDigest(bytes32 action,uint256 sequence,uint256 deadline) public view returns(bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(keccak256("Authorization(bytes32 action,uint256 nonce,uint256 deadline)"),action,sequence,deadline)));
    }
    function _signatureLength() internal view virtual returns (uint256) {
        return 2420;
    }

    function _authorize(bytes32 action,uint256 deadline,bytes calldata sig) internal {
        if (sig.length != _signatureLength() || block.timestamp > deadline || !verifier.verify(keyBlob,abi.encodePacked(actionDigest(action,nonce,deadline)),sig))
            revert Unauthorized();
        ++nonce;
    }
    function _beforeCustodyExit(address token, uint256 id) internal virtual {}
    function _beforeCustodyApproval(address token, uint256 id) internal virtual {}

    function move(address token,uint256 id,address to,bytes32 acknowledgment,uint256 deadline,bytes calldata sig) external guarded {
        if (to==address(0) || to==address(this) || (activeOrder!=0 && token==listedToken && id==listedId)) revert Invalid();
        if (acknowledgment!=RELEASE && (acknowledgment!=0 || !registry.protectedAccount(to))) revert Invalid();
        _authorize(keccak256(abi.encode("move",token,id,to,acknowledgment)),deadline,sig);
        _beforeCustodyExit(token,id);
        NFT(token).safeTransferFrom(address(this),to,id);
        if (NFT(token).ownerOf(id)!=to) revert Invalid();
        emit Released(token,id,to,acknowledgment);
    }
    event AddressGift(address indexed token, uint256 indexed id, address indexed recipient, address inbox);
    function giftToAddress(address inbox, address token, uint256 id, address recipient,
                           uint256 deadline, bytes calldata signature) external guarded {
        if (recipient == address(0) || recipient == inbox || recipient == token || recipient == address(this) ||
            (activeOrder != 0 && token == listedToken && id == listedId)) revert Invalid();
        AddressGiftInbox box = AddressGiftInbox(inbox);
        if (inbox != GiftSettings(address(registry)).giftInbox() || box.collection() != token || box.registry() != address(registry)) revert Invalid();
        _authorize(keccak256(abi.encode("addressGift", inbox, token, id, recipient)), deadline, signature);
        _beforeCustodyExit(token,id);
        GiftTransfer(token).safeTransferFrom(address(this), inbox, id, abi.encode(recipient));
        if (NFT(token).ownerOf(id) != inbox || box.recipientOf(id) != recipient) revert Invalid();
        emit AddressGift(token, id, recipient, inbox);
    }
    function payout(address payable to,uint256 amount,uint256 deadline,bytes calldata sig) external guarded {
        if(to==address(0) || amount==0 || amount>address(this).balance) revert Invalid();
        _authorize(keccak256(abi.encode("payout",to,amount)),deadline,sig);
        (bool ok,)=to.call{value:amount}(""); if(!ok) revert Invalid();
    }
    // The buyer pays from its own balance. Its PQ signature commits to every byte
    // of the marketplace call, including the seller's order, price and recipient.
    function buy(address collection,uint256 tokenId,uint256 price,bytes calldata settlement,
                 uint256 deadline,bytes calldata signature) external guarded {
        bytes4 advancedFill=0xe7acab24; // Seaport.fulfillAdvancedOrder
        if(settlement.length<4 || bytes4(settlement[:4])!=advancedFill ||
           price==0 || price>address(this).balance || NFT(collection).ownerOf(tokenId)==address(this)) revert Invalid();
        _authorize(keccak256(abi.encode("buy",address(market),collection,tokenId,price,keccak256(settlement))),deadline,signature);
        (bool ok,bytes memory result)=address(market).call{value:price}(settlement);
        if(!ok || !abi.decode(result,(bool)) || NFT(collection).ownerOf(tokenId)!=address(this)) revert Invalid();
    }
    function armSale(Components calldata o,bytes32 acknowledgment,uint256 deadline,bytes calldata sig) external guarded {
        _arm(o,acknowledgment,deadline,sig,false);
    }

    /// Authorize and register this precise restricted order in a single seller quantum approval.
    /// A registered order is public. The zone still enforces enrolled buyer custody at settlement.
    function armValidatedSale(Components calldata o,uint256 deadline,bytes calldata sig) external guarded {
        _arm(o,bytes32(0),deadline,sig,true);
        SeaportOrder[] memory orders = new SeaportOrder[](1);
        orders[0].parameters = OrderParameters(o.offerer,o.zone,o.offer,o.consideration,o.orderType,
            o.startTime,o.endTime,o.zoneHash,o.salt,o.conduitKey,o.consideration.length);
        if (!market.validate(orders)) revert Invalid();
    }

    function _arm(Components calldata o,bytes32 acknowledgment,uint256 deadline,bytes calldata sig,bool registerOrder) private {
        if (activeOrder!=0 || o.offerer!=address(this) || o.offer.length!=1 || o.consideration.length==0 ||
            o.conduitKey!=0 || o.counter!=market.getCounter(address(this)) || o.endTime<=block.timestamp ||
            o.endTime<=o.startTime) revert Invalid();
        if (acknowledgment==0) {
            if (o.orderType!=2 || o.zone!=address(this)) revert Invalid();
        } else if (acknowledgment!=PUBLIC_SALE || o.orderType!=0 || o.zone!=address(0)) revert Invalid();
        Item calldata item=o.offer[0];
        if (item.itemType!=2 || item.startAmount!=1 || item.endAmount!=1 || NFT(item.token).ownerOf(item.id)!=address(this)) revert Invalid();
        for(uint256 i; i<o.consideration.length; ++i) {
            Payment calldata p=o.consideration[i];
            if(p.itemType!=0 || p.token!=address(0) || p.id!=0 || p.startAmount==0 ||
               p.startAmount!=p.endAmount || p.recipient==address(0) || (i==0 && p.recipient!=address(this))) revert Invalid();
        }
        bytes32 order=market.getOrderHash(o);
        bytes32 intent = registerOrder
            ? keccak256(abi.encode("armValidatedSale",order))
            : keccak256(abi.encode("armSale",order,acknowledgment));
        _authorize(intent,deadline,sig);
        if (!registerOrder) {
            (,bytes32 domain,)=market.information();
            activeDigest=keccak256(abi.encodePacked(hex"1901",domain,order));
        }
        activeOrder=order;
        listedToken=item.token; listedId=item.id;
        _beforeCustodyApproval(item.token, item.id);
        NFT(item.token).approve(address(market),item.id);
        emit SaleArmed(order,item.token,item.id,acknowledgment);
    }
    // Rotate Seaport's counter to invalidate even orders whose signature it has already cached.
    function disarm(uint256 deadline,bytes calldata sig) external guarded {
        bytes32 order=activeOrder;
        if(order==0) revert Invalid();
        _authorize(keccak256(abi.encode("disarm",order)),deadline,sig);
        // A burned or nonconforming collection cannot permanently lock listing
        // management. Bound the optional approval cleanup; the counter is authoritative.
        address collection=listedToken;
        uint256 tokenId=listedId;
        delete activeOrder; delete activeDigest; delete listedToken; delete listedId;
        market.incrementCounter();
        (bool revoked,)=collection.call{gas:60000}(abi.encodeCall(NFT.approve,(address(0),tokenId)));
        if(!revoked) emit RevokeCallFailed(collection,tokenId);
        emit SaleDisarmed(order);
    }
    function isValidSignature(bytes32 digest,bytes calldata signature) public view virtual returns(bytes4) {
        if(signature.length!=_signatureLength() || digest==bytes32(0) || digest!=activeDigest) return 0xffffffff;
        return verifier.verify(keyBlob,abi.encodePacked(digest),signature) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
    function _checkZone(ZoneData calldata z) private view {
        if(msg.sender!=address(market) || z.offerer!=address(this) || z.orderHash!=activeOrder || activeOrder==0) revert Unauthorized();
    }
    function authorizeOrder(ZoneData calldata z) external view returns(bytes4) {
        _checkZone(z);
        return this.authorizeOrder.selector;
    }
    function validateOrder(ZoneData calldata z) external view returns(bytes4) {
        _checkZone(z);
        if(!registry.protectedAccount(z.fulfiller) || NFT(listedToken).ownerOf(listedId)!=z.fulfiller) revert Invalid();
        return this.validateOrder.selector;
    }
}

// Admission is explicitly permissioned in this prototype: enroll only independently
// expanded ML-DSA keys. Membership alone cannot certify that a user safeguarded their seed.
contract CustodyFactory is Registry {
    address public immutable registrar;
    Verifier public immutable verifier;
    Market public immutable market;
    mapping(address => bool) public protectedAccount;
    event Created(address indexed account,address indexed keyBlob);
    constructor(Verifier v,Market m) {
        require(address(v).code.length!=0 && address(m).code.length!=0);
        registrar=msg.sender; verifier=v; market=m;
    }
    address public giftInbox;
    function setGiftInbox(address inbox) external {
        require(msg.sender == registrar && giftInbox == address(0) && AddressGiftInbox(inbox).registry() == address(this));
        giftInbox = inbox;
    }
    function enroll(address blob,bytes32 checkedCodeHash) external returns(Custody account) {
        require(msg.sender==registrar && blob.code.length==20545 && blob.codehash==checkedCodeHash);
        account=new Custody(verifier,this,market,blob);
        protectedAccount[address(account)]=true;
        emit Created(address(account),blob);
    }
}
