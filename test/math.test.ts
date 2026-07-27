// Test vector dari URL create-position user (GME/USDG v4, fee 49921, tickSpacing 998):
// minPrice 0.000061756412 & maxPrice 0.0001123892 → tick 373252 & 367264 (pool-native, USDG = currency0).
import { describe, expect, it } from "vitest";
import { alignTick, computeRangeTicks, isOneSidedUsdg, tickFromUsdgPrice, usdgPriceFromTick } from "../src/positions/math";

const GME_DECIMALS = 18;
const SPACING = 998;

describe("harga ↔ tick (USDG currency0, token 18 desimal)", () => {
  it("cocok dengan test vector URL user", () => {
    const r = computeRangeTicks(0.000061756412, 0.0001123892, true, GME_DECIMALS, SPACING);
    // orientasi terbalik: minPrice → tickUpper, maxPrice → tickLower
    expect(r.tickUpper).toBe(373252);
    expect(r.tickLower).toBe(367264);
  });

  it("round-trip harga → tick → harga dalam toleransi spacing", () => {
    const h = 0.0001;
    const t = tickFromUsdgPrice(h, true, GME_DECIMALS);
    const back = usdgPriceFromTick(t, true, GME_DECIMALS);
    expect(back).toBeCloseTo(h, 8);
  });

  it("orientasi USDG sebagai currency1 (tick naik saat harga naik)", () => {
    const tLow = tickFromUsdgPrice(0.00005, false, GME_DECIMALS);
    const tHigh = tickFromUsdgPrice(0.0001, false, GME_DECIMALS);
    expect(tHigh).toBeGreaterThan(tLow);
    const r = computeRangeTicks(0.00005, 0.0001, false, GME_DECIMALS, 60);
    expect(Math.abs(r.tickLower % 60)).toBe(0);
    expect(Math.abs(r.tickUpper % 60)).toBe(0);
    expect(r.alignedMinPrice).toBeLessThan(r.alignedMaxPrice);
  });

  it("token 6 desimal (paritas desimal USDG)", () => {
    // harga 1 USDG per token → P_raw = 1 → tick 0
    expect(Math.round(tickFromUsdgPrice(1, false, 6))).toBe(0);
    expect(Math.round(tickFromUsdgPrice(1, true, 6))).toBe(0);
  });

  it("alignTick membulatkan ke kelipatan spacing dan clamp", () => {
    expect(alignTick(373253.2, 998)).toBe(373252);
    expect(alignTick(367264.4, 998)).toBe(367264);
    expect(alignTick(-999999999, 60)).toBe(Math.ceil(-887272 / 60) * 60);
  });

  it("validasi one-sided USDG", () => {
    const r = computeRangeTicks(0.000061756412, 0.0001123892, true, GME_DECIMALS, SPACING);
    // usdgIs0: current tick harus DI BAWAH tickLower (harga sekarang di atas max price)
    expect(isOneSidedUsdg(360000, r, true)).toBe(true);
    expect(isOneSidedUsdg(370000, r, true)).toBe(false);
  });

  it("range terlalu sempit dilebarkan satu spacing", () => {
    const r = computeRangeTicks(0.0001, 0.0001000001, true, GME_DECIMALS, SPACING);
    expect(r.tickUpper - r.tickLower).toBe(SPACING);
  });

  it("pelebaran di tepi MAX_TICK tidak menghasilkan tick di luar batas usable", () => {
    // harga ekstrem kecil (usdgIs0=true → tick sangat besar, ter-clamp ke maxUsable)
    const r = computeRangeTicks(1e-25, 1.0000001e-25, true, GME_DECIMALS, SPACING);
    const maxUsable = Math.floor(887272 / SPACING) * SPACING;
    const minUsable = Math.ceil(-887272 / SPACING) * SPACING;
    expect(r.tickUpper).toBeLessThanOrEqual(maxUsable);
    expect(r.tickLower).toBeGreaterThanOrEqual(minUsable);
    expect(r.tickLower).toBeLessThan(r.tickUpper);
  });
});
