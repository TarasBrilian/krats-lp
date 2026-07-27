// Swap token meme → USDG lewat rute terbaik (quote semua pool USDG v3+v4, ambil output tertinggi).
import { Actions, V4Planner } from "../vendor/uniswap-v4-sdk";
import { encodeFunctionData, parseUnits } from "viem";
import { ADDR, ZERO_ADDRESS } from "../chain/addresses";
import { swapRouter02Abi, universalRouterAbi, v3QuoterV2Abi, v4QuoterAbi } from "../chain/abis";
import { ensureErc20Approval, ensurePermit2Approval } from "../chain/approvals";
import { account, publicClient } from "../chain/client";
import { tokenBalance } from "../chain/erc20";
import { simulateAndSend, type TxResult } from "../chain/tx";
import { logger } from "../logger";
import { discoverUsdgPools, isLpSupported } from "../pools/discovery";
import type { Address, PoolInfo } from "../types";

const UR_COMMAND_V4_SWAP = "0x10";

interface Quote {
  pool: PoolInfo;
  amountOut: bigint;
}

function v4PoolKey(pool: PoolInfo) {
  const currency0 = pool.usdgIs0 ? ADDR.usdg : pool.token;
  const currency1 = pool.usdgIs0 ? pool.token : ADDR.usdg;
  return { currency0, currency1, fee: pool.feePips, tickSpacing: pool.tickSpacing, hooks: ZERO_ADDRESS };
}

async function quotePool(pool: PoolInfo, tokenIn: Address, amountIn: bigint): Promise<bigint> {
  if (pool.version === "v4") {
    const zeroForOne = !pool.usdgIs0; // input = token meme; jika meme = currency0 → zeroForOne
    const { result } = await publicClient.simulateContract({
      address: ADDR.v4Quoter,
      abi: v4QuoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: v4PoolKey(pool), zeroForOne, exactAmount: amountIn, hookData: "0x" }],
      account: account.address,
    });
    return result[0];
  }
  const { result } = await publicClient.simulateContract({
    address: ADDR.v3QuoterV2,
    abi: v3QuoterV2Abi,
    functionName: "quoteExactInputSingle",
    args: [{ tokenIn, tokenOut: ADDR.usdg, amountIn, fee: pool.feePips, sqrtPriceLimitX96: 0n }],
    account: account.address,
  });
  return result[0];
}

export interface SwapResult extends TxResult {
  amountIn: bigint;
  quotedOut: bigint;
  route: string;
}

/** Swap SELURUH saldo `token` di wallet ke USDG.
 *  Return null HANYA jika saldo 0 (tidak ada yang perlu di-swap).
 *  THROW jika tidak ada pool/rute atau semua quote gagal — pemanggil WAJIB
 *  menangkap dan melaporkan (token nyangkut di wallet). */
export async function swapAllToUsdg(
  token: Address,
  tokenSymbol: string,
  slippagePct: number,
  knownPools?: PoolInfo[],
): Promise<SwapResult | null> {
  const amountIn = await tokenBalance(token, account.address as Address);
  if (amountIn === 0n) return null;

  const pools =
    knownPools ?? (await discoverUsdgPools(token)).pools;
  const candidates = pools.filter((p) => isLpSupported(p).ok);
  if (candidates.length === 0) {
    // throw supaya pemanggil bisa MELAPORKAN token nyangkut, bukan diam
    throw new Error(`tidak ada pool USDG (hookless) untuk swap ${tokenSymbol} — token disimpan di wallet`);
  }

  const quotes: Quote[] = [];
  for (const pool of candidates) {
    try {
      quotes.push({ pool, amountOut: await quotePool(pool, token, amountIn) });
    } catch (err) {
      logger.debug({ pool: pool.poolId, err: (err as Error).message }, "quote gagal");
    }
  }
  const best = quotes.sort((a, b) => (b.amountOut > a.amountOut ? 1 : -1))[0];
  if (!best || best.amountOut === 0n) {
    throw new Error(`semua quote swap ${tokenSymbol}→USDG gagal — token disimpan di wallet`);
  }

  const minOut = (best.amountOut * BigInt(Math.round((100 - slippagePct) * 1000))) / 100_000n;
  const deadlineTs = BigInt(Math.floor(Date.now() / 1000) + 600);
  const route = `${best.pool.version} ${(best.pool.feePips / 10_000).toFixed(2)}%`;

  if (best.pool.version === "v3") {
    await ensureErc20Approval(token, ADDR.v3SwapRouter02, amountIn);
    const data = encodeFunctionData({
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: token,
          tokenOut: ADDR.usdg,
          fee: best.pool.feePips,
          recipient: account.address,
          amountIn,
          amountOutMinimum: minOut,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    const res = await simulateAndSend({ to: ADDR.v3SwapRouter02, data, label: `swap ${tokenSymbol}→USDG (v3)` });
    return { ...res, amountIn, quotedOut: best.amountOut, route };
  }

  // v4 via UniversalRouter
  await ensurePermit2Approval(token, ADDR.universalRouter, amountIn);
  const planner = new V4Planner();
  const zeroForOne = !best.pool.usdgIs0;
  planner.addAction(Actions.SWAP_EXACT_IN_SINGLE, [
    {
      poolKey: v4PoolKey(best.pool),
      zeroForOne,
      amountIn: amountIn.toString(),
      amountOutMinimum: minOut.toString(),
      hookData: "0x",
    },
  ]);
  planner.addAction(Actions.SETTLE_ALL, [token, amountIn.toString()]);
  planner.addAction(Actions.TAKE_ALL, [ADDR.usdg, minOut.toString()]);
  const encoded = planner.finalize();

  const data = encodeFunctionData({
    abi: universalRouterAbi,
    functionName: "execute",
    args: [UR_COMMAND_V4_SWAP, [encoded as `0x${string}`], deadlineTs],
  });
  const res = await simulateAndSend({ to: ADDR.universalRouter, data, label: `swap ${tokenSymbol}→USDG (v4)` });
  return { ...res, amountIn, quotedOut: best.amountOut, route };
}
