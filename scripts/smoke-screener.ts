import { fetchFallbackCandidates } from "../src/screener/fallback";
const c = await fetchFallbackCandidates();
console.log("FALLBACK CANDIDATES:", c.length);
for (const t of c.slice(0, 5)) console.log(`${t.symbol} mc=$${Math.round(t.marketCapUsd)} vol=$${Math.round(t.volume24hUsd)} honeypot=${t.isHoneypot} openSrc=${t.isOpenSource} ${t.address}`);
process.exit(0);
