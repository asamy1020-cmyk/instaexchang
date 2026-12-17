# InstaExchang

منصة عربية متجاوبة لتحويل الأموال بين المحافظ الإلكترونية وInstaPay.

**الموقع:** https://asamy1020-cmyk.github.io/instaexchang/  
**لوحة الإدارة:** https://asamy1020-cmyk.github.io/instaexchang/admin/

تضم الواجهة محوّل العملات، متابعة الطلبات، صفحات التعريف والمراجعات والمدونة والتواصل والسياسات. يعتمد إنشاء الطلبات وإدارتها على Cloudflare Worker وقاعدة Supabase المضبوطة في ملفات المشروع.

## النشر

- GitHub Pages يعمل من جذر فرع `main`.
- عدّل `config.js` عند تغيير عنوان Worker.
- اسمح بنطاق GitHub Pages في إعداد `ALLOWED_ORIGIN` على Worker.
- لا ترفع مفاتيح Supabase أو أسرار Worker إلى المستودع.

راجع `SETUP-AR.txt` لإعداد النشر، و`admin/` للوحة التحكم.
