import type { Driver } from 'driver.js';

interface TourStep {
  element: string;
  title: string;
  description: string;
}

const TOURS: Record<string, readonly TourStep[]> = {
  '/home': [
    { element: '[data-tour="home-shift"]', title: '1. ابدأ الوردية', description: 'أول ما توصل، عدّ الدرج وابدأ الوردية. وآخر الدوام اقفلها من نفس الزر.' },
    { element: '[data-tour="home-sell"]', title: '2. بِع', description: 'من هنا تفتح شاشة البيع.' },
    { element: '[data-tour="home-training"]', title: 'أول مرة؟ تدرّب', description: 'جرّب البيع والمرتجع هنا. لا شيء يدخل في الحسابات.' },
    { element: '[data-tour="learn"]', title: 'نسيت؟', description: 'اضغط «علّمني» في أي وقت لإعادة الشرح.' },
  ],
  '/pos': [
    { element: '[data-tour="shift-bar"]', title: 'الوردية', description: 'لازم تكون الوردية مفتوحة قبل البيع. ومن هنا تقفلها آخر الدوام.' },
    { element: '[data-tour="products"]', title: '1. اختر الأصناف', description: 'اختر القسم من هنا، ثم اضغط على الصنف ليدخل السلة. اضغط مرة ثانية لتزيد العدد.' },
    { element: '#pos-cart-panel', title: '2. راجع السلة', description: 'هنا كل ما طلبه العميل، وتقدر تعدّل العدد.' },
    { element: '[data-tour="pay"]', title: '3. طريقة الدفع', description: 'اختر نقدي أو شبكة.' },
    { element: '[data-tour="sell"]', title: '4. أتمّ البيع', description: 'اضغط هنا بعد استلام الفلوس، وتظهر الفاتورة.' },
  ],
  '/shifts': [
    { element: '[data-tour="shift-button"]', title: 'الوردية', description: 'من هنا تبدأ الوردية أو تقفلها.' },
    { element: '[data-tour="shift-tabs"]', title: 'الأقسام', description: 'من هنا تنتقل بين الورديات وقفل اليوم والمرتجعات والموظفين.' },
  ],
  '/management': [
    { element: '[data-tour="money-switch"]', title: 'عرضان', description: '«أموالي وقراراتي» مختصر وواضح. و«التقارير التفصيلية» لمن يريد كل الأرقام.' },
    { element: '[data-tour="money-where"]', title: 'فلوسك وين؟', description: 'هنا ما في الدرج والبنك، وما على العملاء، وما عليك للموردين.' },
  ],
};

export const hasTour = (path: string): boolean => path in TOURS;

let active: Driver | null = null;
let request = 0;

export function stopTour(): void {
  request += 1;
  active?.destroy();
  active = null;
}

/** The library is fetched only when a tour starts, so daily work never pays for it */
export async function startTour(path: string): Promise<boolean> {
  stopTour();
  const mine = request;
  const [{ driver }] = await Promise.all([import('driver.js'), import('driver.js/dist/driver.css')]);
  if (mine !== request) return false;
  const steps = (TOURS[path] || [])
    .filter((s) => (document.querySelector(s.element)?.getClientRects().length ?? 0) > 0)
    .map(({ element, title, description }) => ({ element, popover: { title, description } }));
  if (steps.length === 0) return false;
  active = driver({
    steps,
    animate: false,
    showProgress: steps.length > 1,
    progressText: '{{current}} من {{total}}',
    nextBtnText: 'التالي',
    prevBtnText: 'السابق',
    doneBtnText: 'فهمت',
    popoverClass: 'halawa-tour',
    onDestroyed: () => {
      active = null;
    },
  });
  active.drive();
  return true;
}

const seenKey = (staffId: string, path: string) => `halawa_tour:${staffId}:${path}`;

export function wasTourSeen(staffId: string, path: string): boolean {
  try {
    return localStorage.getItem(seenKey(staffId, path)) === '1';
  } catch {
    // Without storage it would show on every visit
    return true;
  }
}

export function markTourSeen(staffId: string, path: string): void {
  try {
    localStorage.setItem(seenKey(staffId, path), '1');
  } catch {
    // Nothing to remember it with
  }
}
