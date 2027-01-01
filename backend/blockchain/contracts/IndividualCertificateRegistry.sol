// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title IndividualCertificateRegistry
 * @notice Baseline Approach A smart contract for empirical gas and transaction benchmarking:
 *         registers every certificate individually on-chain (without Merkle batching or PHDAG).
 */
contract IndividualCertificateRegistry is AccessControl {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");

    struct IndividualRecord {
        bytes32 originalHash;
        bytes32 processedHash;
        address issuer;
        uint64 issuedAt;
        bool revoked;
    }

    mapping(bytes32 => IndividualRecord) public certificates;
    uint256 public totalCertificates;

    event IndividualCertificateRegistered(
        bytes32 indexed certificateIdHash,
        bytes32 indexed originalHash,
        address indexed issuer,
        uint256 timestamp
    );

    constructor(address initialAdmin, address initialIssuer) {
        _grantRole(DEFAULT_ADMIN_ROLE, initialAdmin);
        if (initialIssuer != address(0)) {
            _grantRole(ISSUER_ROLE, initialIssuer);
        }
    }

    function registerCertificate(
        bytes32 certificateIdHash,
        bytes32 originalHash,
        bytes32 processedHash
    ) external onlyRole(ISSUER_ROLE) {
        require(certificates[certificateIdHash].issuer == address(0), "Already registered");
        certificates[certificateIdHash] = IndividualRecord({
            originalHash: originalHash,
            processedHash: processedHash,
            issuer: msg.sender,
            issuedAt: uint64(block.timestamp),
            revoked: false
        });
        totalCertificates += 1;
        emit IndividualCertificateRegistered(certificateIdHash, originalHash, msg.sender, block.timestamp);
    }
}
