import { screenTokens } from "../src/screener/index";
const r = await screenTokens();
console.log("SOURCE:", r.source, "| notes:", r.notes.length ? r.notes : "-");
for (const c of r.candidates) {
  console.log(`${c.symbol} | mc=$${Math.round(c.marketCapUsd)} | vol=$${Math.round(c.volume24hUsd)} | lp=${c.launchpad} | totalFee=${c.totalFeeEth?.toFixed(2)} ETH`);
}
process.exit(0);
