import { BrowserProvider, Contract } from 'ethers';

declare global {
  interface Window {
    ethereum?: {
      request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
      on?: (event: string, listener: (...args: unknown[]) => void) => void;
      removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
    };
  }
}

export const ENV_CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID || 11155111);
export const ENV_CONTRACT_ADDRESS = import.meta.env.VITE_CONTRACT_ADDRESS || '';
export const ENV_BLOCK_EXPLORER =
  import.meta.env.VITE_BLOCK_EXPLORER_URL || 'https://sepolia.etherscan.io';

export async function connectMetaMask(expectedChainId = ENV_CHAIN_ID) {
  if (!window.ethereum) {
    throw new Error('MetaMask extension not detected. Please install MetaMask to approve transactions.');
  }

  const provider = new BrowserProvider(window.ethereum);
  await provider.send('eth_requestAccounts', []);

  const network = await provider.getNetwork();
  const activeChainId = Number(network.chainId);

  if (activeChainId !== expectedChainId) {
    const hexChainId = `0x${expectedChainId.toString(16)}`;
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChainId }],
      });
    } catch (switchErr: unknown) {
      const code = (switchErr as { code?: number })?.code;
      if (code === 4902 && expectedChainId === 31337) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: '0x7a69',
              chainName: 'Hardhat Localhost (31337)',
              rpcUrls: ['http://127.0.0.1:8545'],
              nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
            },
          ],
        });
      } else {
        throw new Error(
          `Please switch MetaMask to chain ID ${expectedChainId} (currently on ${activeChainId}).`
        );
      }
    }
  }

  const freshProvider = new BrowserProvider(window.ethereum);
  const signer = await freshProvider.getSigner();
  const address = (await signer.getAddress()).toLowerCase();
  return { provider: freshProvider, signer, address };
}

export async function getContractWithSigner(
  contractAddress: string,
  abi: unknown[],
  expectedChainId: number,
  expectedWallet?: string
) {
  if (!contractAddress) {
    throw new Error('Smart contract address is not configured.');
  }
  const { signer, address } = await connectMetaMask(expectedChainId);
  if (expectedWallet && address.toLowerCase() !== expectedWallet.toLowerCase()) {
    throw new Error(
      `Connected MetaMask account (${address}) does not match expected authorized issuer wallet (${expectedWallet}).`
    );
  }
  const contract = new Contract(contractAddress, abi as never, signer);
  return { contract, address };
}
