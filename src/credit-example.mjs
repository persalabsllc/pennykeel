import {assertThat} from './store.mjs';
import {householdDay} from './recurring.mjs';
import {editLedger,publicLedger} from './credit-ledger.mjs';

// Opt-in walkthrough only. Never seed an existing tracker, Plaid or live plan.
export function exampleCredit(state,f,now) {
  const prior=publicLedger(state);
  assertThat(state.planning.source==='sample' && f.source==='sample' && f.confirmed===true &&
    f.checking===state.planning.primaryAccountId && prior && f.version===prior.version &&
    !prior.scores.length && !prior.cards.length && !prior.collections.length && !prior.monthlyCents,
    409,'The example needs an empty practice plan.');
  const add=data=>editLedger(state,{source:'sample',checking:f.checking,version:publicLedger(state).version,...data},now);
  const day=n=>new Date(Date.parse(householdDay(now,state.profile.timeZone))-86400000*n).toISOString().slice(0,10);
  const date=day(0);
  for(const [n,value] of [624,631,627,643,648,661].entries())
    add({action:'score',id:'',model:'fico9',bureau:'experian',value,date:day((5-n)*30)});
  for(const [label,balanceCents,limitCents] of [['Travel card',128000,200000],['Everyday card',61000,300000]])
    add({action:'card',id:'',label,balanceCents,limitCents,date});
  for(const [label,originalCents,payoffCents,status] of [
    ['Cedar Recovery',9200,6800,'verified'],['Harbor Collections',49500,32000,'verified'],
    ['Elm Services',31000,19000,'verified'],['Pine Agency',24600,null,'review'],
    ['Maple Group',14000,14000,'resolved']
  ])add({action:'collection',id:'',date,label,balanceCents:originalCents,originalCents,payoffCents,status,
    kind:'third',reported:'yes',written:status==='verified',confirmed:true});
  add({action:'pace',monthlyCents:15000});
}
