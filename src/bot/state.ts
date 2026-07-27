// State machine sederhana untuk alur multi-langkah (bot single-user, cukup satu state global).
// Setiap daftar tombol inline membawa "generation" — tombol dari daftar lama otomatis kedaluwarsa
// (mencegah klik tombol basi mengeksekusi data yang sudah berganti).
import type { PoolInfo, TokenCandidate } from "../types";

export type Flow =
  | { type: "idle" }
  | { type: "setup"; step: "budget" | "max_per" | "max_pos"; data: { budget?: number; maxPer?: number } }
  | {
      type: "addlp";
      step: "min_price" | "max_price" | "amount" | "confirm";
      token: TokenCandidate;
      pool: PoolInfo;
      minPrice?: number;
      maxPrice?: number;
      amountUsdg?: number;
      tickLower?: number;
      tickUpper?: number;
      /** kapan layar konfirmasi ditampilkan — konfirmasi basi (>5 menit) ditolak */
      confirmAt?: number;
    }
  | { type: "settings_edit"; key: string };

let current: Flow = { type: "idle" };

export let lastCandidates: TokenCandidate[] = [];
export let lastPools: PoolInfo[] = [];
export let candidatesGen = 0;
export let poolsGen = 0;

export function getFlow(): Flow {
  return current;
}

export function setFlow(f: Flow): void {
  current = f;
}

export function resetFlow(): void {
  current = { type: "idle" };
}

export function setCandidates(c: TokenCandidate[]): number {
  lastCandidates = c;
  return ++candidatesGen;
}

export function setPools(p: PoolInfo[]): number {
  lastPools = p;
  return ++poolsGen;
}
