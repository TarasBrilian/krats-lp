// Layer layanan posisi: preview, buka, collect, close — dipakai bot & monitor.
import { formatUnits, parseUnits } from "viem";
import { ADDR, USDG_DECIMALS } from "../chain/addresses";
import { v3PositionManagerAbi, v4PositionManagerAbi } from "../chain/abis";
import { account, publicClient } from "../chain/client";
import { tokenBalance } from "../chain/erc20";
import { config } from "../config";
import {
  addCollectedFees,
  deployedUsdg,
  getSettings,
  getTokenEntry,
  insertPosition,
  logEvent,
  markClosedIfOpen,
  openPositions,
  recordTokenEntry,
  setTokenCooldown,
} from "../db/db";
import { logger } from "../logger";
import { priceUsdgPerToken } from "../pools/poolkey";
import { swapAllToUsdg, type SwapResult } from "../swap/swap";
import type { Address, PoolInfo, PositionRow } from "../types";
import { computeRangeTicks, isOneSidedUsdg, type RangeTicks } from "./math";
import {
  buildV3Pool,
  buildV4Pool,
  freshV3State,
  freshV4State,
  poolInfoFromRow,
  V3PositionSdk,
  V4PositionSdk,
} from "./sdk";
import { closeV3, collectV3, mintV3, pendingFeesV3 } from "./v3";
import { closeV4, collectV4, mintV4, pendingFeesV4 } from "./v4";

export function previewTicks(pool: PoolInfo, minPrice: number, maxPrice: number): RangeTicks {
  return computeRangeTicks(minPrice, maxPrice, pool.usdgIs0, pool.tokenDecimals, pool.tickSpacing);
}

export interface OpenResult {
  dryRun: boolean;
  positionId: number | null;
  tokenId: string | null;
  txHash: string | null;
  tickLower: number;
  tickUpper: number;
  note?: string;
}

export async function openLpPosition(
  pool: PoolInfo,
  minPrice: number,
  maxPrice: number,
  amountUsdg: number,
): Promise<OpenResult> {
  const s = getSettings();

  // Guard di TITIK EKSEKUSI (bukan hanya saat input wizard) — kondisi bisa berubah
  // antara input dan klik konfirmasi (stop-loss baru, posisi lain terbuka, dll.).
  if (!(amountUsdg >= 1)) throw new Error("Deposit minimal 1 USDG.");
  if (amountUsdg > s.max_per_position_usdg) {
    throw new Error(`Deposit ${amountUsdg} melebihi max per posisi (${s.max_per_position_usdg} USDG).`);
  }
  const open = openPositions();
  if (open.length >= s.max_positions) {
    throw new Error(`Sudah ada ${open.length} posisi terbuka (batas ${s.max_positions}).`);
  }
  const sisa = Math.round((s.budget_usdg - deployedUsdg()) * 1e6) / 1e6;
  if (amountUsdg > sisa) {
    throw new Error(`Deposit ${amountUsdg} melebihi sisa budget bot (${sisa.toFixed(2)} USDG).`);
  }
  const guard = reentryGuard(pool.token);
  if (!guard.allowed) {
    throw new Error(`Token ${pool.tokenSymbol} diblokir: ${guard.reason}.`);
  }

  const ticks = previewTicks(pool, minPrice, maxPrice);

  // Re-validasi one-sided dengan harga TERBARU (harga bisa bergerak sejak wizard dimulai).
  const state = pool.version === "v4" ? await freshV4State(pool.poolId) : await freshV3State(pool.poolId);
  if (!isOneSidedUsdg(state.tick, ticks, pool.usdgIs0)) {
    const now = priceUsdgPerToken(state.sqrtPriceX96, pool.usdgIs0, pool.tokenDecimals);
    throw new Error(
      `Harga sudah bergerak ke ${now.toPrecision(6)} — range tidak lagi sepenuhnya di bawah harga. Ulangi dengan range baru.`,
    );
  }

  const amountRaw = parseUnits(amountUsdg.toString(), USDG_DECIMALS);
  const res =
    pool.version === "v4"
      ? await mintV4(pool, ticks.tickLower, ticks.tickUpper, amountRaw, s.slippage_pct)
      : await mintV3(pool, ticks.tickLower, ticks.tickUpper, amountRaw, s.slippage_pct);

  if (res.dryRun) {
    return { dryRun: true, positionId: null, tokenId: null, txHash: null, note: res.note, ...ticks };
  }

  const positionId = insertPosition({
    version: pool.version,
    token_id: res.tokenId!,
    pool_id: pool.poolId,
    token_address: pool.token.toLowerCase(),
    token_symbol: pool.tokenSymbol,
    token_decimals: pool.tokenDecimals,
    usdg_is0: pool.usdgIs0 ? 1 : 0,
    fee_pips: pool.feePips,
    tick_spacing: pool.tickSpacing,
    tick_lower: ticks.tickLower,
    tick_upper: ticks.tickUpper,
    min_price: String(ticks.alignedMinPrice),
    max_price: String(ticks.alignedMaxPrice),
    deposit_usdg: String(amountUsdg),
    liquidity: res.liquidity,
    created_at: Date.now(),
    sl_buffer_pct: null,
    sl_confirm_secs: null,
  });
  recordTokenEntry(pool.token, pool.tokenSymbol);
  logEvent("open", positionId, { txHash: res.txHash, tokenId: res.tokenId, amountUsdg });
  return { dryRun: false, positionId, tokenId: res.tokenId, txHash: res.txHash, ...ticks };
}

