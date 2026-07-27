// Resolusi data pool on-chain: v4 PoolKey via PositionManager.poolKeys, slot0 via StateView; v3 via kontrak pool.
import { getAddress } from "viem";
import { ADDR, DYNAMIC_FEE_FLAG, ZERO_ADDRESS } from "../chain/addresses";
import { stateViewAbi, v3PoolAbi, v4PositionManagerAbi } from "../chain/abis";
import { publicClient } from "../chain/client";
import type { Address } from "../types";

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export interface OnchainPoolState {
  key: PoolKey;
  sqrtPriceX96: bigint;
  tick: number;
  isDynamicFee: boolean;
}

/** v4: poolId bytes32 → PoolKey + slot0. */
export async function v4PoolState(poolId: string): Promise<OnchainPoolState> {
  const id = poolId as `0x${string}`;
  const bytes25 = id.slice(0, 2 + 50) as `0x${string}`; // 25 byte pertama
  const [keyRaw, slot0] = await Promise.all([
    publicClient.readContract({
      address: ADDR.v4PositionManager,
      abi: v4PositionManagerAbi,
      functionName: "poolKeys",
      args: [bytes25],
    }),
    publicClient.readContract({
      address: ADDR.v4StateView,
      abi: stateViewAbi,
      functionName: "getSlot0",
      args: [id],
    }),
  ]);
  const [currency0, currency1, fee, tickSpacing, hooks] = keyRaw;
  if (currency0 === ZERO_ADDRESS && currency1 === ZERO_ADDRESS) {
    throw new Error(`PoolKey tidak ditemukan untuk poolId ${poolId} (pool belum pernah di-mint via PositionManager?)`);
  }
  return {
    key: {
      currency0: getAddress(currency0) as Address,
      currency1: getAddress(currency1) as Address,
      fee: Number(fee),
      tickSpacing: Number(tickSpacing),
      hooks: getAddress(hooks) as Address,
    },
    sqrtPriceX96: slot0[0],
    tick: Number(slot0[1]),
    isDynamicFee: (Number(fee) & DYNAMIC_FEE_FLAG) !== 0,
  };
}

/** v3: alamat pool → token0/1, fee, tickSpacing, slot0. */
export async function v3PoolState(poolAddress: string): Promise<OnchainPoolState> {
  const addr = poolAddress as Address;
  const [token0, token1, fee, tickSpacing, slot0] = await Promise.all([
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "token0" }),
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "token1" }),
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "fee" }),
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "tickSpacing" }),
    publicClient.readContract({ address: addr, abi: v3PoolAbi, functionName: "slot0" }),
  ]);
  return {
    key: {
      currency0: getAddress(token0) as Address,
      currency1: getAddress(token1) as Address,
      fee: Number(fee),
      tickSpacing: Number(tickSpacing),
      hooks: ZERO_ADDRESS,
    },
    sqrtPriceX96: slot0[0],
    tick: Number(slot0[1]),
    isDynamicFee: false,
  };
}

/** Harga human "USDG per token" dari sqrtPriceX96 (float — untuk tampilan & validasi, bukan tick math). */
export function priceUsdgPerToken(sqrtPriceX96: bigint, usdgIs0: boolean, tokenDecimals: number): number {
  const sqrt = Number(sqrtPriceX96) / 2 ** 96;
  const pRaw = sqrt * sqrt; // token1_raw per token0_raw
  if (usdgIs0) {
    // P = TOKENraw/USDGraw → USDG per token = 10^dT / (P * 10^6)
    return 10 ** tokenDecimals / (pRaw * 10 ** 6);
  }
  // P = USDGraw/TOKENraw → USDG per token = P * 10^dT / 10^6
  return (pRaw * 10 ** tokenDecimals) / 10 ** 6;
}
