import * as assert from 'node:assert/strict';
import { cuttingConsumption, type CuttingConsumption } from '../utils/cuttingConsumption';
const config: CuttingConsumption = {
  basis: 'standard-temporary', standardAreaMm2: 120098, wastePercent: 0.4,
  patterns: [{code:'OL1',lengthMm:230,widthMm:110,count:1},{code:'OL2',lengthMm:110,widthMm:70,count:6}],
};
const original = JSON.stringify(config);
assert.deepEqual(cuttingConsumption(config,7), {
  pieces:49, patternAreaMm2:500500, standardAreaMm2:840686,
  consumptionAreaMm2:844048.744, temporary:true,
});
assert.equal(cuttingConsumption({...config,basis:'patterns'},7).consumptionAreaMm2,502502);
assert.equal(JSON.stringify(config),original);
assert.throws(()=>cuttingConsumption(config,0));
assert.throws(()=>cuttingConsumption(config,1.5));
assert.throws(()=>cuttingConsumption({...config,patterns:[...config.patterns,config.patterns[0]]},7));
assert.throws(()=>cuttingConsumption({...config,standardAreaMm2:Infinity},7));
console.log('Cutting consumption: independent counts, temporary standard, pattern area, waste and validation passed.');
