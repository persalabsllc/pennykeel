import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePaydays,detectPayPattern} from '../src/pay-pattern.mjs';

const check = (date,extra={}) => ({id:'credit-'+date,date,amountCents:-82500,accountId:'checking',
  merchant:'Example Auto payroll',category:'Income salary',pending:false,...extra});
const analyze = (rows,today='2026-12-13') => analyzePaydays(rows,'checking',today);
const weekly = ['2026-11-20','2026-11-27','2026-12-04','2026-12-11'].map(d=>check(d));

test('payday history groups changing bank references and keeps only the employer and posted evidence',()=>{
  const rows = weekly.map((t,i)=>({...t,merchant:'ACH CREDIT Example Auto Inc PAYROLL 26010'+i+' 998877'+i+'XYZ SURNAME,FIRST',
    amountCents:-[320500,92351,100000,92100][i]}));
  const report = analyze([...rows,...rows].reverse());
  assert.deepEqual(report,{
    hasReversal:false,
    sources:[{label:'Example Auto Inc',deposits:rows.map(({id,date,amountCents})=>({id,date,amountCents:-amountCents})).reverse(),
      cadence:'weekly',nextDate:'2026-12-18',lowCents:92100,highCents:320500,medianCents:96176}]
  });
  assert.equal(detectPayPattern(rows,'checking','2026-12-13'),null);
});

test('overlapping employers and variable checks stay separate including final and first payments',()=>{
  const commission = check('2026-12-05',{merchant:'Example Auto commissions',amountCents:-100050,category:'Income'});
  const first = check('2026-12-12',{merchant:'New Employer',category:{detailed:'INCOME_WAGES'}});
  const {sources} = analyze([...weekly,commission,first]);
  assert.deepEqual(sources.map(s=>[s.label,s.deposits.length,s.highCents,s.nextDate]),[
    ['New Employer',1,82500,null],['Example Auto',5,100050,null]]);
  assert.equal(sources[1].cadence,null);
  const separate = analyze([...weekly,first]);
  assert.deepEqual(separate.sources.map(s=>s.nextDate),[null,'2026-12-18']);
  assert.equal(detectPayPattern([...weekly,first],'checking','2026-12-13'),null);
});

test('excludes pending, transfers, advances, refunds, superseded, future, malformed, old and unrelated deposits',()=>{
  const rows = [{pending:true},{accountId:'savings'},{transfer:true},{category:'TRANSFER_IN'},
    {category:'Refund'},{merchant:'Payroll advance'},{merchant:'Zelle payroll'},{merchant:''},
    {merchant:'Mobile deposit',category:'Income'},{refundedTransactionId:'x'},{amountCents:20},
    {amountCents:-100000000001},{amountCents:-100.1},{date:'2026-12-14'},{date:'2026-08-14'},
    {date:'2026-11-31'}].map((extra,i)=>check('2026-12-10',{id:'ignored-'+i,...extra}));
  assert.deepEqual(analyze(rows),{sources:[],hasReversal:false});
  assert.deepEqual(analyze(null),analyze([]));
  assert.deepEqual(analyze(weekly,'2026-02-31'),analyze([]));
  const posted = {...weekly[3],pendingTransactionId:'temp'};
  const data = [...rows,posted,{...posted,id:'temp',pendingTransactionId:null},posted];
  assert.deepEqual(analyze(data),analyze([weekly[3]]));
});

test('a return removes the affected credit and prevents projecting that source',()=>{
  for (const debit of [
    {reversalOf:weekly[1].id,amountCents:50,merchant:'Bank'},
    {merchant:'ACH reversal'},
    {merchant:'Example Auto PAYROLL 261211 987654'},
  ]) {
    const reversal = check('2026-12-11',{id:'a',amountCents:82500,category:'other',...debit});
    const {sources,hasReversal} = analyze([...weekly,reversal]);
    assert.equal(hasReversal,true);
    assert.equal(sources[0].deposits.length,3);
    assert.ok(!sources[0].deposits.some(t=>t.id===(debit.reversalOf||weekly[3].id)));
    assert.equal(sources[0].nextDate,null);
    assert.equal(sources[0].cadence,null);
    assert.deepEqual(analyze([...weekly,{...reversal,pending:true}]),analyze(weekly));
    assert.deepEqual(analyze([...weekly,{...reversal,accountId:'savings'}]),analyze(weekly));
  }
});

test('only reliable, recent, distinct dates suggest another payday',()=>{
  const report = (dates,today) => analyze(dates.map(date=>check(date)),today).sources[0];
  for (const [dates,today,cadence,next] of [
    [['2026-11-13','2026-11-27','2026-12-11'],'2026-12-13','biweekly','2026-12-25'],
    [['2027-12-30','2028-01-30','2028-02-29'],'2028-03-02','monthly','2028-03-30'],
    [['2026-10-31','2026-11-30','2026-12-31'],'2027-01-04','monthly','2027-01-31'],
    [['2026-12-15','2026-12-31','2027-01-15','2027-01-31','2027-02-15'],'2027-02-20','semimonthly','2027-02-28'],
    [['2027-01-15','2027-01-31','2027-02-15','2027-02-28'],'2027-03-03','semimonthly','2027-03-15'],
    [['2027-02-01','2027-02-15','2027-03-01'],'2027-03-02',null,null],
  ]) {
    const source = report(dates,today);
    assert.equal(source.cadence,cadence);
    assert.equal(source.nextDate,next);
  }
  assert.equal(analyze(weekly,'2026-12-19').sources[0].nextDate,null);
  assert.equal(analyze(weekly,'2026-12-18').sources[0].nextDate,null);
  assert.equal(analyze([...weekly,{...weekly[3],id:'extra'}]).sources[0].nextDate,null);
  assert.equal(analyze(weekly.slice(-2)).sources[0].nextDate,null);
});

test('a payroll processor or missing employer does not justify grouping unidentified checks',()=>{
  for (const merchant of ['Payroll 261211 123456ABC SURNAME,FIRST','ADP Payroll','Direct Deposit']) {
    const {sources} = analyze(weekly.map(t=>({...t,merchant})));
    assert.equal(sources.length,4);
    for (const source of sources) {
      assert.equal(source.label,'Unidentified payroll');
      assert.equal(source.cadence,null);
      assert.equal(source.nextDate,null);
    }
  }
});

test('forecast also requires unambiguous payroll evidence and rejects a changed-reference clawback',()=>{
  const pattern = (rows,today='2026-12-13') => detectPayPattern(rows,'checking',today);
  for (const merchant of ['PAYROLL ADVANCE','Example Auto payroll advance','ADP Payroll','Payroll']) {
    assert.equal(pattern(weekly.map(t=>({...t,merchant}))),null);
  }
  const debit = check('2026-12-12',{merchant:'Example Auto Payroll 654321',amountCents:82500,category:'Other'});
  assert.equal(analyze([...weekly,debit]).hasReversal,true);
  assert.equal(pattern([...weekly,debit]),null);
  assert.equal(pattern([...weekly,{...debit,pending:true}]).cadence,'weekly');
  const other = check('2026-12-12',{merchant:'New Job commissions',category:'Income'});
  assert.equal(pattern([...weekly,other]),null);
  assert.equal(pattern(weekly,'2026-12-18').cadence,'weekly');
  assert.equal(pattern(weekly,'2026-12-19'),null);
});
