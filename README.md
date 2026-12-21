# InstaCash | منصة التحويلات الإلكترونية

واجهة عربية متجاوبة باسم InstaCash، مع محوّل التحويلات وسجل الطلبات ولوحة الإدارة وواجهة Cloudflare Worker الحالية.

تضم الواجهة الرئيسية، من نحن، آراء العملاء، برنامج الإحالة، المدونة، التواصل، الشروط وسياسة الخصوصية. التنقل يتم داخل الموقع عبر روابط `#` ويعمل على GitHub Pages.

### تشغيل ونشر الواجهة

1. افتح `index.html` محلياً للمعاينة، أو ارفع محتويات هذا المجلد إلى مستودع GitHub Pages.
2. اضبط `config.js` على عنوان Worker الخاص بك.
3. أضف أصل GitHub Pages الجديد إلى `ALLOWED_ORIGIN` في إعدادات Worker إذا كان مختلفاً عن النطاق المضبوط حالياً.
4. افتح `/admin/` للوصول إلى لوحة الإدارة.

> الحزمة المنشأة باسم `instacash-ready.zip` تستثني ملف بيانات النشر المحلي. لا ترفع أسرار Cloudflare أو Supabase إلى GitHub.

الاسم الظاهر للعملاء هو InstaCash. تبقى أسماء API الداخلية متوافقة مع قاعدة البيانات الحالية.

منصة تحويل بين المحافظ الإلكترونية في مصر (فودافون كاش / اتصالات كاش / أورنج كاش) و**إنستاباي (InstaPay)**.

هذه النسخة تتضمن تصحيحات أمان وتشغيل مهمة قبل الرفع على الإنترنت:
- منع "تسجيل طلب محلي وهمي" عند عدم ضبط رابط الـ API.
- حماية تتبع الطلبات برمز سري (`order_secret`) بدل الاعتماد على كود قصير فقط.
- تشديد تحقق المدخلات في الـ Worker (المبالغ/الأرقام/IPA/المسار).
- تقليل تسريب البيانات من endpoint تتبع الطلبات العام.
- تحسين حماية لوحة الإدارة (تحديث/تفعيل المحافظ، حدود المبلغ، ملاحظات الطلب).
- إدارة حسابات الاستقبال والإرسال (نوع الحساب: استقبال / إرسال / استقبال وإرسال) مع الحد اليومي.
- إضافة وتعديل وسائل التحويل من لوحة الإدارة، وتظهر تلقائياً في قائمة العميل وفي اختيار الوسيلة للحسابات (لا توجد وسائل ثابتة في الكود).
- إنستاباي/IPA وسيلة اختيار عادية؛ يمكن إضافة أكثر من وسيلة إنستاباي وإيقاف أي واحدة منها من اللوحة.
- الواجهة تقرأ الحسابات والوسائل من الـ API عند كل فتح لنافذة التحويل (بدون قيم قديمة محفوظة).
- منع حقن HTML/XSS في واجهة العميل والإدارة.
- دعم ضبط `ALLOWED_ORIGIN` لتقييد النطاقات.

## محتويات الحزمة
- `index.html`: واجهة العملاء.
- `admin/index.html` و `admin/admin.js`: لوحة الإدارة.
- `supabase/schema.sql`: مخطط قاعدة البيانات + دالة `create_exchange_order_atomic`.
- `worker/index.js`: Cloudflare Worker API.
- `wrangler.toml`: إعدادات النشر للـ Worker.

## خطوات النشر (بالترتيب)

### 1) Supabase
1. أنشئ مشروع Supabase.
2. افتح SQL Editor ونفّذ محتوى `supabase/schema.sql`.
3. من إعدادات المشروع احصل على:
   - `Project URL` (SUPABASE_URL)
   - `service_role key` (SUPABASE_SERVICE_ROLE_KEY) **سري جدًا**

> ملاحظة: السكربت يدعم الترقية من النسخة السابقة (يضيف `order_secret` تلقائيًا للطلبات القديمة).

### 2) Cloudflare Worker (الـ API)
1. انشر `worker/index.js` (عبر Wrangler أو لوحة Cloudflare).
2. اضبط المتغيرات السرية (Secrets/Vars):
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `ADMIN_USER`
   - `ADMIN_PASS`
   - `SESSION_SECRET` (قيمة طويلة عشوائية)
   - اختياري: `TELEGRAM_BOT_TOKEN`
   - اختياري: `TELEGRAM_CHAT_ID`
   - `ALLOWED_ORIGIN` (مهم): ضع نطاق موقعك فقط، مثال:
     - `https://yourname.github.io`
     - أو عدة نطاقات مفصولة بفاصلة: `https://yourname.github.io,https://www.example.com`
3. بعد النشر ستحصل على رابط مثل:
   - `https://instacash-api.your-subdomain.workers.dev`

### 3) ربط الواجهة بالـ API
قبل رفع ملفات الموقع:
1. افتح `index.html` وعدّل:
   - `const API_BASE_URL = ...`
   - أو اضبط `window.INSTACASH_API_BASE` قبل السكربت.
   ضع رابط الـ Worker بدون `/` في النهاية.
2. افتح `admin/index.html` وعدّل:
   - `window.INSTACASH_API_BASE = "https://YOUR-WORKER..."`

### 4) رفع الموقع
- ارفع `index.html` وملف `admin/` إلى GitHub Pages أو أي استضافة Static.
- لوحة الإدارة ستكون على: `/admin/`

## ملاحظات أمان مهمة
- **لا تضع** `service_role key` داخل ملفات الواجهة أبدًا.
- غيّر بيانات دخول الأدمن الافتراضية من متغيرات الـ Worker.
- بعد التشغيل، عيّن `ALLOWED_ORIGIN` لنطاق موقعك الحقيقي بدل `*`.
- endpoint تتبع الطلبات القديم (بدون سر) يعيد حالة فقط بشكل محدود؛ الطلبات الجديدة تُتابَع بـ `code + secret` محفوظ محليًا عند صاحب الطلب.

## اختبار سريع بعد النشر
1. افتح الموقع وتأكد أن رسالة "لم يتم ضبط رابط الخادم" اختفت.
2. أنشئ طلب تجريبي وتأكد أنه يظهر في لوحة الإدارة.
3. جرّب تحديث حالة الطلب من لوحة الإدارة وتأكد أن صفحة "طلباتي" تتحدث.
4. جرّب تسجيل دخول أدمن بكلمة خاطئة للتأكد من الرفض.

## النشر الحالي (تم تنفيذه)
- الواجهة: https://asamy1020-cmyk.github.io/instacashs/
- لوحة الإدارة: https://asamy1020-cmyk.github.io/instacashs/admin/
- الـ API: https://instacashs-api.a-samy1020.workers.dev
- مستودع GitHub: `asamy1020-cmyk/instacashs` (عام، GitHub Pages من `main` / root).
- قاعدة البيانات: Supabase project `ksrpziibrxwzibnydave` (المؤسسة `instacashs`).
- `ALLOWED_ORIGIN` يشمل GitHub Pages و`instacash.eu.org` و`www.instacash.eu.org`؛ النطاق المخصص يعمل بعد تفعيل تفويضه في EU.org وCloudflare وربطه من GitHub Pages.
- تنبيهات Telegram: تُفعّل بإضافة `TELEGRAM_BOT_TOKEN` و `TELEGRAM_CHAT_ID` كأسرار في الـ Worker.
