# krats — Bot LP Uniswap (Robinhood Chain) via Telegram

Bot pribadi untuk strategi LP one-sided USDG di Uniswap v3/v4 Robinhood Chain (4663):
screening token trending (ala GMGN) → pilih pool /USDG → add liquidity dengan **min/max price yang KAMU tentukan** → bot memantau: alert masuk range, auto-collect fee ≥ $5 (di-swap ke USDG), stop-loss otomatis di bawah min price.

## Perintah Telegram

| Perintah | Fungsi |
|---|---|
| `/start` | Setup budget: total USDG untuk bot, max per posisi, max jumlah posisi |
| `/filter` | Screening top-10 token (volume 24h, MC ≥ 500K, exclude honeypot/unverified, launchpad) → pilih token → pilih pool → input min/max price absolut → amount → konfirmasi |
| `/positions` | Posisi aktif: range, in/out, fee pending, fee terkumpul |
| `/collect [n]` | Collect fee manual (tanpa nomor = semua posisi) |
| `/close [n]` | Tutup posisi + swap semua ke USDG (tanpa nomor = SEMUA, dengan konfirmasi) |
| `/wallet` | Saldo ETH & USDG wallet bot |
| `/settings` | Ubah semua parameter: slippage (2%), stop-loss buffer (15%) & dwell (60s), cooldown (24 jam), max re-entry (2×), threshold auto-collect ($5), interval monitor, filter MC/fees/launchpad |
| `/cancel` | Batalkan alur yang sedang berjalan |

## Setup awal (sekali saja)

1. **Bot Telegram**: chat @BotFather → `/newbot` → salin token. Chat @userinfobot → salin user ID kamu.
2. **Hot wallet**: `npm run wallet:new` → salin private key ke `.env`, transfer **ETH (gas)** + **USDG** ke address-nya di Robinhood Chain. Isi secukupnya — ini hot wallet.
3. **GMGN** (disarankan): install CLI resmi lalu daftarkan keypair —
   ```bash
   npm install -g gmgn-cli
   gmgn-cli config          # buka link yang muncul, buat API key (Reading ON, Trading OFF)
   gmgn-cli config --apply <api_key_dari_gmgn>
   ```
   Konfigurasi tersimpan di `~/.config/gmgn/.env` (di luar folder proyek). Tanpa ini, bot memakai fallback GeckoTerminal+GoPlus (tanpa filter launchpad & total fees).
4. `.env`: salin dari `.env.example`, isi semua nilai.
5. Install & jalankan:
   ```bash
   npm install
   npm start          # atau: DRY_RUN=1 di .env untuk uji tanpa transaksi
   ```

## ⚠️ WAJIB: akses RPC (khusus jaringan Indonesia)

ISP Indonesia (terkonfirmasi: Telkomsel) **memblokir `*.robinhood.com`**, termasuk RPC resmi
`rpc.mainnet.chain.robinhood.com`. Tanpa itu bot jatuh ke RPC cadangan Blockscout yang
rate-limit-nya sangat ketat — cukup untuk operasi ringan, TIDAK cukup untuk monitor 24/7.

Pilihan (urutan terbaik):
1. **VPN aktif di Mac** selama bot jalan (paling mudah).
2. **VPS di luar negeri** (rencana jangka panjang — lihat bawah).
3. RPC provider berbayar yang mendukung chain 4663 (mis. dRPC paid plan) → isi `RPC_URL`.

Bot melakukan cek saat boot dan memberi tahu lewat Telegram kalau RPC utama terblokir.

## Uji coba pertama (disarankan)

1. Set `DRY_RUN=1` → jalankan seluruh alur `/filter` → konfirmasi → bot hanya simulasi.
2. Set `DRY_RUN=0`, buka 1 posisi kecil (5–10 USDG), cek posisinya muncul di app.uniswap.org (wallet bot), lalu `/collect` dan `/close`.
3. Baru pakai nominal asli.

## Menjalankan 24/7 di Mac

```bash
npm install -g pm2
pm2 start "npm start" --name krats
pm2 save && pm2 startup   # ikuti instruksi supaya auto-start saat boot
pm2 logs krats            # lihat log
```
Catatan: Mac tidak boleh sleep (System Settings → Battery → Prevent automatic sleeping on power adapter) dan VPN harus selalu aktif. Jika log menunjukkan "gmgn-cli tidak terpasang" padahal sudah install, isi `GMGN_CLI_PATH` di `.env` dengan hasil `which gmgn-cli` (PATH pm2/launchd bisa berbeda dari terminal).

## Migrasi ke VPS (nanti)

1. Sewa VPS kecil (1 vCPU/1GB cukup) di luar Indonesia → RPC resmi langsung bisa diakses tanpa VPN.
2. Install Node 22, salin folder proyek (tanpa `node_modules`) + `.env` + `krats.db` (state posisi/settings ikut pindah).
3. Install & konfigurasi GMGN CLI di VPS: `npm i -g gmgn-cli`, lalu salin `~/.config/gmgn/.env` dari Mac ke path yang sama di VPS (berisi API key + private key GMGN — di luar folder proyek, jangan sampai ketinggalan).
4. `npm install && pm2 start "npm start" --name krats && pm2 save && pm2 startup`.
5. Matikan bot di Mac (jangan jalan dobel — dua proses bisa dobel eksekusi).

## Catatan penting

- **Filter GMGN**: sudah diverifikasi live terhadap API resmi (chain robinhood). Kolom "Total Fees" di UI = field `gas_fee` (ETH); slug launchpad asli: `pons`, `noxa`, `flap`, `bankr`, `longxyz` — daftar launchpad-mu dicocokkan secara fuzzy, ubah kapan pun via `/settings`.
- **Pool ber-hook (Doppler/dynamic fee)**: ditampilkan di daftar tapi tidak bisa di-LP (belum didukung — butuh penanganan hook khusus).
- **Stop-loss**: trigger saat harga ≤ min price × (1 − buffer%) bertahan ≥ N detik (default 15% & 60s, ubah di `/settings`). Setelah stop-loss, token kena cooldown (default 24 jam) dan max entry per token 2×.
- Semua transaksi disimulasikan (eth_call) sebelum dikirim; gagal simulasi = tidak ada transaksi.
- Database `krats.db` menyimpan posisi/settings/riwayat — backup kalau pindah mesin.
