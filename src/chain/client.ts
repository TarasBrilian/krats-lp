import {
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  http,
  type PublicClient,
  type WalletClient,
  type Account,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../config";
import { logger } from "../logger";
import { CHAIN_ID, EXPLORER_URL } from "./addresses";

export const robinhoodChain = defineChain({
  id: CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [config.RPC_URL, config.RPC_FALLBACK_URL] } },
  blockExplorers: { default: { name: "Blockscout", url: EXPLORER_URL } },
  contracts: {
    multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" },
  },
});

export const account: Account = privateKeyToAccount(config.PRIVATE_KEY as `0x${string}`);

const transport = fallback([
  http(config.RPC_URL, { timeout: 15_000, retryCount: 2 }),
  http(config.RPC_FALLBACK_URL, { timeout: 20_000, retryCount: 2 }),
]);

// batch.multicall menggabungkan banyak readContract jadi satu eth_call (penting:
// RPC fallback Blockscout rate-limit ketat, dan RPC resmi bisa diblokir ISP).
export const publicClient: PublicClient = createPublicClient({
  chain: robinhoodChain,
  transport,
  batch: { multicall: { wait: 50 } },
});

export const walletClient: WalletClient = createWalletClient({
  chain: robinhoodChain,
  transport,
  account,
});

export interface PreflightResult {
  ok: boolean;
  primaryOk: boolean;
  fallbackOk: boolean;
  blockNumber: bigint | null;
  warning: string | null;
}

/** Cek konektivitas RPC saat boot. Deteksi blokir ISP (mis. Telkomsel memblokir *.robinhood.com). */
export async function preflightRpc(): Promise<PreflightResult> {
  const tryRpc = async (url: string): Promise<bigint | null> => {
    try {
      const client = createPublicClient({ chain: robinhoodChain, transport: http(url, { timeout: 10_000, retryCount: 1 }) });
      const id = await client.getChainId();
      if (id !== CHAIN_ID) throw new Error(`chain ID salah: ${id}`);
      return await client.getBlockNumber();
    } catch (err) {
      logger.warn({ url, err: (err as Error).message?.slice(0, 200) }, "RPC gagal");
      return null;
    }
  };

  const primaryBlock = await tryRpc(config.RPC_URL);
  const fallbackBlock = primaryBlock === null ? await tryRpc(config.RPC_FALLBACK_URL) : null;

  const primaryOk = primaryBlock !== null;
  const fallbackOk = fallbackBlock !== null;
  let warning: string | null = null;
  if (!primaryOk && fallbackOk) {
    warning =
      "⚠️ RPC utama (rpc.mainnet.chain.robinhood.com) tidak bisa diakses — kemungkinan diblokir ISP " +
      "(Telkomsel memblokir *.robinhood.com). Bot jalan pakai RPC cadangan Blockscout (lebih lambat, kurang andal untuk kirim TX). " +
      "Saran: aktifkan VPN/DNS-over-HTTPS, atau isi RPC_URL lain di .env.";
  } else if (!primaryOk && !fallbackOk) {
    warning = "❌ Semua RPC gagal diakses. Periksa koneksi internet / VPN, lalu restart bot.";
  }

  return {
    ok: primaryOk || fallbackOk,
    primaryOk,
    fallbackOk,
    blockNumber: primaryBlock ?? fallbackBlock,
    warning,
  };
}
