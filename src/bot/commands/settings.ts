import { InlineKeyboard, type Context } from "grammy";
import { getSettings, setSetting } from "../../db/db";
import type { Settings } from "../../types";
import { resetFlow, setFlow, type Flow } from "../state";

interface SettingMeta {
  key: keyof Settings;
  label: string;
  hint: string;
  parse: (raw: string) => Settings[keyof Settings];
}

function num(min: number, max: number, integer = false) {
  return (raw: string): number => {
    const n = Number(raw.replace(",", "."));
    if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
      throw new Error(`harus angka${integer ? " bulat" : ""} antara ${min}–${max}`);
    }
    return n;
  };
}

const METAS: SettingMeta[] = [
  { key: "budget_usdg", label: "Budget total (USDG)", hint: "contoh: 1000", parse: num(1, 10_000_000) },
  { key: "max_per_position_usdg", label: "Max per posisi (USDG)", hint: "contoh: 200", parse: num(1, 10_000_000) },
  { key: "max_positions", label: "Max posisi bersamaan", hint: "contoh: 2", parse: num(1, 20, true) },
  { key: "slippage_pct", label: "Slippage swap (%)", hint: "contoh: 2", parse: num(0.1, 50) },
  { key: "stoploss_buffer_pct", label: "Stop-loss buffer (%) di bawah min price", hint: "contoh: 15", parse: num(0, 90) },
  { key: "stoploss_confirm_secs", label: "Stop-loss konfirmasi (detik)", hint: "contoh: 60", parse: num(0, 3600, true) },
  { key: "cooldown_hours", label: "Cooldown setelah stop-loss (jam)", hint: "contoh: 24", parse: num(0, 720) },
  { key: "max_reentry", label: "Max entry per token", hint: "contoh: 2", parse: num(1, 100, true) },
  { key: "autocollect_usd", label: "Auto-collect saat fee ≥ ($)", hint: "contoh: 5", parse: num(0.5, 100_000) },
  { key: "monitor_interval_secs", label: "Interval monitor (detik)", hint: "contoh: 20", parse: num(5, 3600, true) },
  { key: "min_mc_usd", label: "Filter: MC minimal ($)", hint: "contoh: 500000", parse: num(0, 1e12) },
  { key: "min_total_fee_eth", label: "Filter: total fees minimal (ETH)", hint: "contoh: 0.5", parse: num(0, 1e6) },
  {
    key: "launchpads",
    label: "Filter: daftar launchpad",
    hint: "pisahkan dengan koma, contoh: noxa.fun, pons, flap, flap pve, noxa.fi",
    parse: (raw: string) => {
      const list = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (list.length === 0) throw new Error("daftar tidak boleh kosong");
      return list;
    },
  },
];

function fmtValue(s: Settings, key: keyof Settings): string {
  const v = s[key];
  return Array.isArray(v) ? v.join(", ") : String(v);
}

export async function cmdSettings(ctx: Context): Promise<void> {
  const s = getSettings();
  const kb = new InlineKeyboard();
  METAS.forEach((m, i) => {
    kb.text(m.label.length > 28 ? `${m.label.slice(0, 27)}…` : m.label, `set:${m.key}`);
    if (i % 2 === 1) kb.row();
  });
  kb.row();
  const lines = METAS.map((m) => `• ${m.label}: <b>${fmtValue(s, m.key)}</b>`);
  await ctx.reply(`⚙️ Pengaturan:\n\n${lines.join("\n")}\n\nKetuk tombol untuk mengubah:`, {
    parse_mode: "HTML",
    reply_markup: kb,
  });
}

export async function handleSettingsCallback(ctx: Context, data: string): Promise<void> {
  await ctx.answerCallbackQuery().catch(() => {});
  const key = data.slice(4);
  const meta = METAS.find((m) => m.key === key);
  if (!meta) return;
  setFlow({ type: "settings_edit", key });
  const s = getSettings();
  await ctx.reply(
    `Ubah <b>${meta.label}</b>\nNilai sekarang: ${fmtValue(s, meta.key)}\nFormat: ${meta.hint}\n\nKirim nilai baru (/cancel untuk batal):`,
    { parse_mode: "HTML" },
  );
}

export async function handleSettingsText(ctx: Context, flow: Extract<Flow, { type: "settings_edit" }>): Promise<void> {
  const meta = METAS.find((m) => m.key === flow.key);
  if (!meta) {
    resetFlow();
    return;
  }
  const raw = (ctx.message?.text ?? "").trim();
  try {
    const value = meta.parse(raw);
    setSetting(meta.key, value as never);
    resetFlow();
    await ctx.reply(`✅ ${meta.label} → ${Array.isArray(value) ? value.join(", ") : value}`);
  } catch (err) {
    await ctx.reply(`Nilai tidak valid: ${(err as Error).message}. Coba lagi atau /cancel.`);
  }
}
