import { getUnitConversionFactor } from './unitConversions';

type ProductUnits = {
  id: string;
  name?: string;
  main_unit?: string;
  sub_unit?: string;
  parent_product_id?: string | null;
  [key: string]: unknown;
};

// Parents discovered in a short batch must still be read in the next batch.
export async function loadProductionUnitFactors(
  productIds: string[],
  fetchProducts: (ids: string[]) => Promise<ProductUnits[]>,
): Promise<Record<string, number>> {
  const discovered = new Set(productIds.filter(Boolean));
  const pending = [...discovered];
  const factors: Record<string, number> = {};
  while (pending.length) {
    const batch = pending.splice(0, 100);
    const products = await fetchProducts(batch);
    const returned = new Set(products.map(product => product.id));
    if (batch.some(id => !returned.has(id))) {
      throw new Error('اطلاعات واحد یکی از مواد یا محصولات مادر قابل خواندن نیست؛ دسترسی کاتالوگ و وجود کالا را بررسی کنید. هیچ موجودی ثبت نشد.');
    }
    for (const product of products) {
      const factor = getUnitConversionFactor(product.main_unit, product.sub_unit, { record: product });
      factors[product.id] = Number.isFinite(factor) ? factor : 0;
      const parent = product.parent_product_id;
      if (parent && !discovered.has(parent)) {
        discovered.add(parent);
        pending.push(parent);
      }
    }
  }
  return factors;
}