export interface PositionStatus {
  row: PositionRow;
  currentPrice: number;
  currentTick: number;
  inRange: boolean;
  feeUsdg: number;
  feeToken: number;
  feeUsd: number;
  /** v4 saja: liquidity NFT posisi (0 = posisi sudah tidak ada on-chain). null untuk v3. */
  v4Liquidity: bigint | null;
  /** komposisi posisi saat ini (di luar fee pending) */
  amountUsdg: number;
  amountToken: number;
  /** nilai posisi ≈ USDG + token × harga sekarang (tanpa fee pending) */
  valueUsd: number;
}

export async function positionStatus(row: PositionRow): Promise<PositionStatus> {
  const state = row.version === "v4" ? await freshV4State(row.pool_id) : await freshV3State(row.pool_id);
  const usdgIs0 = row.usdg_is0 === 1;
  const currentPrice = priceUsdgPerToken(state.sqrtPriceX96, usdgIs0, row.token_decimals);
  let fees: { amount0: bigint; amount1: bigint };
  let v4Liquidity: bigint | null = null;
  let liquidity: bigint;
  if (row.version === "v4") {
    const f = await pendingFeesV4(row);
    fees = f;
    v4Liquidity = f.liquidity;
    liquidity = f.liquidity;
  } else {
    fees = await pendingFeesV3(row);
    const onchain = await publicClient.readContract({
      address: ADDR.v3PositionManager,
      abi: v3PositionManagerAbi,
      functionName: "positions",
      args: [BigInt(row.token_id)],
    });
    liquidity = onchain[7];
  }

  // Komposisi posisi saat ini (jumlah USDG & token) dari liquidity via SDK Position.
  let amount0 = 0;
  let amount1 = 0;
  if (liquidity > 0n) {
    const info = poolInfoFromRow(row);
    const pos =
      row.version === "v4"
        ? new V4PositionSdk({
            pool: buildV4Pool({ ...info, state }),
            liquidity: liquidity.toString(),
            tickLower: row.tick_lower,
            tickUpper: row.tick_upper,
          })
        : new V3PositionSdk({
            pool: buildV3Pool({ ...info, state }),
            liquidity: liquidity.toString(),
            tickLower: row.tick_lower,
            tickUpper: row.tick_upper,
          });
    amount0 = Number(pos.amount0.toExact());
    amount1 = Number(pos.amount1.toExact());
  }
  const amountUsdg = usdgIs0 ? amount0 : amount1;
  const amountToken = usdgIs0 ? amount1 : amount0;

  const usdgRaw = usdgIs0 ? fees.amount0 : fees.amount1;
  const tokenRaw = usdgIs0 ? fees.amount1 : fees.amount0;
  const feeUsdg = Number(formatUnits(usdgRaw, USDG_DECIMALS));
  const feeToken = Number(formatUnits(tokenRaw, row.token_decimals));
  return {
    row,
    currentPrice,
    currentTick: state.tick,
    inRange: state.tick >= row.tick_lower && state.tick < row.tick_upper,
    feeUsdg,
    feeToken,
    feeUsd: feeUsdg + feeToken * currentPrice,
    v4Liquidity,
    amountUsdg,
    amountToken,
    valueUsd: amountUsdg + amountToken * currentPrice,
  };
}

export interface CollectSummary {
  dryRun: boolean;
  txHash: string | null;
  feeUsd: number;
  swap: SwapResult | null;
  /** pesan kegagalan swap (token nyangkut di wallet) — WAJIB ditampilkan ke user */
  swapError: string | null;
}

export async function collectPosition(row: PositionRow): Promise<CollectSummary> {
  const s = getSettings();
  const status = await positionStatus(row);
  const res = row.version === "v4" ? await collectV4(row) : await collectV3(row);
  if (res.dryRun) return { dryRun: true, txHash: null, feeUsd: status.feeUsd, swap: null, swapError: null };

  let swapError: string | null = null;
  const swap = await swapAllToUsdg(row.token_address as Address, row.token_symbol, s.slippage_pct).catch((err) => {
    swapError = (err as Error).message;
    logger.error({ err: swapError }, "swap fee gagal — token tetap di wallet");
    return null;
  });
  addCollectedFees(row.id, status.feeUsd); // increment atomik di SQL, aman terhadap race
  logEvent("collect", row.id, { txHash: res.txHash, feeUsd: status.feeUsd, swapTx: swap?.txHash ?? null, swapError });
  return { dryRun: false, txHash: res.txHash, feeUsd: status.feeUsd, swap, swapError };
}

