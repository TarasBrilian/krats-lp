// Lihat catatan di uniswap-sdk-core.ts — adapter CJS untuk @uniswap/v4-sdk.
import { createRequire } from "node:module";
import type * as V4 from "@uniswap/v4-sdk";

const cjsRequire = createRequire(import.meta.url);
const m = cjsRequire("@uniswap/v4-sdk") as typeof V4;

export const Pool = m.Pool;
export const Position = m.Position;
export const V4PositionManager = m.V4PositionManager;
export const V4Planner = m.V4Planner;
export const Actions = m.Actions;

export type Pool = V4.Pool;
export type Position = V4.Position;
