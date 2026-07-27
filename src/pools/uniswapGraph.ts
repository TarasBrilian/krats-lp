// Pool discovery via gateway GraphQL Uniswap (data identik dengan tab Pools di app.uniswap.org).
// Tanpa API key; wajib header Origin + x-request-source. Introspection diblokir — jangan ubah nama field sembarangan.
import { logger } from "../logger";
import type { Address } from "../types";

const GQL_URL = "https://interface.gateway.uniswap.org/v1/graphql";

export interface GraphPool {
  version: "v3" | "v4";
  /** v4: poolId bytes32; v3: alamat pool — hasil decode dari field id base64 */
  poolIdOrAddress: string;
  feePips: number;
  tvlUsd: number;
  volume24hUsd: number;
  token0: { address: Address; symbol: string };
  token1: { address: Address; symbol: string };
}

const QUERY = `
query PoolsForToken($chain: Chain!, $first: Int!, $tokenFilter: String) {
  topV4Pools(chain: $chain, first: $first, tokenFilter: $tokenFilter) {
    id protocolVersion feeTier
    totalLiquidity { value }
    volume24h: cumulativeVolume(duration: DAY) { value }
    token0 { address symbol }
    token1 { address symbol }
  }
  topV3Pools(chain: $chain, first: $first, tokenFilter: $tokenFilter) {
    id protocolVersion feeTier
    totalLiquidity { value }
    volume24h: cumulativeVolume(duration: DAY) { value }
    token0 { address symbol }
    token1 { address symbol }
  }
}`;

interface RawPool {
  id: string;
  protocolVersion: string;
  feeTier: number;
  totalLiquidity: { value: number } | null;
  volume24h: { value: number } | null;
  // address bisa null untuk ETH native (pool v4 ETH-pair) — pool seperti itu dilewati
  token0: { address: string | null; symbol: string } | null;
  token1: { address: string | null; symbol: string } | null;
}

/** id = base64("V4Pool:ROBINHOOD_0x<poolId>") atau base64("V3Pool:ROBINHOOD_0x<address>") */
function decodePoolId(idB64: string): string | null {
  try {
    const decoded = Buffer.from(idB64, "base64").toString("utf8");
    const m = decoded.match(/_(0x[0-9a-fA-F]+)$/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

function mapPool(raw: RawPool, version: "v3" | "v4"): GraphPool | null {
  const poolIdOrAddress = decodePoolId(raw.id);
  if (!poolIdOrAddress || !raw.token0?.address || !raw.token1?.address) return null;
  return {
    version,
    poolIdOrAddress,
    feePips: Math.round(raw.feeTier),
    tvlUsd: raw.totalLiquidity?.value ?? 0,
    volume24hUsd: raw.volume24h?.value ?? 0,
    token0: { address: raw.token0.address as Address, symbol: raw.token0.symbol },
    token1: { address: raw.token1.address as Address, symbol: raw.token1.symbol },
  };
}

export async function fetchPoolsForToken(token: Address): Promise<GraphPool[]> {
  const res = await fetch(GQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://app.uniswap.org",
      Referer: "https://app.uniswap.org/",
      "x-request-source": "uniswap-web",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    },
    body: JSON.stringify({
      query: QUERY,
      variables: { chain: "ROBINHOOD", first: 20, tokenFilter: token },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Uniswap GraphQL HTTP ${res.status}`);
  const json = (await res.json()) as {
    data?: { topV4Pools?: RawPool[]; topV3Pools?: RawPool[] };
    errors?: { message: string }[];
    errorCode?: string;
  };
  if (json.errorCode) throw new Error(`Uniswap GraphQL: ${json.errorCode}`);
  if (json.errors?.length) throw new Error(`Uniswap GraphQL: ${json.errors[0]?.message}`);

  const v4 = (json.data?.topV4Pools ?? []).map((p) => mapPool(p, "v4"));
  const v3 = (json.data?.topV3Pools ?? []).map((p) => mapPool(p, "v3"));
  const pools = [...v4, ...v3].filter((p): p is GraphPool => p !== null);
  logger.debug({ token, count: pools.length }, "pools dari GraphQL");
  return pools;
}
