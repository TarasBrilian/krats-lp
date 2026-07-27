// Monitor loop: pantau semua posisi terbuka — alert masuk range, auto-collect fee, stop-loss.
// Ketahanan: stop-loss pakai backoff + eskalasi slippage (dump cepat = tx bisa revert),
// posisi yang hilang on-chain (ditutup di luar bot / DB gagal update) direkonsiliasi otomatis,
// dan loop tidak pernah berhenti diam-diam.
import type { Bot } from "grammy";
import { config } from "../config";
import { getSettings, logEvent, markClosedIfOpen, openPositions, updatePosition } from "../db/db";
import { logger } from "../logger";
import {
  closePosition,
  collectPosition,
  positionExistsOnChain,
  positionStatus,
} from "../positions/service";
import type { PositionRow } from "../types";
import { esc, fmtPrice, fmtUsd } from "../bot/format";

let running = false;
let stopped = false;
const lastErrorNotify = new Map<number, number>();
/** Posisi yang sedang dieksekusi (dipakai juga oleh perintah manual /collect & /close). */
export const busyPositions = new Set<number>();

/** Akuisisi lock atomik (sinkron, tanpa await antara cek & set). */
export function tryAcquirePosition(id: number): boolean {
  if (busyPositions.has(id)) return false;
  busyPositions.add(id);
  return true;
}
/** Percobaan stop-loss per posisi: eskalasi slippage + backoff antar percobaan. */
const slAttempts = new Map<number, { n: number; nextTry: number }>();

const SL_SLIPPAGE_LADDER = [null, 5, 10, 15] as const; // null = pakai slippage settings

async function notify(bot: Bot, text: string): Promise<void> {
  try {
    await bot.api.sendMessage(config.TELEGRAM_USER_ID, text, { parse_mode: "HTML" });
  } catch (err) {
    logger.error({ err: (err as Error).message }, "gagal kirim notifikasi Telegram");
  }
}

/** Posisi tidak ada on-chain → tandai closed, bersihkan state, beri tahu user sekali. */
async function reconcileGhost(bot: Bot, row: PositionRow): Promise<boolean> {
  const exists = await positionExistsOnChain(row).catch(() => true); // ragu = anggap masih ada
  if (exists) return false;
  slAttempts.delete(row.id);
  // markClosedIfOpen false = baris sudah ditutup jalur lain (mis. /close manual barusan
  // selesai) — jangan kirim notifikasi "ditutup di luar bot?" yang menyesatkan
  if (!markClosedIfOpen(row.id, "closed")) return true;
  logEvent("reconciled_external", row.id, { note: "posisi tidak ditemukan on-chain" });
  await notify(
    bot,
    `ℹ️ Posisi #${row.id} ${esc(row.token_symbol)} tidak ditemukan on-chain (ditutup di luar bot?). ` +
      `Ditandai selesai; budget-nya dibebaskan.`,
  );
  return true;
}

async function runStopLoss(bot: Bot, row: PositionRow, currentPrice: number, trigger: number, buffer: number): Promise<void> {
  const attempt = slAttempts.get(row.id) ?? { n: 0, nextTry: 0 };
  if (Date.now() < attempt.nextTry) return; // backoff antar percobaan

  if (await reconcileGhost(bot, row)) return;

  if (!tryAcquirePosition(row.id)) return; // /close atau /collect manual sedang berjalan
  try {
    if (attempt.n === 0) {
      const confirmSecs = row.sl_confirm_secs ?? getSettings().stoploss_confirm_secs;
      await notify(
        bot,
        `🛑 <b>STOP-LOSS</b> #${row.id} ${esc(row.token_symbol)}/USDG\n` +
          `Harga ${fmtPrice(currentPrice)} ≤ trigger ${fmtPrice(trigger)} (min price − ${buffer}%) selama ≥ ${confirmSecs}s.\n` +
          `Menutup posisi & swap semua ke USDG…`,
      );
    }
    const ladder = SL_SLIPPAGE_LADDER[Math.min(attempt.n, SL_SLIPPAGE_LADDER.length - 1)];
    // eskalasi tidak boleh turun di bawah slippage settings user
    const slOverride = ladder == null ? undefined : Math.max(ladder, getSettings().slippage_pct);
    const res = await closePosition(row, "stoploss", slOverride);
    if (res.dryRun) {
      // DRY_RUN tidak menutup posisi — beri jeda panjang supaya tidak spam tiap tick
      slAttempts.set(row.id, { n: Math.max(attempt.n, 1), nextTry: Date.now() + 10 * 60_000 });
      await notify(bot, `🧪 DRY RUN: stop-loss #${row.id} tersimulasi (tidak ada TX). Pengingat berikutnya 10 menit lagi.`);
      return;
    }
    slAttempts.delete(row.id);
    await notify(
      bot,
      `🛑 Posisi #${row.id} ditutup (stop-loss). USDG kembali ±${res.usdgRecovered.toFixed(2)}.\n` +
        `TX: ${res.txHash}\nToken masuk cooldown ${getSettings().cooldown_hours} jam.` +
        (res.swapError ? `\n⚠️ Swap gagal: ${esc(res.swapError)}` : ""),
    );
  } catch (err) {
    const n = attempt.n + 1;
    const backoffMs = Math.min(10 * 60_000, 30_000 * 2 ** n);
    slAttempts.set(row.id, { n, nextTry: Date.now() + backoffMs });
    logger.error({ id: row.id, attempt: n, err: (err as Error).message }, "stop-loss gagal — retry dengan slippage lebih besar");
    if (n === 1 || n === 4) {
      const maxSlip = Math.max(15, getSettings().slippage_pct);
      await notify(
        bot,
        `⚠️ Stop-loss #${row.id} ${esc(row.token_symbol)} gagal (percobaan ${n}): ${esc((err as Error).message.slice(0, 200))}\n` +
          `Bot retry otomatis dengan slippage lebih besar (maks ${maxSlip}%).` +
          (n === 4 ? "\n❗ Sudah 4× gagal — pertimbangkan /close manual atau cek pool di explorer." : ""),
      );
    }
  } finally {
    busyPositions.delete(row.id);
  }
}

