import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_SUPPORT_WHATSAPP } from '../../contracts/constants';
import { ensureLandingFontsLoaded } from '../../services/landingFonts';
import { BrandMarkIcon, IconArrowLeft, IconShieldCheck } from './LandingIcons';

interface LegalPageProps {
  mode: 'privacy' | 'terms';
}

const PRIVACY_SECTIONS = [
  {
    title: '1. البيانات التي نجمعها ونطاق استخدامها',
    body: 'عند إنشاء حساب منشأتك في منصة حلويات POS SaaS، نجمع فقط البيانات اللازمة لتشغيل حسابك السحابي: اسم المنشأة، رقم الهاتف (المستخدم كاسم مستخدم لتسجيل الدخول)، معرّف رابط المنيو (Slug)، وبيانات الفروع والأصناف والفواتير والمخزون التي تدخلها أنت وفريق عملك لتشغيل نشاطك اليومي.',
  },
  {
    title: '2. عزل البيانات وأمان المنشآت (Multi-Tenant RLS)',
    body: 'تخضع جميع بيانات منشأتك لعزل صارم على مستوى صفوف قاعدة البيانات (Row Level Security)، بحيث لا يمكن لأي منشأة أخرى الاطلاع على فواتيرك أو أسعارك أو قائمة عملائك أو تقاريرك المالية. كما تُحفظ كلمات المرور ورموز PIN مشفرة تشفيراً أحادي الاتجاه ولا يمكن الاطلاع عليها كنص صريح.',
  },
  {
    title: '3. العمل بدون إنترنت والتخزين المحلي (Offline-First)',
    body: 'لضمان استمرار البيع عند انقطاع الشبكة، يحتفظ المتصفح بنسخة تشغيلية مشفرة الجلسة داخل IndexedDB وطابور مزامنة (Sync Outbox) تُرفع تلقائياً إلى السحابة فور عودة الاتصال. يمكنك في أي وقت تصدير نسخة احتياطية كاملة لبيانات منشأتك بصيغة JSON أو CSV.',
  },
  {
    title: '4. خصوصية زبائن المنيو الرقمي (QR) ونظام الولاء',
    body: 'يعرض منيو QR العام الأصناف والأسعار فقط دون كشف أي بيانات مالية أو تكاليف داخلية. عند تسجيل الزبون لرقم جواله لمتابعة طلبه أو جمع نقاط الولاء، تُستخدم البيانات حصرياً لخدمة طلبات وولاء منشأتك ولا تُباع أو تُشارك مع أي طرف ثالث لأغراض تسويقية.',
  },
  {
    title: '5. الاحتفاظ بالبيانات والحذف والدعم',
    body: 'تظل بياناتك محفوظة بالكامل حتى بعد انتهاء فترة التجربة المجانية (7 أيام) لتتمكن من العودة والترقية في أي وقت دون فقدان عملك. لطلب حذف حساب منشأتك وبياناتها نهائياً أو لأي استفسار يتعلق بالخصوصية، تواصل معنا مباشرة عبر واتساب الدعم الرسمي.',
  },
];

const TERMS_SECTIONS = [
  {
    title: '1. نطاق الخدمة وفترة التجربة المجانية',
    body: 'توفّر منصة حلويات POS SaaS نظام نقاط بيع سحابي ومنيو رقمي وشاشة مطبخ وإدارة مخزون ومشتريات ومصروفات للمطاعم والمقاهي. يحصل كل حساب جديد على تجربة مجانية كاملة لمدة 7 أيام على باقة المؤسسات (Enterprise) دون اشتراط بطاقة ائتمان، وبعدها يمكن اختيار الباقة المناسبة للاستمرار.',
  },
  {
    title: '2. الحسابات والصلاحيات ومسؤولية الأمان',
    body: 'يُعد مالك المنشأة مسؤولاً عن الحفاظ على سرية كلمة المرور ورمز PIN السري للمالك، وعن تحديد صلاحيات الموظفين والكاشير داخل حسابه. يُنصح باختيار رمز PIN غير سهل التخمين وإعادة تعيين كلمة المرور فوراً في حال فقدان أي جهاز.',
  },
  {
    title: '3. الفوترة الضريبية (ZATCA) والدقة المحاسبية',
    body: 'توفّر المنصة أدوات توليد رمز QR الضريبي (TLV) وملفات UBL 2.1 XML وسلسلة ICV/PIH والإشعارات الدائنة للمرتجعات. تقع مسؤولية إدخال الرقم الضريبي الصحيح ونسبة الضريبة المعتمدة ومراجعة الإقرارات الضريبية الرسمية على عاتق المنشأة وفق الأنظمة المحلية المعمول بها.',
  },
  {
    title: '4. الاشتراكات والتجديد والحدود التشغيلية',
    body: 'تتحدد حدود الفروع والأصناف والموظفين والميزات المفعّلة وفق الباقة المختارة في جدول الأسعار. في حال انتهاء الاشتراك أو تعليقه، تبقى بياناتك محفوظة وآمنة، ويُعاد فتح الوصول الكامل فور التجديد دون أي رسوم استعادة.',
  },
  {
    title: '5. الاستخدام العادل وتحديث الشروط',
    body: 'يُحظر إساءة استخدام المنصة أو محاولة الوصول لبيانات منشآت أخرى أو التحايل على حدود الحصص التشغيلية. قد نُحدّث هذه الشروط مستقبلاً لتحسين الخدمة أو مواكبة المتطلبات التنظيمية، ويستمر الدعم الفني متاحاً عبر قنواتنا الرسمية.',
  },
];

