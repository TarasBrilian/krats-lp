import Database from "better-sqlite3";
import { config } from "../config";
import type { PositionRow, Settings } from "../types";

export const db = new Database(config.DB_PATH);
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  token_id TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  token_address TEXT NOT NULL,
  token_symbol TEXT NOT NULL,
  token_decimals INTEGER NOT NULL,
  usdg_is0 INTEGER NOT NULL,
  fee_pips INTEGER NOT NULL,
  tick_spacing INTEGER NOT NULL,
  tick_lower INTEGER NOT NULL,
  tick_upper INTEGER NOT NULL,
  min_price TEXT NOT NULL,
  max_price TEXT NOT NULL,
  deposit_usdg TEXT NOT NULL,
  liquidity TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  was_in_range INTEGER NOT NULL DEFAULT 0,
  below_since INTEGER,
  sl_buffer_pct REAL,
  sl_confirm_secs INTEGER,
  collected_fees_usd REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS token_entries (
  token TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  entry_count INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  position_id INTEGER,
  data TEXT
);
`);

// ---------- Settings ----------

export const DEFAULT_SETTINGS: Settings = {
  budget_usdg: 0, // wajib di-set via /start sebelum bot mau buka posisi
  max_per_position_usdg: 0,
  max_positions: 0,
  slippage_pct: 2,
  stoploss_buffer_pct: 15,
  stoploss_confirm_secs: 60,
  cooldown_hours: 24,
  max_reentry: 2,
  autocollect_usd: 5,
  monitor_interval_secs: 20,
  min_mc_usd: 500_000,
  min_total_fee_eth: 0.5,
  launchpads: ["noxa.fun", "pons", "flap", "flap pve", "noxa.fi"],
};

const getStmt = db.prepare("SELECT value FROM settings WHERE key = ?");
const setStmt = db.prepare(
  "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

export function getSettings(): Settings {
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const row = getStmt.get(key) as { value: string } | undefined;
    if (row !== undefined) {
      // toleran per-key: satu nilai korup tidak boleh mematikan monitor loop
      try {
        out[key] = JSON.parse(row.value);
      } catch {
        /* pakai default */
      }
    }
  }
  return out as unknown as Settings;
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  setStmt.run(key, JSON.stringify(value));
}

/** Setup awal (/start) sudah dilakukan? */
export function isConfigured(): boolean {
  const s = getSettings();
  return s.budget_usdg > 0 && s.max_per_position_usdg > 0 && s.max_positions > 0;
}

// ---------- Positions ----------

export function insertPosition(
  p: Omit<PositionRow, "id" | "status" | "closed_at" | "was_in_range" | "below_since" | "collected_fees_usd">,
): number {
  const stmt = db.prepare(`
    INSERT INTO positions (version, token_id, pool_id, token_address, token_symbol, token_decimals, usdg_is0,
      fee_pips, tick_spacing, tick_lower, tick_upper, min_price, max_price, deposit_usdg, liquidity,
      created_at, sl_buffer_pct, sl_confirm_secs)
    VALUES (@version, @token_id, @pool_id, @token_address, @token_symbol, @token_decimals, @usdg_is0,
      @fee_pips, @tick_spacing, @tick_lower, @tick_upper, @min_price, @max_price, @deposit_usdg, @liquidity,
      @created_at, @sl_buffer_pct, @sl_confirm_secs)
  `);
  const res = stmt.run(p as unknown as Record<string, unknown>);
  return Number(res.lastInsertRowid);
}

export function openPositions(): PositionRow[] {
  return db.prepare("SELECT * FROM positions WHERE status = 'open' ORDER BY id").all() as PositionRow[];
}

export function getPosition(id: number): PositionRow | undefined {
  return db.prepare("SELECT * FROM positions WHERE id = ?").get(id) as PositionRow | undefined;
}

export function updatePosition(id: number, fields: Partial<PositionRow>): void {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const sets = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE positions SET ${sets} WHERE id = @__id`).run({ ...fields, __id: id } as Record<string, unknown>);
}

/** Total USDG yang sedang terpakai di posisi terbuka (dibulatkan ke presisi USDG, hindari artefak float). */
export function deployedUsdg(): number {
  const rows = openPositions();
  const sum = rows.reduce((acc, r) => acc + Number(r.deposit_usdg), 0);
  return Math.round(sum * 1e6) / 1e6;
}

/** Increment atomik di SQL — hindari read-modify-write yang bisa dobel-hitung saat race. */
export function addCollectedFees(id: number, usd: number): void {
  db.prepare("UPDATE positions SET collected_fees_usd = collected_fees_usd + ? WHERE id = ?").run(usd, id);
}

/**
 * Tandai posisi closed/stopped HANYA jika masih 'open' (proteksi race dua jalur close).
 * Return true jika baris ini yang berhasil menutup.
 */
export function markClosedIfOpen(id: number, status: "closed" | "stopped"): boolean {
  const res = db
    .prepare("UPDATE positions SET status = ?, closed_at = ? WHERE id = ? AND status = 'open'")
    .run(status, Date.now(), id);
  return res.changes === 1;
}

// ---------- Token entries (re-entry & cooldown) ----------

export function getTokenEntry(token: string): { entry_count: number; cooldown_until: number | null } {
  const row = db.prepare("SELECT entry_count, cooldown_until FROM token_entries WHERE token = ?").get(token.toLowerCase()) as
    | { entry_count: number; cooldown_until: number | null }
    | undefined;
  return row ?? { entry_count: 0, cooldown_until: null };
}

export function recordTokenEntry(token: string, symbol: string): void {
  db.prepare(`
    INSERT INTO token_entries (token, symbol, entry_count) VALUES (?, ?, 1)
    ON CONFLICT(token) DO UPDATE SET entry_count = entry_count + 1, symbol = excluded.symbol
  `).run(token.toLowerCase(), symbol);
}

export function setTokenCooldown(token: string, untilMs: number): void {
  db.prepare("UPDATE token_entries SET cooldown_until = ? WHERE token = ?").run(untilMs, token.toLowerCase());
}

// ---------- Events ----------

export function logEvent(kind: string, positionId: number | null, data: unknown): void {
  db.prepare("INSERT INTO events (ts, kind, position_id, data) VALUES (?, ?, ?, ?)").run(
    Date.now(),
    kind,
    positionId,
    JSON.stringify(data ?? null),
  );
}
