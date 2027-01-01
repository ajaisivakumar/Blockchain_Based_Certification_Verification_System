const { expect } = require('chai');
const { ethers } = require('hardhat');

function hashSortedPair(a, b) {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  return left <= right
    ? ethers.keccak256(ethers.concat([left, right]))
    : ethers.keccak256(ethers.concat([right, left]));
}

function computeDoubleLeaf(certId, originalHashBytes32, institutionId, certNumber) {
  const abiCoder = ethers.AbiCoder.defaultAbiCoder();
  const inner = ethers.keccak256(
    abiCoder.encode(
      ['string', 'bytes32', 'bytes32', 'bytes32'],
      [
        certId,
        originalHashBytes32,
        ethers.keccak256(ethers.toUtf8Bytes(institutionId)),
        ethers.keccak256(ethers.toUtf8Bytes(certNumber)),
      ]
    )
  );
  return ethers.keccak256(inner);
}

function buildTestMerkle(leaves) {
  let level = leaves.slice();
  const levels = [level];
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) {
        next.push(hashSortedPair(level[i], level[i + 1]));
      } else {
        next.push(level[i]);
      }
    }
    levels.push(next);
    level = next;
  }
  const getProof = (idx) => {
    const proof = [];
    let cursor = idx;
    for (let l = 0; l < levels.length - 1; l++) {
      const layer = levels[l];
      const isRight = cursor % 2 === 1;
      const sib = isRight ? cursor - 1 : cursor + 1;
      if (sib < layer.length) proof.push(layer[sib]);
      cursor = Math.floor(cursor / 2);
    }
    return proof;
  };
  return { root: level[0], getProof };
}