export function LegalPage({ mode }: LegalPageProps) {
  useEffect(() => {
    ensureLandingFontsLoaded();
  }, []);

  const isPrivacy = mode === 'privacy';
  const sections = isPrivacy ? PRIVACY_SECTIONS : TERMS_SECTIONS;
  const waSupportUrl = `https://wa.me/${DEFAULT_SUPPORT_WHATSAPP}?text=${encodeURIComponent(
    isPrivacy
      ? 'مرحباً فريق حلويات POS، لدي استفسار بخصوص سياسة الخصوصية وحماية البيانات.'
      : 'مرحباً فريق حلويات POS، لدي استفسار بخصوص الشروط والأحكام والاشتراكات.'
  )}`;

  return (
    <div className="landing-shell min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 bg-[#F8F7F4]/[0.92] backdrop-blur-md border-b border-[#E5E0D5]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 min-h-[64px] py-2 flex items-center justify-between gap-3">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <BrandMarkIcon className="w-8 h-8 text-[#102E22]" />
            <span className="landing-display font-bold text-base text-[#131E19]">حلويات POS</span>
          </Link>
          <div className="flex items-center gap-2">
            <Link
              to={isPrivacy ? '/terms' : '/privacy'}
              className="btn btn-secondary btn-sm"
            >
              {isPrivacy ? 'الشروط والأحكام' : 'سياسة الخصوصية'}
            </Link>
            <Link to="/" className="btn btn-primary btn-sm">
              <span>الصفحة الرئيسية</span>
              <IconArrowLeft className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-12 sm:py-16 space-y-8">
        <div className="space-y-3 border-b border-[#E5E0D5] pb-7">
          <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E0D5] text-xs font-semibold text-[#102E22]">
            <IconShieldCheck className="w-4 h-4 text-[#B87324]" />
            <span>الوثائق القانونية لمنصة حلويات POS SaaS</span>
          </span>
          <h1 className="text-[clamp(1.75rem,1.35rem+1.5vw,2.5rem)] font-bold text-[#131E19] leading-[1.3]">
            {isPrivacy ? 'سياسة الخصوصية وحماية البيانات' : 'الشروط والأحكام لاستخدام المنصة'}
          </h1>
          <p className="landing-prose text-sm text-[#4A5550]">
            آخر تحديث: ديسمبر 2026 — تسري هذه الوثيقة على جميع المنشآت والمستخدمين لمنصة حلويات POS
            السحابية ومنيو QR الرقمي.
          </p>
        </div>

        <div className="space-y-5">
          {sections.map((sec) => (
            <article
              key={sec.title}
              className="bg-white rounded-3xl border border-[#E5E0D5] p-6 sm:p-7 space-y-2.5 landing-card-elevated"
            >
              <h2 className="text-base sm:text-lg font-bold text-[#131E19] leading-[1.4]">
                {sec.title}
              </h2>
              <p className="landing-prose text-sm text-[#4A5550] leading-[1.9]">{sec.body}</p>
            </article>
          ))}
        </div>

        <div className="rounded-3xl bg-[#102E22] text-white p-6 sm:p-7 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-white">لديك استفسار قانوني أو تقني؟</h2>
            <p className="text-xs sm:text-sm text-emerald-100/85">
              فريق الدعم جاهز للإجابة مباشرة عبر واتساب على الرقم{' '}
              <span dir="ltr" className="font-mono text-[#E5B976] font-semibold">
                +966 55 685 4162
              </span>
            </p>
          </div>
          <a
            href={waSupportUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn bg-white text-[#102E22] hover:bg-emerald-50 border-white btn-md shrink-0"
          >
            تواصل عبر واتساب
          </a>
        </div>
      </main>
    </div>
  );
}

export default LegalPage;
