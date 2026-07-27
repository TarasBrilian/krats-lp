// Fallback screening tanpa GMGN: GeckoTerminal (trending pools) + GoPlus (safety).
// Keterbatasan: tidak ada data launchpad & "total fees" — kandidat ditandai apa adanya.
import { logger } from "../logger";
import type { Address, TokenCandidate } from "../types";

const GT_BASE = "https://api.geckoterminal.com/api/v2";
const GOPLUS_BASE = "https://api.gopluslabs.io/api/v1";

interface GtPool {
  attributes: {
    name: string;
    fdv_usd: string | null;
    market_cap_usd: string | null;
    base_token_price_usd: string | null;
    volume_usd: { h24: string };
  };
  relationships: { base_token: { data: { id: string } } };
}

async function gtFetch(path: string): Promise<unknown> {
  const res = await fetch(`${GT_BASE}${path}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GeckoTerminal HTTP ${res.status}`);
  return res.json();
}

function baseTokenAddress(pool: GtPool): Address | null {
  // id format: "robinhood_0x...."
  const id = pool.relationships?.base_token?.data?.id ?? "";
  const m = id.match(/_(0x[0-9a-fA-F]{40})$/);
  return (m?.[1] as Address) ?? null;
}

/** GoPlus token_security batch — filter honeypot & unverified. */
async function goPlusSafety(addresses: Address[]): Promise<Map<string, { honeypot: boolean; openSource: boolean }>> {
  const out = new Map<string, { honeypot: boolean; openSource: boolean }>();
  if (addresses.length === 0) return out;
  try {
    const url = `${GOPLUS_BASE}/token_security/4663?contract_addresses=${addresses.join(",")}`;
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`GoPlus HTTP ${res.status}`);
    const json = (await res.json()) as { result?: Record<string, { is_honeypot?: string; is_open_source?: string }> };
    for (const [addr, info] of Object.entries(json.result ?? {})) {
      out.set(addr.toLowerCase(), {
        honeypot: info.is_honeypot === "1",
        openSource: info.is_open_source === "1",
      });
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "GoPlus gagal — safety check dilewati");
  }
  return out;
}

/** MC per-token dari endpoint token GT (atribut pool sering null) — hanya untuk kandidat ber-MC 0. */
async function fillMissingMarketCaps(candidates: TokenCandidate[]): Promise<void> {
  const missing = candidates.filter((c) => c.marketCapUsd === 0).slice(0, 10); // hormati rate limit 30/menit
  for (const c of missing) {
    try {
      const json = (await gtFetch(`/networks/robinhood/tokens/${c.address}`)) as {
        data?: { attributes?: { market_cap_usd: string | null; fdv_usd: string | null; price_usd: string | null } };
      };
      const attr = json.data?.attributes;
      if (!attr) continue;
      c.marketCapUsd = Number(attr.market_cap_usd ?? attr.fdv_usd ?? 0);
      if (c.priceUsd === null && attr.price_usd) c.priceUsd = Number(attr.price_usd);
    } catch (err) {
      logger.debug({ token: c.address, err: (err as Error).message }, "lookup MC token gagal");
    }
  }
}

export async function fetchFallbackCandidates(): Promise<TokenCandidate[]> {
  // Trending dulu; kalau kosong, ambil top pools by volume.
  let pools: GtPool[] = [];
  try {
    const trending = (await gtFetch("/networks/robinhood/trending_pools?page=1")) as { data: GtPool[] };
    pools = trending.data ?? [];
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "trending_pools gagal, coba /pools");
  }
  if (pools.length === 0) {
    const top = (await gtFetch("/networks/robinhood/pools?page=1&sort=h24_volume_usd_desc")) as { data: GtPool[] };
    pools = top.data ?? [];
  }

  // Agregasi per base token (satu token bisa punya banyak pool).
  const byToken = new Map<string, TokenCandidate>();
  for (const pool of pools) {
    const addr = baseTokenAddress(pool);
    if (!addr) continue;
    const key = addr.toLowerCase();
    const vol = Number(pool.attributes.volume_usd?.h24 ?? 0);
    const mc = Number(pool.attributes.market_cap_usd ?? pool.attributes.fdv_usd ?? 0);
    const symbol = (pool.attributes.name ?? "?").split("/")[0]?.trim() ?? "?";
    const existing = byToken.get(key);
    if (existing) {
      existing.volume24hUsd += vol;
      // MC/harga bisa null di sebagian pool — ambil yang terisi supaya token tidak terbuang filter MC
      existing.marketCapUsd = Math.max(existing.marketCapUsd, mc);
      if (existing.priceUsd === null && pool.attributes.base_token_price_usd) {
        existing.priceUsd = Number(pool.attributes.base_token_price_usd);
      }
    } else {
      byToken.set(key, {
        address: addr,
        symbol,
        name: symbol,
        marketCapUsd: mc,
        volume24hUsd: vol,
        priceUsd: pool.attributes.base_token_price_usd ? Number(pool.attributes.base_token_price_usd) : null,
        launchpad: null,
        totalFeeEth: null,
        isHoneypot: null,
        isOpenSource: null,
        source: "fallback",
      });
    }
  }

  const candidates = [...byToken.values()];
  await fillMissingMarketCaps(candidates);
  const safety = await goPlusSafety(candidates.map((c) => c.address));
  for (const c of candidates) {
    const s = safety.get(c.address.toLowerCase());
    if (s) {
      c.isHoneypot = s.honeypot;
      c.isOpenSource = s.openSource;
    }
  }
  return candidates;
}
