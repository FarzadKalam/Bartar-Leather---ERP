import './productionHandoverSummary.test';
import './materialRowCalculations.test';
import './productionHandoverState.test';
import './cuttingConsumption.test';
import './cuttingConversionReturn.test';
import './stageHandoverRoutes.test';
import { bomRouteGroups, connectBomGroup, refreshBomRoutes, remapMovedBomRoutes } from '../utils/bomGroupRoutes';
import './productionStageExecution.test';
import './bomExcelRoutes.test';
import { attachRoutes, expectedAmount, materialChoices, planIssue, warehouse, finishedShelf, type PlannedTransfer } from '../utils/productionStagePlan';
import { finalStageConsumption } from '../utils/finalStageConsumption';
import { planProductionReturn } from '../utils/productionReturn';
import { materialCostPerItem } from '../utils/bomMaterialCost';
import * as assert from 'node:assert/strict';
import {
  adaptDeliveryRowForTargetGroup,
  applyDeliveryRowFieldUpdate,
  calculatePieceQuantity,
  computeConvertedSubQuantity,
  getDeliveryMainQuantity,
  inferGroupDefaultDeliveryType,
  normalizeDraftTargetBundle,
  normalizeProductionDeliverySnapshot,
  resolveDeliveryType,
  resolveStageRemainderState,
  switchGroupDeliveryTypeRows,
} from '../utils/productionDeliveryRows';
import { convertBetweenUnits } from '../utils/unitConversions';
import { calculateUnitQuantity, getUnitQuantityConversion } from '../utils/unitQuantityConversion';
import { buildGroupStartMaterials, sumDeliveredRows } from '../utils/productionGroupOrders';
import { CREATE_NEW_BUNDLE_VALUE, USE_SOURCE_BUNDLE_VALUE } from '../utils/productionBundles';
import { isProductionOrderPanelExpanded } from '../utils/productionOrderPanels';

// Regression: the recorded measurement is 14 ft², not the area of two sample pieces.
const recorded = {
  key: 'measured-row', name: 'ch1', length: 223, width: 103, quantity: 2,
  mainQuantity: 1300642.56, deliveredQty: 1300642.56, subQuantity: 14,
  mainUnit: 'میلیمتر مربع', subUnit: 'فوت مربع',
  sourceBundleId: 'source', sourceShelfId: 'central', sourceBundleLabel: '99999',
  targetBundleId: 'target', targetBundleLabel: 'BND-2026-0565',
};
const snapshot = normalizeProductionDeliverySnapshot(recorded);
assert.equal(snapshot.mainQuantity, 1300642.56);
assert.equal(snapshot.sourceBundleId, 'source');
assert.equal(snapshot.targetBundleId, 'target');
assert.equal(snapshot.targetBundleLabel, 'BND-2026-0565');
assert.equal(snapshot.subQuantity, 14);
const legacy = normalizeProductionDeliverySnapshot({ delivered_qty: 92903.04, main_unit: 'میلیمتر مربع', sub_quantity: 1, source_bundle_id: 'source' });
assert.equal(legacy.mainQuantity, 92903.04);
assert.equal(legacy.targetBundleId, 'source');
assert.equal(getDeliveryMainQuantity({ mainQuantity: 0, deliveredQty: 100, length: 223, width: 103, quantity: 2 }), 0);
assert.equal(getDeliveryMainQuantity({ mainQuantity: '۱٬۳۰۰٬۶۴۲.۵۶' }), 1300642.56);
assert.equal(getDeliveryMainQuantity({ length: 223, width: 103, quantity: 2 }), 45938);
assert.ok(Math.abs(sumDeliveredRows([snapshot, legacy] as any) - 1393545.6) < 0.00001);
assert.equal(normalizeDraftTargetBundle({}), CREATE_NEW_BUNDLE_VALUE);
assert.equal(normalizeDraftTargetBundle({ create_new_target_bundle: true }), CREATE_NEW_BUNDLE_VALUE);
assert.equal(normalizeDraftTargetBundle({ target_bundle_id: 'existing' }), 'existing');

