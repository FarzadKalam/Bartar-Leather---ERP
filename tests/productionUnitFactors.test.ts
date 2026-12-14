import * as assert from 'node:assert/strict';
import { loadProductionUnitFactors } from '../utils/productionUnitFactors';

async function test() {
  const catalog = new Map<string, any>([
    ['leather', { id: 'leather', main_unit: 'میلیمتر مربع', sub_unit: 'فوت مربع', parent_product_id: 'leather-parent' }],
    ['thread', { id: 'thread', main_unit: 'سانتیمتر طول', sub_unit: 'سانتیمتر طول' }],
    ['bag', { id: 'bag', main_unit: 'عدد' }],
    ['lock', { id: 'lock', main_unit: 'عدد', sub_unit: 'عدد', parent_product_id: 'lock-parent' }],
    ['leather-parent', { id: 'leather-parent', main_unit: 'میلیمتر مربع', sub_unit: 'فوت مربع' }],
    ['lock-parent', { id: 'lock-parent', main_unit: 'عدد', sub_unit: 'عدد' }],
  ]);
  const calls: string[][] = [];
  const fetch = async (ids: string[]) => { calls.push(ids); return ids.flatMap(id => catalog.has(id) ? [catalog.get(id)] : []); };
  const factors = await loadProductionUnitFactors(['leather', 'thread', 'bag', 'lock'], fetch);
  assert.deepEqual(calls.map(ids => ids.length), [4, 2]);
  assert.equal(Object.keys(factors).length, 6);
  assert.ok(Math.abs(factors['leather-parent'] - 1 / 92903.04) < 1e-12);
  assert.equal(factors['lock-parent'], 1);
  assert.equal(factors.thread, 1);
  await assert.rejects(loadProductionUnitFactors(['missing'], fetch), /قابل خواندن نیست/);
  await assert.rejects(loadProductionUnitFactors(['bag'], async () => { throw new Error('read failed'); }), /read failed/);
  catalog.get('leather-parent').parent_product_id = 'lock-parent';
  catalog.get('lock-parent').parent_product_id = 'leather';
  calls.length = 0;
  await loadProductionUnitFactors(['leather', 'leather'], fetch);
  assert.deepEqual(calls.map(ids => ids.length), [1, 1, 1], 'shared parents and cycles are read once');
  const many = Array.from({ length: 201 }, (_, i) => `material-${i}`);
  for (const id of many) catalog.set(id, { id, main_unit: 'عدد', parent_product_id: 'lock-parent' });
  calls.length = 0;
  await loadProductionUnitFactors(many, fetch);
  assert.ok(calls.every(ids => ids.length <= 100));
  assert.equal(new Set(calls.flat()).size, calls.flat().length);
  assert.ok(calls.flat().includes('lock-parent'));
  console.log('PASS production units: four actual material shapes, short and multi-page batches, parents, shared ancestors, cycles, denied/missing reads.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
