import { InlineKeyboard, type Context } from "grammy";
import { ADDR, USDG_DECIMALS } from "../../chain/addresses";
import { account } from "../../chain/client";
import { fmtToken, tokenBalance } from "../../chain/erc20";
import { deployedUsdg, getSettings, getTokenEntry, isConfigured, openPositions } from "../../db/db";
import { discoverUsdgPools, isLpSupported } from "../../pools/discovery";
import { screenTokens } from "../../screener/index";
import type { Address } from "../../types";
import { openLpPosition, previewTicks } from "../../positions/service";
import { esc, feePipsToPct, fmtDuration, fmtPrice, fmtUsd, shortAddr, uniswapPoolUrl, uniswapPositionUrl } from "../format";
import {
  candidatesGen,
  getFlow,
  lastCandidates,
  lastPools,
  poolsGen,
  resetFlow,
  setCandidates,
  setFlow,
  setPools,
  type Flow,
} from "../state";
import { config } from "../../config";

const CONFIRM_MAX_AGE_MS = 5 * 60_000;

const SOURCE_LABEL: Record<string, string> = {
  gmgn: "GMGN (API resmi)",
  "gmgn-legacy": "GMGN (web)",
  fallback: "GeckoTerminal + GoPlus (fallback)",
};

function sisaBudget(): number {
  const s = getSettings();
  return Math.max(0, Math.round((s.budget_usdg - deployedUsdg()) * 1e6) / 1e6);
}

export async function cmdFilter(ctx: Context): Promise<void> {
  if (!isConfigured()) {
    await ctx.reply("Atur budget dulu dengan /start.");
    return;
  }
  await ctx.reply("🔎 Screening token… (Trending 24h, MC ≥ " + fmtUsd(getSettings().min_mc_usd) + ")");
  const result = await screenTokens();
  const gen = setCandidates(result.candidates);

  if (result.candidates.length === 0) {
    await ctx.reply("Tidak ada token yang lolos filter saat ini." + noteText(result.notes));
    return;
  }

  const kb = new InlineKeyboard();
  const lines = result.candidates.map((c, i) => {
    kb.text(`${i + 1} ${c.symbol}`, `flt:${gen}:${i}`);
    if ((i + 1) % 5 === 0) kb.row();
    const lp = c.launchpad ? ` · ${esc(c.launchpad)}` : "";
    const fee = c.totalFeeEth !== null ? ` · fee ${c.totalFeeEth} ETH` : "";
    return `<b>${i + 1}.</b> ${esc(c.symbol)} — MC ${fmtUsd(c.marketCapUsd)} · Vol24h ${fmtUsd(c.volume24hUsd)}${lp}${fee}`;
  });

  await ctx.reply(
    `📊 Top ${result.candidates.length} volume 24h — sumber: ${SOURCE_LABEL[result.source] ?? result.source}\n\n` +
      lines.join("\n") +
      noteText(result.notes) +
      `\n\nPilih token untuk lihat pool /USDG:`,
    { parse_mode: "HTML", reply_markup: kb },
  );
}

function noteText(notes: string[]): string {
  return notes.length ? `\n\nℹ️ ${notes.join("\nℹ️ ")}` : "";
}

