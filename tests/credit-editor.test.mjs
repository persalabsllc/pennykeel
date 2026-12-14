import test from 'node:test';
import assert from 'node:assert/strict';
import {ledgerEditor,wireLedgerEditor,ledgerFields} from '../public/credit-editor.mjs';
import {publicLedger,editLedger} from '../src/credit-ledger.mjs';

const today='2028-03-15', now=today+'T12:00:00Z';
const state={planning:{confirmed:true,source:'sample',primaryAccountId:'checking'},profile:{timeZone:'UTC'}};
const ui={
  esc:s=>String(s??'').replaceAll('"','&quot;').replaceAll('<','&lt;'),
  entries:(choices,value)=>Object.keys(choices).map(k=>k===value?'selected '+k:k).join(' '),
  dollars:n=>Number.isInteger(n)?(n/100).toFixed(2):'',btns:s=>s,check:s=>s,
  action:(name,label,css,attrs)=>name+' '+attrs
};
function mockForm(entry,values,version=0) {
  const fields=Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{
    value,max:today,checked:false,closest(){return this;},addEventListener(name,fn){this[name]=fn;}
  }]));
  const dataset={entry,source:'sample',checking:'checking',id:'',version:String(version)};
  const parts={};
  const form={dataset,elements:{namedItem:name=>fields[name]},querySelector:key=>parts[key]??={}};
  return {fields,form};
}

test('credit dialogs capture the account and revision at open and escape saved values',()=>{
  const book={...state,ledger:{...publicLedger(state),version:4,cards:[{id:'abc',label:'Card "<',balanceCents:999}]}};
  const {body}=ledgerEditor('card','abc',book,today,ui);
  assert.match(body,/Practice only/);
  assert.match(body,/Card &quot;&lt;/);
  assert.match(body,/value="9.99"/);
  assert.match(body,/ledger-remove data-group="cards" data-version="4" data-source="sample" data-checking="checking" data-id="abc"/);
  assert.throws(()=>ledgerEditor('score','missing',book,today,ui),/changed/);
  const live=ledgerEditor('score','',{...book,planning:{...book.planning,source:'live'}},today,ui);
  assert.match(live.body,/private review/);
  assert.match(live.body,/max="2028-03-15"/);
  assert.doesNotMatch(live.body,/ledger-remove|Practice only/);
});

test('an account reported to one bureau is not assumed to appear on another report',()=>{
  const ledger={...publicLedger(state),scores:[{bureau:'equifax'}],
    collections:[{id:'ABC',reported:'yes',bureau:'equifax',status:'verified'}]};
  const render=()=>ledgerEditor('collection','ABC',{...state,ledger},today,ui).body;
  assert.match(render(),/On your Equifax report\?.*selected yes/);
  ledger.scores[0].bureau='experian';
  assert.match(render(),/On your Experian report\?.*selected unknown/);
});

test('each edit sends just its own fields and preserves zero dollars and integer cents',()=>{
  const book=structuredClone(state);
  for(const [kind,fields] of [
    ['score',{value:'701',date:today,model:'fico9',bureau:'equifax'}],
    ['card',{label:'Blue',limit:'1500.85',balance:'0',date:today}],
    ['pace',{monthly:'99.99'}],
    ['collection',{label:'Red',date:today,balance:'140.25',original:'',payoff:'88.01',
      reported:'yes',kind:'third',status:'review',written:'',confirmed:'',rechecked:''}]
  ]) {
    const {form}=mockForm(kind,{...fields,extra:'ignore'},publicLedger(book).version);
    editLedger(book,ledgerFields(form),now);
  }
  const ledger=publicLedger(book);
  assert.equal(ledger.scores[0].value,701);
  assert.equal(ledger.cards[0].balanceCents,0);
  assert.equal(ledger.cards[0].limitCents,150085);
  assert.equal(ledger.monthlyCents,9999);
  assert.equal(ledger.collections[0].originalCents,null);
  assert.equal(ledger.collections[0].payoffCents,8801);
});

test('verification requires fresh confirmations and a recent date, leaving a prior hold requires a recheck',()=>{
  const {fields,form}=mockForm('collection',{label:'Red',date:today,balance:'140.25',original:'186',payoff:'88.01',
    reported:'yes',kind:'third',status:'sent',written:'',confirmed:'',rechecked:''});
  form.dataset.status='sent';
  wireLedgerEditor({querySelector:()=>form});
  assert.equal(fields.rechecked.disabled,true);
  const details=form.querySelector('[data-report]');
  assert.equal(details.open,false);
  fields.original.invalid();
  assert.equal(details.open,true);
  const change=status=>{fields.status.value=status;fields.status.change();};
  change('verified');
  assert.equal(form.querySelector('[data-report] summary').hidden,true);
  for(const key of ['payoff','confirmed','written','rechecked'])assert.ok(fields[key].required);
  assert.equal(fields.date.min,'2028-02-14');
  fields.rechecked.checked=fields.confirmed.checked=fields.written.checked=true;
  assert.equal(ledgerFields(form).written,true);
  change('resolved');
  assert.equal(ledgerFields(form).balanceCents,0);
  assert.equal(fields.confirmed.checked,false);
  assert.equal(fields.rechecked.required,true);
  assert.equal(fields.written.disabled,true);
  change('disputed');
  assert.equal(details.open,false);
  assert.equal(fields.payoff.required,false);
  assert.equal(fields.balance.disabled,false);
  assert.equal(fields.date.min,'');
  assert.equal(ledgerFields(form).written,false);
});
