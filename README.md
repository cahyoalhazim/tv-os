# Smart TV Dashboard (Windows 10)

Dashboard Smart TV ringan, **zero-compile** (edit langsung HTML/CSS/JS/JSON/M3U), dan bebas kendala DRM untuk mengubah laptop Windows 10 menjadi pusat hiburan bergaya STB / Smart TV.

## Fitur Utama

- **Home Dashboard Dark Mode Minimalis** — Grid kartu besar (**Live TV Lokal**, **Netflix**, **YouTube TV**, **Vidio**) lengkap dengan jam digital dan status koneksi backend.
- **Pemutar Live TV Lokal Terintegrasi (`hls.js`)** — Memutar stream `.m3u8` langsung di dalam antarmuka, dilengkapi **51 channel gratis & aman untuk keluarga** (Indonesia Nasional, TVRI Daerah, Anak & Keluarga, Dokumenter & Sains, Berita Internasional, Olahraga, Religi & Edukasi), pencarian instan, indikator status (`LIVE` / `Buffering` / `Offline`), dan **Proxy CORS + Referer otomatis**.
- **Microsoft Edge App Mode Launcher** — Membuka Netflix, Vidio, YouTube TV, atau layanan streaming lain via `msedge.exe --app=<URL> --start-fullscreen` agar **PlayReady DRM** berjalan native tanpa layar hitam.
- **Tersedia Mode `.exe` Portable (`SmartTV.exe`)** — Tidak perlu instal Python di Windows 10 target, namun folder `config/` dan `dashboard/` tetap berada di luar `.exe` agar bisa diedit kapan saja tanpa compile ulang.
- **Quick Add App** — Tambah shortcut layanan baru (Disney+ Hotstar, Prime Video, Apple TV+, Vision+, dll.) langsung dari tombol **+ Tambah App** atau edit manual `config/apps.json`.

## Struktur Proyek

```text
tv-os/
├── SmartTV.spec              # Konfigurasi PyInstaller untuk build SmartTV.exe
├── build_windows.bat         # Build SmartTV.exe + paket ZIP portable di Windows 10
├── start.bat                 # Jalankan langsung dengan Python tanpa build .exe
├── launcher.py               # FastAPI server (API launcher, parser M3U & proxy CORS)
├── requirements.txt          # fastapi, uvicorn, requests
├── assets/
│   └── smarttv.ico           # Ikon aplikasi Windows (.exe)
├── config/
│   ├── apps.json             # Daftar kartu aplikasi (Live TV, Netflix, YouTube TV, Vidio)
│   └── channels.m3u          # 51 kanal TV Indonesia & Internasional gratis & aman keluarga
└── dashboard/                # UI Web zero-compile (bisa dimuat oleh Madify / Edge)
    ├── index.html
    ├── style.css
    └── app.js
```

## Cara Menjalankan di Windows 10

### Opsi A — Paket Portable `SmartTV.exe` (Tanpa Instal Python)
1. Unduh **`SmartTV-Win10-Portable.zip`** dari tab **GitHub Actions / Releases** (atau build sendiri di Windows dengan klik ganda **`build_windows.bat`**).
2. Ekstrak folder ZIP tersebut ke mana saja di Windows 10.
3. Klik ganda **`SmartTV.exe`** — aplikasi terbuka dalam **satu jendela desktop native** (Microsoft Edge WebView2) dengan profil tersimpan (login Netflix/Vidio/YouTube tetap aktif). Semua layanan streaming terbuka di jendela yang sama tanpa membuka jendela baru.
4. Saat berada di halaman Netflix/Vidio/RCTI+, gunakan tombol melayang **`⌂ Beranda`** di pojok kiri atas atau tekan **`Alt + H`** untuk kembali ke Dashboard.
5. Gunakan flag **`SmartTV.exe --browser`** jika ingin menjalankan di mode jendela Edge terpisah seperti versi sebelumnya.
6. Klik tombol **Keluar** di pojok kanan atas Dashboard untuk menutup jendela sekaligus mematikan server lokal.

> **Catatan Windows SmartScreen:** Karena `SmartTV.exe` belum menggunakan sertifikat *code-signing* berbayar, Windows SmartScreen mungkin muncul saat pertama kali dijalankan — klik **More info → Run anyway**.

### Opsi B — Jalankan Langsung via Python (`start.bat`)
1. Pastikan **Python 3.10+** terpasang (*Add Python to PATH*).
2. Klik ganda **`start.bat`** — dependensi terpasang otomatis pada run pertama dan Dashboard langsung terbuka *fullscreen*.

## Cara Mengedit Channel & Aplikasi (Tanpa Compile)

### 1. Menambah / Mengedit Channel TV (`config/channels.m3u`)
Buka `config/channels.m3u` dengan Notepad atau VS Code, tambahkan pasangan `#EXTINF` dan URL `.m3u8`:

```m3u
#EXTINF:-1 tvg-id="ChannelBaru" tvg-logo="https://contoh.com/logo.png" group-title="Indonesia Nasional",Nama Channel
https://contoh-stream-legal.com/live/index.m3u8
```

Simpan file, lalu klik tombol **Muat Ulang** di Dashboard atau refresh browser (`F5`). File `config/channels.json` juga didukung otomatis jika tersedia.

> **Catatan Saluran Swasta Indonesia:** Beberapa saluran swasta (RCTI, SCTV, Indosiar, MNCTV, GTV) tidak menyediakan URL `.m3u8` publik terbuka dan dapat ditonton secara legal melalui kartu **Vidio** atau kategori **TV Swasta (Web)** langsung di dalam jendela aplikasi.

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
| **Klik kartu** | Membuka Live TV Lokal atau membuka layanan streaming di dalam jendela aplikasi |
| **`Alt + H` / `Alt + Home`** | Kembali ke Dashboard Beranda dari halaman Netflix/Vidio/RCTI+ (mode WebView2) |
| **`F11`** | Toggle *fullscreen* jendela aplikasi (mode WebView2) |
| **`Alt + F4`** | Menutup jendela Edge App Mode (mode `--browser`) atau menutup aplikasi |
| **`F` / Klik ganda video** | Toggle *fullscreen* pemutar Live TV |
| **`Q`** | Buka/tutup menu pilihan kualitas video (`Auto`, `1080p`, `720p`, `480p`, `360p`) |
| **`Spasi`** | Play / Pause pemutar TV |
| **`M`** | Mute / Unmute suara |
| **`↑` / `↓`** | Naikkan / turunkan volume (±10%) |
| **`[` / `]`** | Pindah ke channel sebelumnya / berikutnya |
| **`Esc`** | Keluar dari fullscreen video atau menutup modal |
