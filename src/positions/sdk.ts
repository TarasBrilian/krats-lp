// Adaptor SDK Uniswap: bangun objek Token/Pool/Position dari data on-chain kita.
import { Percent, Token } from "../vendor/uniswap-sdk-core";
import { FeeAmount, Pool as V3PoolSdk, Position as V3PositionSdk, TICK_SPACINGS } from "../vendor/uniswap-v3-sdk";
import { Pool as V4PoolSdk, Position as V4PositionSdk } from "../vendor/uniswap-v4-sdk";
import { ADDR, CHAIN_ID, USDG_DECIMALS, ZERO_ADDRESS } from "../chain/addresses";
import { stateViewAbi, v3PoolAbi, v4PositionManagerAbi } from "../chain/abis";
import { publicClient } from "../chain/client";
import type { Address, PoolInfo, PositionRow } from "../types";

export const usdgToken = new Token(CHAIN_ID, ADDR.usdg, USDG_DECIMALS, "USDG", "Global Dollar");

export function memeToken(address: Address, decimals: number, symbol: string): Token {
  return new Token(CHAIN_ID, address, decimals, symbol);
}

export function slippagePercent(pct: number): Percent {
  return new Percent(Math.round(pct * 100), 10_000);
}

export function deadline(secs = 900): number {
  return Math.floor(Date.now() / 1000) + secs;
}

interface FreshPoolState {
  sqrtPriceX96: bigint;
  tick: number;
  liquidity: bigint;
}

export async function freshV4State(poolId: string): Promise<FreshPoolState> {
  const id = poolId as `0x${string}`;
  const [slot0, liquidity] = await Promise.all([
    publicClient.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: "getSlot0", args: [id] }),
    publicClient.readContract({ address: ADDR.v4StateView, abi: stateViewAbi, functionName: "getLiquidity", args: [id] }),
  ]);
  return { sqrtPriceX96: slot0[0], tick: Number(slot0[1]), liquidity };
}

export async function freshV3State(poolAddress: string): Promise<FreshPoolState> {
  const addr = poolAddress as Address;
  const [slot0, liquidity] = await Promise.all([
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "slot0" }),
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "liquidity" }),
  ]);
  return { sqrtPriceX96: slot0[0], tick: Number(slot0[1]), liquidity };
}

/** Bangun v4 Pool SDK; sekaligus verifikasi poolId cocok (proteksi salah rekonstruksi PoolKey). */
export function buildV4Pool(info: {
  token: Address;
  tokenDecimals: number;
  tokenSymbol: string;
  feePips: number;
  tickSpacing: number;
  poolId: string;
  state: FreshPoolState;
}): V4PoolSdk {
  const meme = memeToken(info.token, info.tokenDecimals, info.tokenSymbol);
  const pool = new V4PoolSdk(
    usdgToken,
    meme,
    info.feePips,
    info.tickSpacing,
    ZERO_ADDRESS,
    info.state.sqrtPriceX96.toString(),
    info.state.liquidity.toString(),
    info.state.tick,
  );
  if (pool.poolId.toLowerCase() !== info.poolId.toLowerCase()) {
    throw new Error(`PoolKey tidak cocok dengan poolId (rekonstruksi salah): ${pool.poolId} vs ${info.poolId}`);
  }
  return pool;
}

export function buildV3Pool(info: {
  token: Address;
  tokenDecimals: number;
  tokenSymbol: string;
  feePips: number;
  tickSpacing: number;
  state: FreshPoolState;
}): V3PoolSdk {
  // v3-sdk menurunkan tickSpacing dari tabel TICK_SPACINGS[fee]; fee custom perlu didaftarkan dulu.
  if (!(info.feePips in TICK_SPACINGS)) {
    (TICK_SPACINGS as Record<number, number>)[info.feePips] = info.tickSpacing;
  }
  const meme = memeToken(info.token, info.tokenDecimals, info.tokenSymbol);
  return new V3PoolSdk(
    usdgToken,
    meme,
    info.feePips as FeeAmount,
    info.state.sqrtPriceX96.toString(),
    info.state.liquidity.toString(),
    info.state.tick,
  );
}

/** Posisi one-sided USDG → liquidity dari sisi USDG saja. */
export function positionFromUsdg<TPool extends V3PoolSdk | V4PoolSdk, TPos>(
  PositionClass: {
    fromAmount0: (a: { pool: TPool; tickLower: number; tickUpper: number; amount0: string; useFullPrecision: boolean }) => TPos;
    fromAmount1: (a: { pool: TPool; tickLower: number; tickUpper: number; amount1: string }) => TPos;
  },
  pool: TPool,
  usdgIs0: boolean,
  tickLower: number,
  tickUpper: number,
  amountUsdgRaw: bigint,
): TPos {
  return usdgIs0
    ? PositionClass.fromAmount0({ pool, tickLower, tickUpper, amount0: amountUsdgRaw.toString(), useFullPrecision: true })
    : PositionClass.fromAmount1({ pool, tickLower, tickUpper, amount1: amountUsdgRaw.toString() });
}

/** Liquidity NFT posisi v4 saat ini (on-chain). */
export async function v4PositionLiquidity(tokenId: string): Promise<bigint> {
  return publicClient.readContract({
    address: ADDR.v4PositionManager,
    abi: v4PositionManagerAbi,
    functionName: "getPositionLiquidity",
    args: [BigInt(tokenId)],
  });
}

export { V3PoolSdk, V3PositionSdk, V4PoolSdk, V4PositionSdk };

/** Rekonstruksi info pool dari baris DB (untuk collect/close/monitor). */
export function poolInfoFromRow(row: PositionRow): {
  token: Address;
  tokenDecimals: number;
  tokenSymbol: string;
  feePips: number;
  tickSpacing: number;
  poolId: string;
} {
  return {
    token: row.token_address as Address,
    tokenDecimals: row.token_decimals,
    tokenSymbol: row.token_symbol,
    feePips: row.fee_pips,
    tickSpacing: row.tick_spacing,
    poolId: row.pool_id,
  };
}

export type { PoolInfo };