async function showPools(ctx: Context, gen: number, tokenIdx: number): Promise<void> {
  if (gen !== candidatesGen) {
    await ctx.reply("Tombol ini dari daftar lama — jalankan /filter lagi.");
    return;
  }
  const cand = lastCandidates[tokenIdx];
  if (!cand) {
    await ctx.reply("Daftar kandidat sudah kedaluwarsa — jalankan /filter lagi.");
    return;
  }

  // Guard re-entry & cooldown sebelum menampilkan pool.
  const s = getSettings();
  const entry = getTokenEntry(cand.address);
  if (entry.cooldown_until && entry.cooldown_until > Date.now()) {
    await ctx.reply(
      `⛔ ${cand.symbol} sedang cooldown setelah stop-loss (sisa ${fmtDuration(entry.cooldown_until - Date.now())}).`,
    );
    return;
  }
  if (entry.entry_count >= s.max_reentry) {
    await ctx.reply(`⛔ ${cand.symbol} sudah pernah dimasuki ${entry.entry_count}× (batas ${s.max_reentry}×).`);
    return;
  }

  await ctx.reply(`🔎 Mencari pool /USDG untuk ${cand.symbol}…`);
  const { pools, usedFallback } = await discoverUsdgPools(cand.address);
  if (pools.length === 0) {
    await ctx.reply(`${cand.symbol} tidak punya pool /USDG — skip sesuai aturanmu.`);
    return;
  }
  const pGen = setPools(pools);

  const kb = new InlineKeyboard();
  const lines = pools.map((p, i) => {
    const support = isLpSupported(p);
    if (support.ok) {
      kb.text(`${i + 1}`, `pool:${pGen}:${i}`);
    }
    const flag = support.ok ? "" : ` ⚠️ ${support.reason}`;
    return (
      `<b>${i + 1}.</b> <a href="${uniswapPoolUrl(p.poolId)}">${esc(p.tokenSymbol)}/USDG</a> · ${p.version} · ${feePipsToPct(p.feePips)}` +
      `\n    TVL ${fmtUsd(p.tvlUsd)} · Vol 1D ${fmtUsd(p.volume24hUsd)}${flag}`
    );
  });
  kb.row();

  await ctx.reply(
    `🏊 Pool /USDG untuk ${esc(cand.symbol)} (${shortAddr(cand.address)})` +
      (usedFallback ? " — data fallback GeckoTerminal" : "") +
      `\nHarga sekarang: ${fmtPrice(pools[0]!.currentPriceUsdg)} USDG\n\n` +
      lines.join("\n") +
      `\n\nNama pool bisa diklik untuk lihat di app.uniswap.org.\nPilih nomor pool untuk add liquidity:`,
    { parse_mode: "HTML", reply_markup: kb, link_preview_options: { is_disabled: true } },
  );
}

async function beginAddLp(ctx: Context, gen: number, poolIdx: number): Promise<void> {
  if (gen !== poolsGen) {
    await ctx.reply("Tombol ini dari daftar pool lama — jalankan /filter lagi.");
    return;
  }
  const pool = lastPools[poolIdx];
  if (!pool) {
    await ctx.reply("Daftar pool sudah kedaluwarsa — jalankan /filter lagi.");
    return;
  }
  const support = isLpSupported(pool);
  if (!support.ok) {
    await ctx.reply(`⛔ Pool ini tidak bisa di-LP: ${support.reason}`);
    return;
  }
  const s = getSettings();
  const open = openPositions().length;
  if (open >= s.max_positions) {
    await ctx.reply(`⛔ Sudah ada ${open} posisi terbuka (batas ${s.max_positions}). Tutup dulu dengan /close.`);
    return;
  }
  const cand = lastCandidates.find((c) => c.address.toLowerCase() === pool.token.toLowerCase());
  if (!cand) {
    await ctx.reply("Kandidat token tidak ditemukan — jalankan /filter lagi.");
    return;
  }

  setFlow({ type: "addlp", step: "min_price", token: cand, pool });
  await ctx.reply(
    `🎯 ${cand.symbol}/USDG ${pool.version} · fee ${feePipsToPct(pool.feePips)}\n` +
      `Harga sekarang: <b>${fmtPrice(pool.currentPriceUsdg)}</b> USDG per ${esc(cand.symbol)}\n\n` +
      `Masukkan <b>MIN price</b> (harga absolut USDG per token, contoh: 0.000061756412).\n` +
      `Strategi one-sided lower: range harus di bawah harga sekarang.\n/cancel untuk batal.`,
    { parse_mode: "HTML" },
  );
}

