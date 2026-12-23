# Halawa POS Desktop — Tauri v2 (Windows Ultra-Fast Native App)

تغليف خفيف وفائق السرعة (~12–15MB بدلاً من 180MB في Electron) لنظام **حلويات POS** على Windows 10/11 باستخدام **Tauri v2 + Rust** مع:
- **طباعة حرارية صامتة 100% بدون نافذة متصفح** عبر Windows WinSpool RAW API (طابعات الفواتير USB وطابعات ستيكر العلب Xprinter/TSC/Zebra).
- **طباعة شبكية مباشرة TCP 9100** بدون أي جسر Node.js أو قيود CORS.
- **فتح درج الكاشير المباشر (`open_cash_drawer_tcp`)** فور الدفع النقدي.
- **اكتشاف تلقائي لقائمة طابعات Windows المثبتة (`list_system_printers`)**.

## متطلبات البناء مرة واحدة على Windows
1. تثبيت Rust (`winget install Rustlang.Rustup`) و Microsoft C++ Build Tools.
2. تثبيت CLI الخاص بـ Tauri:
   ```powershell
   npm install -D @tauri-apps/cli
   ```
3. تشغيل وضع التطوير أو بناء ملف التثبيت `.exe` / `.msi`:
   ```powershell
   npm run tauri:dev
   npm run tauri:build
   ```
سيخرج المثبّت الجاهز داخل `src-tauri/target/release/bundle/nsis/`.
