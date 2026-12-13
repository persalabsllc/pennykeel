import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPayPattern} from '../src/pay-pattern.mjs';

const tx = (date,fields={}) => ({date,id:'pay-'+date,merchant:'Harbor Works payroll',accountId:'cash',
  pending:false,transfer:false,category:'Income',amountCents:-218500,...fields});
const pattern = (rows,today='2026-12-13') => detectPayPattern(rows,'cash',today);
const weekly = ['2026-11-20','2026-11-27','2026-12-04','2026-12-11'].map(date=>tx(date));

test('sample monthly deposits yield a compact projection hint without exposing payer information',()=>{
  const rows = ['09','10','11','12'].map((m,i)=>tx('2026-'+m+'-01',{amountCents:-[325000,95000,187709,208000][i]}));
  assert.deepEqual(pattern(rows.reverse()),{cadence:'monthly',count:4,lastDate:'2026-12-01',
    amountCents:197855,lowCents:95000,highCents:325000});
});

test('calendar and fixed pay frequencies are distinct, including clipped month ends',()=>{
  assert.equal(pattern(weekly).cadence,'weekly');
  const checks = ['2026-11-13','2026-11-27','2026-12-11'].map(date=>tx(date,{category:'INCOME_WAGES',merchant:'Acme'}));
  assert.equal(pattern(checks).cadence,'biweekly');
  const calendar = ['2027-01-15','2027-01-31','2027-02-15','2027-02-28','2027-03-15','2027-03-31'];
  assert.equal(pattern(calendar.map(d=>tx(d)),'2027-04-02').cadence,'semimonthly');
  assert.equal(pattern(calendar.filter((_,i)=>i%2).map(d=>tx(d)),'2027-04-02').cadence,'monthly');
  assert.equal(pattern(['2027-02-01','2027-02-15','2027-03-01'].map(d=>tx(d)),'2027-03-02'),null);
});

test('duplicate, pending, transferred, malformed, future and other-account credits cannot create a pattern',()=>{
  const two = weekly.slice(-2);
  for (const extra of [{pending:true},{accountId:'savings'},{transfer:true},{category:'TRANSFER_IN'},
    {amountCents:1000},{amountCents:-1.5},{amountCents:-100000000001},{date:'2026-12-18'},{date:'2026-11-31'},
    {reversalOf:'abc'},{category:'refund'},{merchant:'Income'}]) {
    assert.equal(pattern([tx('2026-11-27',extra),...two]),null);
  }
  assert.equal(pattern([...two,...two]),null);
  assert.equal(pattern([...weekly,...weekly]).count,4);
  assert.equal(pattern(weekly.map(row=>({...row,merchant:'ACH cash deposit'}))),null);
});

test('stale, skipped, duplicate-day, multiple-payer and reversed payroll signals are withheld',()=>{
  assert.equal(pattern(weekly,'2026-12-22'),null);
  assert.equal(pattern(weekly.filter((_,i)=>i!==2)),null);
  assert.equal(pattern([...weekly,tx('2026-12-11',{id:'other'})]),null);
  assert.equal(pattern(weekly.map((t,i)=>i ? t : {...t,merchant:'New Employer Payroll'})),null);
  for (const fields of [{merchant:'Bank',reversalOf:weekly[1].id,amountCents:123},
    {merchant:'ACH reversal'},{merchant:'Harbor Works Payroll'}]) {
    assert.equal(pattern([...weekly,tx('2026-12-12',{amountCents:218500,...fields})]),null);
  }
});
