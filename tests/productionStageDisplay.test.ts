import assert from 'node:assert/strict';
import { stageProgressDisplay, stageReceiptActivity, stageReceiptDisplayRows, taskWithProductionProgress } from '../utils/productionStageDisplay';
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
assert.equal(mixed.receiverPartial,true);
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

const sent = {...receipt('51','عدد',10),source_task_id:'laser',status:'sent' as const};
sent.lines[0].received=0;
const accepted = {...receipt('52','عدد',10),source_task_id:'laser',destination_task_id:'skive'};
const fromSkive = {...partial,source_task_id:'skive'};
const activity = stageReceiptActivity([
 sent, {...sent}, accepted, fromSkive, {...receipt('53','عدد',1),status:'sent'},
 {...sent,id:'54',order_id:'another-order'}, {...sent,id:'55',returned_at:'2026-12-29'},
 {...sent,id:'56',status:'cancelled'}, {...sent,id:'57',status:'draft'},
], 'order');
assert.deepEqual(activity.get('pack'),{incoming:3,outgoing:0},'warehouse, laser and partial skiving receipts each count once');
assert.deepEqual(activity.get('laser'),{incoming:0,outgoing:1},'approved skiving transfer does not clear pending packaging receipt');
assert.deepEqual(activity.get('skive'),{incoming:0,outgoing:1});
assert.equal(stageReceiptActivity([sent],undefined).size,0);
assert.deepEqual(stageReceiptActivity([sent,fromSkive,{...sent,id:'100',order_id:'other-order'}],
 new Set(['order','other-order'])).get('pack'), {incoming:3,outgoing:0});
assert.equal(stageReceiptActivity([sent],new Set(['other-order'])).size,0);
const inbound = stageProgressDisplay('todo',activity.get('pack'));
const outbound = stageProgressDisplay('in_progress',activity.get('laser'));
assert.deepEqual(inbound.labels,['۳ رسید منتظر دریافت']);
assert.deepEqual(outbound.labels,['۱ رسید منتظر تأیید گیرنده']);
assert.notEqual(inbound.color,stageProgressDisplay('todo').color);
assert.notEqual(outbound.color,stageProgressDisplay('in_progress').color);
assert.notEqual(inbound.color,outbound.color);
const both = stageReceiptActivity([sent,{...fromSkive,destination_task_id:'laser'}],'order').get('laser');
assert.deepEqual(stageProgressDisplay('in_progress',both).labels,['۱ رسید منتظر دریافت','۱ رسید منتظر تأیید گیرنده']);
assert.equal(stageProgressDisplay('review',both).color,'#f97316');
assert.equal(stageProgressDisplay('cancelled',both).color,'#9ca3af');
assert.equal(stageProgressDisplay('done',both).color,inbound.color,'a pending receipt must not look completed');
assert.equal(stageProgressDisplay('done',stageReceiptActivity([accepted],'order').get('laser')).color,'#10b981');
assert.equal(stageProgressDisplay('in_progress').color,'#3b82f6');
assert.equal(stageProgressDisplay('todo').color,'#ef4444');
console.log('PASS stage receipt indicators: split destinations, two directions, partial, draft, cancellation and order isolation');
console.log('PASS receipt-specific quantities, mixed units, partial/returned receipts and refreshed authoritative task states');

const closedWithWaste={...accepted,lines:[{...accepted.lines[0],received:8,scrapped:2,replacement_due:2}]};
assert.equal(stageReceiptDisplayRows([closedWithWaste],'laser',[])[0].closedWithWaste,true);
const afterLoss=stageReceiptActivity([closedWithWaste],'order');
assert.deepEqual(stageProgressDisplay('in_progress',afterLoss.get('laser')).labels,['در انتظار تولید جایگزین']);
assert.equal(afterLoss.get('skive')?.incoming,0);
const review={...accepted,status:'partial' as const,lines:[{...accepted.lines[0],received:8,quarantined:2}]};
assert.deepEqual(stageReceiptActivity([review],'order').get('skive'),{incoming:0,outgoing:0,quality:1});
