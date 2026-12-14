import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePaycheckFile} from '../public/coach-editor.mjs';

const window={today:'2026-12-13',expectedDate:'2026-12-15'};
const draft={format:'pennykeel-paycheck-v1',date:window.expectedDate,followingDate:'2026-12-30',netCents:382939};
const old={version:1,asOf:'2026-12-10',payday:draft.followingDate,
  decision:{payrollStatus:'expected',payrollDate:'',expectedPayroll:'3829.39'},bills:[{amount:4200}],incomeNotes:'unrelated'};
const parse=(v,w=window)=>parsePaycheckFile(JSON.stringify(v),w);

test('a one-check draft and the prior bill review only supply two dates and net pay',()=>{
  const {date,followingDate,netCents}=draft;
  for(const file of [draft,old,{...old,decision:{...old.decision,payrollDate:date}}])
    assert.deepEqual(parse(file),{date,followingDate,netCents});
  assert.equal(parse({...old,decision:{...old.decision,expectedPayroll:'2000.01'}}).netCents,200001);
});

test('wrong date, wrong plan, stale data, or already posted income never become an estimate',()=>{
  for(const patch of [{date:'2026-12-16'},{date:'2026-12-11'},{followingDate:draft.date},
    {followingDate:'2027-02-29'},{followingDate:'2027-03-13'},{date:null},{format:'x'},{other:3},
    ...[0,-120,1e10+1,2.3,'22500',null].map(netCents=>({netCents}))])
    assert.throws(()=>parse({...draft,...patch}));
  for(const patch of [{payrollStatus:'posted'},{payrollDate:'2026-12-16'},{expectedPayroll:'10.999'},
    {expectedPayroll:'4,500'},{expectedPayroll:null},{expectedPayroll:'-4'}])
    assert.throws(()=>parse({...old,decision:{...old.decision,...patch}}));
  assert.throws(()=>parse({...old,asOf:'2026-08-01'}));
  assert.throws(()=>parse(old,{today:window.today}));
  assert.throws(()=>parse(draft,{...window,today:'2026-12-16'}));
  assert.throws(()=>parsePaycheckFile('private-not-json',window),e=>!e.message.includes('private-not-json'));
  assert.throws(()=>parsePaycheckFile(' '.repeat(66000)+JSON.stringify(draft),window));
});