export async function handleAddLpText(ctx: Context, flow: Extract<Flow, { type: "addlp" }>): Promise<void> {
  const raw = (ctx.message?.text ?? "").trim().replace(",", ".");
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    await ctx.reply("Masukkan angka positif (boleh desimal), contoh: 0.0000617");
    return;
  }
  const { pool } = flow;

  if (flow.step === "min_price") {
    if (n >= pool.currentPriceUsdg) {
      await ctx.reply(
        `Min price (${fmtPrice(n)}) harus di BAWAH harga sekarang (${fmtPrice(pool.currentPriceUsdg)}). Coba lagi.`,
      );
      return;
    }
    setFlow({ ...flow, step: "max_price", minPrice: n });
    const pctBelow = ((n / pool.currentPriceUsdg - 1) * 100).toFixed(2);
    await ctx.reply(
      `Min price: ${fmtPrice(n)} (${pctBelow}% dari harga sekarang)\n\nMasukkan <b>MAX price</b> (harus &gt; min dan &lt; harga sekarang):`,
      { parse_mode: "HTML" },
    );
  } else if (flow.step === "max_price") {
    if (n <= flow.minPrice!) {
      await ctx.reply(`Max price harus lebih besar dari min price (${fmtPrice(flow.minPrice!)}). Coba lagi.`);
      return;
    }
    if (n >= pool.currentPriceUsdg * 0.999) {
      await ctx.reply(
        `Max price (${fmtPrice(n)}) harus di bawah harga sekarang (${fmtPrice(pool.currentPriceUsdg)}) ` +
          `supaya deposit 100% USDG (one-sided). Coba lagi.`,
      );
      return;
    }
    setFlow({ ...flow, step: "amount", maxPrice: n });
    const s = getSettings();
    const saldo = await tokenBalance(ADDR.usdg, account.address as Address);
    await ctx.reply(
      `Range: ${fmtPrice(flow.minPrice!)} — ${fmtPrice(n)} USDG\n\n` +
        `Masukkan <b>jumlah USDG</b> untuk dideposit (minimal 1).\n` +
        `Max per posisi: ${s.max_per_position_usdg} · sisa budget: ${sisaBudget().toFixed(2)} · saldo wallet: ${fmtToken(saldo, USDG_DECIMALS, 2)} USDG`,
      { parse_mode: "HTML" },
    );
  } else if (flow.step === "amount") {
    const s = getSettings();
    const saldo = await tokenBalance(ADDR.usdg, account.address as Address);
    const saldoNum = Number(saldo) / 10 ** USDG_DECIMALS;
    if (n < 1) {
      await ctx.reply("Deposit minimal 1 USDG. Coba lagi.");
      return;
    }
    if (n > s.max_per_position_usdg) {
      await ctx.reply(`Melebihi max per posisi (${s.max_per_position_usdg} USDG). Coba lagi.`);
      return;
    }
    if (n > sisaBudget()) {
      await ctx.reply(`Melebihi sisa budget bot (${sisaBudget().toFixed(2)} USDG). Coba lagi.`);
      return;
    }
    if (n > saldoNum && !config.DRY_RUN) {
      await ctx.reply(`Saldo USDG wallet tidak cukup (${saldoNum.toFixed(2)} USDG). Coba lagi.`);
      return;
    }

    // Preview: tick aligned + harga efektif setelah pembulatan tick.
    const preview = previewTicks(flow.pool, flow.minPrice!, flow.maxPrice!);
    const slBuffer = getSettings().stoploss_buffer_pct;
    const slTrigger = preview.alignedMinPrice * (1 - slBuffer / 100);
    setFlow({
      ...flow,
      step: "confirm",
      amountUsdg: n,
      tickLower: preview.tickLower,
      tickUpper: preview.tickUpper,
      confirmAt: Date.now(),
    });
    const kb = new InlineKeyboard().text("✅ Konfirmasi", "lp:confirm").text("❌ Batal", "lp:cancel");
    await ctx.reply(
      `📋 <b>Konfirmasi Add Liquidity</b>\n` +
        `Pool: ${esc(flow.token.symbol)}/USDG ${flow.pool.version} · fee ${feePipsToPct(flow.pool.feePips)}\n` +
        `Range (setelah pembulatan tick):\n` +
        `  Min: ${fmtPrice(preview.alignedMinPrice)} USDG\n` +
        `  Max: ${fmtPrice(preview.alignedMaxPrice)} USDG\n` +
        `  Tick: ${preview.tickLower} … ${preview.tickUpper} (spacing ${flow.pool.tickSpacing})\n` +
        `Harga sekarang: ${fmtPrice(flow.pool.currentPriceUsdg)} USDG\n` +
        `Deposit: <b>${n} USDG</b> (one-sided)\n` +
        `Stop-loss otomatis: close jika harga ≤ ${fmtPrice(slTrigger)} (buffer ${slBuffer}% di bawah min)\n` +
        (config.DRY_RUN ? `\n🧪 DRY RUN — transaksi hanya disimulasikan\n` : "") +
        `\nKonfirmasi berlaku 5 menit.`,
      { parse_mode: "HTML", reply_markup: kb },
    );
  }
}

