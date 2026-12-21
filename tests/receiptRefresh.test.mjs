import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

// A controlled RPC and auth stream keep this test independent of real sessions.
let authChanged, writeError;
const reads = [];
const supabase = {
  auth: {onAuthStateChange: callback => { authChanged = callback; }},
  rpc(name) {
    if (name === 'production_receipt_action') return Promise.resolve({error:writeError});
    assert.equal(name, 'list_production_receipts');
    return new Promise(resolve => reads.push(resolve));
  }
};
const source = await readFile(new URL('../utils/productionReceipts.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText;
const window = new EventTarget(), exports = {};
runInNewContext(js, {window, Event, exports, require: name => ({
  '../supabaseClient':{supabase}, './operationError':{operationError:e => e}, './unitConversions':{}
})[name]});
const {listReceipts, receiptAction, receiptChangedEvent} = exports;
authChanged('SIGNED_IN', {user:{id:'one'}});
const first = listReceipts(['b','a']);
assert.equal(listReceipts(['a','b','a']), first, 'same orders share only the pending RPC');
const other = listReceipts(['a']);
assert.equal(reads.length, 2);
reads.shift()({data:['first']});
reads.shift()({data:['other']});
await Promise.all([first,other]);

const stale = listReceipts(['a']);
let fresh;
window.addEventListener(receiptChangedEvent, () => { fresh = listReceipts(['a']); }, {once:true});
await receiptAction('doc',1,'send',{},'','key');
assert.equal(reads.length, 2, 'post-commit event starts a fresh read');
reads.shift()({data:['before']});
await stale;
assert.equal(listReceipts(['a']), fresh, 'older completion cannot evict the newer read');
reads.shift()({data:['after']});
assert.equal((await fresh)[0], 'after');

const oldUser = listReceipts(['a']);
authChanged('SIGNED_IN', {user:{id:'two'}});
const current = listReceipts(['a']);
assert.equal(reads.length, 2);
reads.shift()({data:['private']});
await assert.rejects(oldUser, /حساب کاربری تغییر کرده/);
reads.shift()({error:new Error('timeout')});
await assert.rejects(current, /timeout/);

const retry = listReceipts(['a']);
writeError = new Error('unknown result');
await assert.rejects(receiptAction('doc',2,'receive',{},'','key2'), /unknown result/);
const recovery = listReceipts(['a']);
assert.equal(reads.length, 2, 'a failed write also invalidates pending reads');
reads.shift()({data:[]});
reads.shift()({data:[]});
await Promise.all([retry,recovery]);
console.log('PASS receipt refresh: overlapping boards, mutations, session changes, failed reads and retries.');
