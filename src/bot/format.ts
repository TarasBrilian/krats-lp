// Format angka & pesan (gaya crypto: $1,234.56 / $500K, harga tanpa notasi ilmiah).

export function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return "-";
  const abs = Math.abs(n);
  // batas dipilih supaya hasil pembulatan tidak "roll-over" (mis. $999,999 → $1.00M, bukan $1000.0K)
  if (abs >= 999_995_000_000) return `$${(n / 1e12).toFixed(2)}T`;
  if (abs >= 999_995_000) return `$${(n / 1e9).toFixed(2)}B`;
  if (abs >= 999_950) return `$${(n / 1e6).toFixed(2)}M`;
  if (abs >= 999.95) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(2)}`;
}

/** Harga token yang bisa sangat kecil — tampilkan signifikan tanpa notasi ilmiah. */
export function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return "-";
  if (p >= 1) return p.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  // cari jumlah desimal supaya ~6 digit signifikan terlihat
  const decimals = Math.min(18, Math.max(6, -Math.floor(Math.log10(p)) + 6));
  return p.toFixed(decimals).replace(/0+$/, "").replace(/\.$/, "");
}

/** Link posisi NFT di app.uniswap.org (contoh: /positions/v4/robinhood/364837). */
export function uniswapPositionUrl(version: "v3" | "v4", tokenId: string): string {
  return `https://app.uniswap.org/positions/${version}/robinhood/${tokenId}`;
}

/** Link halaman pool di app.uniswap.org (v4: poolId bytes32; v3: alamat pool). */
export function uniswapPoolUrl(poolId: string): string {
  return `https://app.uniswap.org/explore/pools/robinhood/${poolId}`;
}

/** Jumlah token (bisa jutaan atau pecahan sangat kecil) tanpa notasi ilmiah. */
export function fmtAmount(n: number): string {
  if (!Number.isFinite(n)) return "-";
  if (n === 0) return "0";
  if (n >= 1) return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return fmtPrice(n);
}

export function fmtPct(n: number, digits = 2): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

export function feePipsToPct(pips: number): string {
  return `${(pips / 10_000).toFixed(pips % 10_000 === 0 ? 2 : 4).replace(/0+$/, "").replace(/\.$/, "")}%`;
}

export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** Escape untuk parse_mode HTML Telegram. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function fmtDuration(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m} menit`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam ${m % 60} menit`;
  return `${Math.floor(h / 24)} hari ${h % 24} jam`;
}
