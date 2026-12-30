# رفع صفحة HTML Web Resource إلى Power Apps

الهدف: إنتاج رابط بالشكل:
`https://<org>.crm4.dynamics.com/main.aspx?appid=<APP_ID>&pagetype=webresource&webresourceName=<prefix>_/pages/rrm_home.html`

## المتطلبات
- بيئة Dataverse / Dynamics 365 مع ترخيص Power Apps أو Dynamics 365.
- صلاحية **System Customizer** أو **System Administrator** (أو Environment Maker حسب البيئة).

## الخطوات
1. افتح https://make.powerapps.com واختر البيئة (Environment) الصحيحة.
2. **Solutions → New solution**، وحدّد Publisher (أو أنشئ ناشراً ببادئة مثل `sysarb_` أو `new_`؛ البادئة تُضاف تلقائياً لاسم الـ Web Resource).
3. داخل الحل: **New → More → Web resource**.
   - **Name**: `/pages/rrm_home.html` (أضف البادئة تلقائياً ليصبح الاسم `sysarb_/pages/rrm_home.html` — لا يمكن تغييره بعد الحفظ).
   - **Display Name**: `RRM Home Page`
   - **Type**: `Webpage (HTML)`
   - **Upload file**: اختر `rrm_home.html` من هذا المجلد.
   - **Save** ثم **Publish**.
4. فعّل عرض الـ Web Resources في تنقّل التطبيق: افتح التطبيق للتعديل ← **... بجانب Navigation → Settings** ← فعّل **Enable web resources** ← Save.
5. أضف الصفحة للتطبيق: **Add page → Web resource → Next** ← اختر `RRM Home Page` واكتب العنوان ← **Add** ← **Save and Publish**.
6. افتح التطبيق (Play) وانسخ الـ `appid` من شريط العنوان، ثم شكّل الرابط:
   `/main.aspx?appid=<APP_ID>&pagetype=webresource&webresourceName=sysarb_/pages/rrm_home.html`

## ملاحظات مهمة
- إذا غيّرت مسار الملف، عدّل سطر `<script src="../../ClientGlobalContext.js.aspx">`:
  - `prefix_/pages/file.html` → `../../ClientGlobalContext.js.aspx`
  - `prefix_/file.html` → `../ClientGlobalContext.js.aspx`
  - `prefix_file.html` → `ClientGlobalContext.js.aspx`
- الـ Web Resources ملفات ثابتة تعمل في المتصفح فقط (لا تدعم ASP.NET / كود خادم)، الحد الافتراضي 5 MB.
- داخل HTML Web Resource المستقل لا يتوفر `Xrm.*`؛ استخدم `GetGlobalContext()` ثم `/api/data/v9.2` بالصلاحيات الحالية للمستخدم.
- بدائل حديثة إذا أردت واجهة Low-code: **Custom Page** داخل Model‑Driven App أو **PCF control**، لكنها لا تعطي نفس بنية رابط `pagetype=webresource`.
