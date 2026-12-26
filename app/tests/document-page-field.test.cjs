const test=require('node:test');
const assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {committedPage}=loadPure('../../../library/document-view/pageField.ts');
test('page draft commits clamp valid numbers and preserve the current page for empty or invalid input',()=>{
 assert.equal(committedPage('15',30,3),14);
 assert.equal(committedPage('999',30,3),29);
 assert.equal(committedPage('0',30,3),0);
 for(const value of ['', ' ', '-1', '1.2', '1e2', '999999999999999999999'])assert.equal(committedPage(value,30,3),3);
 assert.equal(committedPage('1',0,0),0);
});