export async function handleAddLpCallback(ctx: Context, data: string): Promise<void> {
  await ctx.answerCallbackQuery().catch(() => {});
  if (data.startsWith("flt:")) {
    const [, gen, idx] = data.split(":");
    await showPools(ctx, Number(gen), Number(idx));
    return;
  }
  if (data.startsWith("pool:")) {
    const [, gen, idx] = data.split(":");
    await beginAddLp(ctx, Number(gen), Number(idx));
    return;
  }
  if (data === "lp:cancel") {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    resetFlow();
    await ctx.reply("✅ Dibatalkan.");
    return;
  }
  if (data === "lp:confirm") {
    const flow = getFlow();
    if (flow.type !== "addlp" || flow.step !== "confirm") {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      await ctx.reply("Tidak ada konfirmasi yang menunggu — mulai lagi dari /filter.");
      return;
    }
    if (Date.now() - (flow.confirmAt ?? 0) > CONFIRM_MAX_AGE_MS) {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
      resetFlow();
      await ctx.reply("⏰ Konfirmasi kedaluwarsa (>5 menit) — harga bisa sudah bergerak. Ulangi dari /filter.");
      return;
    }
    resetFlow(); // cegah double-confirm
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.reply("⏳ Mengeksekusi… (approve + mint)");
    // Detach: eksekusi bisa >1 menit — jangan blokir perintah lain. Guard modal
    // dihitung ulang di dalam openLpPosition tepat sebelum mint.
    void (async () => {
      try {
        const res = await openLpPosition(flow.pool, flow.minPrice!, flow.maxPrice!, flow.amountUsdg!);
        if (res.dryRun) {
          await ctx.reply(
            `🧪 DRY RUN sukses.\nTick ${res.tickLower}…${res.tickUpper}, deposit ${flow.amountUsdg} USDG.` +
              (res.note ? `\nℹ️ ${res.note}` : ""),
          );
        } else {
          await ctx.reply(
            `✅ Posisi LP terbuka!\n` +
              `#${res.positionId} ${esc(flow.token.symbol)}/USDG ${flow.pool.version} · ${feePipsToPct(flow.pool.feePips)}\n` +
              `NFT tokenId: <a href="${uniswapPositionUrl(flow.pool.version, res.tokenId!)}">${res.tokenId}</a>\n` +
              `TX: ${res.txHash}\n\n` +
              `Bot akan memantau: alert saat harga masuk range, auto-collect fee ≥ $${getSettings().autocollect_usd}, ` +
              `stop-loss otomatis di bawah min price.`,
            { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
          );
        }
      } catch (err) {
        await ctx.reply(`❌ Add liquidity gagal: ${(err as Error).message}`).catch(() => {});
      }
    })();
  }
}
