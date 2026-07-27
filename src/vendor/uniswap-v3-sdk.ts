// Lihat catatan di uniswap-sdk-core.ts — adapter CJS untuk @uniswap/v3-sdk.
import { createRequire } from "node:module";
import type * as V3 from "@uniswap/v3-sdk";

const cjsRequire = createRequire(import.meta.url);
const m = cjsRequire("@uniswap/v3-sdk") as typeof V3;

export const Pool = m.Pool;
export const Position = m.Position;
export const NonfungiblePositionManager = m.NonfungiblePositionManager;
export const TICK_SPACINGS = m.TICK_SPACINGS;
export const FeeAmount = m.FeeAmount;

export type Pool = V3.Pool;
export type Position = V3.Position;
export type FeeAmount = V3.FeeAmount;
