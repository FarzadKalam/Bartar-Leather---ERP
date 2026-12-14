import * as assert from 'node:assert/strict';
import {planProductionReturn} from '../utils/productionReturn';
import {importedCuttingPatterns} from '../utils/cuttingPatternImport';
const initial=[{product_id:'raw',from_shelf_id:'store',to_shelf_id:'cut',bundle_id:'original',target_bundle_id:'raw-cut',quantity:100}];
const logs=[
 {product_id:'raw',from_shelf_id:'store',to_shelf_id:'cut',source_bundle_id:'original',target_bundle_id:'raw-cut',delivered_qty:100},
 {product_id:'raw',from_shelf_id:'cut',to_shelf_id:null,source_bundle_id:'raw-cut',target_bundle_id:'raw-cut',delivered_qty:60,conversion_phase:'consume'},
 {product_id:'wip',from_shelf_id:null,to_shelf_id:'cut',source_bundle_id:'pieces',target_bundle_id:'pieces',delivered_qty:60,conversion_phase:'create'},
 {product_id:'wip',from_shelf_id:'cut',to_shelf_id:'laser',source_bundle_id:'pieces',target_bundle_id:'laser-pieces',delivered_qty:60},
];
const returned=planProductionReturn(initial,logs);
assert.deepEqual(returned.find(r=>r.product_id==='raw'),{product_id:'raw',from_shelf_id:'cut',to_shelf_id:'store',bundle_id:'raw-cut',target_bundle_id:'original',quantity:40});
assert.equal(returned.find(r=>r.product_id==='wip')?.to_shelf_id,'cut');
assert.equal(returned.find(r=>r.product_id==='wip')?.quantity,60);
assert.equal(returned.filter(r=>r.product_id==='raw').reduce((n,r)=>n+r.quantity,0),40,'cut pieces never restore raw stock');
const row={routeCode:'CUT',code:'OL1',lengthMm:230,widthMm:110,count:1,wastePercent:5};
assert.equal(importedCuttingPatterns([row]).get('CUT')?.basis,'patterns');
assert.throws(()=>importedCuttingPatterns([row,row]),/تکراری/);
assert.throws(()=>importedCuttingPatterns([row,{...row,code:'OL2',wastePercent:8}]),/یکسان/);
assert.throws(()=>importedCuttingPatterns([{...row,lengthMm:Infinity}]));
console.log('PASS irreversible raw consumption, WIP returns, OL import validation.');
