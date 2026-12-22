const test = require('node:test');
const assert = require('node:assert/strict');
const { inferReceipts, planMessageEdits } = require('../../src/social/message-layout');

test('legacy text publications retain their original message ID', () => {
  const receipts = inferReceipts([{ text: 'Old price', photos: [] }], ['101']);
  const plan = planMessageEdits(receipts, [{ text: 'New price', photos: [] }]);
  assert.deepEqual(plan.targets.map(({id,kind,text})=>({id,kind,text})), [{id:'101',kind:'text',text:'New price'}]);
  assert.deepEqual(plan.warnings, []);
});

test('an album edit replaces available photo slots and warns about extra or removed photos', () => {
  const receipts = [{id:'11',kind:'photo',path:'/uploads/old1.jpg',text:'Old'},{id:'12',kind:'photo',path:'/uploads/old2.jpg',text:''}];
  const added = planMessageEdits(receipts, [{text:'Updated',photos:['/uploads/new1.jpg','/uploads/new2.jpg','/uploads/new3.jpg']}]);
  assert.deepEqual(added.targets.map(({id,path,text})=>({id,path,text})), [{id:'11',path:'/uploads/new1.jpg',text:'Updated'},{id:'12',path:'/uploads/new2.jpg',text:''}]);
  assert.match(added.warnings.join(' '), /photo/i);
  const removed = planMessageEdits(receipts, [{text:'Updated again',photos:['/uploads/new1.jpg']}]);
  assert.equal(removed.targets[1].path, '/uploads/old2.jpg');
  assert.equal(removed.targets[1].text, '');
  assert.match(removed.warnings.join(' '), /photo/i);
});

test('text post can gain one photo in place without creating a second message', () => {
  const receipts=[{id:'11',kind:'text',path:null,text:'Old'}];
  const plan=planMessageEdits(receipts,[{text:'Updated',photos:['/uploads/one.jpg','/uploads/two.jpg']}]);
  assert.equal(plan.targets.length,1);
  assert.equal(plan.targets[0].kind,'photo');
  assert.equal(plan.targets[0].id,'11');
  assert.match(plan.warnings.join(' '),/photo/i);
});

test('ambiguous legacy album mappings never edit unknown extra messages',()=>{
  const receipts=inferReceipts([{text:'Old',photos:['/uploads/one.jpg','/uploads/two.jpg','/uploads/three.jpg']}],['1','2']);
  assert.equal(receipts[0].kind,'unknown');
  const plan=planMessageEdits(receipts,[{text:'New',photos:[]}]);
  assert.deepEqual(plan.targets.map(x=>x.id),['1']);
  assert.match(plan.warnings.join(' '),/mapping/i);
});

test('long contents use existing continuation IDs and warn if capacity is exceeded',()=>{
  const receipts=[{id:'1',kind:'photo',path:'/uploads/one.jpg',text:'Old'},{id:'2',kind:'text',path:null,text:'Details'}];
  const text='A'.repeat(5500);
  const plan=planMessageEdits(receipts,[{text,photos:['/uploads/one.jpg']}]);
  assert.equal(plan.targets[0].text.length,1024);
  assert.equal(plan.targets[1].text.length,4096);
  assert.match(plan.warnings.join(' '),/text/i);
  const shorter=planMessageEdits(receipts,[{text:'Short',photos:['/uploads/one.jpg']}]);
  assert.ok(shorter.targets[1].text.length>0);
  assert.notEqual(shorter.targets[1].text,'Details');
});
