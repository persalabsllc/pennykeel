import {assertThat} from './store.mjs';
import {addMonths,goalPace} from '../public/saving.mjs';
import {householdDay} from './recurring.mjs';

function bookFor(state) {
  const {source,primaryAccountId}=state.planning;
  return state.goalPlans?.find(g=>g.source===source && g.checking===primaryAccountId);
}

export function publicGoals(state) {
  if(!state.planning.confirmed || !state.planning.primaryAccountId) return undefined;
  return bookFor(state)?.plan ?? {version:0,emergencyCents:100000,months:3,items:[]};
}

const amount=n=>Number.isSafeInteger(n) && n>=0 && n<=10000000000;
function validDate(day) {
  if(typeof day!=='string' || !/^\d{4}-\d\d-\d\d$/.test(day))return false;
  const date=new Date(day+'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10)===day;
}

// Goals are earmarks the member tracks, never debits or transfers. Keep a
// separate set for each checking account, inside the existing workspace.
export function editGoals(state,f,now) {
  const {source,primaryAccountId:checking}=state.planning;
  const plan=publicGoals(state);
  assertThat(plan && f.source===source && f.checking===checking && f.version===plan.version,
    409,'Your goals or account changed. Reopen Goals & savings and try again.');
  let message;
  if(f.action==='reserves') {
    assertThat(amount(f.emergencyCents) && f.emergencyCents>0 && Number.isInteger(f.months) && f.months>=2 && f.months<=12,
      400,'Enter an emergency fund above zero and a reserve of 2 to 12 months.');
    plan.emergencyCents=f.emergencyCents;
    plan.months=f.months;
    message='Recovery targets updated.';
  } else {
    const index=plan.items.findIndex(item=>item.id===f.id);
    if(f.action==='remove'){
      assertThat(index>=0,409,'That goal has already been removed.');
      plan.items.splice(index,1);
      message='Savings goal removed.';
    } else {
      assertThat(f.action==='save' && (index>=0 || f.id===''),400,'Choose a savings goal.');
      assertThat(index>=0 || plan.items.length<12,400,'You can track up to 12 goals. Finish or remove one before adding another.');
      assertThat(typeof f.label==='string' && f.label.trim() && f.label.trim().length<=52 && !/[\x00-\x1f]/.test(f.label),
        400,'Enter a short name for this goal.');
      assertThat(amount(f.targetCents) && f.targetCents>0 && amount(f.savedCents) && f.savedCents<=f.targetCents,
        400,'Enter the goal amount and how much of it you’ve already saved.');
      const today=householdDay(now,state.profile.timeZone);
      assertThat(validDate(f.dueDate) && (f.dueDate>=today || plan.items[index]?.dueDate===f.dueDate),
        400,'Choose a target date starting today.');
      const goal={id:index>=0?f.id:crypto.randomUUID(),label:f.label.trim(),targetCents:f.targetCents,savedCents:f.savedCents,dueDate:f.dueDate};
      // Only an explicit opt-in can change allocations. A progress update
      // offsets the existing schedule instead of starting it over each time.
      const prior=plan.items[index];
      assertThat(f.protect===undefined || typeof f.protect==='boolean',400,'Select how to track this goal.');
      if(f.protect??!!prior?.budget) {
        goal.budget=prior?.budget?.rateCents>0 && prior.dueDate===goal.dueDate && prior.targetCents===goal.targetCents ?
          prior.budget : {start:today,initialCents:goal.savedCents,rateCents:goalPace(goal,today).monthlyCents};
      }
      if(index>=0)plan.items[index]=goal;
      else plan.items.push(goal);
      plan.items.sort((a,b)=>a.dueDate.localeCompare(b.dueDate));
      message='Savings goal saved.';
    }
  }
  if(!bookFor(state)) {
    state.goalPlans??=[];
    state.goalPlans.push({source,checking,plan});
  }
  plan.version++;
  return message;
}

// This is a split of existing, currently funded recommendations only.
// Future deposits, required payments and checking balances never change.
export function allocateGoals(state,plan,today) {
  if(!state.planning?.confirmed || !state.goalPlans?.length || plan.status!=='ready' ||
    plan.paydayReview || plan.paycheckHold || plan.issues?.length || plan.creditHoldReasons?.length)return;
  const goals=publicGoals(state)?.items.filter(g=>g.budget && g.savedCents<g.targetCents);
  if(!goals?.length)return;
  const savings=plan.savingsCents, fun=plan.monthlyFunRemainingCents;
  let available=savings+plan.investingCents+fun;
  let total=0, gap=0;
  const rows=goals.map(g=>{
    const {start,initialCents,rateCents}=g.budget;
    const [y,m]=today.split('-').map(Number),[year,month]=start.split('-').map(Number);
    const age=Math.max(0,(y-year)*12+m-month);
    const periods=Math.max(1,age+Number(addMonths(start,age)<=today));
    const target=today>=g.dueDate ? g.targetCents : Math.min(g.targetCents,initialCents+periods*rateCents);
    const needed=Math.max(0,target-g.savedCents);
    const held=Math.min(needed,available);
    available-=held;
    total+=held;
    gap+=needed-held;
    return {id:g.id,requestedCents:needed,protectedCents:held};
  });
  const add=Math.max(0,total-savings);
  const fromInvestments=Math.min(add,plan.investingCents);
  plan.investingCents-=fromInvestments;
  plan.savingsCents+=add;
  plan.monthlyFunRemainingCents-=add-fromInvestments;
  plan.monthlyFunCents=plan.monthlyFunSpentCents+plan.monthlyFunRemainingCents;
  // Keep the original period fraction. Do not increase the old spending cap.
  if(fun)plan.safeToSpendCents=Number(BigInt(plan.safeToSpendCents)*BigInt(plan.monthlyFunRemainingCents)/BigInt(fun));
  plan.goalFunding={rows,protectedCents:total,gapCents:gap};
}
