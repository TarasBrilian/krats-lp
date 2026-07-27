// Generate hot wallet baru khusus bot. Jalankan: npm run wallet:new
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const pk = generatePrivateKey();
const account = privateKeyToAccount(pk);

console.log("=== HOT WALLET BARU UNTUK BOT ===\n");
console.log(`Address     : ${account.address}`);
console.log(`Private key : ${pk}`);
console.log(`\nLangkah:`);
console.log(`1. Salin private key ke .env → PRIVATE_KEY=${pk.slice(0, 10)}…`);
console.log(`2. Transfer ETH (gas) + USDG ke ${account.address} di Robinhood Chain.`);
console.log(`3. JANGAN bagikan private key ini ke siapa pun. Simpan cadangannya di tempat aman.`);
