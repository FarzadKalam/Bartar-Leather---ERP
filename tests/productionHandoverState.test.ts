import * as assert from 'node:assert/strict';
import { handoverFormState } from '../utils/productionHandoverState';

assert.deepEqual(handoverFormState({}), { legacy: false, received: false, action: 'draft' });
assert.equal(handoverFormState({ persisted: false, receiverConfirmed: true }).received, false);
assert.equal(handoverFormState({ persisted: true }).legacy, true);
assert.equal(handoverFormState({ persisted: true, giverConfirmed: true }).received, false);
assert.equal(handoverFormState({ persisted: true, receiverConfirmed: true }).received, true);
assert.deepEqual(handoverFormState({ persisted: true, receiptId: 'receipt' }), {
  legacy: false, received: true, action: 'receipt',
});
console.log('Handover state: suggestions, legacy signatures and receipt projections passed.');
