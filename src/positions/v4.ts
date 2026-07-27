// Eksekusi posisi Uniswap v4: mint / collect / close via PositionManager.modifyLiquidities.
import { Percent } from "../vendor/uniswap-sdk-core";
import { V4PositionManager } from "../vendor/uniswap-v4-sdk";
import { toHex } from "viem";
import { ADDR } from "../chain/addresses";
import { stateViewAbi } from "../chain/abis";
import { ensurePermit2Approval } from "../chain/approvals";
import { account, publicClient } from "../chain/client";
import { mintedTokenId, simulateAndSend, type TxResult } from "../chain/tx";
import type { Address, PoolInfo, PositionRow } from "../types";
import {
  buildV4Pool,
  deadline,
  freshV4State,
  poolInfoFromRow,
  positionFromUsdg,
  slippagePercent,
  V4PositionSdk,
  v4PositionLiquidity,
} from "./sdk";

export async function mintV4(
  pool: PoolInfo,
  tickLower: number,
  tickUpper: number,
  amountUsdgRaw: bigint,
  slippagePct: number,
): Promise<TxResult & { tokenId: string | null; liquidity: string }> {
  const state = await freshV4State(pool.poolId);
  const sdkPool = buildV4Pool({
    token: pool.token,
    tokenDecimals: pool.tokenDecimals,
    tokenSymbol: pool.tokenSymbol,
    feePips: pool.feePips,
    tickSpacing: pool.tickSpacing,
    poolId: pool.poolId,
    state,
  });
  const position = positionFromUsdg(V4PositionSdk, sdkPool, pool.usdgIs0, tickLower, tickUpper, amountUsdgRaw);
  if (position.liquidity.toString() === "0") {
    throw new Error("Liquidity hasil kalkulasi 0 — range terlalu sempit atau amount terlalu kecil.");
  }

  const approvalsReady = await ensurePermit2Approval(ADDR.usdg, ADDR.v4PositionManager, amountUsdgRaw);

  const { calldata, value } = V4PositionManager.addCallParameters(position, {
    recipient: account.address,
    slippageTolerance: slippagePercent(slippagePct),
    deadline: deadline(),
  });

  const res = await simulateAndSend({
    to: ADDR.v4PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "mint v4",
    simulate: approvalsReady, // DRY_RUN tanpa approval: simulasi pasti revert — dilewati dengan catatan
  });
  const tokenId = res.receipt ? mintedTokenId(res.receipt, ADDR.v4PositionManager).toString() : null;
  return { ...res, tokenId, liquidity: position.liquidity.toString() };
}

async function buildPositionFromRow(row: PositionRow): Promise<{ position: InstanceType<typeof V4PositionSdk>; liquidity: bigint }> {
  const info = poolInfoFromRow(row);
  const [state, liquidity] = await Promise.all([freshV4State(info.poolId), v4PositionLiquidity(row.token_id)]);
  const sdkPool = buildV4Pool({ ...info, state });
  const position = new V4PositionSdk({
    pool: sdkPool,
    liquidity: liquidity.toString(),
    tickLower: row.tick_lower,
    tickUpper: row.tick_upper,
  });
  return { position, liquidity };
}

export async function collectV4(row: PositionRow): Promise<TxResult> {
  const { position } = await buildPositionFromRow(row);
  const { calldata, value } = V4PositionManager.collectCallParameters(position, {
    tokenId: row.token_id,
    recipient: account.address,
    slippageTolerance: new Percent(0),
    deadline: deadline(),
  });
  return simulateAndSend({
    to: ADDR.v4PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "collect v4",
  });
}

export async function closeV4(row: PositionRow, slippagePct: number): Promise<TxResult> {
  const { position } = await buildPositionFromRow(row);
  const { calldata, value } = V4PositionManager.removeCallParameters(position, {
    tokenId: row.token_id,
    liquidityPercentage: new Percent(1, 1),
    slippageTolerance: slippagePercent(slippagePct),
    deadline: deadline(),
    burnToken: true,
  });
  return simulateAndSend({
    to: ADDR.v4PositionManager,
    data: calldata as `0x${string}`,
    value: BigInt(value),
    label: "close v4",
  });
}

/** Fee pending (belum di-collect) dari fee growth on-chain. liquidity ikut dikembalikan (0 = posisi sudah tidak ada). */
export async function pendingFeesV4(row: PositionRow): Promise<{ amount0: bigint; amount1: bigint; liquidity: bigint }> {
  const poolId = row.pool_id as `0x${string}`;
  const salt = toHex(BigInt(row.token_id), { size: 32 });
  const [inside, posInfo] = await Promise.all([
    publicClient.readContract({
      address: ADDR.v4StateView,
      abi: stateViewAbi,
      functionName: "getFeeGrowthInside",
      args: [poolId, row.tick_lower, row.tick_upper],
    }),
    publicClient.readContract({
      address: ADDR.v4StateView,
      abi: stateViewAbi,
      functionName: "getPositionInfo",
      args: [poolId, ADDR.v4PositionManager as Address, row.tick_lower, row.tick_upper, salt],
    }),
  ]);
  const [fg0Now, fg1Now] = inside;
  const [liquidity, fg0Last, fg1Last] = posInfo;
  const Q128 = 1n << 128n;
  const amount0 = (liquidity * BigInt.asUintN(256, fg0Now - fg0Last)) / Q128;
  const amount1 = (liquidity * BigInt.asUintN(256, fg1Now - fg1Last)) / Q128;
  return { amount0, amount1, liquidity };
}
