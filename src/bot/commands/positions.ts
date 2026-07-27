import { InlineKeyboard, type Context } from "grammy";
import { getPosition, openPositions } from "../../db/db";
import { busyPositions, tryAcquirePosition } from "../../monitor/loop";
import { closePosition, collectPosition, positionStatus } from "../../positions/service";
import { esc, feePipsToPct, fmtAmount, fmtPrice, fmtUsd, uniswapPositionUrl } from "../format";

/** Snapshot prompt "tutup semua" — tombol lama otomatis kedaluwarsa saat prompt baru dibuat. */
let closeAllGen = 0;
let closeAllIds: number[] = [];

export async function cmdPositions(ctx: Context): Promise<void> {
  const rows = openPositions();
  if (rows.length === 0) {
    await ctx.reply("Tidak ada posisi LP aktif. Mulai dengan /filter.");
    return;
  }
  await ctx.reply("⏳ Mengambil status posisi…");
  const lines: string[] = [];
  for (const row of rows) {
    try {
      const st = await positionStatus(row);
      const rangeFlag = st.inRange ? "🟢 IN range (menghasilkan fee)" : "⚪ OUT of range";
      lines.push(
        `<b>#${row.id}</b> <a href="${uniswapPositionUrl(row.version, row.token_id)}">${esc(row.token_symbol)}/USDG</a> ${row.version} · ${feePipsToPct(row.fee_pips)}\n` +
          `  Deposit: ${row.deposit_usdg} USDG · ${rangeFlag}\n` +
          `  Isi sekarang: ${st.amountUsdg.toFixed(2)} USDG + ${fmtAmount(st.amountToken)} ${esc(row.token_symbol)} ≈ ${fmtUsd(st.valueUsd)}\n` +
          `  Range: ${fmtPrice(Number(row.min_price))} — ${fmtPrice(Number(row.max_price))}\n` +
          `  Harga: ${fmtPrice(st.currentPrice)} USDG\n` +
          `  Fee pending: ${fmtUsd(st.feeUsd)} · terkumpul: ${fmtUsd(row.collected_fees_usd)}`,
      );
    } catch (err) {
      lines.push(`<b>#${row.id}</b> ${esc(row.token_symbol)} — ❌ gagal baca status: ${esc((err as Error).message)}`);
    }
  }
  await ctx.reply(`📈 Posisi aktif (${rows.length}):\n\n${lines.join("\n\n")}`, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });
}