const params = {
  orders: [{ id: 'order', name: 'بایگان', quantity: 10 }],
  orderRowsMap: { order: [{ header: { category: 'leather', selected_product_id: 'leather' }, pieces: [
    { name: 'ch1', final_usage: 46075.814, total_usage: 460758.14, qty_sub: 0.49, main_unit: 'میلیمتر مربع', sub_unit: 'فوت مربع' },
    { name: 'ch2', final_usage: 74382.48, total_usage: 743824.8, qty_sub: 0.8, main_unit: 'میلیمتر مربع', sub_unit: 'فوت مربع' },
  ] }] },
  orderQuantityMap: { order: 15 }, categoryLabelMap: new Map([['leather', 'چرم']]), productMetaMap: new Map(),
};
const [required] = buildGroupStartMaterials(params);
assert.ok(Math.abs(required.totalUsage - 1806874.41) < 0.00001);
const requiredSub = required.pieces.reduce((sum, piece) => sum + piece.subUsage, 0);
assert.ok(Math.abs(requiredSub - required.totalUsage / 92903.04) < 0.00001);
assert.ok(1393545.6 / required.totalUsage > 0.77 && 1393545.6 / required.totalUsage < 0.78);
assert.ok(1393545.6 + 929030.4 > required.totalUsage);
const [oldRequired] = buildGroupStartMaterials({ ...params, orderQuantityMap: { order: 10 } });
assert.ok(Math.abs(oldRequired.totalUsage - 1204582.94) < 0.00001);
for (const step of ['lines', 'progress'] as const) {
  for (const count of [1, 2, 3]) assert.equal(isProductionOrderPanelExpanded(step, 'order', count, {}), true);
  for (const count of [4, 20]) assert.equal(isProductionOrderPanelExpanded(step, 'order', count, {}), false);
  assert.equal(isProductionOrderPanelExpanded(step, 'order', 1, { [`${step}:order`]: false }), false);
  assert.equal(isProductionOrderPanelExpanded(step, 'order', 4, { [`${step}:order`]: true }), true);
}
assert.equal(isProductionOrderPanelExpanded('materials', 'order', 1, {}), false);

// Delivery type resolution & unified inventory calculation regressions:
assert.equal(resolveDeliveryType({ deliveryType: 'bulk', length: 20, width: 10 }), 'bulk');
assert.equal(resolveDeliveryType({ deliveryType: 'piece' }), 'piece');
assert.equal(resolveDeliveryType({ length: 20, width: 10, quantity: 3 }), 'piece');
assert.equal(resolveDeliveryType({ mainQuantity: 500, name: 'تحویل فله‌ای' }), 'bulk');
assert.equal(inferGroupDefaultDeliveryType([{ length: 10, width: 5 }]), 'piece');
assert.equal(inferGroupDefaultDeliveryType([{ length: 0, width: 0, quantity: 1 }]), 'bulk');

const bulkRow = {
  deliveryType: 'bulk' as const,
  name: 'قطعه الکی قدیمی',
  length: 20,
  width: 10,
  quantity: 2,
  mainQuantity: 1000,
  conversionWidthMm: 1400,
  sourceBundleId: 'src1',
};
const pieceQty = calculatePieceQuantity(20, 10, 5);
assert.equal(pieceQty, 1000);
const pieceRow = {
  deliveryType: 'piece' as const,
  name: 'پشت کیف',
  length: 20,
  width: 10,
  quantity: 5,
  mainQuantity: pieceQty,
  sourceBundleId: 'src1',
};
assert.equal(getDeliveryMainQuantity(bulkRow, 'bulk'), 1000);
assert.equal(getDeliveryMainQuantity(pieceRow, 'piece'), 1000);
assert.equal(sumDeliveredRows([bulkRow, pieceRow] as any), 2000);

const normalizedBulkSnapshot = normalizeProductionDeliverySnapshot(bulkRow);
assert.equal(normalizedBulkSnapshot.deliveryType, 'bulk');
assert.equal(normalizedBulkSnapshot.name, undefined);
assert.equal(normalizedBulkSnapshot.length, undefined);
assert.equal(normalizedBulkSnapshot.width, undefined);
assert.equal(normalizedBulkSnapshot.quantity, undefined);
assert.equal(normalizedBulkSnapshot.conversionWidthMm, 1400);
assert.equal(normalizedBulkSnapshot.mainQuantity, 1000);

// Linear <-> Area unit conversion regressions:
assert.equal(convertBetweenUnits(2, 'متر طول', 'میلیمتر مربع', { widthMm: 1400 }), 2800000);
assert.equal(convertBetweenUnits(2800000, 'میلیمتر مربع', 'متر طول', { widthMm: 1400 }), 2);

