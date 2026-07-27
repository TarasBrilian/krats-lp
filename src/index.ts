import { config } from "./config";
import { logger } from "./logger";
import { account, preflightRpc } from "./chain/client";
import { isConfigured, openPositions } from "./db/db";
import { createBot } from "./bot/bot";
import { esc, feePipsToPct, fmtAmount, fmtPrice, fmtUsd, uniswapPositionUrl } from "./bot/format";
import { startMonitor, stopMonitor, waitForIdle } from "./monitor/loop";
import { positionStatus, reconcileOpenPositions } from "./positions/service";

async function main(): Promise<void> {
  logger.info({ wallet: account.address, dryRun: config.DRY_RUN }, "krats bot LP — booting");

  const pre = await preflightRpc();
  if (!pre.ok) {
    logger.error(pre.warning ?? "RPC tidak tersedia");
    process.exit(1);
  }
  logger.info({ block: pre.blockNumber?.toString(), primaryRpc: pre.primaryOk }, "RPC OK");

  const bot = createBot();
  await bot.api.setMyCommands([
    { command: "filter", description: "Screening token trending → add LP" },
    { command: "positions", description: "Posisi LP aktif + fee pending" },
    { command: "collect", description: "Collect fee manual" },
    { command: "close", description: "Tutup posisi (semua / nomor)" },
    { command: "wallet", description: "Saldo wallet bot" },
    { command: "settings", description: "Lihat/ubah pengaturan" },
    { command: "start", description: "Setup budget bot" },
    { command: "cancel", description: "Batalkan alur berjalan" },
    { command: "help", description: "Bantuan" },
  ]);

  // Rekonsiliasi saat boot: posisi 'open' di DB yang NFT-nya sudah tidak ada on-chain
  // (ditutup di luar bot, atau crash sebelum DB ter-update) ditandai selesai.
  const ghosts = await reconcileOpenPositions().catch((err) => {
    logger.warn({ err: (err as Error).message }, "rekonsiliasi boot gagal — dilanjutkan");
    return [];
  });

  startMonitor(bot);

  // Ringkasan posisi aktif untuk pesan boot: komposisi USDG/token, range, fee.
  const rows = openPositions();
  let posSummary = "\n\nBelum ada posisi LP aktif.";
  if (rows.length > 0) {
    const parts: string[] = [];
    let totalUsd = 0;
    for (const row of rows) {
      try {
        const st = await positionStatus(row);
        totalUsd += st.valueUsd + st.feeUsd;
        parts.push(
          `<b>#${row.id}</b> <a href="${uniswapPositionUrl(row.version, row.token_id)}">${esc(row.token_symbol)}/USDG</a> ${row.version} · ${feePipsToPct(row.fee_pips)} · ` +
            `${st.inRange ? "🟢 IN range" : "⚪ OUT of range"}\n` +
            `  Isi: ${st.amountUsdg.toFixed(2)} USDG + ${fmtAmount(st.amountToken)} ${esc(row.token_symbol)} ≈ ${fmtUsd(st.valueUsd)}\n` +
            `  Range: ${fmtPrice(Number(row.min_price))} — ${fmtPrice(Number(row.max_price))} · harga ${fmtPrice(st.currentPrice)}\n` +
            `  Fee pending ${fmtUsd(st.feeUsd)} · terkumpul ${fmtUsd(row.collected_fees_usd)}`,
        );
      } catch (err) {
        parts.push(`<b>#${row.id}</b> ${esc(row.token_symbol)} — ❌ gagal baca status: ${esc((err as Error).message.slice(0, 120))}`);
      }
    }
    posSummary = `\n\n📈 Posisi aktif (${rows.length}) — total ≈ ${fmtUsd(totalUsd)}:\n\n${parts.join("\n\n")}`;
  }

  const bootMsg =
    `🤖 Bot LP aktif.\nWallet: <code>${account.address}</code>\nBlock: ${pre.blockNumber}` +
    (config.DRY_RUN ? "\n🧪 MODE DRY RUN" : "") +
    (pre.warning ? `\n\n${pre.warning}` : "") +
    (ghosts.length > 0
      ? `\n\nℹ️ ${ghosts.length} posisi tidak ditemukan on-chain dan ditandai selesai: ${ghosts.map((g) => `#${g.id} ${g.token_symbol}`).join(", ")}`
      : "") +
    posSummary +
    (isConfigured() ? "\n\nKetik /filter untuk mulai." : "\n\nJalankan /start dulu untuk set budget.");
  await bot.api.sendMessage(config.TELEGRAM_USER_ID, bootMsg, { parse_mode: "HTML", link_preview_options: { is_disabled: true } }).catch((err) => {
    logger.warn({ err: (err as Error).message }, "gagal kirim pesan boot (user belum /start bot di Telegram?)");
  });

  const shutdown = async (): Promise<void> => {
    logger.info("shutdown… menunggu transaksi in-flight selesai (maks 90 detik)");
    stopMonitor();
    const idle = await waitForIdle(90_000);
    if (!idle) logger.warn("masih ada operasi berjalan saat shutdown — transaksi on-chain tetap jalan, cek /positions saat restart");
    await bot.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await bot.start({
    onStart: () => logger.info("bot Telegram terhubung (long polling)"),
  });
}

main().catch((err) => {
  logger.fatal({ err }, "fatal");
  process.exit(1);
});
