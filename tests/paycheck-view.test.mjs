import test from 'node:test';
import assert from 'node:assert/strict';
import {paycheckPanel} from '../public/paycheck.mjs';

const esc=s=>String(s).replaceAll('<','&lt;').replaceAll('>','&gt;');
const ui={
  esc,usd:n=>'$'+(n/100).toFixed(2),when:d=>d,
  action:(key,label,style,attrs)=>`<button data-action="${key}" ${attrs}>${esc(label)}</button>`,
  line:(label,value)=>`<p>${esc(label)} ${esc(value)}</p>`
};
function setup() {
  const asOf='2027-05-12T12:00:00Z',date='2027-05-15';
  const plan={status:'ready',source:'live',forecast:{},asOf,observedAt:asOf,paycheck:{
    source:'manual',date,followingDate:'2027-05-29',openingCents:20000,incomeCents:131000,
    lowCents:110000,highCents:140000,billsCents:88000,essentialsCents:20000,gasCents:6500,
    groceriesCents:10000,otherCents:3500,cushionCents:30000,marginCents:13000,
    beforePayCents:5000,lowBalanceCents:5000,lowDate:date,stressIncomeCents:98250,
    stressDate:'2027-05-18',stressMarginCents:-19750,stressLowCents:-2500,stressLowDate:'2027-05-18'
  }};
  const state={planning:{source:'live'},profile:{nextPayday:date},coach:{
    income:{label:'<Private>',date},essentials:{},personal:{employer:'Other private notes'}
  }};
  return {state,plan,view:()=>paycheckPanel(plan,state,ui)};
}
test('paycheck preview separates today’s spending, cash timing, projected margin and stress case',()=>{
  const {view}=setup(),html=view();
  assert.doesNotMatch(html,/Private|Other private notes/);
  assert.match(html,/\$1310\.00[^]*2027-05-15[^]*Above cushion[^]*\$130\.00[^]*2027-05-29/);
  assert.match(html,/before pay arrives/);
  assert.match(html,/today’s spending allowance/);
  assert.match(html,/\$1100\.00 – \$1400\.00/);
  assert.match(html,/Gas −\$65\.00[^]*Groceries −\$100\.00[^]*Other essentials −\$35\.00/);
  assert.doesNotMatch(html,/Living costs/);
  assert.match(html,/Short of cushion · 2027-05-29 \$197\.50/);
  assert.match(html,/data-tab="essentials"/);
  assert.match(html,/data-tab="income"/);
});
test('a late deposit outside the window is excluded and unsplit living costs appear once',()=>{
  const {plan,view}=setup();
  Object.assign(plan.paycheck,{gasCents:null,otherCents:null,groceriesCents:null,followingDate:'2027-05-17',
    source:'history',marginCents:-5000,lowBalanceCents:-4300});
  const html=view();
  assert.match(html,/Based on posted pay/);
  assert.match(html,/counts no deposit/);
  assert.match(html,/Living costs −\$200\.00/);
  assert.match(html,/\$43\.00 below zero/);
  assert.doesNotMatch(html,/Private|Gas −|Groceries −|Other essentials −/);
});
test('holds, expired snapshots, missing data and changed paydays cannot show a previous paycheck result',()=>{
  for(const patch of [{paydayReview:true},{status:'hold'},{forecast:null},{forecast:{confirmPayday:true}},
    {observedAt:'2027-05-12T11:45:00Z'},{previewOnly:true},{creditHoldReasons:['hold']},{source:'sample'},
    {paycheck:null,paycheckHold:'<check pay>'}]){
    const {plan,view}=setup();
    Object.assign(plan,patch);
    const html=view();
    assert.doesNotMatch(html,/\$|Private|<details>/);
    if(patch.paycheckHold) assert.match(html,/&lt;check pay&gt;/);
  }
  const {state,view}=setup();
  state.profile.nextPayday='2027-05-22';
  assert.doesNotMatch(view(),/\$|Private|<details>/);
});
