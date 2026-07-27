import type { Address } from "../types";

// Semua alamat terverifikasi on-chain via robinhoodchain.blockscout.com + docs Uniswap (Juli 2026).
export const CHAIN_ID = 4663;

export const ADDR = {
  // Uniswap v4
  v4PoolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951" as Address,
  v4PositionManager: "0x58daec3116aae6D93017bAAea7749052E8a04fA7" as Address,
  v4StateView: "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b" as Address,
  v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94" as Address,
  // Bersama v3+v4
  universalRouter: "0x8876789976dEcBfCbBbe364623C63652db8C0904" as Address,
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3" as Address,
  // Uniswap v3
  v3Factory: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA" as Address,
  v3PositionManager: "0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3" as Address,
  v3QuoterV2: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7" as Address,
  v3SwapRouter02: "0xCaf681a66D020601342297493863E78C959E5cb2" as Address,
  // Token
  usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address,
  weth9: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73" as Address,
} as const;

export const USDG_DECIMALS = 6;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;
/** v4: flag fee dynamic (bit tertinggi uint24) */
export const DYNAMIC_FEE_FLAG = 0x800000;

export const EXPLORER_URL = "https://robinhoodchain.blockscout.com";
