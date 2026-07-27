import { preflightRpc } from "../src/chain/client";
import { discoverUsdgPools, isLpSupported } from "../src/pools/discovery";

const GME = "0xc2362AfF2A2a4CC1f48cF3Dab2C4e2605eb94BA3" as const;

const pre = await preflightRpc();
console.log("PREFLIGHT:", JSON.stringify({ ok: pre.ok, primary: pre.primaryOk, fallback: pre.fallbackOk, block: pre.blockNumber?.toString(), warn: pre.warning?.slice(0, 80) }));

const { pools, usedFallback } = await discoverUsdgPools(GME);
console.log("POOLS (fallback:", usedFallback, "):");
for (const p of pools) {
  const sup = isLpSupported(p);
  console.log(
    `${p.version} fee=${p.feePips} spacing=${p.tickSpacing} tvl=$${Math.round(p.tvlUsd)} vol=$${Math.round(p.volume24hUsd)} ` +
    `usdgIs0=${p.usdgIs0} tick=${p.currentTick} price=${p.currentPriceUsdg.toPrecision(6)} hooks=${p.hooks?.slice(0,10)} lp=${sup.ok ? "OK" : sup.reason}`
  );
}
process.exit(0);
