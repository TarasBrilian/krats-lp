// Konversi harga (USDG per token, human) ↔ tick pool, dengan penanganan desimal dan orientasi pair.
//
// Orientasi:
// - usdgIs0=true  (currency0=USDG): P_raw = TOKENraw/USDGraw → tick TURUN saat harga naik.
//   tick(h) = log_1.0001( 10^dT / (h · 10^6) )
// - usdgIs0=false (currency1=USDG): P_raw = USDGraw/TOKENraw → tick NAIK saat harga naik.
//   tick(h) = log_1.0001( h · 10^6 / 10^dT )
// Test vector (URL user, GME/USDG fee 49921 spacing 998): min 0.000061756412 & max 0.0001123892
// → tick 373252 & 367264 (orientasi usdgIs0=true).
import { USDG_DECIMALS } from "../chain/addresses";

const LN_1_0001 = Math.log(1.0001);
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

/** Tick (belum di-align) dari harga human USDG-per-token. */
export function tickFromUsdgPrice(priceUsdg: number, usdgIs0: boolean, tokenDecimals: number): number {
  if (!(priceUsdg > 0)) throw new Error("harga harus > 0");
  const pRaw = usdgIs0
    ? 10 ** tokenDecimals / (priceUsdg * 10 ** USDG_DECIMALS)
    : (priceUsdg * 10 ** USDG_DECIMALS) / 10 ** tokenDecimals;
  return Math.log(pRaw) / LN_1_0001;
}

/** Harga human USDG-per-token dari tick. */
export function usdgPriceFromTick(tick: number, usdgIs0: boolean, tokenDecimals: number): number {
  const pRaw = Math.exp(tick * LN_1_0001);
  return usdgIs0
    ? 10 ** tokenDecimals / (pRaw * 10 ** USDG_DECIMALS)
    : (pRaw * 10 ** USDG_DECIMALS) / 10 ** tokenDecimals;
}

export function alignTick(tick: number, spacing: number): number {
  const aligned = Math.round(tick / spacing) * spacing;
  const minUsable = Math.ceil(MIN_TICK / spacing) * spacing;
  const maxUsable = Math.floor(MAX_TICK / spacing) * spacing;
  return Math.min(maxUsable, Math.max(minUsable, aligned));
}

export interface RangeTicks {
  tickLower: number;
  tickUpper: number;
  /** harga efektif setelah pembulatan tick */
  alignedMinPrice: number;
  alignedMaxPrice: number;
}

/**
 * Hitung tickLower/tickUpper dari range harga human [minPrice, maxPrice].
 * Perhatikan: saat usdgIs0=true orientasi terbalik (minPrice → tickUpper).
 */
export function computeRangeTicks(
  minPrice: number,
  maxPrice: number,
  usdgIs0: boolean,
  tokenDecimals: number,
  tickSpacing: number,
): RangeTicks {
  if (!(minPrice > 0) || !(maxPrice > minPrice)) throw new Error("range harga tidak valid");
  const tickA = alignTick(tickFromUsdgPrice(minPrice, usdgIs0, tokenDecimals), tickSpacing);
  const tickB = alignTick(tickFromUsdgPrice(maxPrice, usdgIs0, tokenDecimals), tickSpacing);
  let tickLower = Math.min(tickA, tickB);
  let tickUpper = Math.max(tickA, tickB);
  if (tickLower === tickUpper) {
    // range terlalu sempit setelah pembulatan — lebarkan satu spacing ke arah min price
    if (usdgIs0) tickUpper += tickSpacing;
    else tickLower -= tickSpacing;
  }
  // pelebaran tidak boleh melewati batas tick usable (mint akan revert di TickMath)
  const minUsable = Math.ceil(MIN_TICK / tickSpacing) * tickSpacing;
  const maxUsable = Math.floor(MAX_TICK / tickSpacing) * tickSpacing;
  tickLower = Math.max(minUsable, tickLower);
  tickUpper = Math.min(maxUsable, tickUpper);
  if (tickLower >= tickUpper) {
    throw new Error("Range harga di luar batas tick yang didukung pool — coba harga yang tidak seekstrem itu.");
  }
  const priceAtLower = usdgPriceFromTick(tickLower, usdgIs0, tokenDecimals);
  const priceAtUpper = usdgPriceFromTick(tickUpper, usdgIs0, tokenDecimals);
  return {
    tickLower,
    tickUpper,
    alignedMinPrice: Math.min(priceAtLower, priceAtUpper),
    alignedMaxPrice: Math.max(priceAtLower, priceAtUpper),
  };
}

/**
 * Posisi one-sided USDG mensyaratkan seluruh range berada "di bawah harga sekarang" (dalam USDG/token).
 * Dalam tick: usdgIs0=true → currentTick < tickLower; usdgIs0=false → currentTick > tickUpper.
 */
export function isOneSidedUsdg(currentTick: number, ticks: RangeTicks, usdgIs0: boolean): boolean {
  return usdgIs0 ? currentTick < ticks.tickLower : currentTick > ticks.tickUpper;
}
