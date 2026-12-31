import assert from 'node:assert/strict';
import {stationCaseOrigins, stationMovement} from '../utils/stationMovementReport';
const holding = {material_case_id:'case-a', production_order_id:'order-a', transfer_type:'production_stage',
  source_bundle_id:'bundle-2', target_bundle_id:'hold', notes:'تفکیک مواد؛ در انتظار تعیین تکلیف'};
const origins = stationCaseOrigins([holding,{...holding, material_case_id:'case-b', source_bundle_id:'bundle-3'}]);
const discarded = {...holding, transfer_type:'waste', from_shelf_id:'transit', source_bundle_id:'hold', notes:'ضایعات تأییدشده مدیر'};
assert.deepEqual(stationMovement(discarded,origins), {originalBundle:'bundle-2',label:'ضایعات تأییدشده'});
assert.equal(stationMovement(holding,origins)?.label,'تفکیک موقت مواد');
const count = {material_case_id:'count', production_order_id:'order-a', transfer_type:'stock_adjustment',
  bundle_id:'bundle-2',source_bundle_id:'bundle-2',target_bundle_id:'bundle-2'};
for (const transfer_type of ['stock_adjustment','waste']) {
  const plus = {...count,transfer_type,to_shelf_id:'s',notes:'اضافه موجودی؛ علل طبق ردیف‌های تأیید مدیر'};
  assert.equal(stationMovement(plus,origins)?.label,'اضافه موجودی شمارش');
  assert.equal(stationMovement({...count,transfer_type,from_shelf_id:'s',notes:'کسری موجودی؛ علل طبق ردیف‌های تأیید مدیر'},origins)?.label,'کسری موجودی شمارش');
  assert.equal(stationMovement({...plus,material_case_id:null},origins),undefined);
}
assert.equal(stationMovement({...discarded,notes:null},origins)?.label,'پروندهٔ قدیمی نیازمند بررسی');
assert.equal(stationCaseOrigins([holding,{...holding,source_bundle_id:'other'}]).get('case-a'),null);
const supplemental = {supplemental_id:'r',production_order_id:'o',transfer_type:'production',
  supplemental_kind:'byproduct',supplemental_phase:'consume',source_bundle_id:'lot'};
assert.deepEqual(stationMovement(supplemental,origins),{originalBundle:'lot',label:'مصرف مواد محصول جانبی'});
assert.equal(stationMovement({...supplemental,supplemental_phase:'create',supplemental_kind:'extra'},origins)?.label,'ورود اضافه‌تولید');
assert.equal(stationMovement({...supplemental,supplemental_id:null},origins),undefined);
assert.equal(stationMovement({...supplemental,supplemental_phase:'other'},origins),undefined);
console.log('Station report links and count directions passed');
