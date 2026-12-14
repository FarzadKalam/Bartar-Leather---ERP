export interface CuttingPattern {
  code: string;
  lengthMm: number;
  widthMm: number;
  count: number;
  /** Stable material group key; omitted means the route's default leather. */
  materialGroup?: string;
  outputPieces?: string[];
}

export interface CuttingConsumption {
  basis: 'patterns' | 'standard-temporary';
  patterns: CuttingPattern[];
  standardAreaMm2: number;
  wastePercent: number;
}

/** Output counts and leather area have independent units; laser outputs never add consumption. */
export function cuttingConsumption(config: CuttingConsumption, products: number) {
  if (!Number.isInteger(products) || products <= 0) throw new Error('تعداد محصول باید عدد صحیح مثبت باشد.');
  if (!config.patterns.length) throw new Error('الگوهای برش اول مشخص نشده‌اند.');
  const codes = new Set<string>();
  let patternArea = 0, pieces = 0;
  for (const pattern of config.patterns) {
    if (!pattern.code.trim() || codes.has(pattern.code.trim()) ||
        !Number.isFinite(pattern.lengthMm) || pattern.lengthMm <= 0 ||
        !Number.isFinite(pattern.widthMm) || pattern.widthMm <= 0 ||
        !Number.isInteger(pattern.count) || pattern.count <= 0)
      throw new Error('کد، ابعاد و تعداد الگو معتبر نیست.');
    codes.add(pattern.code.trim());
    patternArea += pattern.lengthMm * pattern.widthMm * pattern.count;
    pieces += pattern.count;
  }
  if (!Number.isFinite(config.standardAreaMm2) || config.standardAreaMm2 < 0 || (config.basis==='standard-temporary' && config.standardAreaMm2===0) ||
      !Number.isFinite(config.wastePercent) || config.wastePercent < 0)
    throw new Error('مصرف استاندارد یا نرخ پرت معتبر نیست.');
  const base = config.basis === 'standard-temporary' ? config.standardAreaMm2 : patternArea;
  const round = (n: number) => Number(n.toFixed(9));
  return {
    pieces: pieces * products,
    patternAreaMm2: round(patternArea * products),
    standardAreaMm2: round(config.standardAreaMm2 * products),
    consumptionAreaMm2: round(base * products * (1 + config.wastePercent / 100)),
    temporary: config.basis === 'standard-temporary',
  };
}