function parseIdArg(ctx: Context): number | null {
  const parts = (ctx.message?.text ?? "").trim().split(/\s+/);
  if (parts.length < 2) return null;
  const n = Number(parts[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function doCollect(ctx: Context, ids: number[]): Promise<void> {
  for (const id of ids) {
    const row = getPosition(id);
    if (!row || row.status !== "open") continue;
    if (!tryAcquirePosition(id)) {
      await ctx.reply(`⏭️ #${id} sedang diproses monitor (auto-collect/stop-loss) — dilewati.`);
      continue;
    }
    try {
      await ctx.reply(`⏳ Collect fee posisi #${id} (${row.token_symbol})…`);
      const res = await collectPosition(row);
      if (res.dryRun) {
        await ctx.reply(`🧪 DRY RUN #${id}: simulasi collect OK (fee ± ${fmtUsd(res.feeUsd)}).`);
      } else {
        const swapNote = res.swap
          ? `\nSwap sisi token → USDG via ${res.swap.route} (tx: ${res.swap.txHash})`
          : res.swapError
            ? `\n⚠️ Swap gagal: ${res.swapError}`
            : "";
        await ctx.reply(`✅ #${id} fee ± ${fmtUsd(res.feeUsd)} di-collect.\nTX: ${res.txHash}${swapNote}`);
      }
    } catch (err) {
      await ctx.reply(`❌ Collect #${id} gagal: ${(err as Error).message}`).catch(() => {});
    } finally {
      busyPositions.delete(id);
    }
  }
}

export async function cmdCollect(ctx: Context): Promise<void> {
  const id = parseIdArg(ctx);
  const rows = id !== null ? openPositions().filter((r) => r.id === id) : openPositions();
  if (rows.length === 0) {
    await ctx.reply(id !== null ? `Posisi #${id} tidak ditemukan / sudah ditutup.` : "Tidak ada posisi aktif.");
    return;
  }
  void doCollect(ctx, rows.map((r) => r.id)); // detach — jangan blokir perintah lain
}

export async function cmdClose(ctx: Context): Promise<void> {
  const id = parseIdArg(ctx);
  if (id !== null) {
    const row = getPosition(id);
    if (!row || row.status !== "open") {
      await ctx.reply(`Posisi #${id} tidak ditemukan / sudah ditutup.`);
      return;
    }
    const kb = new InlineKeyboard().text("✅ Ya, tutup", `pos:close:${id}`).text("❌ Batal", "pos:cancel");
    await ctx.reply(
      `Tutup posisi #${id} (${row.token_symbol}/USDG, deposit ${row.deposit_usdg} USDG)?\n` +
        `Semua liquidity + fee ditarik, sisi token di-swap ke USDG.`,
      { reply_markup: kb },
    );
    return;
  }
  const rows = openPositions();
  if (rows.length === 0) {
    await ctx.reply("Tidak ada posisi aktif.");
    return;
  }
  closeAllGen += 1;
  closeAllIds = rows.map((r) => r.id);
  const kb = new InlineKeyboard()
    .text(`✅ Ya, tutup SEMUA (${rows.length})`, `pos:closeall:${closeAllGen}`)
    .text("❌ Batal", "pos:cancel");
  await ctx.reply(
    `Tutup SEMUA ${rows.length} posisi aktif?\n${rows.map((r) => `#${r.id} ${r.token_symbol} (${r.deposit_usdg} USDG)`).join("\n")}` +
      `\n\n(Tombol ini hanya berlaku untuk daftar di atas.)`,
    { reply_markup: kb },
  );
}

async function doClose(ctx: Context, ids: number[]): Promise<void> {
  for (const id of ids) {
    const row = getPosition(id);
    if (!row || row.status !== "open") continue;
    if (!tryAcquirePosition(id)) {
      await ctx.reply(`⏭️ #${id} sedang diproses monitor (auto-collect/stop-loss) — dilewati.`);
      continue;
    }
    try {
      await ctx.reply(`⏳ Menutup posisi #${id} (${row.token_symbol})…`);
      const res = await closePosition(row, "manual");
      if (res.dryRun) {
        await ctx.reply(`🧪 DRY RUN #${id}: simulasi close OK.`);
      } else {
        await ctx.reply(
          `✅ Posisi #${id} ditutup. USDG kembali: ±${res.usdgRecovered.toFixed(2)}\nTX: ${res.txHash}` +
            (res.swap ? `\nSwap via ${res.swap.route}: ${res.swap.txHash}` : "") +
            (res.swapError ? `\n⚠️ Swap gagal: ${res.swapError}` : ""),
        );
      }
    } catch (err) {
      await ctx.reply(`❌ Close #${id} gagal: ${(err as Error).message}`).catch(() => {});
    } finally {
      busyPositions.delete(id);
    }
  }
}

export async function handlePositionsCallback(ctx: Context, data: string): Promise<void> {
  await ctx.answerCallbackQuery().catch(() => {});
  if (data === "pos:cancel") {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.reply("✅ Dibatalkan.");
    return;
  }
  if (data.startsWith("pos:closeall:")) {
    const gen = Number(data.slice("pos:closeall:".length));
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    if (gen !== closeAllGen) {
      await ctx.reply("Tombol ini dari daftar lama — jalankan /close lagi untuk daftar terbaru.");
      return;
    }
    void doClose(ctx, closeAllIds); // detach
    return;
  }
  if (data.startsWith("pos:close:")) {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    void doClose(ctx, [Number(data.slice("pos:close:".length))]); // detach
  }
}