export interface CloseSummary {
  dryRun: boolean;
  txHash: string | null;
  usdgRecovered: number; // total USDG masuk wallet (close + swap)
  swap: SwapResult | null;
  /** pesan kegagalan swap (token nyangkut di wallet) — WAJIB ditampilkan ke user */
  swapError: string | null;
  reason: "manual" | "stoploss";
}

export async function closePosition(
  row: PositionRow,
  reason: "manual" | "stoploss",
  slippageOverridePct?: number,
): Promise<CloseSummary> {
  const s = getSettings();
  const slippage = slippageOverridePct ?? s.slippage_pct;
  const usdgBefore = await tokenBalance(ADDR.usdg, account.address as Address);

  const res = row.version === "v4" ? await closeV4(row, slippage) : await closeV3(row, slippage);
  if (res.dryRun) return { dryRun: true, txHash: null, usdgRecovered: 0, swap: null, swapError: null, reason };

  // Tandai closed SEGERA setelah tx close terkonfirmasi — sebelum swap/pengukuran yang bisa gagal,
  // supaya crash di langkah berikutnya tidak meninggalkan baris 'open' hantu.
  markClosedIfOpen(row.id, reason === "stoploss" ? "stopped" : "closed");
  if (reason === "stoploss") {
    const until = Date.now() + s.cooldown_hours * 3_600_000;
    setTokenCooldown(row.token_address, until);
  }

  let swapError: string | null = null;
  // pakai slippage yang sama dengan close-nya (termasuk eskalasi stop-loss) — di pasar
  // yang sedang dump, swap dengan slippage default justru jalur yang paling mungkin gagal
  const swap = await swapAllToUsdg(row.token_address as Address, row.token_symbol, slippage).catch((err) => {
    swapError = (err as Error).message;
    logger.error({ err: swapError }, "swap hasil close gagal — token tetap di wallet");
    return null;
  });

  const usdgAfter = await tokenBalance(ADDR.usdg, account.address as Address).catch(() => usdgBefore);
  const recovered = Number(formatUnits(usdgAfter - usdgBefore, USDG_DECIMALS));

  logEvent("close", row.id, { reason, txHash: res.txHash, recovered, swapTx: swap?.txHash ?? null, swapError });
  return { dryRun: false, txHash: res.txHash, usdgRecovered: recovered, swap, swapError, reason };
}

/**
 * Cek apakah NFT posisi masih ada on-chain (bisa hilang bila ditutup manual di UI Uniswap,
 * atau DB gagal ter-update setelah close). v3: positions() revert utk token burned;
 * v4: getPositionLiquidity = 0 (alur bot tidak pernah decrease sebagian).
 */
export async function positionExistsOnChain(row: PositionRow): Promise<boolean> {
  if (row.version === "v3") {
    try {
      const p = await publicClient.readContract({
        address: ADDR.v3PositionManager,
        abi: v3PositionManagerAbi,
        functionName: "positions",
        args: [BigInt(row.token_id)],
      });
      return p[7] > 0n; // liquidity
    } catch {
      return false;
    }
  }
  try {
    const liq = await publicClient.readContract({
      address: ADDR.v4PositionManager,
      abi: v4PositionManagerAbi,
      functionName: "getPositionLiquidity",
      args: [BigInt(row.token_id)],
    });
    return liq > 0n;
  } catch {
    return false;
  }
}

/** Rekonsiliasi: tandai baris 'open' yang NFT-nya sudah tidak ada. Return posisi yang ditandai. */
export async function reconcileOpenPositions(): Promise<PositionRow[]> {
  const ghosts: PositionRow[] = [];
  for (const row of openPositions()) {
    try {
      if (!(await positionExistsOnChain(row))) {
        markClosedIfOpen(row.id, "closed");
        logEvent("reconciled_external", row.id, { note: "posisi tidak ditemukan on-chain, ditandai closed" });
        ghosts.push(row);
      }
    } catch (err) {
      logger.warn({ id: row.id, err: (err as Error).message }, "rekonsiliasi gagal utk posisi ini — dilewati");
    }
  }
  return ghosts;
}

export function reentryGuard(token: Address): { allowed: boolean; reason: string | null } {
  const s = getSettings();
  const entry = getTokenEntry(token);
  if (entry.cooldown_until && entry.cooldown_until > Date.now()) {
    return { allowed: false, reason: `cooldown hingga ${new Date(entry.cooldown_until).toLocaleString("id-ID")}` };
  }
  if (entry.entry_count >= s.max_reentry) {
    return { allowed: false, reason: `sudah ${entry.entry_count}× entry (batas ${s.max_reentry})` };
  }
  return { allowed: true, reason: null };
}

export { config };
