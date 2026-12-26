const test=require('node:test'),assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const {leadingToHide}=loadPure('../../../library/file-explorer-lib/src/lib/breadcrumbFit.ts');

test('a path that fits folds nothing',()=>{
 assert.equal(leadingToHide([50,40,80],170,24),0);
 assert.equal(leadingToHide([50,40,80],169.6,24),0);
});
test('leading segments fold until the rest and the "…" button fit',()=>{
 // 50+40+80 = 170 > 150: drop 50 → 120 + 24 = 144 fits.
 assert.equal(leadingToHide([50,40,80],150,24),1);
 // 100: drop 50 and 40 → 80 + 24 = 104 > 100, but the current folder always stays.
 assert.equal(leadingToHide([50,40,80],100,24),2);
});
test('the current folder is never folded, even when it alone is too wide',()=>{
 assert.equal(leadingToHide([50,40,300],100,24),2);
 assert.equal(leadingToHide([300],100,24),0);
});
