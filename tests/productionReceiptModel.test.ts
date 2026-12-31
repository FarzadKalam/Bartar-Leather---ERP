import * as assert from 'node:assert/strict';
import { qualityActions, qualityCommand, qualityQueue } from '../utils/productionQualityModel';
import { pendingReceiptAmount, receiptTotals, validateReceiptAmounts, type ReceiptLine } from '../utils/productionReceiptModel';
import { calculateMaterialRow, materialRowsForPersistence } from '../utils/materialRowCalculations';
import { bomRouteGroups, connectBomGroup, refreshBomRoutes } from '../utils/bomGroupRoutes';
const lines: ReceiptLine[] = [
  { id:'leather',product_name:'چرم',unit:'فوت مربع',sent:8,received:6 },
  { id:'lock',product_name:'قفل',unit:'عدد',sent:5,received:0 },
  { id:'thread',product_name:'نخ',unit:'متر طول',sent:50,received:20 },
];
assert.deepEqual(receiptTotals(lines,{leather:2,lock:5,thread:30}).map(r=>[r.unit,r.pending,r.accepting]),[
  ['فوت مربع',2,2],['عدد',5,5],['متر طول',30,30],
]);
assert.equal(validateReceiptAmounts(lines,{leather:2,lock:5,thread:30}),null);
const invalidAmounts: Record<string,number>[] = [{leather:3},{lock:1.5},{thread:-1},{thread:Infinity},{unknown:1},{}];
for(const proposed of invalidAmounts) assert.ok(validateReceiptAmounts(lines,proposed));
assert.equal(receiptTotals(lines,{thread:0}).find(r=>r.unit==='متر طول')?.accepting,0);
console.log('PASS independent receipt quantities, separate units, live totals, zero, fractional-piece and over-receipt guards.');
const mixedLine: ReceiptLine = { ...lines[1], sent:10, received:4, quarantined:2, scrapped:3, replacement_due:3 };
assert.equal(pendingReceiptAmount(mixedLine), 1, 'scrap and holds are separate from the missing physical quantity');
assert.equal(pendingReceiptAmount({sent:1.3,received:0.7,quarantined:0.3,scrapped:0.2}), 0.1);
assert.equal(validateReceiptAmounts([mixedLine], { lock:1 }), null);
assert.ok(validateReceiptAmounts([mixedLine], { lock:2 }));
assert.equal(receiptTotals([mixedLine])[0].scrapped, 3);
const row = { id:'case', revision:4, status:'recheck' as const };
assert.equal(qualityQueue('rework'), 'active');
assert.equal(qualityQueue('scrapped'), 'scrapped');
assert.equal(qualityQueue('released'), 'released');
assert.deepEqual(qualityActions('rework',true), ['finish_rework']);
assert.deepEqual(qualityActions('rework',false), []);
assert.deepEqual(qualityActions('pending',true), []);
assert.deepEqual(qualityActions('scrapped',false), []);
assert.deepEqual(qualityActions('released',false), []);
assert.throws(()=>qualityCommand(row,true,'release','تأیید سلامت','key'));
assert.throws(()=>qualityCommand(row,false,'finish_rework','اصلاح کامل','key'));
assert.throws(()=>qualityCommand(row,false,'scrap','خرابی خروجی','key'));
assert.throws(()=>qualityCommand(row,false,'scrap','   بد   ','key','normal'));
assert.throws(()=>qualityCommand({...row,status:'rework'},false,'scrap','خرابی خروجی','key','abnormal'));
for (const waste_kind of ['normal','abnormal'] as const)
  assert.deepEqual(qualityCommand(row,false,'scrap','  خرابی خروجی  ','key',waste_kind),
    { id:row.id, revision:4, action:'scrap', request_key:'key', reason:'خرابی خروجی', waste_kind });
assert.deepEqual(qualityCommand({...row,status:'rework'},true,'finish_rework','اتمام اصلاح','key'),
  { id:row.id, revision:4, action:'finish_rework', request_key:'key', reason:'اتمام اصلاح' });
assert.ok(!('waste_kind' in qualityCommand(row,false,'rework','اصلاح مجدد','key','normal')));
console.log('PASS whole-case rework and scrap, role and status gates, required waste type, separate held and written-off quantities.');
const material = {key:'lock-group',header:{category:'fitting',selected_product_id:'lock'},pieces:[{key:'lock-piece',name:'قفل',quantity:1,main_unit:'عدد',waste_rate:0}]};
const group = bomRouteGroups([material])[0];
const routes = connectBomGroup([],group,'packing',{[group.pieces[0].key]:{from:'packing',to:'finished-shelf'}});
const saved = JSON.parse(JSON.stringify(materialRowsForPersistence([calculateMaterialRow(material,5)],'production_orders')));
assert.equal(saved[0].totals.total_usage,5);
assert.deepEqual(refreshBomRoutes(routes,bomRouteGroups(saved)).map(r=>r.to),routes.map(r=>r.to));
assert.equal(refreshBomRoutes(routes,bomRouteGroups(saved)).length,routes.length);
console.log('PASS BOM destination survives material recalculation, persistence and reload.');
