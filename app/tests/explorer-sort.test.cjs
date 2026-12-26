const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./helpers/hookFixture.cjs');
const file = '../../../library/file-explorer-lib/src/lib/sortStore.ts';

test('sorting one explorer leaves existing explorers unchanged and seeds newly opened lists', () => {
  const values = new Map();
  const localStorage = {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  const a = fixture(file, {}, {localStorage});
  const b = fixture(file, {}, {localStorage});
  a.render(); b.render();
  a.render()[1]({field:'size',dir:'desc'});
  assert.equal(a.render()[0].field, 'size');
  assert.equal(b.render()[0].field, 'name');
  b.render()[1]({field:'modified',dir:'asc'});
  assert.equal(a.render()[0].dir, 'desc');
  assert.equal(a.render({path:'D:\\other'})[0].field, 'size');
  const c = fixture(file, {}, {localStorage});
  assert.equal(c.render()[0].field, 'modified');
});

test('invalid or unavailable sort persistence does not prevent sorting', () => {
  for (const raw of ['null','{','{"sortField":"unknown","sortDir":"bad"}']) {
    const panel = fixture(file, {}, {localStorage:{getItem:()=>raw,setItem:()=>{throw Error('blocked');}}});
    assert.equal(panel.render()[0].field, 'name');
    panel.render()[1]({field:'type',dir:'desc'});
    assert.equal(panel.render()[0].field, 'type');
    assert.equal(panel.render()[0].dir, 'desc');
  }
});