const mainToSubConv = getUnitQuantityConversion('mainQuantity', {
  availableKeys: ['mainQuantity', 'subQuantity'],
})!;
assert.equal(
  calculateUnitQuantity(
    {
      mainQuantity: 2,
      main_unit: 'متر طول',
      sub_unit: 'میلیمتر مربع',
      conversionWidthMm: 1400,
      width: 25, // piece cut width must not override material roll width
    },
    mainToSubConv
  ),
  2800000
);
assert.equal(
  calculateUnitQuantity(
    {
      mainQuantity: 2,
      main_unit: 'متر طول',
      sub_unit: 'میلیمتر مربع',
      category: 'leather',
      leather_width: '1400',
      width: 25,
    },
    mainToSubConv
  ),
  2800000
);
assert.throws(
  () =>
    calculateUnitQuantity(
      {
        mainQuantity: 2,
        main_unit: 'متر طول',
        sub_unit: 'میلیمتر مربع',
        width: 25, // piece cut width alone must prompt popover instead of silent wrong math
      },
      mainToSubConv
    ),
  /عرض اختصاصی ماده اولیه/
);

const subToMainConv = getUnitQuantityConversion('subQuantity', {
  availableKeys: ['mainQuantity', 'subQuantity'],
})!;
assert.equal(
  calculateUnitQuantity(
    {
      subQuantity: 2800000,
      main_unit: 'متر طول',
      sub_unit: 'میلیمتر مربع',
      conversionWidthMm: 1400,
    },
    subToMainConv
  ),
  2
);

// Stage remainder disposition: keep as stage inventory (default) vs record partial/full waste
const keepState = resolveStageRemainderState({
  totalSourceQty: 100,
  currentDeliveredQty: 80,
  previousDeliveredQty: 5,
  remainderMode: 'keep',
});
assert.equal(keepState.remainingAvailable, 15);
assert.equal(keepState.wasteQty, 0);
assert.equal(keepState.remainingStageStock, 15);

const partialWasteState = resolveStageRemainderState({
  totalSourceQty: 100,
  currentDeliveredQty: 80,
  previousDeliveredQty: 5,
  previousWasteQty: 3,
  remainderMode: 'waste',
  requestedWasteQty: 7,
});
assert.equal(partialWasteState.remainingAvailable, 12);
assert.equal(partialWasteState.wasteQty, 7);
assert.equal(partialWasteState.remainingStageStock, 5);

const clampedWasteState = resolveStageRemainderState({
  totalSourceQty: 50,
  currentDeliveredQty: 42,
  remainderMode: 'waste',
  requestedWasteQty: 25,
});
assert.equal(clampedWasteState.remainingAvailable, 8);
assert.equal(clampedWasteState.wasteQty, 8);
assert.equal(clampedWasteState.remainingStageStock, 0);

// Zero-quantity piece calculation & atomic field update regressions:
assert.equal(calculatePieceQuantity(20, 10, 0), 0);
assert.equal(calculatePieceQuantity(0, 10, 5), 0);
assert.equal(calculatePieceQuantity(0, 0, 5), 5);
assert.equal(calculatePieceQuantity(20, 10, undefined), 200);
assert.equal(calculatePieceQuantity(20, 10, ''), 200);
assert.equal(calculatePieceQuantity(20, 0, 0, 500), 0);

const pieceGroupWithWidth = { deliveryType: 'piece' as const, productWidthMm: 1400 };
const zeroedRow = applyDeliveryRowFieldUpdate(
  {
    key: 'r1',
    deliveryType: 'piece',
    length: 100,
    width: 50,
    quantity: 2,
    mainUnit: 'میلیمتر مربع',
    subUnit: 'فوت مربع',
    mainQuantity: 92903.04,
    subQuantity: 1,
    deliveredQty: 92903.04,
  },
  pieceGroupWithWidth,
  'quantity',
  0
);
assert.equal(zeroedRow.mainQuantity, 0);
assert.equal(zeroedRow.subQuantity, 0);
assert.equal(zeroedRow.deliveredQty, 0);
for (const feet of [0, 5, 7, 55, 5.5]) {
  const bulk = applyDeliveryRowFieldUpdate({mainUnit:'میلیمتر مربع',subUnit:'فوت مربع',mainQuantity:0,subQuantity:0}, {deliveryType:'bulk'}, 'subQuantity', feet);
  assert.ok(Math.abs(bulk.mainQuantity - feet * 92903.04) < 0.00001);
  assert.equal((bulk as any).deliveredQty, bulk.mainQuantity);
}

