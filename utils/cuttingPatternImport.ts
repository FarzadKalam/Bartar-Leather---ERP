import type { CuttingConsumption, CuttingPattern } from './cuttingConsumption';

export interface CuttingPatternImportRow {
  routeCode: string;
  code: string;
  lengthMm: number;
  widthMm: number;
  count: number;
  wastePercent: number;
}

/** OL rows are conversion inputs, never additional raw-material BOM rows. */
export function importedCuttingPatterns(rows: CuttingPatternImportRow[]): Map<string, CuttingConsumption> {
  const result = new Map<string, CuttingConsumption>();
  for (const row of rows) {
    if (!row.routeCode?.trim() || !row.code?.trim() ||
      !Number.isFinite(row.lengthMm) || row.lengthMm <= 0 ||
      !Number.isFinite(row.widthMm) || row.widthMm <= 0 ||
      !Number.isInteger(row.count) || row.count <= 0 ||
      !Number.isFinite(row.wastePercent) || row.wastePercent < 0)
      throw new Error('کد مسیر، کد الگو، ابعاد، تعداد یا پرت الگوی چرم معتبر نیست.');
    let config = result.get(row.routeCode);
    if (!config) {
      config = {basis:'patterns',patterns:[],standardAreaMm2:0,wastePercent:row.wastePercent};
      result.set(row.routeCode, config);
    }
    if (config.wastePercent !== row.wastePercent) throw new Error('درصد پرت الگوهای یک مسیر باید یکسان باشد.');
    if (config.patterns.some(p=>p.code===row.code.trim())) throw new Error('کد الگو در یک مسیر تکراری است.');
    const pattern: CuttingPattern = {code:row.code.trim(),lengthMm:row.lengthMm,widthMm:row.widthMm,count:row.count};
    config.patterns.push(pattern);
  }
  return result;
}
