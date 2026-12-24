import type { Product, ProductModifier, Tenant } from '../contracts/types';
import { useCatalogStore } from '../stores/catalogStore';
import { generateUuidV4 } from './crypto';

type Choice = [ar: string, en: string, price: number];
interface StarterItem {
  name: [ar: string, en: string];
  emoji: string;
  price: number;
  /** Price above the smallest size */
  sizes?: Choice[];
  group?: { name: string; options: Choice[] };
  extras?: Choice[];
  without?: string[];
  half?: boolean;
}

const PIZZA_SIZES: Choice[] = [['صغير', 'Small', 0], ['وسط', 'Medium', 10], ['كبير', 'Large', 20]];
const CUP_SIZES: Choice[] = [['صغير', 'Small', 0], ['وسط', 'Medium', 3], ['كبير', 'Large', 5]];
const MILK = { name: 'نوع الحليب', options: [['حليب كامل', 'Whole Milk', 0], ['حليب شوفان', 'Oat Milk', 4]] as Choice[] };

/** Sample items for activities whose menu is nothing like sweets. Costs stay empty: only the owner knows them. */
const STARTERS: Record<string, { category: [string, string, string]; items: StarterItem[] }> = {
  burger: {
    category: ['برجر', 'Burgers', '🍔'],
    items: [
      { name: ['برجر لحم', 'Beef Burger'], emoji: '🍔', price: 22, extras: [['شريحة لحم إضافية', 'Extra Patty', 9], ['جبن إضافي', 'Extra Cheese', 3]], without: ['بدون بصل', 'بدون مخلل', 'بدون صوص'] },
      { name: ['برجر دجاج', 'Chicken Burger'], emoji: '🍗', price: 19, extras: [['جبن إضافي', 'Extra Cheese', 3]], without: ['بدون صوص'] },
      { name: ['بطاطس', 'Fries'], emoji: '🍟', price: 8, sizes: [['وسط', 'Medium', 0], ['كبير', 'Large', 4]], without: ['بدون ملح'] },
      { name: ['مشروب غازي', 'Soft Drink'], emoji: '🥤', price: 5, without: ['بدون ثلج'] },
    ],
  },
  pizza: {
    category: ['بيتزا', 'Pizza', '🍕'],
    items: [
      { name: ['بيتزا مارجريتا', 'Margherita Pizza'], emoji: '🍕', price: 20, sizes: PIZZA_SIZES, half: true, extras: [['جبن إضافي', 'Extra Cheese', 5]], without: ['بدون صوص'] },
      { name: ['بيتزا بيبروني', 'Pepperoni Pizza'], emoji: '🍕', price: 25, sizes: PIZZA_SIZES, half: true, extras: [['جبن إضافي', 'Extra Cheese', 5]], without: ['بدون صوص'] },
      { name: ['بيتزا خضار', 'Vegetable Pizza'], emoji: '🍕', price: 22, sizes: PIZZA_SIZES, half: true, without: ['بدون زيتون', 'بدون فلفل'] },
      { name: ['مشروب غازي', 'Soft Drink'], emoji: '🥤', price: 5, without: ['بدون ثلج'] },
    ],
  },
  coffee: {
    category: ['مشروبات', 'Drinks', '☕'],
    items: [
      { name: ['لاتيه', 'Latte'], emoji: '☕', price: 14, sizes: CUP_SIZES, group: MILK, extras: [['جرعة قهوة إضافية', 'Extra Shot', 4]], without: ['بدون سكر'] },
      { name: ['كابتشينو', 'Cappuccino'], emoji: '☕', price: 14, sizes: CUP_SIZES, group: MILK, without: ['بدون سكر'] },
      { name: ['أمريكانو', 'Americano'], emoji: '☕', price: 11, sizes: CUP_SIZES, without: ['بدون سكر'] },
      { name: ['قهوة اليوم', 'Coffee of the Day'], emoji: '☕', price: 9, without: ['بدون سكر'] },
    ],
  },
};

export const hasOwnStarter = (activityId: string): boolean => activityId in STARTERS;

/** Adds the sample menus and returns which activity each new category belongs to */
export async function seedActivityStarter(tenant: Pick<Tenant, 'id'>, activityIds: readonly string[]): Promise<Record<string, string>> {
  const { saveCategory, saveProduct } = useCatalogStore.getState();
  const mod = ([name_ar, name_en, price]: Choice, more: Partial<ProductModifier> = {}): ProductModifier => ({
    id: generateUuidV4(),
    name_ar,
    name_en,
    price,
    cost: 0,
    ...more,
  });
  const activityOfCategory: Record<string, string> = {};
  let order = 0;
  for (const id of activityIds) {
    const starter = STARTERS[id];
    if (!starter) continue;
    const [name_ar, name_en, emoji] = starter.category;
    order += 1;
    const category = await saveCategory({ tenantId: tenant.id, name_ar, name_en, emoji, sort_order: order, active: true });
    activityOfCategory[category.id] = id;
    for (const item of starter.items) {
      const product: Product = {
        id: generateUuidV4(),
        tenant_id: tenant.id,
        category_id: category.id,
        name_ar: item.name[0],
        name_en: item.name[1],
        description: '',
        barcode: '',
        emoji: item.emoji,
        image_url: '',
        price: item.price,
        cost: 0,
        calories: 0,
        tags: { spicy: false, isNew: false, veg: false, ...(item.half ? { half: true } : {}) },
        allergens: [],
        modifiers: [
          ...(item.sizes || []).map((s) => mod(s, { kind: 'size', group: 'المقاس' })),
          ...(item.group?.options || []).map((o) => mod(o, { group: item.group!.name })),
          ...(item.extras || []).map((e) => mod(e)),
        ],
        removals: (item.without || []).map((name) => ({ id: generateUuidV4(), name_ar: name, name_en: '' })),
        available: true,
        updated_at: new Date().toISOString(),
      };
      await saveProduct({ product, recipes: [] });
    }
  }
  return activityOfCategory;
}
