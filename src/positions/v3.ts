// Eksekusi posisi Uniswap v3: mint / collect / close via NonfungiblePositionManager.
import { CurrencyAmount, Percent } from "../vendor/uniswap-sdk-core";
import { NonfungiblePositionManager } from "../vendor/uniswap-v3-sdk";
import { maxUint128 } from "viem";
import { ADDR } from "../chain/addresses";
import { v3PositionManagerAbi } from "../chain/abis";
import { ensureErc20Approval } from "../chain/approvals";
import { account, publicClient } from "../chain/client";
import { mintedTokenId, simulateAndSend, type TxResult } from "../chain/tx";
import type { PoolInfo, PositionRow } from "../types";
import {
  buildV3Pool,
  deadline,
  freshV3State,
  memeToken,
  poolInfoFromRow,
  positionFromUsdg,
  slippagePercent,
  usdgToken,
  V3PositionSdk,
} from "./sdk";

export async function mintV3(
  pool: PoolInfo,
  tickLower: number,
  tickUpper: number,
  amountUsdgRaw: bigint,
  slippagePct: number,
): Promise<TxResult & { tokenId: string | null; liquidity: string }> {
  const state = await freshV3State(pool.poolId);
  const sdkPool = buildV3Pool({
    token: pool.token,
    tokenDecimals: pool.tokenDecimals,
    tokenSymbol: pool.tokenSymbol,
    feePips: pool.feePips,
    tickSpacing: pool.tickSpacing,
    state,
  });
  const position = positionFromUsdg(V3PositionSdk, sdkPool, pool.usdgIs0, tickLower, tickUpper, amountUsdgRaw);
  if (position.liquidity.toString() === "0") {
    throw new Error("Liquidity hasil kalkulasi 0 — range terlalu sempit atau amount terlalu kecil.");
  }

  const approvalsReady = await ensureErc20Approval(ADDR.usdg, ADDR.v3PositionManager, amountUsdgRaw);

  const { calldata, value } = NonfungiblePositionManager.addCallParameters(position, {
    recipient: account.address,
    slippageTolerance: slippagePercent(slippagePct),
    deadline: deadline(),
  });

  const res = await simulateAndSend({
    to: ADDR.v3PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "mint v3",
    simulate: approvalsReady,
  });
  const tokenId = res.receipt ? mintedTokenId(res.receipt, ADDR.v3PositionManager).toString() : null;
  return { ...res, tokenId, liquidity: position.liquidity.toString() };
}

/** Fee pending v3: simulasi collect(max) — NPM melakukan poke internal sehingga hasil sudah termasuk growth terbaru. */
export async function pendingFeesV3(row: PositionRow): Promise<{ amount0: bigint; amount1: bigint }> {
  const { result } = await publicClient.simulateContract({
    address: ADDR.v3PositionManager,
    abi: v3PositionManagerAbi,
    functionName: "collect",
    args: [
      {
        tokenId: BigInt(row.token_id),
        recipient: account.address,
        amount0Max: maxUint128,
        amount1Max: maxUint128,
      },
    ],
    account: account.address,
  });
  return { amount0: result[0], amount1: result[1] };
}

export async function collectV3(row: PositionRow): Promise<TxResult> {
  const info = poolInfoFromRow(row);
  const meme = memeToken(info.token, info.tokenDecimals, info.tokenSymbol);
  const token0 = row.usdg_is0 ? usdgToken : meme;
  const token1 = row.usdg_is0 ? meme : usdgToken;
  const fees = await pendingFeesV3(row);
  const { calldata, value } = NonfungiblePositionManager.collectCallParameters({
    tokenId: row.token_id,
    recipient: account.address,
    expectedCurrencyOwed0: CurrencyAmount.fromRawAmount(token0, fees.amount0.toString()),
    expectedCurrencyOwed1: CurrencyAmount.fromRawAmount(token1, fees.amount1.toString()),
  });
  return simulateAndSend({
    to: ADDR.v3PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "collect v3",
  });
}

export async function closeV3(row: PositionRow, slippagePct: number): Promise<TxResult> {
  const info = poolInfoFromRow(row);
  const state = await freshV3State(info.poolId);
  const sdkPool = buildV3Pool({ ...info, state });

  const onchain = await publicClient.readContract({
    address: ADDR.v3PositionManager,
    abi: v3PositionManagerAbi,
    functionName: "positions",
    args: [BigInt(row.token_id)],
  });
  const liquidity = onchain[7];
  if (liquidity === 0n) throw new Error("Posisi v3 sudah tidak punya liquidity.");

  const position = new V3PositionSdk({
    pool: sdkPool,
    liquidity: liquidity.toString(),
    tickLower: row.tick_lower,
    tickUpper: row.tick_upper,
  });
  const meme = memeToken(info.token, info.tokenDecimals, info.tokenSymbol);
  const token0 = row.usdg_is0 ? usdgToken : meme;
  const token1 = row.usdg_is0 ? meme : usdgToken;
  const fees = await pendingFeesV3(row);

  const { calldata, value } = NonfungiblePositionManager.removeCallParameters(position, {
    tokenId: row.token_id,
    liquidityPercentage: new Percent(1, 1),
    slippageTolerance: slippagePercent(slippagePct),
    deadline: deadline(),
    burnToken: true,
    collectOptions: {
      recipient: account.address,
      expectedCurrencyOwed0: CurrencyAmount.fromRawAmount(token0, fees.amount0.toString()),
      expectedCurrencyOwed1: CurrencyAmount.fromRawAmount(token1, fees.amount1.toString()),
    },
  });
  return simulateAndSend({
    to: ADDR.v3PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "close v3",
  });
}
