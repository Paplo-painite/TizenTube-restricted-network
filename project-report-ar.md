# تقرير حالة مشروع TizenTube Cobalt

**تاريخ التقرير:** 30 ديسمبر 2026  
**الحالة:** التعديل البرمجي الأولي مكتمل، لكن APK Android لم يُبنَ بعد.

المشروع يتكون من جزأين مختلفين. مستودع [`TizenTubeCobalt`](https://github.com/reisxd/TizenTubeCobalt) يحتوي على شجرة Chromium/Cobalt وهدف Android باسم `//cobalt/android:cobalt_apk`. أما منطق TizenTube وملفات userscript والـ proxy فتوجد في مستودع [`TizenTube`](https://github.com/reisxd/TizenTube). هذا الفصل بين المستودعين هو سبب عدم إمكانية أخذ patch الخاص بالـ userscript ووضعه مباشرة داخل APK دون عمل port إضافي.

## المشكلة التي يعالجها التعديل

الجهاز المستهدف هو TV Box بمعالج Allwinner H313 يعمل بنظام Android 10. الشبكة تسمح فقط بنطاقات YouTube وGoogleVideo والصور المرتبطة بيوتيوب. نطاقات `youtubei.googleapis.com` و`googleapis.com` و`accounts.google.com` و`play.googleapis.com` محجوبة أو يعاد توجيهها إلى صفحة Ooredoo.

الأعراض المسجلة هي توقف الفيديو بعد نحو 60 ثانية، فشل تحديث جلسة التشغيل، رفض بروتوكول UMP من Cobalt، وأخطاء في فك VP9 على شريحة Allwinner. استمرار التشغيل يحتاج إلى استخدام InnerTube عبر `www.youtube.com` واختيار صيغ MP4/H.264 بدلاً من VP9 أو AV1.

## ما تم تعديله

تم إعداد patch في userscript وطبقة standalone proxy. الملف الكامل هو [`restricted-network-android-vr.patch`](/home/ubuntu/work/TizenTube/restricted-network-android-vr.patch).

التعديل يطبق النقاط التالية:

- إعادة كتابة طلبات InnerTube من `youtubei.googleapis.com` و`www.googleapis.com/youtubei/...` إلى `www.youtube.com/youtubei/...`.
- منع الاتصالات إلى Google APIs والحسابات وGoogle Play والنطاقات غير المسموح بها.
- إبقاء الاتصالات المحلية إلى `localhost` و`127.0.0.1` دون تعديل.
- فرض عميل `ANDROID_VR` عند استدعاء `/youtubei/v1/player`.
- استخدام `visitorData` عند توفره وإعادة استعماله مع نفس العميل.
- اختيار صيغ MP4 التي تستخدم `avc1` فقط، بحد أقصى 1080p و30 إطاراً في الثانية.
- استبعاد VP9 وAV1 وHDR وWebM و4K و60fps.
- حذف ترويسات `content-encoding` و`content-length` عند إعادة بناء استجابة JSON حتى لا يحاول Cobalt فك ضغط JSON غير مضغوط.
- تحويل الطلبات المحجوبة إلى network error بدلاً من إرجاع 403 للصفحة.
- منع تحميل userscript من jsDelivr، وإدخاله من نسخة محلية يتم بناؤها ضمن الحزمة.
- إضافة سجلات تشخيصية تحت الوسم `TIZENTUBE_CUSTOM`.

تمت مراجعة patch الإضافي الأخير الخاص بالأخطاء الثلاثة الحرجة، وهو متاح في [`fix-three-bugs.patch`](/home/ubuntu/work/TizenTube/fix-three-bugs.patch). كما اجتاز userscript فحص JavaScript بواسطة `node --check`.

## لماذا لا يوجد APK حالياً

التعديل الحالي يستهدف userscript وstandalone proxy في مستودع `TizenTube`. لم تتم إضافة هذه المكونات بعد إلى طبقة Android native داخل Cobalt.

بيئة البناء الحالية لا تحتوي على متطلبات بناء Cobalt Android:

- `gn` غير متوفر في `PATH`.
- `autoninja` غير متوفر في `PATH`.
- لا يوجد Android SDK محدد عبر `ANDROID_HOME` أو `ANDROID_SDK_ROOT`.
- لا يوجد Android NDK جاهز في البيئة.
- لا يوجد مجلد build سابق يحتوي على APK.

لهذا السبب لم يتم إنشاء APK قابل للتثبيت. بناء APK غير معدل من Cobalt لن يحل مشكلة الشبكة، لذلك لا يصح تسليمه على أنه نسخة إصلاحية.

## المطلوب لإخراج APK فعلي

يحتاج المشروع إلى port Android من أربع مراحل:

1. نقل userscript المبني إلى assets داخل تطبيق Cobalt Android.
2. إضافة proxy محلي داخل التطبيق أو تعديل طبقة URL loader native لتطبيق allowlist وإعادة الكتابة.
3. ربط proxy مع جلسة Cobalt بدلاً من الاعتماد على خدمة Tizen standalone.
4. تجهيز Android SDK وNDK وdepot_tools، ثم بناء الهدف `//cobalt/android:cobalt_apk` لمعمارية الجهاز.

بعد تجهيز البيئة يكون أمر البناء الأساسي قريباً من:

```bash
gn gen out/android-arm64 \\
  --args='target_os="android" target_cpu="arm64" is_debug=false'

autoninja -C out/android-arm64 cobalt_apk
find out/android-arm64 -name 'Cobalt.apk' -o -name '*.apk'
```

يجب أولاً التأكد من معمارية الجهاز:

```bash
adb shell getprop ro.product.cpu.abi
```

ثم تثبيت APK بعد نجاح البناء:

```bash
adb install -r Cobalt.apk
```

## المخاطر التقنية

استخدام `ANDROID_VR` يعتمد على سلوك حالي من خوادم YouTube. قد يفرض YouTube لاحقاً PO Token على هذا العميل، وعندها قد يتوقف الحل الحالي.

فلترة الصيغ تمنع إرسال VP9 إلى وحدة فك الفيديو، لكنها لا تصلح عطل decoder نفسه. إذا لم يرجع YouTube أي صيغة AVC مناسبة، فلن يستطيع Cobalt تشغيل الفيديو بهذه السياسة.

الشبكة التي تعيد توجيه النطاقات المحجوبة إلى captive portal قد تجعل Android يعرض حالة “No internet”. التطبيق يجب ألا يعتمد على Network Validation كي يبدأ التشغيل.

## الخلاصة

الجزء الخاص بإعادة كتابة الطلبات واختيار العميل والصيغ أصبح محدداً في patch قابل للتطبيق على مستودع `TizenTube`. المشروع لم يصل بعد إلى مرحلة APK Android جاهز، لأن منطق الـ proxy والـ userscript لم يُدمج بعد داخل تطبيق Cobalt native ولأن بيئة البناء المطلوبة غير موجودة.

## المراجع

[1]: https://github.com/reisxd/TizenTubeCobalt "مستودع TizenTube Cobalt"
[2]: https://github.com/reisxd/TizenTube "مستودع TizenTube userscript والـ standalone service"
