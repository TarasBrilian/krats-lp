// Tipe bersama antar modul.

export type Address = `0x${string}`;

/** Kandidat token hasil screening (/filter). */
export interface TokenCandidate {
  address: Address;
  symbol: string;
  name: string;
  marketCapUsd: number;
  volume24hUsd: number;
  priceUsd: number | null;
  launchpad: string | null;
  totalFeeEth: number | null; // dari GMGN; null jika sumber fallback tidak punya
  isHoneypot: boolean | null;
  isOpenSource: boolean | null;
  source: "gmgn" | "gmgn-legacy" | "fallback";
}

/** Pool hasil discovery untuk satu token (hanya pair /USDG). */
export interface PoolInfo {
  version: "v3" | "v4";
  /** v4: poolId bytes32; v3: alamat kontrak pool */
  poolId: string;
  feePips: number; // 49921 = 4.9921%
  tickSpacing: number;
  tvlUsd: number;
  volume24hUsd: number;
  token: Address; // token meme
  tokenSymbol: string;
  tokenDecimals: number;
  /** true jika USDG adalah currency0/token0 di pool */
  usdgIs0: boolean;
  /** v4 saja: alamat hook; LP hanya didukung jika zero address */
  hooks: Address | null;
  /** fee dynamic (v4) — tidak didukung LP */
  isDynamicFee: boolean;
  currentTick: number;
  sqrtPriceX96: bigint;
  /** harga sekarang dalam USDG per token (human) */
  currentPriceUsdg: number;
}

/** Baris posisi di DB. */
export interface PositionRow {
  id: number;
  version: "v3" | "v4";
  token_id: string; // NFT tokenId
  pool_id: string;
  token_address: string;
  token_symbol: string;
  token_decimals: number;
  usdg_is0: number;
  fee_pips: number;
  tick_spacing: number;
  tick_lower: number;
  tick_upper: number;
  min_price: string; // USDG per token, human
  max_price: string;
  deposit_usdg: string; // human, mis. "200"
  liquidity: string; // bigint string
  status: "open" | "closed" | "stopped";
  created_at: number;
  closed_at: number | null;
  was_in_range: number; // edge detection alert masuk range
  below_since: number | null; // epoch ms sejak harga < trigger stop-loss
  sl_buffer_pct: number | null; // override per posisi
  sl_confirm_secs: number | null;
  collected_fees_usd: number;
}

export interface Settings {
  budget_usdg: number;
  max_per_position_usdg: number;
  max_positions: number;
  slippage_pct: number;
  stoploss_buffer_pct: number;
  stoploss_confirm_secs: number;
  cooldown_hours: number;
  max_reentry: number;
  autocollect_usd: number;
  monitor_interval_secs: number;
  min_mc_usd: number;
  min_total_fee_eth: number;
  launchpads: string[];
}
