import { erc20Abi, formatUnits, maxUint256 } from "viem";
import type { Address } from "../types";
import { publicClient } from "./client";

export async function tokenBalance(token: Address, owner: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
}

export async function tokenMeta(token: Address): Promise<{ symbol: string; decimals: number }> {
  const [symbol, decimals] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  ]);
  return { symbol, decimals };
}

export async function allowance(token: Address, owner: Address, spender: Address): Promise<bigint> {
  return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
}

export function fmtToken(amount: bigint, decimals: number, maxFrac = 6): string {
  const s = formatUnits(amount, decimals);
  const [int, frac] = s.split(".");
  if (!frac) return int ?? s;
  return `${int}.${frac.slice(0, maxFrac)}`.replace(/\.?0+$/, "") || "0";
}

export { erc20Abi, maxUint256 };