async function checkPosition(bot: Bot, row: PositionRow): Promise<void> {
  if (busyPositions.has(row.id)) return;
  const s = getSettings();
  const st = await positionStatus(row);
  const minPrice = Number(row.min_price);

  // Posisi v4 yang liquidity-nya 0 sudah tidak ada on-chain (ditutup di luar bot /
  // DB gagal update) — rekonsiliasi sebelum sempat memicu alert/stop-loss palsu.
  if (row.version === "v4" && st.v4Liquidity === 0n) {
    await reconcileGhost(bot, row);
    return;
  }

  // 1) Stop-loss: harga ≤ min_price × (1 − buffer%) bertahan ≥ confirm detik.
  const buffer = row.sl_buffer_pct ?? s.stoploss_buffer_pct;
  const confirmMs = (row.sl_confirm_secs ?? s.stoploss_confirm_secs) * 1000;
  const trigger = minPrice * (1 - buffer / 100);
  if (st.currentPrice <= trigger) {
    const since = row.below_since ?? Date.now();
    if (row.below_since === null) {
      updatePosition(row.id, { below_since: since });
      logger.warn({ id: row.id, price: st.currentPrice, trigger }, "harga di bawah trigger stop-loss — mulai hitung dwell");
    }
    if (Date.now() - since >= confirmMs) {
      await runStopLoss(bot, row, st.currentPrice, trigger, buffer);
      return;
    }
  } else if (row.below_since !== null) {
    updatePosition(row.id, { below_since: null });
    slAttempts.delete(row.id);
  }

  // 2) Alert masuk range (edge: out → in).
  if (st.inRange && row.was_in_range === 0) {
    updatePosition(row.id, { was_in_range: 1 });
    await notify(
      bot,
      `🟢 #${row.id} ${esc(row.token_symbol)}/USDG masuk range!\n` +
        `Harga ${fmtPrice(st.currentPrice)} (range ${fmtPrice(Number(row.min_price))}—${fmtPrice(Number(row.max_price))}).\n` +
        `Posisi mulai terisi & menghasilkan fee.`,
    );
  } else if (!st.inRange && row.was_in_range === 1) {
    updatePosition(row.id, { was_in_range: 0 });
  }

  // 3) Auto-collect fee ≥ threshold → collect + swap ke USDG.
  if (st.feeUsd >= s.autocollect_usd) {
    if (await reconcileGhost(bot, row)) return;
    if (!tryAcquirePosition(row.id)) return;
    try {
      const res = await collectPosition(row);
      if (!res.dryRun) {
        await notify(
          bot,
          `💰 Auto-collect #${row.id} ${esc(row.token_symbol)}: fee ±${fmtUsd(res.feeUsd)} di-claim.\n` +
            `TX: ${res.txHash}` +
            (res.swap ? `\nSwap sisi token → USDG via ${res.swap.route}: ${res.swap.txHash}` : "") +
            (res.swapError ? `\n⚠️ Swap gagal: ${esc(res.swapError)}` : ""),
        );
      }
    } finally {
      busyPositions.delete(row.id);
    }
  }
}

async function tick(bot: Bot): Promise<void> {
  if (running) return; // jangan tumpuk
  running = true;
  try {
    for (const row of openPositions()) {
      try {
        await checkPosition(bot, row);
      } catch (err) {
        const msg = (err as Error).message;
        logger.error({ id: row.id, err: msg }, "monitor posisi error");
        // Error beruntun bisa berarti posisinya sudah tidak ada on-chain — rekonsiliasi.
        const ghosted = await reconcileGhost(bot, row).catch(() => false);
        if (!ghosted) {
          const last = lastErrorNotify.get(row.id) ?? 0;
          if (Date.now() - last > 30 * 60_000) {
            lastErrorNotify.set(row.id, Date.now());
            await notify(bot, `⚠️ Monitor posisi #${row.id} error: ${esc(msg.slice(0, 300))}`);
          }
        }
      }
    }
  } finally {
    running = false;
  }
}

export function startMonitor(bot: Bot): void {
  stopped = false;
  const loop = (): void => {
    if (stopped) return;
    // Seluruh badan dilindungi — loop tidak boleh mati diam-diam apa pun yang terjadi.
    void (async () => {
      let interval = 20_000;
      try {
        await tick(bot);
        interval = Math.max(5, getSettings().monitor_interval_secs) * 1000;
      } catch (err) {
        logger.error({ err: (err as Error).message }, "monitor tick fatal — lanjut dengan interval default");
      } finally {
        if (!stopped) setTimeout(loop, interval);
      }
    })();
  };
  loop();
  logger.info("monitor loop dimulai");
  logEvent("monitor_start", null, null);
}

export function stopMonitor(): void {
  stopped = true;
}

/** Tunggu operasi in-flight selesai (dipakai saat shutdown) — maksimal timeoutMs. */
export async function waitForIdle(timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while ((running || busyPositions.size > 0) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 500));
  }
  return !running && busyPositions.size === 0;
}