const convertedByProductWidth = applyDeliveryRowFieldUpdate(
  {
    key: 'r2',
    deliveryType: 'piece',
    length: 0.08,
    width: 25,
    quantity: 1,
    mainUnit: 'متر طول',
    subUnit: 'میلیمتر مربع',
    mainQuantity: 0,
    subQuantity: 0,
    deliveredQty: 0,
  },
  pieceGroupWithWidth,
  'quantity',
  1
);
assert.equal(convertedByProductWidth.mainQuantity, 2);
assert.equal(convertedByProductWidth.subQuantity, 2800000);

const unconvertibleWithoutRollWidth = applyDeliveryRowFieldUpdate(
  {
    key: 'r3',
    deliveryType: 'piece',
    length: 0,
    width: 25,
    quantity: 1,
    mainUnit: 'متر طول',
    subUnit: 'میلیمتر مربع',
    mainQuantity: 0,
    subQuantity: 99,
    deliveredQty: 0,
  },
  { deliveryType: 'piece', productWidthMm: null },
  'length',
  2
);
assert.equal(unconvertibleWithoutRollWidth.mainQuantity, 50);
assert.equal(unconvertibleWithoutRollWidth.subQuantity, 99);
assert.equal(
  computeConvertedSubQuantity({
    mainQuantity: 0,
    subQuantity: 12,
    mainUnit: 'متر طول',
    subUnit: 'میلیمتر مربع',
    productWidthMm: 1400,
  }),
  0
);

// Type switching without losing calculated physical quantities:
const switchedToBulk = switchGroupDeliveryTypeRows(
  [{ key: 's1', length: 20, width: 10, quantity: 5 }],
  'piece',
  'bulk'
);
assert.equal(switchedToBulk[0].deliveryType, 'bulk');
assert.equal((switchedToBulk[0] as any).delivery_type, 'bulk');
assert.equal(switchedToBulk[0].mainQuantity, 1000);
assert.equal(switchedToBulk[0].deliveredQty, 1000);
assert.equal(getDeliveryMainQuantity(switchedToBulk[0], 'bulk'), 1000);

// Cross-group copy/move adaptation:
const adaptedPieceToBulkSameProduct = adaptDeliveryRowForTargetGroup(
  {
    key: 'old-key',
    pieceKey: 'p-key',
    deliveryType: 'piece',
    name: 'جلوی کیف',
    length: 20,
    width: 10,
    quantity: 5,
    mainUnit: 'میلیمتر مربع',
    subUnit: 'فوت مربع',
    mainQuantity: 1000,
    subQuantity: 1.5,
    sourceBundleId: 'b1',
    sourceShelfId: 's1',
    sourceBundleLabel: 'BND-1',
    targetBundleId: USE_SOURCE_BUNDLE_VALUE,
  },
  { selectedProductId: 'prod-a', deliveryType: 'piece' },
  { selectedProductId: 'prod-a', deliveryType: 'bulk', targetStageTaskId: 'task-2' },
  'new-key'
);
assert.equal(adaptedPieceToBulkSameProduct.key, 'new-key');
assert.equal(adaptedPieceToBulkSameProduct.deliveryType, 'bulk');
assert.equal(adaptedPieceToBulkSameProduct.name, '');
assert.equal(adaptedPieceToBulkSameProduct.length, 0);
assert.equal(adaptedPieceToBulkSameProduct.width, 0);
assert.equal(adaptedPieceToBulkSameProduct.quantity, 0);
assert.equal(adaptedPieceToBulkSameProduct.mainQuantity, 1000);
assert.equal(adaptedPieceToBulkSameProduct.subQuantity, 1.5);
assert.equal(adaptedPieceToBulkSameProduct.sourceBundleId, 'b1');
assert.equal(adaptedPieceToBulkSameProduct.targetBundleId, USE_SOURCE_BUNDLE_VALUE);