describe('CertificateRegistryPHDAG', function () {
  async function deployFixture() {
    const [admin, issuer, secondIssuer, stranger] = await ethers.getSigners();
    const Registry = await ethers.getContractFactory('CertificateRegistryPHDAG');
    const registry = await Registry.deploy(admin.address, issuer.address, 'UNIV_A');
    await registry.waitForDeployment();
    return { registry, admin, issuer, secondIssuer, stranger };
  }

  it('authorizes and revokes issuers via AccessControl', async function () {
    const { registry, admin, issuer, secondIssuer, stranger } = await deployFixture();

    expect(await registry.isAuthorizedIssuer(issuer.address)).to.equal(true);
    expect(await registry.isAuthorizedIssuer(stranger.address)).to.equal(false);

    await expect(
      registry.connect(stranger).authorizeIssuer(secondIssuer.address, 'UNIV_B')
    ).to.be.reverted;

    await expect(registry.connect(admin).authorizeIssuer(secondIssuer.address, 'UNIV_B'))
      .to.emit(registry, 'IssuerAuthorized')
      .withArgs(secondIssuer.address, 'UNIV_B', (v) => v > 0n);

    expect(await registry.isAuthorizedIssuer(secondIssuer.address)).to.equal(true);

    await expect(registry.connect(admin).revokeIssuer(secondIssuer.address))
      .to.emit(registry, 'IssuerRevoked');
    expect(await registry.isAuthorizedIssuer(secondIssuer.address)).to.equal(false);
  });

  it('registers genesis & child PHDAG batches, rejects invalid parents, and verifies odd Merkle proofs', async function () {
    const { registry, issuer, stranger } = await deployFixture();
    const abiCoder = ethers.AbiCoder.defaultAbiCoder();

    const leaves = [0, 1, 2].map((i) =>
      computeDoubleLeaf(
        `CERT-00${i + 1}`,
        ethers.keccak256(ethers.toUtf8Bytes(`pdf-${i}`)),
        'inst-1',
        `CN-${i + 1}`
      )
    );
    const merkle = buildTestMerkle(leaves);

    const batch1Id = ethers.keccak256(ethers.toUtf8Bytes('job1:batch:1'));
    const ts1 = 1760000000n;
    const nodeHash1 = ethers.keccak256(
      abiCoder.encode(
        ['bytes32', 'bytes32', 'bytes32[]', 'uint256', 'address', 'uint256', 'uint256'],
        [batch1Id, merkle.root, [], 3n, issuer.address, ts1, 1n]
      )
    );

    // Unauthorized caller must revert
    await expect(
      registry
        .connect(stranger)
        .registerBatch(batch1Id, merkle.root, [], nodeHash1, 3, ts1, 1)
    ).to.be.reverted;

    // Register Genesis Batch 1
    await expect(
      registry
        .connect(issuer)
        .registerBatch(batch1Id, merkle.root, [], nodeHash1, 3, ts1, 1)
    )
      .to.emit(registry, 'BatchRegistered')
      .withArgs(batch1Id, issuer.address, merkle.root, nodeHash1, [], 3, ts1, 1);

    expect(await registry.latestPhdagHead()).to.equal(nodeHash1);
    expect(await registry.totalBatches()).to.equal(1n);

    // Verify all 3 odd-tree leaves on-chain
    for (let i = 0; i < 3; i++) {
      const [valid, isRevoked, certIssuer] = await registry.verifyCertificateProof(
        batch1Id,
        leaves[i],
        merkle.getProof(i)
      );
      expect(valid).to.equal(true);
      expect(isRevoked).to.equal(false);
      expect(certIssuer).to.equal(issuer.address);
    }

    // Tampered leaf must fail
    const fakeLeaf = ethers.keccak256(ethers.toUtf8Bytes('tampered'));
    const [fakeValid] = await registry.verifyCertificateProof(batch1Id, fakeLeaf, merkle.getProof(0));
    expect(fakeValid).to.equal(false);

    // Commit final processed-document Merkle root
    const processedRoot = ethers.keccak256(ethers.toUtf8Bytes('processed-root-1'));
    await expect(registry.connect(issuer).commitBatchFinalHashes(batch1Id, processedRoot))
      .to.emit(registry, 'BatchFinalDocumentsCommitted');

    // Missing parent rejection on Batch 2
    const batch2Id = ethers.keccak256(ethers.toUtf8Bytes('job1:batch:2'));
    const missingParent = ethers.keccak256(ethers.toUtf8Bytes('non-existent-parent'));
    const badNodeHash2 = ethers.keccak256(
      abiCoder.encode(
        ['bytes32', 'bytes32', 'bytes32[]', 'uint256', 'address', 'uint256', 'uint256'],
        [batch2Id, merkle.root, [missingParent], 3n, issuer.address, ts1 + 60n, 1n]
      )
    );
    await expect(
      registry
        .connect(issuer)
        .registerBatch(batch2Id, merkle.root, [missingParent], badNodeHash2, 3, ts1 + 60n, 1)
    ).to.be.revertedWith('Missing PHDAG parent node');

    // Valid child Batch 2 referencing nodeHash1
    const nodeHash2 = ethers.keccak256(
      abiCoder.encode(
        ['bytes32', 'bytes32', 'bytes32[]', 'uint256', 'address', 'uint256', 'uint256'],
        [batch2Id, merkle.root, [nodeHash1], 3n, issuer.address, ts1 + 60n, 1n]
      )
    );
    await registry
      .connect(issuer)
      .registerBatch(batch2Id, merkle.root, [nodeHash1], nodeHash2, 3, ts1 + 60n, 1);

    expect(await registry.latestPhdagHead()).to.equal(nodeHash2);
    expect(await registry.totalBatches()).to.equal(2n);

    // Certificate revocation
    await expect(registry.connect(issuer).revokeCertificate(batch1Id, leaves[1], 'Issued in error'))
      .to.emit(registry, 'CertificateRevoked');
    const [validAfterRevoke, revokedAfter] = await registry.verifyCertificateProof(
      batch1Id,
      leaves[1],
      merkle.getProof(1)
    );
    expect(validAfterRevoke).to.equal(true);
    expect(revokedAfter).to.equal(true);
    expect(await registry.isCertificateRevoked(leaves[1])).to.equal(true);
  });
});
