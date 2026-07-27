// Kunci tampilan angka: fee pips → persen tidak boleh salah orde (mis. 1000000% padahal 100%).
import { describe, expect, it } from "vitest";
import { feePipsToPct, fmtPrice, fmtUsd } from "../src/bot/format";

describe("feePipsToPct — fee Uniswap (sepersejuta) → persen", () => {
  it("semua fee tier umum & custom benar", () => {
    expect(feePipsToPct(100)).toBe("0.01%");
    expect(feePipsToPct(500)).toBe("0.05%");
    expect(feePipsToPct(3000)).toBe("0.3%");
    expect(feePipsToPct(7000)).toBe("0.7%");
    expect(feePipsToPct(10000)).toBe("1%");
    expect(feePipsToPct(38000)).toBe("3.8%");
    expect(feePipsToPct(49921)).toBe("4.9921%"); // pool dari contoh user
    expect(feePipsToPct(99000)).toBe("9.9%");
    expect(feePipsToPct(1000000)).toBe("100%"); // batas maksimum — BUKAN 1000000%
  });
});

describe("fmtUsd — tidak roll-over di batas satuan", () => {
  it("nilai umum", () => {
    expect(fmtUsd(0)).toBe("$0.00");
    expect(fmtUsd(5)).toBe("$5.00");
    expect(fmtUsd(500_000)).toBe("$500.0K");
    expect(fmtUsd(12_600_000)).toBe("$12.60M");
  });
  it("batas satuan tidak menghasilkan $1000.0K", () => {
    expect(fmtUsd(999_999)).toBe("$1.00M");
    expect(fmtUsd(999_999_999)).toBe("$1.00B");
    expect(fmtUsd(999.99)).toBe("$1.0K");
  });
});

describe("fmtPrice — tanpa notasi ilmiah, digit signifikan cukup", () => {
  it("harga kecil ala meme token", () => {
    expect(fmtPrice(0.000061756412)).toBe("0.00006175641");
    expect(fmtPrice(0.0001123892)).toBe("0.0001123892");
  });
  it("harga besar & bulat", () => {
    expect(fmtPrice(1)).toBe("1");
    expect(fmtPrice(21.4995)).toBe("21.4995");
    expect(fmtPrice(100)).toBe("100");
  });
});
