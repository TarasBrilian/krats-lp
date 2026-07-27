// Discovery pool /USDG untuk satu token: GraphQL Uniswap utama, fallback GeckoTerminal.
// Hasil diperkaya data on-chain (PoolKey, slot0) dan diurutkan TVL desc (ala tab Pools di UI).
import { ADDR } from "../chain/addresses";
import { tokenMeta } from "../chain/erc20";
import { logger } from "../logger";
import type { Address, PoolInfo } from "../types";
import { fetchPoolsForToken, type GraphPool } from "./uniswapGraph";
import { priceUsdgPerToken, v3PoolState, v4PoolState, type OnchainPoolState } from "./poolkey";
import { ZERO_ADDRESS } from "../chain/addresses";

const USDG = ADDR.usdg.toLowerCase();

function isUsdgPair(p: GraphPool, token: Address): boolean {
  const a0 = p.token0.address.toLowerCase();
  const a1 = p.token1.address.toLowerCase();
  const t = token.toLowerCase();
  return (a0 === USDG && a1 === t) || (a1 === USDG && a0 === t);
}

/** Fallback: GeckoTerminal pools untuk token — hanya jika GraphQL gagal. */
async function fetchPoolsGecko(token: Address): Promise<GraphPool[]> {
  const res = await fetch(
    `https://api.geckoterminal.com/api/v2/networks/robinhood/tokens/${token}/pools?page=1`,
    { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) },
  );
  if (!res.ok) throw new Error(`GeckoTerminal HTTP ${res.status}`);
  const json = (await res.json()) as {
    data: {
      attributes: { address: string; name: string; reserve_in_usd: string; volume_usd: { h24: string } };
      relationships: { dex: { data: { id: string } } };
    }[];
  };
  const pools: GraphPool[] = [];
  for (const item of json.data ?? []) {
    const dex = item.relationships?.dex?.data?.id ?? "";
    const addr = item.attributes.address;
    let version: "v3" | "v4" | null = null;
    if (dex.includes("uniswap-v4") || addr.length === 66) version = "v4";
    else if (dex.includes("uniswap-v3")) version = "v3";
    if (!version) continue;
    // fee dari nama, mis. "GME / USDG 4.99%" — kalau tidak ada, 0 (diisi dari on-chain nanti)
    const feeMatch = item.attributes.name.match(/([\d.]+)%/);
    const feePips = feeMatch?.[1] ? Math.round(Number(feeMatch[1]) * 10_000) : 0;
    // GT tidak memberi token0/token1 terurut — tandai dengan nama; validasi USDG dilakukan on-chain
    pools.push({
      version,
      poolIdOrAddress: addr,
      feePips,
      tvlUsd: Number(item.attributes.reserve_in_usd ?? 0),
      volume24hUsd: Number(item.attributes.volume_usd?.h24 ?? 0),
      token0: { address: token, symbol: "?" },
      token1: { address: ADDR.usdg, symbol: "USDG" },
    });
  }
  return pools;
}

export interface DiscoveryResult {
  pools: PoolInfo[];
  usedFallback: boolean;
}

export async function discoverUsdgPools(token: Address): Promise<DiscoveryResult> {
  let graphPools: GraphPool[] = [];
  let usedFallback = false;
  try {
    graphPools = (await fetchPoolsForToken(token)).filter((p) => isUsdgPair(p, token));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "GraphQL Uniswap gagal — fallback GeckoTerminal");
    usedFallback = true;
    graphPools = await fetchPoolsGecko(token);
  }

  const { symbol, decimals } = await tokenMeta(token);
  const out: PoolInfo[] = [];
  for (const gp of graphPools) {
    try {
      const state: OnchainPoolState =
        gp.version === "v4" ? await v4PoolState(gp.poolIdOrAddress) : await v3PoolState(gp.poolIdOrAddress);
      const c0 = state.key.currency0.toLowerCase();
      const c1 = state.key.currency1.toLowerCase();
      const t = token.toLowerCase();
      // validasi ulang on-chain bahwa ini pair token/USDG (fallback GT tidak menjamin urutan)
      if (!((c0 === USDG && c1 === t) || (c1 === USDG && c0 === t))) continue;
      const usdgIs0 = c0 === USDG;
      out.push({
        version: gp.version,
        poolId: gp.poolIdOrAddress,
        feePips: state.key.fee && !state.isDynamicFee ? state.key.fee : gp.feePips,
        tickSpacing: state.key.tickSpacing,
        tvlUsd: gp.tvlUsd,
        volume24hUsd: gp.volume24hUsd,
        token,
        tokenSymbol: symbol,
        tokenDecimals: decimals,
        usdgIs0,
        hooks: gp.version === "v4" ? state.key.hooks : null,
        isDynamicFee: state.isDynamicFee,
        currentTick: state.tick,
        sqrtPriceX96: state.sqrtPriceX96,
        currentPriceUsdg: priceUsdgPerToken(state.sqrtPriceX96, usdgIs0, decimals),
      });
    } catch (err) {
      logger.warn({ pool: gp.poolIdOrAddress, err: (err as Error).message }, "gagal resolve pool on-chain — dilewati");
    }
  }

  out.sort((a, b) => b.tvlUsd - a.tvlUsd);
  return { pools: out, usedFallback };
}

/** Pool bisa di-LP oleh bot? (v4 harus hookless & fee statis) */
export function isLpSupported(p: PoolInfo): { ok: boolean; reason: string | null } {
  if (p.version === "v4" && p.hooks && p.hooks !== ZERO_ADDRESS) {
    return { ok: false, reason: "pool ber-hook (mis. Doppler) — tidak didukung" };
  }
  if (p.isDynamicFee) return { ok: false, reason: "fee dynamic — tidak didukung" };
  return { ok: true, reason: null };
}
