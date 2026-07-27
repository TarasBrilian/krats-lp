// Approval ERC20 langsung & via Permit2 (untuk v4 PositionManager dan UniversalRouter).
import { encodeFunctionData, maxUint160, maxUint256 } from "viem";
import type { Address } from "../types";
import { erc20Abi, allowance } from "./erc20";
import { permit2Abi } from "./abis";
import { ADDR } from "./addresses";
import { account, publicClient } from "./client";
import { simulateAndSend } from "./tx";

const MAX_UINT48 = (1n << 48n) - 1n;

/**
 * Pastikan allowance ERC20 owner→spender cukup; kalau kurang, approve max.
 * Return true jika allowance on-chain SUDAH mencukupi setelah pemanggilan
 * (di DRY_RUN approve tidak pernah dikirim, jadi bisa return false).
 */
export async function ensureErc20Approval(token: Address, spender: Address, minAmount: bigint): Promise<boolean> {
  const current = await allowance(token, account.address as Address, spender);
  if (current >= minAmount) return true;
  const res = await simulateAndSend({
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }),
    label: `approve ERC20 → ${spender.slice(0, 8)}`,
  });
  return !res.dryRun;
}

/** Untuk kontrak yang menarik dana via Permit2: ERC20→Permit2 lalu Permit2.approve(token, spender). */
export async function ensurePermit2Approval(token: Address, spender: Address, minAmount: bigint): Promise<boolean> {
  const erc20Ready = await ensureErc20Approval(token, ADDR.permit2, minAmount);
  const [amount, expiration] = await publicClient.readContract({
    address: ADDR.permit2,
    abi: permit2Abi,
    functionName: "allowance",
    args: [account.address, token, spender],
  });
  const now = Math.floor(Date.now() / 1000);
  if (erc20Ready && amount >= minAmount && Number(expiration) > now + 3600) return true;
  const res = await simulateAndSend({
    to: ADDR.permit2,
    data: encodeFunctionData({
      abi: permit2Abi,
      functionName: "approve",
      args: [token, spender, maxUint160, Number(MAX_UINT48)],
    }),
    label: `Permit2 approve → ${spender.slice(0, 8)}`,
  });
  return erc20Ready && !res.dryRun;
}
