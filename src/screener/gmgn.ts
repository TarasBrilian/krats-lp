// Klien GMGN. Jalur utama: gmgn-cli (OpenAPI resmi, auth Ed25519 — konfigurasi via
// `gmgn-cli config --apply <api_key>`, tersimpan di ~/.config/gmgn/.env).
// Jalur cadangan: endpoint web legacy (replay cookie cf_clearance).
//
// Pemetaan field (diverifikasi live 2026-07-24, chain robinhood):
// - "Total Fees" di UI GMGN = field `gas_fee` (ETH)
// - launchpad = `launchpad_platform` (slug asli: pons / noxa / bankr / flap / longxyz / pool_uniswap_v4 / ...)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "../config";
import { logger } from "../logger";
import type { Address, TokenCandidate } from "../types";

const execFileAsync = promisify(execFile);
const LEGACY_BASE = "https://gmgn.ai";

interface GmgnRankItem {
  address: string;
  symbol?: string;
  name?: string;
  market_cap?: number;
  volume?: number;
  price?: number;
  launchpad_platform?: string;
  exchange?: string;
  launchpad?: string;
  is_honeypot?: number | boolean | null;
  is_open_source?: number | boolean | null;
  gas_fee?: number; // = kolom "Total Fees" (ETH) di UI trend GMGN
  [k: string]: unknown;
}

function toBoolOrNull(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  return v === true || v === 1 || v === "1";
}

function mapItem(item: GmgnRankItem, source: TokenCandidate["source"]): TokenCandidate | null {
  if (!item.address || !/^0x[0-9a-fA-F]{40}$/.test(item.address)) return null;
  return {
    address: item.address as Address,
    symbol: item.symbol ?? "?",
    name: item.name ?? item.symbol ?? "?",
    marketCapUsd: Number(item.market_cap ?? 0),
    volume24hUsd: Number(item.volume ?? 0),
    priceUsd: typeof item.price === "number" ? item.price : null,
    launchpad: item.launchpad_platform ?? item.launchpad ?? item.exchange ?? null,
    totalFeeEth: typeof item.gas_fee === "number" && Number.isFinite(item.gas_fee) ? item.gas_fee : null,
    isHoneypot: toBoolOrNull(item.is_honeypot),
    isOpenSource: toBoolOrNull(item.is_open_source),
    source,
  };
}

/** Throw hanya jika BENTUK respons tidak dikenal; array kosong adalah hasil sah
 *  (mis. filter MC tinggi memang tidak meloloskan apa pun) — jangan jatuh ke fallback
 *  yang mem-bypass filter launchpad. */
function parseRankPayload(json: unknown, source: TokenCandidate["source"]): TokenCandidate[] {
  const data = (json as { data?: { rank?: GmgnRankItem[]; list?: GmgnRankItem[] } })?.data;
  const items = data?.rank ?? data?.list;
  if (!Array.isArray(items)) throw new Error("bentuk respons GMGN tidak dikenal");
  return items.map((i) => mapItem(i, source)).filter((c): c is TokenCandidate => c !== null);
}

/** Jalur utama: gmgn-cli market trending (butuh `gmgn-cli config --apply` sekali di mesin ini). */
export async function fetchGmgnCli(minMcUsd: number): Promise<TokenCandidate[]> {
  const args = [
    "market",
    "trending",
    "--chain",
    "robinhood",
    "--interval",
    "24h",
    "--order-by",
    "volume",
    "--direction",
    "desc",
    "--limit",
    "100",
    "--raw",
    "--filter",
    "not_honeypot",
    "--filter",
    "verified",
  ];
  if (minMcUsd > 0) args.push("--min-marketcap", String(minMcUsd));

  const { stdout } = await execFileAsync(config.GMGN_CLI_PATH, args, { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return parseRankPayload(JSON.parse(stdout), "gmgn"); // kosong = sah (tidak ada yang lolos filter)
}

/** Endpoint web legacy — hanya jalan jika user menyalin cookie cf_clearance + User-Agent dari browser. */
export async function fetchGmgnLegacy(): Promise<TokenCandidate[]> {
  if (!config.GMGN_CF_COOKIE || !config.GMGN_USER_AGENT) throw new Error("GMGN_CF_COOKIE/GMGN_USER_AGENT kosong");
  const url = new URL(`${LEGACY_BASE}/defi/quotation/v1/rank/robinhood/swaps/24h`);
  url.searchParams.set("orderby", "volume");
  url.searchParams.set("direction", "desc");
  url.searchParams.append("filters[]", "not_honeypot");
  url.searchParams.append("filters[]", "verified");

  const res = await fetch(url, {
    headers: {
      Cookie: `cf_clearance=${config.GMGN_CF_COOKIE}`,
      "User-Agent": config.GMGN_USER_AGENT,
      Accept: "application/json",
      Referer: "https://gmgn.ai/trend?chain=robinhood",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GMGN legacy HTTP ${res.status} (cf_clearance kedaluwarsa?)`);
  return parseRankPayload(await res.json(), "gmgn-legacy");
}

export async function fetchGmgn(minMcUsd: number): Promise<TokenCandidate[]> {
  const errors: string[] = [];
  try {
    return await fetchGmgnCli(minMcUsd);
  } catch (err) {
    const msg = (err as Error).message;
    errors.push(msg.includes("ENOENT") ? "gmgn-cli tidak terpasang (npm i -g gmgn-cli)" : msg.slice(0, 200));
  }
  try {
    return await fetchGmgnLegacy();
  } catch (err) {
    errors.push((err as Error).message);
  }
  logger.warn({ errors }, "Semua jalur GMGN gagal");
  throw new Error(`GMGN tidak tersedia: ${errors.join(" | ")}`);
}
