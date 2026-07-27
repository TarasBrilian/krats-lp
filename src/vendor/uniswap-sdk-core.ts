// Build "ESM" paket @uniswap/* adalah faux-ESM (dist/esm tanpa "type":"module") — loader
// tsx/Node gagal mendeteksi sebagian named export (mis. CurrencyAmount, Actions) sehingga
// import langsung meledak saat runtime. Adapter ini memuat build CJS via require (lengkap)
// dan me-re-export dengan tipe asli paketnya. Impor @uniswap/* HANYA lewat src/vendor/.
import { createRequire } from "node:module";
import type * as Core from "@uniswap/sdk-core";

const cjsRequire = createRequire(import.meta.url);
const m = cjsRequire("@uniswap/sdk-core") as typeof Core;

export const Percent = m.Percent;
export const Token = m.Token;
export const CurrencyAmount = m.CurrencyAmount;

export type Percent = Core.Percent;
export type Token = Core.Token;
export type CurrencyAmount<T extends Core.Currency> = Core.CurrencyAmount<T>;
