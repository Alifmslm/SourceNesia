# SourceNesia

**Ceritakan kebutuhan Anda. AI menyusun draf RFQ dan mencocokkan supplier Indonesia, dan tidak ada yang terkirim sebelum Anda setujui.**

SourceNesia adalah platform B2B yang menghubungkan pembeli internasional dengan supplier Indonesia. Pembeli menulis kebutuhannya dengan bahasa biasa, agen AI menyusun draf permintaan penawaran (RFQ, *request for quotation*), lalu pembeli yang memutuskan kepada siapa RFQ dikirim.

| | |
|---|---|
| **Aplikasi live** | _segera ditambahkan_ |
| **Video demo** | _segera ditambahkan_ |
| **Lomba** | Tech League 2026, Software Development, GDGoC IPB |
| **Tema** | Agentic Era: Human-AI Collaboration in the Digital Economy |
| **Tim** | Barudak TVA |

| Anggota | Institusi | GitHub |
|---|---|---|
| Alif Muslim Abdurrahman (ketua) | Telkom University | [@Alifmslm](https://github.com/Alifmslm) |
| Nayla Aqila Argia | IPB University | [@naymiwa](https://github.com/naymiwa) |

## Fitur utama

- **Agen sourcing.** AI mengubah kalimat biasa menjadi draf RFQ, menyusun rencana, lalu memilih dan menjalankan *tool* satu per satu sampai proposalnya siap.
- **Langkah agen terlihat.** Halaman proposal menampilkan rencana, *tool* yang dipakai, hasilnya, dan siapa yang memilih langkah itu: model AI, aturan tetap, atau pembeli.
- **Tetap selesai saat AI gagal.** Setelah tiga kegagalan berturut-turut, aturan tetap melanjutkan dari langkah terakhir. Proses yang terputus bisa dilanjutkan.
- **Persetujuan manusia.** Server menolak pengiriman RFQ dari agen tanpa persetujuan pembeli. Satu persetujuan hanya menghasilkan satu RFQ, walau tombolnya ditekan bersamaan dari dua tab.
- **Alasan yang bisa dicek.** Setiap supplier tampil dengan alasan dan kekurangannya. Supplier, MOQ, kapasitas, dan sertifikat berasal dari database, bukan dari karangan AI.
- **Label bukti sertifikat.** Klaim supplier dibedakan menjadi dinyatakan, diunggah, direview, dan terverifikasi. Hanya admin yang bisa menaikkan statusnya.
- **RFQ sampai keputusan.** Supplier mengirim penawaran, pembeli membandingkan dan memilih. Penawaran kedaluwarsa tidak bisa diterima.
- **Chat dan notifikasi** antara pembeli dan supplier.
- **Dua bahasa**, Inggris dan Indonesia.

### Batasan saat ini

- Tanpa API key, langkah agen dipilih oleh aturan tetap, bukan oleh model AI. Aplikasi menampilkan labelnya.
- Kapasitas dibandingkan dengan angka yang ditulis supplier di profilnya, bukan hasil audit.
- Belum ada pelacakan pengiriman, pembayaran, email, atau pemeriksaan aturan ekspor-impor.
- Perbandingan harga belum mengonversi mata uang.

### Alur

```mermaid
flowchart TD
    A[Pembeli menulis kebutuhan] --> B{Penyaring input}
    B -- teks acak --> X[Ditolak, AI tidak dipanggil]
    B -- lolos --> C[AI menyusun draf RFQ]
    C -- di luar topik atau barang terlarang --> X
    C -- data kurang --> D[Kartu pertanyaan]
    D --> P
    C -- data lengkap --> P[Agen menyusun rencana]
    P --> E[Agen memilih satu tool]
    E --> S[Server memeriksa dan menjalankan tool]
    S -- belum selesai --> E
    S -- proposal siap --> F{Pembeli menyetujui?}
    F -- tolak --> Z[Proposal ditutup, tidak bisa dikirim]
    F -- belum --> G[Ubah draf atau pilihan supplier]
    G --> F
    F -- ya --> H[RFQ terkirim ke supplier terpilih]
    H --> I[Supplier mengirim penawaran]
    I --> J[Pembeli membandingkan dan memutuskan]
```

### Tool agen

| Tool | Fungsi | Mengubah data? |
|---|---|---|
| `set_plan` | Memecah permintaan menjadi 2 sampai 7 langkah | Tidak |
| `search_suppliers` | Mencari supplier yang sudah terbit, paling banyak 3 kali | Tidak |
| `get_supplier_details` | Membaca produk, MOQ, dan waktu produksi | Tidak |
| `check_supplier_capacity` | Membandingkan kapasitas dengan jumlah dan tenggat | Tidak |
| `check_supplier_certifications` | Memeriksa sertifikat dan tingkat buktinya | Tidak |
| `create_rfq_draft` | Menyimpan draf proposal | Hanya proposal milik pembeli |
| `request_human_approval` | Menyerahkan keputusan ke pembeli | Membuat permintaan persetujuan |

**Tidak ada tool untuk mengirim RFQ.** Model hanya memilih nama tool dan argumennya. Server memeriksa keduanya, menolak supplier yang belum lolos pemeriksaan, dan baru mengirim RFQ setelah pembeli menyetujui. Batasnya 12 langkah model dan 60 detik per proses.

## Teknologi

| Bagian | Teknologi |
|---|---|
| Framework | Next.js 16.5 (App Router), React 19.3, TypeScript 5 |
| Tampilan | Tailwind CSS 4, Radix UI, Lucide |
| Database | PostgreSQL dengan Prisma 7 |
| AI | Gemini, Claude, atau Grok; parser berbasis aturan sebagai cadangan |
| Bahasa | next-intl 4 |
| Validasi | Zod 4 |
| Pengujian | Playwright dan Node test runner |

Struktur folder:

```
prisma/          skema database, migrasi, dan data contoh
src/app/         halaman dan API
src/actions/     aksi server, seperti login dan mengirim RFQ
src/components/  komponen tampilan
src/lib/agent/   tool registry, perencana, dan pelaksana langkah agen
src/lib/ai/      penyaring input, prompt, provider AI, mode offline
src/lib/         autentikasi, layanan, validasi
src/messages/    teks Inggris dan Indonesia
tests/           tes unit, agen, dan E2E
```

## Yang dibutuhkan

- Node.js 22.12 atau lebih baru
- pnpm 10
- Database PostgreSQL, misalnya [Neon](https://neon.tech) atau PostgreSQL lokal
- API key Gemini, Claude, atau Grok (opsional)

## Environment variable

Salin `.env.example` menjadi `.env`. Jangan commit file `.env`.

| Variabel | Wajib | Isi |
|---|---|---|
| `DATABASE_URL` | Ya | Alamat database PostgreSQL |
| `AI_PROVIDER` | Tidak | `gemini`, `claude`, atau `grok`. Kosong berarti memakai provider pertama yang punya key |
| `GEMINI_API_KEY` | Tidak | Key dari Google AI Studio |
| `ANTHROPIC_API_KEY` | Tidak | Key Claude |
| `XAI_API_KEY` atau `GROK_API_KEY` | Tidak | Key Grok |
| `AI_MODEL` | Tidak | Mengganti model untuk provider mana pun |
| `GEMINI_MODEL`, `ANTHROPIC_MODEL`, `GROK_MODEL` | Tidak | Mengganti model untuk satu provider |
| `NEXT_PUBLIC_APP_URL` | Tidak | Alamat publik aplikasi |
| `E2E_DATABASE_URL` | Hanya untuk tes E2E | Database terpisah, namanya harus berakhiran `_test` |

Tanpa API key, agen tetap jalan dalam mode offline dan aplikasi menampilkan labelnya.

## Cara menjalankan

1. Ambil kode dan pasang dependensi:

   ```bash
   git clone https://github.com/Alifmslm/SourceNesia.git
   cd SourceNesia
   pnpm install
   ```

2. Buat `.env` dan isi `DATABASE_URL`:

   ```bash
   cp .env.example .env
   ```

3. Siapkan tabel dan data contoh:

   ```bash
   pnpm db:deploy
   pnpm db:seed
   ```

4. Jalankan, lalu buka http://localhost:3000:

   ```bash
   pnpm dev
   ```

Untuk deploy di Vercel, isi environment variable di pengaturan proyek dan jalankan `pnpm db:deploy` ke database produksi **sebelum** merilis versi yang membawa migrasi baru.

### Pengujian

```bash
pnpm lint
pnpm typecheck
pnpm i18n:check
pnpm test:unit
pnpm test:e2e
pnpm test:agent
```

Sebelum tes E2E pertama, jalankan `pnpm exec playwright install chromium`. Database tes **dikosongkan setiap kali dijalankan**. `test:agent` memakai database yang sama dan model AI tiruan, jadi tidak butuh API key.

## Contoh penggunaan

1. Masuk sebagai pembeli dan buka **Sourcing Agent**.
2. Tulis permintaan, misalnya:

   > We need 5 tons of organic coconut sugar shipped to Japan by June 2027

3. Lihat rencana dan langkah agen, periksa supplier yang disarankan, lalu tekan **Approve & send** atau **Decline proposal**.
4. Masuk sebagai supplier, buka **RFQs**, lalu kirim penawaran.
5. Kembali sebagai pembeli untuk membandingkan dan memilih penawaran.

## Akun demo

| Peran | Email | Password |
|---|---|---|
| Pembeli | `buyer@demo.sourcenesia.test` | `Demo2026!` |
| Supplier | `supplier@demo.sourcenesia.test` | `Demo2026!` |

Perusahaan, produk, harga, dan dokumen di akun demo adalah **data sintetis**.

Akun admin tidak bisa didaftarkan lewat aplikasi. Isi `ADMIN_EMAIL` dan `ADMIN_PASSWORD` (minimal 12 karakter) di environment, lalu jalankan `pnpm admin:create`.

## Lisensi dan kredit

Kode memakai [Lisensi MIT](LICENSE).

- **Asal proyek.** SourceNesia adalah lanjutan dari [NusaSource](https://github.com/naymiwa/NusaSource), karya tim yang sama yang mulai dibuat pada 20 Desember 2026.
- **Bantuan AI.** Codex dan Claude Code dipakai sebagai alat bantu, termasuk untuk menulis kode, tes, dan dokumentasi.
- **Foto** berasal dari Unsplash, dan logo supplier demo dibuat untuk proyek ini. Daftarnya ada di [public/images/CREDITS.md](public/images/CREDITS.md).
- **Library utama:** Next.js, React, Tailwind CSS, Radix UI, next-intl, Zod, Sonner, dan node-postgres (MIT); Prisma, Anthropic SDK, class-variance-authority, dan Playwright (Apache-2.0); bcryptjs (BSD-3-Clause); Lucide, d3-geo, topojson-client, dan world-atlas (ISC).
- **Font:** Inter dan Instrument Serif lewat Google Fonts (SIL Open Font License).
