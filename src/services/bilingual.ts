import type { DisplayLangMode } from '../contracts/constants';

/**
 * Bilingual AR/EN food phrase fallback & display engine ported cleanly from v43.
 */
const BILINGUAL_FALLBACK_DICT: Record<string, string> = {
  برجر: 'Burgers',
  مقبلات: 'Appetizers',
  مشروبات: 'Drinks',
  'مشروبات ساخنة': 'Hot Drinks',
  'مشروبات باردة': 'Cold Drinks',
  حلويات: 'Desserts',
  'حلويات شرقية': 'Oriental Sweets',
  'كنافة وبسبوسة': 'Kunafa & Basbousa',
  'معمول وبيتي فور': 'Maamoul & Petit Four',
  'كيك وصواني مناسبات': 'Cakes & Trays',
  'فستق حلبي إضافي': 'Extra Pistachio',
  'تغليف هدايا فاخر': 'Luxury Gift Wrap',
  'قطر / شيرة جانبي': 'Extra Syrup Side',
  'بدون قطر': 'No Syrup',
  'قطر خفيف': 'Light Syrup',
  'بدون مكسرات': 'No Nuts',
  'بدون قشطة': 'No Cream',
  'وجبات رئيسية': 'Main Meals',
  وجبات: 'Meals',
  ساندوتشات: 'Sandwiches',
  شاورما: 'Shawarma',
  بيتزا: 'Pizza',
  سلطات: 'Salads',
  صوصات: 'Sauces',
  إضافات: 'Add-ons',
  'قهوة ساخنة': 'Hot Coffee',
  'قهوة باردة': 'Iced Coffee',
  'مخبوزات وحلويات': 'Bakery & Sweets',
  'مواد غذائية': 'Groceries',
  'مشروبات ومياه': 'Beverages & Water',
  'جبنة شيدر إضافية': 'Extra Cheddar Cheese',
  'جبن شيدر إضافي': 'Extra Cheddar Cheese',
  'جبنة سويسرية إضافية': 'Extra Swiss Cheese',
  'شريحة لحم دبل': 'Double Beef Patty',
  'صوص ترافل جانبي': 'Side Truffle Sauce',
  'هالبينو إضافي': 'Extra Jalapeno',
  'إكسترا شوت إسبريسو': 'Extra Espresso Shot',
  'حليب شوفان': 'Oat Milk',
  'بدون بصل': 'No Onions',
  'بدون كاتشب': 'No Ketchup',
  'بدون مخلل': 'No Pickles',
  'بدون مايونيز': 'No Mayo',
  'بدون طماطم': 'No Tomatoes',
  'بدون خس': 'No Lettuce',
  'بدون جبن': 'No Cheese',
  'بدون هالبينو': 'No Jalapeno',
  'بدون صوص': 'No Sauce',
  'بدون صوص ترافل': 'No Truffle Sauce',
  'بدون كول سلو': 'No Coleslaw',
  'بدون ملح': 'No Salt',
  'بدون ثلج': 'No Ice',
  'بدون سكر': 'No Sugar',
  'سكر خفيف': 'Less Sugar',
};

const WORD_GLOSSARY: Record<string, string> = {
  جبن: 'Cheese',
  جبنه: 'Cheese',
  شيدر: 'Cheddar',
  موزاريلا: 'Mozzarella',
  سويسري: 'Swiss',
  لحم: 'Beef',
  دجاج: 'Chicken',
  برجر: 'Burger',
  شريحه: 'Patty',
  بصل: 'Onions',
  كاتشب: 'Ketchup',
  مخلل: 'Pickles',
  مايونيز: 'Mayo',
  طماطم: 'Tomatoes',
  خس: 'Lettuce',
  هالبينو: 'Jalapeno',
  فلفل: 'Pepper',
  حار: 'Spicy',
  صوص: 'Sauce',
  ثوم: 'Garlic',
  ترافل: 'Truffle',
  باربكيو: 'BBQ',
  رانش: 'Ranch',
  بطاطس: 'Fries',
  ملح: 'Salt',
  سكر: 'Sugar',
  ثلج: 'Ice',
  حليب: 'Milk',
  شوفان: 'Oat',
  لوز: 'Almond',
  شوت: 'Shot',
  اسبريسو: 'Espresso',
  كراميل: 'Caramel',
  فانيلا: 'Vanilla',
  كبير: 'Large',
  وسط: 'Medium',
  صغير: 'Small',
  دبل: 'Double',
  اكسترا: 'Extra',
  اضافي: 'Extra',
  خفيف: 'Less',
  بدون: 'No',
  بقلاوه: 'Baklava',
  كنافه: 'Kunafa',
  بسبوسه: 'Basbousa',
  معمول: 'Maamoul',
  غريبه: 'Ghorayeba',
  فستق: 'Pistachio',
  قشطه: 'Cream',
  سمن: 'Ghee',
  قطر: 'Syrup',
  شيره: 'Syrup',
  صينيه: 'Tray',
  مكسرات: 'Nuts',
  تمر: 'Date',
};

export function normalizeArabicKey(str: string): string {
  return String(str || '')
    .trim()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const NORMALIZED_DICT: Record<string, string> = Object.entries(BILINGUAL_FALLBACK_DICT).reduce(
  (acc, [k, v]) => {
    acc[normalizeArabicKey(k)] = v;
    return acc;
  },
  {} as Record<string, string>
);

export function smartTranslateFoodPhraseEn(rawAr: string): string {
  const clean = String(rawAr || '').trim();
  if (!clean) return '';
  if (!/[\u0600-\u06FF]/.test(clean)) return clean;

  const norm = normalizeArabicKey(clean);
  if (NORMALIZED_DICT[norm]) return NORMALIZED_DICT[norm];

  const noMatch = norm.match(/^(?:بدون|من غير|بلا)\s+(.+)$/);
  if (noMatch) {
    const inner = smartTranslateFoodPhraseEn(noMatch[1]);
    if (inner && !/[\u0600-\u06FF]/.test(inner)) return `No ${inner}`;
  }

  const extraMatch =
    norm.match(/^(?:اكسترا|زياده|اضافه|اضافي|اضافيه)\s+(.+)$/) ||
    norm.match(/^(.+?)\s+(?:اضافي|اضافيه|زياده|اكسترا)$/);
  if (extraMatch) {
    const inner = smartTranslateFoodPhraseEn(extraMatch[1]);
    if (inner && !/[\u0600-\u06FF]/.test(inner)) return `Extra ${inner}`;
  }

  const tokens = norm.split(' ').filter(Boolean);
  if (tokens.length > 0) {
    const translated = tokens.map((w) => {
      const stripped = w.startsWith('ال') && w.length > 3 ? w.slice(2) : w;
      return WORD_GLOSSARY[w] || WORD_GLOSSARY[stripped] || null;
    });
    if (translated.every(Boolean)) {
      return translated.join(' ');
    }
  }
  return '';
}

export function uiLabel(
  arText: string,
  enText: string | undefined,
  mode: DisplayLangMode,
  sep = ' / '
): string {
  const ar = String(arText || '').trim();
  const en = (enText || '').trim() || smartTranslateFoodPhraseEn(ar);
  if (mode === 'en') return en || ar;
  if (mode === 'both') {
    if (!ar) return en;
    return en && en.toLowerCase() !== ar.toLowerCase() ? `${ar}${sep}${en}` : ar;
  }
  return ar || en;
}
