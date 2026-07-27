// Screener hybrid: GMGN utama → fallback GeckoTerminal+GoPlus. Filter client-side sesuai kriteria user.
import { getSettings } from "../db/db";
import { logger } from "../logger";
import type { TokenCandidate } from "../types";
import { fetchFallbackCandidates } from "./fallback";
import { fetchGmgn } from "./gmgn";

export interface ScreenResult {
  candidates: TokenCandidate[];
  source: "gmgn" | "gmgn-legacy" | "fallback";
  notes: string[]; // keterbatasan filter yang perlu ditampilkan ke user
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function launchpadMatch(candidate: string | null, allowed: string[]): boolean {
  if (candidate === null) return true; // sumber fallback tidak punya data launchpad — jangan buang
  const c = normalize(candidate);
  if (c === "") return true;
  return allowed.some((a) => {
    const n = normalize(a);
    return c.includes(n) || n.includes(c);
  });
}

export async function screenTokens(): Promise<ScreenResult> {
  const s = getSettings();
  const notes: string[] = [];

  let raw: TokenCandidate[];
  let source: ScreenResult["source"];
  try {
    raw = await fetchGmgn(s.min_mc_usd);
    source = raw[0]?.source ?? "gmgn";
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "GMGN gagal, pakai fallback");
    raw = await fetchFallbackCandidates();
    source = "fallback";
    notes.push("GMGN tidak tersedia — data dari GeckoTerminal+GoPlus (tanpa filter launchpad & total fees).");
  }

  const filtered = raw.filter((c) => {
    if (c.isHoneypot === true) return false;
    if (c.isOpenSource === false) return false;
    if (c.marketCapUsd < s.min_mc_usd) return false;
    if (source !== "fallback" && !launchpadMatch(c.launchpad, s.launchpads)) return false;
    if (c.totalFeeEth !== null && c.totalFeeEth < s.min_total_fee_eth) return false;
    return true;
  });

  if (source !== "fallback" && filtered.some((c) => c.totalFeeEth === null)) {
    notes.push("Filter Total Fees ≥ " + s.min_total_fee_eth + " ETH tidak bisa diterapkan (field tidak ada di respons GMGN).");
  }

  const top10 = filtered.sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, 10);
  return { candidates: top10, source, notes };
}