const adaptedAcrossDifferentProducts = adaptDeliveryRowForTargetGroup(
  {
    key: 'old-key-2',
    deliveryType: 'bulk',
    mainQuantity: 50,
    subQuantity: 2,
    mainUnit: 'متر',
    subUnit: '',
    sourceBundleId: 'b1',
    sourceShelfId: 's1',
    sourceBundleLabel: 'BND-1',
    targetBundleId: USE_SOURCE_BUNDLE_VALUE,
  },
  { selectedProductId: 'prod-a', deliveryType: 'bulk' },
  { selectedProductId: 'prod-b', deliveryType: 'piece', targetStageTaskId: 'task-b', pieces: [{ mainUnit: 'عدد', subUnit: 'بسته' }] },
  'new-key-2'
);
assert.equal(adaptedAcrossDifferentProducts.deliveryType, 'piece');
assert.equal(adaptedAcrossDifferentProducts.sourceBundleId, null);
assert.equal(adaptedAcrossDifferentProducts.sourceShelfId, null);
assert.equal(adaptedAcrossDifferentProducts.sourceBundleLabel, null);
assert.equal(adaptedAcrossDifferentProducts.targetBundleId, CREATE_NEW_BUNDLE_VALUE);
assert.equal(adaptedAcrossDifferentProducts.mainUnit, 'عدد');
assert.equal(adaptedAcrossDifferentProducts.subUnit, 'بسته');
assert.equal(adaptedAcrossDifferentProducts.targetStageTaskId, 'task-b');

const testGroup = (src: string, dst: string, qty: number) => ({
  selectedProductId: 'leather', deliveryType: 'bulk', deliveryRows: [{sourceBundleId: src, targetBundleId: dst, mainQuantity: qty}],
});
const receive = {direction: 'outgoing', sourceTaskId: 'cut', destinationTaskId: 'sew',
  sourceShelfId: 'cut-shelf', targetShelfId: 'sew-shelf', groups: [testGroup('original','received',10)]};
const send = {direction: 'outgoing', sourceTaskId: 'sew', destinationTaskId: 'cut',
  sourceShelfId: 'sew-shelf', targetShelfId: 'cut-shelf', groups: [testGroup('received','offcut',3)],
  wasteByProduct: {leather: 1}, wasteBundleByProduct: {leather:'received'}};
const task = (id: string, sort_order: number, forms: unknown[]) => ({
  id, sort_order, production_line_id: 'line', recurrence_info: {production_handover:{forms}},
});
const balance = finalStageConsumption([task('cut',1,[receive]), task('sew',2,[send])]);
assert.equal(balance?.length,1);
assert.equal(balance?.[0].quantity,6);
assert.equal(balance?.[0].bundle_id,'received');
assert.equal(balance?.[0].to_shelf_id,'sew-shelf');
assert.equal(finalStageConsumption([task('cut',1,[])]),null);
assert.equal(materialCostPerItem(20,11,0,0,10),220);
assert.ok(Math.abs(materialCostPerItem(0,11,2,100,10)-220)<1e-9);
assert.equal(materialCostPerItem(0,10,2,100,0),200);

const initialMove = {product_id:'leather',from_shelf_id:'warehouse',to_shelf_id:'cut',bundle_id:'origin',target_bundle_id:'roll',quantity:10};
const transfer = (from: string, to: string | null, src: string, dst: string, quantity: number) => ({
  product_id:'leather',from_shelf_id:from,to_shelf_id:to,source_bundle_id:src,target_bundle_id:dst,delivered_qty:quantity,
});
const returns = planProductionReturn([initialMove],[
  transfer('warehouse','cut','origin','roll',10),
  transfer('cut','sew','roll','piece',4),
  transfer('sew',null,'piece','piece',1),
]);
assert.deepEqual(returns.map(r=>[r.from_shelf_id,r.to_shelf_id,r.target_bundle_id,r.quantity]),[
  ['cut','warehouse','origin',6],['sew','warehouse','origin',3],
]);
assert.throws(()=>planProductionReturn([initialMove],[]));
console.log('Production delivery regressions passed: recorded amounts, bundle routing, legacy rows, bulk/piece delivery types, bidirectional conversions, remainder/waste math, atomic piece zeroing, cross-group transfer, and current requirements.');

