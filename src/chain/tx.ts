// Helper eksekusi transaksi: selalu simulasi eth_call dulu, hormati DRY_RUN, tunggu receipt.
import type { TransactionReceipt } from "viem";
import { config } from "../config";
import { logger } from "../logger";
import type { Address } from "../types";
import { account, publicClient, walletClient } from "./client";

export interface TxResult {
  dryRun: boolean;
  txHash: string | null;
  receipt: TransactionReceipt | null;
  /** catatan tambahan (mis. simulasi dilewati saat DRY_RUN karena approval belum ada) */
  note?: string;
}

export async function simulateAndSend(params: {
  to: Address;
  data: `0x${string}`;
  value?: bigint;
  label: string;
  /** false = lewati simulasi (hanya dipakai DRY_RUN saat approval belum ada sehingga simulasi pasti revert) */
  simulate?: boolean;
}): Promise<TxResult> {
  const { to, data, value = 0n, label, simulate = true } = params;

  if (config.DRY_RUN && !simulate) {
    logger.info({ label, to }, "DRY_RUN: simulasi dilewati (approval belum ada di wallet)");
    return {
      dryRun: true,
      txHash: null,
      receipt: null,
      note: "simulasi dilewati — wallet belum punya approval (di mode live, approve dikirim otomatis lebih dulu)",
    };
  }

  // Simulasi — kalau revert, jangan kirim.
  try {
    await publicClient.call({ account: account.address, to, data, value });
  } catch (err) {
    const msg = (err as Error).message?.split("\n").slice(0, 3).join(" ") ?? "revert";
    throw new Error(`Simulasi ${label} gagal — transaksi TIDAK dikirim.\n${msg}`);
  }

  if (config.DRY_RUN) {
    logger.info({ label, to }, "DRY_RUN: simulasi OK, transaksi tidak dikirim");
    return { dryRun: true, txHash: null, receipt: null };
  }

  const txHash = await walletClient.sendTransaction({
    account,
    chain: walletClient.chain,
    to,
    data,
    value,
  });
  logger.info({ label, txHash }, "tx terkirim, menunggu konfirmasi");
  let receipt: TransactionReceipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
  } catch {
    // Timeout ≠ gagal: tx bisa saja mined telat. Poll manual lebih lama sebelum menyerah.
    logger.warn({ label, txHash }, "receipt timeout — polling ulang hingga 3 menit");
    receipt = await pollReceipt(txHash, 180_000).catch(() => {
      throw new Error(
        `Transaksi ${label} SUDAH DIKIRIM (${txHash}) tapi konfirmasinya belum terlihat. ` +
          `JANGAN ulangi transaksi — cek dulu di explorer: https://robinhoodchain.blockscout.com/tx/${txHash}`,
      );
    });
  }
  if (receipt.status !== "success") {
    throw new Error(`Transaksi ${label} REVERT on-chain: ${txHash}`);
  }
  return { dryRun: false, txHash, receipt };
}

async function pollReceipt(hash: `0x${string}`, timeoutMs: number): Promise<TransactionReceipt> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = await publicClient.getTransactionReceipt({ hash }).catch(() => null);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 6_000));
  }
  throw new Error("receipt tidak ditemukan");
}

const ERC721_TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO_TOPIC = "0x0000000000000000000000000000000000000000000000000000000000000000";

/** Ambil tokenId NFT yang baru di-mint (event Transfer from=0x0) dari receipt. */
export function mintedTokenId(receipt: TransactionReceipt, nftContract: Address): bigint {
  for (const log of receipt.logs) {
    if (
      log.address.toLowerCase() === nftContract.toLowerCase() &&
      log.topics[0] === ERC721_TRANSFER_TOPIC &&
      log.topics[1] === ZERO_TOPIC &&
      log.topics[3]
    ) {
      return BigInt(log.topics[3]);
    }
  }
  throw new Error("tokenId NFT tidak ditemukan di receipt");
}
