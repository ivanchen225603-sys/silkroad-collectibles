// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title 丝路幻境 V4.2 生产级智能合约 (支持普通数字藏品 + 不可转赠 SBT 荣誉勋章)
 */
contract DigitalCollectibleV4 is ERC1155, AccessControl, Pausable, ReentrancyGuard {
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    mapping(bytes32 => bool) public processedOrders;
    mapping(uint256 => bool) public isSoulboundToken;
    mapping(bytes32 => bool) public processedAssetOperations;
    uint256 public constant ASSET_OPERATION_VERSION = 1;

    event CollectibleMinted(address indexed to, uint256 indexed tokenId, uint256 serialNo, string orderNo);
    event SoulboundBadgeAwarded(address indexed to, uint256 indexed badgeTokenId, uint256 albumMask);
    event CollectibleSynthesized(address indexed user, uint256[] burnIds, uint256 newTokenId);
    event CollectibleTransferred(address indexed from, address indexed to, uint256 indexed tokenId);
    event OrderProcessed(bytes32 indexed orderHash);
    event BlindBoxOpened(address indexed user, uint256 indexed boxTokenId, uint256 indexed rewardTokenId, uint256 serialNo);
    event AssetOperationProcessed(bytes32 indexed operationId);

    constructor(string memory baseUri) ERC1155(baseUri) {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(MINTER_ROLE, msg.sender);
        _grantRole(PAUSER_ROLE, msg.sender);
        isSoulboundToken[101] = true;
    }

    function setSoulbound(uint256 tokenId, bool bound) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(tokenId != 101 || bound, "Genesis badge is permanently soulbound");
        isSoulboundToken[tokenId] = bound;
    }

    function pause() external onlyRole(PAUSER_ROLE) { _pause(); }
    function unpause() external onlyRole(PAUSER_ROLE) { _unpause(); }

    function mintCollectible(
        address to,
        uint256 tokenId,
        uint256 serialNo,
        string calldata orderNo
    ) external onlyRole(MINTER_ROLE) whenNotPaused nonReentrant {
        _processOrder(orderNo);
        _mint(to, tokenId, 1, "");
        emit CollectibleMinted(to, tokenId, serialNo, orderNo);
    }

    function openBlindBox(
        address user,
        uint256 boxTokenId,
        uint256 rewardTokenId,
        uint256 serialNo,
        string calldata orderNo
    ) external onlyRole(MINTER_ROLE) whenNotPaused nonReentrant {
        require(boxTokenId != rewardTokenId && !isSoulboundToken[rewardTokenId], "Invalid reward");
        _processOrder(orderNo);
        _burn(user, boxTokenId, 1);
        _mint(user, rewardTokenId, 1, "");
        emit BlindBoxOpened(user, boxTokenId, rewardTokenId, serialNo);
    }

    function _processOrder(string calldata orderNo) private {
        bytes32 orderHash = keccak256(bytes(orderNo));
        require(!processedOrders[orderHash], "Order already minted");
        processedOrders[orderHash] = true;
        emit OrderProcessed(orderHash);
    }

    function mintSoulboundBadge(
        address to,
        uint256 badgeTokenId,
        uint256 albumMask
    ) external onlyRole(MINTER_ROLE) whenNotPaused nonReentrant {
        require(isSoulboundToken[badgeTokenId], "Not a soulbound badge");
        require(balanceOf(to, badgeTokenId) == 0, "Badge already awarded");
        _mint(to, badgeTokenId, 1, "");
        emit SoulboundBadgeAwarded(to, badgeTokenId, albumMask);
    }

    function synthesizeOnce(bytes32 operationId, address user, uint256[] calldata burnTokenIds,
        uint256[] calldata burnAmounts, uint256 targetTokenId) external onlyRole(MINTER_ROLE) whenNotPaused nonReentrant {
        _processAssetOperation(operationId);
        _burnBatch(user, burnTokenIds, burnAmounts);
        _mint(user, targetTokenId, 1, "");
        emit CollectibleSynthesized(user, burnTokenIds, targetTokenId);
    }

    function platformTransferOnce(bytes32 operationId, address from, address to, uint256 tokenId)
        external onlyRole(MINTER_ROLE) whenNotPaused nonReentrant {
        _processAssetOperation(operationId);
        _safeTransferFrom(from, to, tokenId, 1, "");
        emit CollectibleTransferred(from, to, tokenId);
    }

    function _processAssetOperation(bytes32 operationId) private {
        require(operationId != bytes32(0) && !processedAssetOperations[operationId], "Asset operation already processed or invalid");
        processedAssetOperations[operationId] = true;
        emit AssetOperationProcessed(operationId);
    }

    function _update(
        address from,
        address to,
        uint256[] memory ids,
        uint256[] memory values
    ) internal override whenNotPaused {
        if (from != address(0)) {
            for (uint256 i = 0; i < ids.length; ++i) {
                require(!isSoulboundToken[ids[i]], "Soulbound badge is non-transferable");
            }
        }
        super._update(from, to, ids, values);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC1155, AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