const planStages = [{id:1,name:'برش'}, {id:2,name:'لیزر'}, {id:3,name:'لویس'}, {id:4,name:'بسته‌بندی'}];
const route = (from:string,to:string,perItem:number): PlannedTransfer => ({
  id:from+'-'+to, from,to, perItem,material:'body',materialName:'بدنه',state:'برش‌خورده',mode:'piece',unit:'عدد',
});
const plan = [route(warehouse,'1',1.2),route('1','2',2),route('2','3',3),route('2','4',1),route('3','4',3),route('4',finishedShelf,1)];
assert.equal(planIssue(planStages,plan),null);
assert.deepEqual(plan.map(r=>expectedAmount(r,5)),[6,10,15,5,15,5]);
assert.deepEqual(attachRoutes(planStages,plan).flatMap(s=>s.materialRoutes),plan);
assert.equal('materialRoutes' in planStages[0],false);
assert.equal(attachRoutes([{name:'مرحله قدیمی'}],[])[0].id,'legacy-stage-0');
assert.ok(planIssue(planStages,[...plan,route('3','1',1)]));
assert.ok(planIssue(planStages,[...plan,plan[0]]));
assert.ok(planIssue(planStages,[route('missing','1',1)]));
assert.ok(planIssue(planStages,[route('1','2',0)]));
assert.equal(materialChoices([{key:'a',header:{selected_product_name:'چرم'},pieces:[{key:'p',name:'بدنه'}]}])[1].label,'چرم / بدنه');
const leatherRows = ['brown','black'].map(key=>({key,header:{selected_product_name:key,main_unit:'فوت مربع'},
  pieces:[{key:'a',name:'بدنه',quantity:2,final_usage:0.7},{key:'b',name:'جیب',quantity:2,final_usage:0.4},{key:'c',name:'بند',quantity:1,final_usage:0.1}]}));
const groups = bomRouteGroups(leatherRows);
const pairsFor = (g:typeof groups[number]) => Object.fromEntries(g.pieces.map(p=>[p.key,p.name==='جیب'?{from:'2',to:'3'}:{from:'1',to:'2'}]));
const brown=connectBomGroup([],groups[0],'1',pairsFor(groups[0]));
assert.deepEqual(brown.map(r=>expectedAmount(r,5)),[6,10,10,5]);
assert.deepEqual(brown.map(r=>r.from),[warehouse,'1','2','1']);
const both=connectBomGroup(brown,groups[1],'1',pairsFor(groups[1]));
assert.deepEqual(connectBomGroup(both,groups[1],'1',pairsFor(groups[1])),both);
leatherRows[0].pieces[0].quantity=3;
leatherRows[0].pieces[0].final_usage=1.05;
assert.deepEqual(refreshBomRoutes(both,bomRouteGroups(leatherRows)).map(r=>expectedAmount(r,5)),[7.75,15,10,5,6,10,10,5]);
import './productionReceiptModel.test';
const moveSource=bomRouteGroups([{key:'old',header:{category:'چرم'},pieces:[{key:'stable',name:'CH3',quantity:1,main_unit:'میلیمتر مربع',final_usage:3399}]}]);
const moveRoutes=connectBomGroup([],moveSource[0],'1',{[moveSource[0].pieces[0].key]:{from:'2',to:'3'}});
const moveTarget=bomRouteGroups([{key:'new',header:{category:'چرم'},pieces:[{key:'stable',name:'CH3',quantity:1,main_unit:'میلیمتر مربع',final_usage:3399}]}]);
const movedRoutes=refreshBomRoutes(moveRoutes,moveTarget);
assert.equal(movedRoutes.find(r=>r.from==='2')?.material,JSON.stringify(['new','stable']));
assert.equal(movedRoutes.find(r=>r.from==='2')?.id,moveRoutes.find(r=>r.from==='2')?.id);

const unchangedRoute={...moveRoutes[0],id:'history',material:JSON.stringify(['missing','removed'])};
const remapped=remapMovedBomRoutes([{id:'laser',name:'Laser',materialRoutes:[...moveRoutes,unchangedRoute]}] as any,[{key:'new',pieces:[{key:'stable'}]}]);
assert.equal(remapped[0].materialRoutes?.find(r=>r.from==='2')?.material,JSON.stringify(['new','stable']));
assert.deepEqual(remapped[0].materialRoutes?.find(r=>r.id==='history'),unchangedRoute);
