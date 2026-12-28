# Smart TV Dashboard (Windows 10)

Dashboard Smart TV ringan, **zero-compile** (edit langsung HTML/CSS/JS/JSON/M3U), dan bebas kendala DRM untuk mengubah laptop Windows 10 menjadi pusat hiburan bergaya STB / Smart TV.

## Fitur Utama

- **Home Dashboard Dark Mode Minimalis** — Grid kartu besar (**Live TV Lokal**, **Netflix**, **YouTube TV**, **Vidio**) lengkap dengan jam digital dan status koneksi backend.
- **Pemutar Live TV Lokal Terintegrasi (`hls.js`)** — Memutar stream `.m3u8` langsung di dalam antarmuka, lengkap dengan panel daftar channel, filter kategori, pencarian instan, indikator status (`LIVE` / `Buffering` / `Offline`), dan opsi **Proxy CORS** satu klik.
- **Microsoft Edge App Mode Launcher** — Membuka Netflix, Vidio, YouTube TV, atau layanan streaming lain via `msedge.exe --app=<URL> --start-fullscreen` agar **PlayReady DRM** berjalan native tanpa layar hitam.
- **Manajemen Dinamis Tanpa Compile** — Edit `config/channels.m3u` (atau `config/channels.json`) dan `config/apps.json`, lalu klik **Muat Ulang** atau refresh browser.
- **Quick Add App** — Tambah shortcut layanan baru (Disney+ Hotstar, Prime Video, Apple TV+, Vision+, dll.) langsung dari tombol **+ Tambah App** atau edit manual `config/apps.json`.
- **One-Click Startup (`start.bat`)** — Menyalakan server lokal FastAPI (`http://localhost:8000`) dan otomatis membuka Dashboard dalam mode layar penuh (mendukung **Madify** atau **Microsoft Edge App Mode**).

## Struktur Proyek

```text
tv-os/
├── start.bat                 # Jalankan backend & buka Dashboard fullscreen (Windows 10)
├── launcher.py               # FastAPI server (API launcher, parser M3U & proxy CORS)
├── requirements.txt          # fastapi, uvicorn, requests
├── config/
│   ├── apps.json             # Daftar kartu aplikasi (Live TV, Netflix, YouTube TV, Vidio)
│   └── channels.m3u          # Daftar kanal TV lokal (.m3u8), bisa diedit kapan saja
└── dashboard/                # UI Web zero-compile (bisa dimuat oleh Madify / Edge)
    ├── index.html
    ├── style.css
    └── app.js
```

## Cara Menjalankan di Windows 10

### Prasyarat
- **Windows 10 (64-bit)** dengan **Microsoft Edge** bawaan.
- **Python 3.10+** (centang *"Add Python to PATH"* saat instalasi).

### Jalankan Sekali Klik
1. Klik ganda **`start.bat`**.
2. Pada run pertama, script otomatis memasang dependensi (`fastapi`, `uvicorn`, `requests`).
3. Server lokal menyala di `http://localhost:8000` dan Dashboard langsung terbuka dalam mode *fullscreen*.

> **Catatan Integrasi Madify:** Jika Anda ingin memuat Dashboard melalui **Madify**, letakkan `madify.exe` di folder proyek (atau set environment variable `MADIFY_EXE`), atau arahkan URL aplikasi Madify ke `http://localhost:8000`.

## Cara Mengedit Channel & Aplikasi (Tanpa Compile)

### 1. Menambah / Mengedit Channel TV (`config/channels.m3u`)
Buka `config/channels.m3u` dengan Notepad atau VS Code, tambahkan pasangan `#EXTINF` dan URL `.m3u8`:

```m3u
#EXTINF:-1 tvg-id="ChannelBaru" tvg-logo="https://contoh.com/logo.png" group-title="Nasional",Nama Channel
https://contoh-stream-legal.com/live/index.m3u8
```

Simpan file, lalu klik tombol **Muat Ulang** di Dashboard atau refresh browser (`F5`). Anda juga dapat meletakkan file `config/channels.json` dengan format array objek `{ "name", "group", "logo", "url" }` jika lebih suka JSON.

### 2. Menambah Layanan Streaming (`config/apps.json`)
Gunakan tombol **+ Tambah App** di kanan atas Dashboard, atau tambahkan objek baru di `config/apps.json`:

```json
{
  "id": "disney-plus",
  "name": "Disney+ Hotstar",
  "subtitle": "Film Disney, Pixar, Marvel & Star Wars",
  "type": "edge_app",
  "url": "https://www.hotstar.com/id",
  "icon": "disney",
  "accent": "#1d4ed8",
  "badge": "DRM Native",
  "enabled": true
}
```

## Pintasan Keyboard & Mouse

| Input | Fungsi |
| --- | --- |
| **Klik kartu** | Membuka Live TV Lokal atau meluncurkan Edge App Mode |
| **`Alt + F4`** | Menutup jendela Edge App Mode (Netflix/Vidio/YouTube) & kembali ke Dashboard |
| **`F` / Klik ganda video** | Toggle *fullscreen* pemutar Live TV |
| **`Spasi`** | Play / Pause pemutar TV |
| **`M`** | Mute / Unmute suara |
| **`↑` / `↓`** | Naikkan / turunkan volume (±10%) |
| **`[` / `]`** | Pindah ke channel sebelumnya / berikutnya |
| **`Esc`** | Keluar dari fullscreen video atau menutup modal |
