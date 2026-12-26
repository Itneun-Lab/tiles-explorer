const test=require('node:test'),assert=require('node:assert/strict');
const {loadPure}=require('./helpers/hookFixture.cjs');
const numbering=loadPure('../../../library/docx-lib/src/numbering.ts');

const level=(text,extra={})=>({start:1,format:'decimal',text,suffix:'space',style:'',legal:false,...extra});
// One list definition used by two lists, as Word writes a document whose sub-sections are numbered by
// a second list that "restarts" every level (numId 2 and 12 of a test procedure template).
function definitions(){
  const levels=[level('%1.',{style:'h1'}),level('%1.%2'),level('%1.%2.%3'),level('%1.%2.%3.%4')];
  return {
    definitions:new Map([['16',levels],['3',[level('%1)',{format:'ganada'}),level('',{format:'bullet'})]]]),
    lists:new Map([
      ['2',{definition:'16',starts:new Map(),levels:new Map()}],
      ['12',{definition:'16',starts:new Map([[0,1],[1,1],[2,1],[3,1]]),levels:new Map()}],
      ['7',{definition:'3',starts:new Map(),levels:new Map()}],
    ]),
  };
}

test('lists made from one definition continue each other; a restart applies at the first paragraph of that level',()=>{
  const state=new numbering.NumberingState(definitions(),new Map());
  const texts=[];
  for(let chapter=0;chapter<5;chapter++)texts.push(state.next('2',0));
  assert.equal(texts.at(-1),'5. ');
  for(let section=0;section<60;section++)texts.push(state.next('2',1));
  assert.equal(texts.at(-1),'5.60 ');
  // The second list keeps the chapter and section counted so far and starts its own level at 1.
  assert.equal(state.next('12',2),'5.60.1 ');
  assert.equal(state.next('12',2),'5.60.2 ');
  assert.equal(state.next('12',3),'5.60.2.1 ');
  assert.equal(state.next('12',3),'5.60.2.2 ');
  assert.equal(state.next('12',2),'5.60.3 ');
  // A new section resets the levels below it.
  assert.equal(state.next('2',1),'5.61 ');
  assert.equal(state.next('12',2),'5.61.1 ');
  assert.equal(state.next('2',0),'6. ');
  assert.equal(state.next('2',1),'6.1 ');
});

test('a paragraph takes its list from its own setting, else from its style and the styles that is based on',()=>{
  const styles=new Map([['h1',{list:'2'}],['h2',{list:'2',level:1}]]);
  const state=new numbering.NumberingState(definitions(),styles);
  // The heading style names no level: it belongs to the level of the list that names the style.
  assert.deepEqual({...state.resolve(undefined,'h1')},{list:'2',level:0});
  assert.deepEqual({...state.resolve(undefined,'h2')},{list:'2',level:1});
  assert.deepEqual({...state.resolve({id:'12',level:2},'body')},{list:'12',level:2});
  assert.deepEqual({...state.resolve({id:'12'},'h2')},{list:'12',level:1});
  // "No list" set on the paragraph switches the style's list off; unknown lists are ignored.
  assert.equal(state.resolve({id:'0'},'h1'),null);
  assert.equal(state.resolve({id:'99'},'body'),null);
  assert.equal(state.resolve(undefined,'body'),null);
});

test('number formats, bullets and suffixes',()=>{
  const state=new numbering.NumberingState(definitions(),new Map());
  assert.equal(state.next('7',0),'가) ');
  assert.equal(state.next('7',0),'나) ');
  assert.equal(state.next('7',1),null); // a bullet keeps the library's own marker
  assert.equal(numbering.formatNumber(4,'lowerRoman'),'iv');
  assert.equal(numbering.formatNumber(1994,'upperRoman'),'MCMXCIV');
  assert.equal(numbering.formatNumber(27,'lowerLetter'),'aa');
  assert.equal(numbering.formatNumber(3,'upperLetter'),'C');
  assert.equal(numbering.formatNumber(7,'decimalZero'),'07');
  assert.equal(numbering.formatNumber(3,'chosung'),'ㄷ');
  assert.equal(numbering.formatNumber(2,'decimalEnclosedCircle'),'②');
  assert.equal(numbering.formatNumber(12,'somethingElse'),'12');
});
