import type { Context } from "grammy";
import { formatEther } from "viem";
import { ADDR, USDG_DECIMALS } from "../../chain/addresses";
import { account, publicClient } from "../../chain/client";
import { fmtToken, tokenBalance } from "../../chain/erc20";
import { deployedUsdg, getSettings, isConfigured, openPositions, setSetting } from "../../db/db";
import type { Address } from "../../types";
import { fmtUsd } from "../format";
import { getFlow, resetFlow, setFlow, type Flow } from "../state";
import { config } from "../../config";

export async function cmdStart(ctx: Context): Promise<void> {
  const s = getSettings();
  const intro = isConfigured()
    ? `Setup ulang budget. Nilai sekarang: budget ${s.budget_usdg} USDG, max/posisi ${s.max_per_position_usdg} USDG, max ${s.max_positions} posisi.\n\n`
    : "Selamat datang! Sebelum mulai, atur batas modal bot.\n\n";
  setFlow({ type: "setup", step: "budget", data: {} });
  await ctx.reply(
    intro + "1/3 — Berapa total USDG yang boleh bot pakai untuk LP? (contoh: 1000)\nKetik /cancel untuk batal.",
  );
}

export async function handleSetupText(ctx: Context, flow: Extract<Flow, { type: "setup" }>): Promise<void> {
  const raw = (ctx.message?.text ?? "").trim().replace(",", ".");
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    await ctx.reply("Masukkan angka positif, contoh: 1000");
    return;
  }
  if (flow.step === "budget") {
    setFlow({ type: "setup", step: "max_per", data: { budget: n } });
    await ctx.reply(`Budget total: ${n} USDG.\n\n2/3 — Berapa USDG maksimal per satu posisi LP? (contoh: 200)`);
  } else if (flow.step === "max_per") {
    if (flow.data.budget !== undefined && n > flow.data.budget) {
      await ctx.reply(`Max per posisi (${n}) tidak boleh melebihi budget total (${flow.data.budget}). Coba lagi.`);
      return;
    }
    setFlow({ type: "setup", step: "max_pos", data: { ...flow.data, maxPer: n } });
    await ctx.reply(`Max per posisi: ${n} USDG.\n\n3/3 — Berapa jumlah maksimal posisi LP bersamaan? (contoh: 2)`);
  } else {
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      await ctx.reply("Masukkan bilangan bulat 1–20, contoh: 2");
      return;
    }
    setSetting("budget_usdg", flow.data.budget!);
    setSetting("max_per_position_usdg", flow.data.maxPer!);
    setSetting("max_positions", n);
    resetFlow();
    await ctx.reply(
      `✅ Setup selesai!\n` +
        `• Budget total: ${flow.data.budget} USDG\n` +
        `• Max per posisi: ${flow.data.maxPer} USDG\n` +
        `• Max posisi bersamaan: ${n}\n\n` +
        `Perintah utama:\n/filter — cari token trending\n/positions — posisi aktif\n/wallet — saldo\n/settings — semua pengaturan\n/help — bantuan`,
    );
  }
}

export async function cmdWallet(ctx: Context): Promise<void> {
  const addr = account.address as Address;
  const [eth, usdg] = await Promise.all([
    publicClient.getBalance({ address: addr }),
    tokenBalance(ADDR.usdg, addr),
  ]);
  const s = getSettings();
  const deployed = deployedUsdg();
  const open = openPositions().length;
  await ctx.reply(
    `👛 Wallet bot\n` +
      `Address: <code>${addr}</code>\n` +
      `ETH (gas): ${Number(formatEther(eth)).toFixed(5)}\n` +
      `USDG: ${fmtToken(usdg, USDG_DECIMALS, 2)}\n\n` +
      `Budget bot: ${s.budget_usdg} USDG | terpakai: ${deployed.toFixed(2)} USDG di ${open} posisi\n` +
      `Sisa boleh dipakai: ${Math.max(0, s.budget_usdg - deployed).toFixed(2)} USDG` +
      (config.DRY_RUN ? "\n\n🧪 MODE DRY RUN — transaksi tidak pernah dikirim" : ""),
    { parse_mode: "HTML" },
  );
}

export async function cmdHelp(ctx: Context): Promise<void> {
  await ctx.reply(
    `Perintah:\n` +
      `/filter — screening token (ala GMGN) → pilih pool → add LP\n` +
      `/positions — daftar posisi LP aktif + fee pending\n` +
      `/collect [nomor] — collect fee manual (tanpa nomor = semua)\n` +
      `/close [nomor] — tutup posisi & swap ke USDG (tanpa nomor = SEMUA)\n` +
      `/wallet — saldo wallet bot\n` +
      `/settings — lihat/ubah pengaturan (slippage, stop-loss, cooldown, dll.)\n` +
      `/start — setup ulang budget\n` +
      `/cancel — batalkan alur yang sedang berjalan\n\n` +
      `Fee gabungan ≥ $${getSettings().autocollect_usd} akan di-collect otomatis dan di-swap ke USDG. ` +
      `Stop-loss otomatis aktif ${getSettings().stoploss_buffer_pct}% di bawah min price posisimu.`,
  );
}

export async function cmdCancel(ctx: Context): Promise<void> {
  const was = getFlow().type;
  resetFlow();
  await ctx.reply(was === "idle" ? "Tidak ada alur yang berjalan." : "✅ Dibatalkan.");
}
