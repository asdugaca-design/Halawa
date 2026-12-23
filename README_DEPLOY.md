# دليل نشر «حلويات POS SaaS» (Supabase + Cloudflare Pages)

تم بناء التطبيق ليعمل بنظام **Offline-First** (IndexedDB + PWA Workbox) مع مزامنة سحابية آمنة عبر **Supabase** واستضافة مجانية على **Cloudflare Pages**.

---

## 1) تجهيز قاعدة بيانات Supabase

1. أنشئ مشروعاً جديداً على [Supabase](https://supabase.com).
2. من لوحة **SQL Editor** انسخ ونفّذ **الملف الموحد الواحد فقط**:
   - `supabase/migrations/001_schema_rls_rpc.sql`
   - هذا الملف شامل لكل شيء في النظام (**آمن تماماً لإعادة التشغيل في أي وقت** سواء لمشروع جديد أو لتحديث قاعدة بيانات قائمة):
     - جميع الجداول الأساسية والفهارس وسياسات العزل RLS ودوال RPC الذرية والتسجيل الذاتي `/signup` وRealtime وحاوية الصور `tenant-assets`.
     - أسعار الجملة، البيع بالآجل، حدود الائتمان، وجدول تحصيلات العملاء `customer_payments` مع تحديث `process_pos_sale` وصلاحية `canSellCredit`.
     - تصنيف المصروفات (`ثابت / متغير`) لحساب نقطة التعادل اليومية والشهرية وقائمة الأرباح والخسائر الشهرية P&L.
     - مصفوفة الباقات `plan_matrix` مع ربط صلاحية المساعد الذكي وماسح فواتير المشتريات (`aiAssistant`) بأعلى باقة `enterprise` مع إمكانية التفعيل لكل عميل عبر `feature_overrides`.
     - إعدادات أتمتة واتساب (`tenants.whatsapp_config` لبوابات Evolution API / WAHA / `wa.me`)، وجدول دفعات الصلاحية FEFO (`inventory_batches`) مع دعم حركة الهالك `'waste'` في `stock_movements`، وجدول سجل الهالك والضيافة (`waste_logs`) المربوط مباشرة بقائمة الأرباح والخسائر ونبض اليوم.
     - جدول إنتاج المعمل اليومي وفاقد الفرن (`production_batches`) لمطابقة المُنتَج مقابل المُباع والهالك، وجدول حجوزات المناسبات والعربون (`pre_orders`) مع قائمة مطلوب تحضيره للمعمل.
3. فعّل **Realtime** من Database → Replication للجداول التشغيلية:
   - `orders`, `kds_tickets`, `qr_pending_orders`, `waiter_calls`, `public_order_status`, `table_tabs`
4. من **Connect** أو **Project Settings → API** انسخ:
   - `Project URL` (`VITE_SUPABASE_URL`)
   - `Publishable key` (`VITE_SUPABASE_PUBLISHABLE_KEY` — أو `VITE_SUPABASE_ANON_KEY` للمفاتيح القديمة)
5. **تفعيل حساب مالك المنصة (Super Admin):** أنشئ حسابك الشخصي في **Authentication → Users** (أو عبر `/signup`) ثم نفّذ في SQL Editor:
   ```sql
   UPDATE auth.users
   SET raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"super_admin"}'::jsonb
   WHERE lower(email) = lower('your-admin-email@example.com');
   ```

---

## 2) النشر المجاني على Cloudflare (Workers Static Assets / Pages)

تم تهيئة المشروع بالاعتماد الرسمي الحديث من Cloudflare (`wrangler.jsonc` + `@cloudflare/vite-plugin`):

1. ارفع المشروع إلى GitHub / GitLab أو انشر مباشرة من سطر الأوامر:
   ```bash
   npm run deploy
   ```
2. أو من **Cloudflare Dashboard → Workers & Pages → Create**:
   - **Build command**: `npm run build`
   - **Deploy command**: `npx wrangler deploy` *(أو `dist` عند استخدام Classic Pages مع `cloudflare/_redirects`)*
3. أضف متغيرات البيئة في **Settings → Variables and Secrets** أثناء البناء (أو في `.env` محلياً قبل `npm run deploy`):
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_PUBLISHABLE_KEY` *(أو `VITE_SUPABASE_ANON_KEY`)*
4. مسارات SPA (`/pos`, `/m/:slug`, `/kds-screen/:slug`, `/tv-pager/:slug`, إلخ) مُفعّلة تلقائياً عبر `"not_found_handling": "single-page-application"` داخل `wrangler.jsonc` (مع بقاء `cloudflare/_redirects` كنسخة مرجعية لوضع Classic Pages).

---

## 2.5) تفعيل المساعد الذكي وماسح فواتير المشتريات (Cloudflare Workers AI & Vision OCR)

يتضمن المشروع دالتين جاهزتين على Cloudflare Pages Functions تستخدمان نفس الربط `AI`:
- `/api/ai` (`functions/api/ai.ts`) للمساعد الذكي داخل لوحة التحكم (**✨ مساعد AI**).
- `/api/ai-ocr` (`functions/api/ai-ocr.ts`) لمسح صور فواتير المشتريات تلقائياً باستخدام نماذج الرؤية (`@cf/google/gemma-4-26b-a4b-it` مع بديل `@cf/meta/llama-4-scout-17b-16e-instruct`).

1. من **Cloudflare Dashboard → Workers & Pages → مشروع halawa → Settings → Bindings**.
2. اضغط **Add** واختر **Workers AI**.
3. اجعل اسم المتغير (**Variable name**) هو `AI` بالضبط ثم احفظ.
4. *(اختياري)* لتغيير النماذج الافتراضية يمكنك إضافة `AI_MODEL` أو `AI_OCR_MODEL` في **Variables and Secrets**.
5. أعد النشر من تبويب **Deployments** لتفعيل الربط فوراً. *(الميزة مفعلة افتراضياً لأعلى باقة `Enterprise` ويمكن تفعيلها/إخفاؤها لأي منشأة من لوحة مالك النظام عبر `feature_overrides`.)*

---

## 3) منع توقف Supabase المجاني (Keep-Alive Cron Worker)

يوقف Supabase المشاريع المجانية تلقائياً بعد **7 أيام من الخمول**. لمنع ذلك تلقائياً:

1. انتقل لمجلد `cloudflare/`:
   ```bash
   cd cloudflare
   npx wrangler deploy -c wrangler.toml
   npx wrangler secret put SUPABASE_URL -c wrangler.toml
   npx wrangler secret put SUPABASE_PUBLISHABLE_KEY -c wrangler.toml
   # أو SUPABASE_ANON_KEY
   ```
2. يقوم `cloudflare/keepalive-worker.js` حسب جدول `cloudflare/wrangler.toml` (`0 3 */4 * *`) بتنفيذ استعلام خفيف على `/rest/v1/public_order_status?select=id&limit=1` كل 4 أيام.

---

## 4) الربط المباشر مع طابعات الكاشير الحرارية (ESC/POS)

- **WebUSB / WebSerial**: افتح شاشة **السحابة و ZATCA** ← تبويب **طباعة ESC/POS** من متصفح Chrome أو Edge على رابط HTTPS (أو localhost).
- **طابعات الشبكة LAN (TCP Port 9100)**: شغّل سكربت جسر Node.js المضمّن داخل شاشة ESC/POS على جهاز الكاشير المحلي.
