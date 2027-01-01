// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title CertificateRegistryPHDAG
 * @notice Anchors adaptive batch Merkle roots, final processed-document Merkle roots,
 *         and Parent-Hash Directed Acyclic Graph (PHDAG) nodes using minimal persistent
 *         on-chain storage combined with verifiable indexed events.
 */
contract CertificateRegistryPHDAG is AccessControl {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");

    struct BatchAnchor {
        bytes32 merkleRoot;
        bytes32 processedMerkleRoot;
        bytes32 phdagNodeHash;
        address issuer;
        uint64 registeredAt;
        bool exists;
        bool finalAnchored;
    }

    struct InstitutionInfo {
        string institutionCode;
        bool authorized;
        uint64 updatedAt;
    }

    bytes32 public latestPhdagHead;
    uint256 public totalBatches;

    mapping(bytes32 => BatchAnchor) public batches;
    mapping(bytes32 => bool) public knownPhdagNodes;
    mapping(bytes32 => bool) public revokedLeaves;
    mapping(address => InstitutionInfo) public institutions;

    event IssuerAuthorized(address indexed issuer, string institutionCode, uint256 timestamp);
    event IssuerRevoked(address indexed issuer, uint256 timestamp);

    event BatchRegistered(
        bytes32 indexed batchId,
        address indexed issuer,
        bytes32 indexed merkleRoot,
        bytes32 phdagNodeHash,
        bytes32[] parentHashes,
        uint256 certificateCount,
        uint256 phdagTimestamp,
        uint256 algorithmVersion
    );

    event BatchFinalDocumentsCommitted(
        bytes32 indexed batchId,
        address indexed issuer,
        bytes32 processedMerkleRoot,
        uint256 timestamp
    );

    event CertificateRevoked(
        bytes32 indexed batchId,
        bytes32 indexed certificateLeaf,
        address indexed revokedBy,
        string reason,
        uint256 timestamp
    );

    constructor(address initialAdmin, address initialIssuer, string memory initialInstitutionCode) {
        require(initialAdmin != address(0), "Invalid admin address");
        _grantRole(DEFAULT_ADMIN_ROLE, initialAdmin);

        if (initialIssuer != address(0)) {
            _grantRole(ISSUER_ROLE, initialIssuer);
            institutions[initialIssuer] = InstitutionInfo({
                institutionCode: initialInstitutionCode,
                authorized: true,
                updatedAt: uint64(block.timestamp)
            });
            emit IssuerAuthorized(initialIssuer, initialInstitutionCode, block.timestamp);
        }
    }

    /**
     * @notice Authorizes a university issuer wallet to register batches and revoke certificates.
     */
    function authorizeIssuer(
        address issuer,
        string calldata institutionCode
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(issuer != address(0), "Invalid issuer address");
        require(bytes(institutionCode).length > 0, "Institution code required");

        _grantRole(ISSUER_ROLE, issuer);
        institutions[issuer] = InstitutionInfo({
            institutionCode: institutionCode,
            authorized: true,
            updatedAt: uint64(block.timestamp)
        });

        emit IssuerAuthorized(issuer, institutionCode, block.timestamp);
    }

    /**
     * @notice Revokes an issuer's authorization to register future batches.
     */
    function revokeIssuer(address issuer) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(hasRole(ISSUER_ROLE, issuer), "Address is not an active issuer");
        _revokeRole(ISSUER_ROLE, issuer);
        institutions[issuer].authorized = false;
        institutions[issuer].updatedAt = uint64(block.timestamp);

        emit IssuerRevoked(issuer, block.timestamp);
    }

    /**
     * @notice Deterministically computes the PHDAG node hash from batch parameters.
     *         Matches off-chain backend abi.encode + keccak256 exactly.
     */
    function computePhdagNodeHash(
        bytes32 batchId,
        bytes32 merkleRoot,
        bytes32[] calldata parentHashes,
        uint256 certificateCount,
        address issuer,
        uint256 phdagTimestamp,
        uint256 algorithmVersion
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                batchId,
                merkleRoot,
                parentHashes,
                certificateCount,
                issuer,
                phdagTimestamp,
                algorithmVersion
            )
        );
    }

    /**
     * @notice Registers a certificate batch Merkle Root and its cryptographically linked PHDAG node.
     * @dev Validates canonical parent sorting, parent existence, deterministic node hash, and uniqueness.
     */
    function registerBatch(
        bytes32 batchId,
        bytes32 merkleRoot,
        bytes32[] calldata parentHashes,
        bytes32 phdagNodeHash,
        uint256 certificateCount,
        uint256 phdagTimestamp,
        uint256 algorithmVersion
    ) external onlyRole(ISSUER_ROLE) {
        require(batchId != bytes32(0), "Invalid batchId");
        require(!batches[batchId].exists, "Batch already registered");
        require(merkleRoot != bytes32(0), "Invalid Merkle root");
        require(certificateCount > 0, "Certificate count must be > 0");
        require(!knownPhdagNodes[phdagNodeHash], "PHDAG node already exists");

        if (totalBatches == 0) {
            require(parentHashes.length == 0, "Genesis batch cannot have parents");
        } else {
            require(parentHashes.length > 0, "Non-genesis batch requires parent hash(es)");
            for (uint256 i = 0; i < parentHashes.length; i++) {
                bytes32 parentHash = parentHashes[i];
                require(knownPhdagNodes[parentHash], "Missing PHDAG parent node");
                if (i > 0) {
                    require(parentHashes[i - 1] < parentHash, "Parent hashes must be strictly sorted");
                }
            }
        }

        bytes32 expectedHash = computePhdagNodeHash(
            batchId,
            merkleRoot,
            parentHashes,
            certificateCount,
            msg.sender,
            phdagTimestamp,
            algorithmVersion
        );
        require(expectedHash == phdagNodeHash, "PHDAG node hash mismatch");

        batches[batchId] = BatchAnchor({
            merkleRoot: merkleRoot,
            processedMerkleRoot: bytes32(0),
            phdagNodeHash: phdagNodeHash,
            issuer: msg.sender,
            registeredAt: uint64(block.timestamp),
            exists: true,
            finalAnchored: false
        });

        knownPhdagNodes[phdagNodeHash] = true;
        latestPhdagHead = phdagNodeHash;
        totalBatches += 1;

        emit BatchRegistered(
            batchId,
            msg.sender,
            merkleRoot,
            phdagNodeHash,
            parentHashes,
            certificateCount,
            phdagTimestamp,
            algorithmVersion
        );
    }

    /**
     * @notice Anchors the Merkle Root of final QR-embedded PDFs for an already-registered batch,
     *         binding processed PDF SHA-256 hashes onto Ethereum without database-only trust.
     */
    function commitBatchFinalHashes(
        bytes32 batchId,
        bytes32 processedMerkleRoot
    ) external onlyRole(ISSUER_ROLE) {
        BatchAnchor storage anchor = batches[batchId];
        require(anchor.exists, "Batch not found");
        require(anchor.issuer == msg.sender, "Only batch issuer can commit final hashes");
        require(!anchor.finalAnchored, "Final hashes already anchored");
        require(processedMerkleRoot != bytes32(0), "Invalid processed Merkle root");

        anchor.processedMerkleRoot = processedMerkleRoot;
        anchor.finalAnchored = true;

        emit BatchFinalDocumentsCommitted(batchId, msg.sender, processedMerkleRoot, block.timestamp);
    }

    /**
     * @notice Revokes an individual certificate by its Merkle leaf hash.
     */
    function revokeCertificate(
        bytes32 batchId,
        bytes32 certificateLeaf,
        string calldata reason
    ) external {
        BatchAnchor storage anchor = batches[batchId];
        require(anchor.exists, "Batch not found");
        require(
            (hasRole(ISSUER_ROLE, msg.sender) && anchor.issuer == msg.sender) ||
                hasRole(DEFAULT_ADMIN_ROLE, msg.sender),
            "Not authorized to revoke certificate"
        );
        require(!revokedLeaves[certificateLeaf], "Certificate already revoked");

        revokedLeaves[certificateLeaf] = true;
        emit CertificateRevoked(batchId, certificateLeaf, msg.sender, reason, block.timestamp);
    }

    /**
     * @notice Verifies an original certificate Merkle proof against the anchored batch Merkle root.
     */
    function verifyCertificateProof(
        bytes32 batchId,
        bytes32 certificateLeaf,
        bytes32[] calldata proof
    ) external view returns (bool proofValid, bool isRevoked, address issuer) {
        BatchAnchor storage anchor = batches[batchId];
        if (!anchor.exists) {
            return (false, false, address(0));
        }
        bool valid = MerkleProof.verifyCalldata(proof, anchor.merkleRoot, certificateLeaf);
        return (valid, revokedLeaves[certificateLeaf], anchor.issuer);
    }

    /**
     * @notice Verifies a processed (QR-embedded) PDF Merkle proof against the anchored processed root.
     */
    function verifyProcessedDocumentProof(
        bytes32 batchId,
        bytes32 processedLeaf,
        bytes32[] calldata proof
    ) external view returns (bool) {
        BatchAnchor storage anchor = batches[batchId];
        if (!anchor.exists || !anchor.finalAnchored) {
            return false;
        }
        return MerkleProof.verifyCalldata(proof, anchor.processedMerkleRoot, processedLeaf);
    }

    function isCertificateRevoked(bytes32 certificateLeaf) external view returns (bool) {
        return revokedLeaves[certificateLeaf];
    }

    function isAuthorizedIssuer(address account) external view returns (bool) {
        return hasRole(ISSUER_ROLE, account);
    }
}
