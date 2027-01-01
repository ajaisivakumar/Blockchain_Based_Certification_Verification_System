const fs = require('node:fs');
const path = require('node:path');
const hre = require('hardhat');

function exportAbi(contractName, artifactPath) {
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
  const payload = {
    contractName,
    abi: artifact.abi,
  };

  const backendAbiDir = path.resolve(__dirname, '../../src/config/abi');
  fs.mkdirSync(backendAbiDir, { recursive: true });
  fs.writeFileSync(
    path.join(backendAbiDir, `${contractName}.json`),
    JSON.stringify(payload, null, 2)
  );

  // Also update sibling frontend repo locally if checked out side-by-side
  const siblingFrontendRoot = path.resolve(__dirname, '../../../frontend');
  if (fs.existsSync(siblingFrontendRoot)) {
    const frontendAbiDir = path.join(siblingFrontendRoot, 'src/config/abi');
    fs.mkdirSync(frontendAbiDir, { recursive: true });
    fs.writeFileSync(
      path.join(frontendAbiDir, `${contractName}.json`),
      JSON.stringify(payload, null, 2)
    );
  }
}

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const network = await hre.ethers.provider.getNetwork();

  const adminAddress = process.env.INITIAL_ADMIN_ADDRESS || deployer.address;
  const issuerAddress = process.env.INITIAL_ISSUER_ADDRESS || deployer.address;
  const institutionCode = process.env.INITIAL_INSTITUTION_CODE || 'UNIV_001';

  console.log(`Deploying CertificateRegistryPHDAG on ${hre.network.name} (chainId=${network.chainId})`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Admin:    ${adminAddress}`);
  console.log(`Issuer:   ${issuerAddress} (${institutionCode})`);

  const Registry = await hre.ethers.getContractFactory('CertificateRegistryPHDAG');
  const registry = await Registry.deploy(adminAddress, issuerAddress, institutionCode);
  await registry.waitForDeployment();
  const registryAddress = await registry.getAddress();

  const IndividualRegistry = await hre.ethers.getContractFactory('IndividualCertificateRegistry');
  const individualRegistry = await IndividualRegistry.deploy(adminAddress, issuerAddress);
  await individualRegistry.waitForDeployment();
  const individualAddress = await individualRegistry.getAddress();

  console.log(`CertificateRegistryPHDAG deployed at:     ${registryAddress}`);
  console.log(`IndividualCertificateRegistry deployed at: ${individualAddress}`);

  const artifactPath = path.resolve(
    __dirname,
    '../artifacts/contracts/CertificateRegistryPHDAG.sol/CertificateRegistryPHDAG.json'
  );
  exportAbi('CertificateRegistryPHDAG', artifactPath);

  const indArtifactPath = path.resolve(
    __dirname,
    '../artifacts/contracts/IndividualCertificateRegistry.sol/IndividualCertificateRegistry.json'
  );
  exportAbi('IndividualCertificateRegistry', indArtifactPath);

  const deploymentsDir = path.resolve(__dirname, '../deployments');
  fs.mkdirSync(deploymentsDir, { recursive: true });
  fs.writeFileSync(
    path.join(deploymentsDir, `${hre.network.name}.json`),
    JSON.stringify(
      {
        network: hre.network.name,
        chainId: Number(network.chainId),
        CertificateRegistryPHDAG: registryAddress,
        IndividualCertificateRegistry: individualAddress,
        adminAddress,
        issuerAddress,
        deployedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
  console.log(`Exported ABIs to backend/src/config/abi (and frontend/src/config/abi if present).`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
