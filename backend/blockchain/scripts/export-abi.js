const fs = require('node:fs');
const path = require('node:path');

function exportContract(contractRelPath, contractName) {
  const artifactPath = path.resolve(__dirname, '../artifacts/contracts', contractRelPath);
  if (!fs.existsSync(artifactPath)) {
    throw new Error(`Artifact not found at ${artifactPath}. Run "npm run compile" first.`);
  }
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
  const payload = JSON.stringify({ contractName, abi: artifact.abi }, null, 2);

  const backendTarget = path.resolve(__dirname, '../../src/config/abi', `${contractName}.json`);
  fs.mkdirSync(path.dirname(backendTarget), { recursive: true });
  fs.writeFileSync(backendTarget, payload);

  const siblingFrontendRoot = path.resolve(__dirname, '../../../frontend');
  if (fs.existsSync(siblingFrontendRoot)) {
    const frontendTarget = path.join(siblingFrontendRoot, 'src/config/abi', `${contractName}.json`);
    fs.mkdirSync(path.dirname(frontendTarget), { recursive: true });
    fs.writeFileSync(frontendTarget, payload);
  }
  console.log(`Exported ${contractName} ABI.`);
}

exportContract('CertificateRegistryPHDAG.sol/CertificateRegistryPHDAG.json', 'CertificateRegistryPHDAG');
exportContract(
  'IndividualCertificateRegistry.sol/IndividualCertificateRegistry.json',
  'IndividualCertificateRegistry'
);
