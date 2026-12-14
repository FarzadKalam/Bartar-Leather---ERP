import assert from 'node:assert/strict';
import { stageReceiptDisplayRows, taskWithProductionProgress } from '../utils/productionStageDisplay';
import type { ProductionReceipt } from '../utils/productionReceiptModel';

const receipt = (id: string, unit: string, amount: number): ProductionReceipt => ({
 id, number: Number(id), order_id: 'order', order_name: 'بایگان', stage_name: 'بسته‌بندی',
 status: 'received', revision: 1, source_task_id: null, destination_task_id: 'pack',
 sender_name: 'انباردار', receiver_name: 'بسته‌بند', can_send: false, can_receive: false, can_proxy: false,
 lines: [{id: id+'line', product_name: 'ماده', unit, sent: amount, received: amount}], events: [],
});
const fixtures = [receipt('24','سانتیمتر طول',4000), receipt('26','عدد',4),receipt('44','میلیمتر مربع',83766.604),receipt('45','میلیمتر مربع',315533.396),receipt('46','میلیمتر مربع',13200)];
const before = JSON.stringify(fixtures);
const rows = stageReceiptDisplayRows(fixtures,'pack',[{id:'pack',name:'بسته‌بندی'}]);
assert.deepEqual(rows.map(row=>row.totalsByUnit[0].quantity),[4000,4,83766.604,315533.396,13200]);
assert.deepEqual(rows.map(row=>row.totalsByUnit[0].unit),['سانتیمتر طول','عدد','میلیمتر مربع','میلیمتر مربع','میلیمتر مربع']);
const partial = {...receipt('50','عدد',3),status:'partial' as const}; partial.lines[0].received=1;
partial.lines.push({id:'thread',product_name:'نخ',unit:'سانتیمتر طول',sent:120,received:60});
const [mixed] = stageReceiptDisplayRows([partial],'pack',[]);
assert.equal(mixed.giverConfirmed,true);assert.equal(mixed.receiverConfirmed,false);
assert.equal(mixed.totalsByUnit.length,2);assert.equal(mixed.totalsByUnit[0].quantity,3);
assert.equal(stageReceiptDisplayRows([{...partial,returned_at:'2026-11-25'}, {...partial,status:'cancelled'}],'pack',[]).length,0);
assert.equal(stageReceiptDisplayRows(fixtures,'unrelated',[]).length,0);
assert.equal(stageReceiptDisplayRows([{...partial,source_task_id:'laser'}],'laser',[])[0].direction,'outgoing');
assert.equal(JSON.stringify(fixtures),before);
for(const status of ['in_progress','done','review','cancelled']) {
 const raw={id:'pack',status:'todo',description:'حفظ اطلاعات'};
 const display=taskWithProductionProgress(raw,[{id:'pack',status}]);
 assert.equal(display.status,status);assert.equal(raw.status,'todo');assert.equal(display.description,raw.description);
}
assert.equal(taskWithProductionProgress({id:'pack',status:'review'},[]).status,'review');
console.log('PASS receipt-specific quantities, mixed units, partial/returned receipts and refreshed authoritative task states');
