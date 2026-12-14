// This is a scenario over member-entered facts. Neither the monthly pace
// nor the payoff order is an instruction to move money or an estimate of points.
const DAY=86400000;
const stamp=date=>Date.parse(date+'T00:00:00Z');
const positive=n=>Number.isSafeInteger(n) && n>0;
export const models={fico8:'FICO 8',fico9:'FICO 9',fico10:'FICO 10',vantage3:'VantageScore 3.0',vantage4:'VantageScore 4.0',other:'Other model'};
export const bureaus={equifax:'Equifax',experian:'Experian',transunion:'TransUnion',other:'Other source'};
export function creditDay(state,now=new Date()) {
  const date=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:state?.profile?.timeZone||'UTC'});
  const parts=Object.fromEntries(date.formatToParts(now).map(({type,value})=>[type,value]));
  return [parts.year,parts.month,parts.day].join('-');
}
const normalize=s=>String(s||'').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const similar=(a,b)=>a && b && (a===b || Math.min(a.length,b.length)>=5 && (a.includes(b)||b.includes(a)));
const percent=(balance,limit)=>limit>0?Math.round(balance*1000/limit)/10:null;
export const billKey=id=>'ledger-'+id;

// These are the only parts of a reconciled plan that an optional payoff
// can displace. Savings already committed to goals cannot be counted twice.
export function payoffRoom(plan) {
  if(plan?.status!=='ready' || plan.shortfallCents || plan.goalFunding?.gapCents)return 0;
  const amounts=[plan.monthlyFunRemainingCents,plan.savingsCents,plan.investingCents,plan.goalFunding?.protectedCents??0];
  if(!amounts.every(n=>Number.isSafeInteger(n) && n>=0))return 0;
  const [extras,savings,investing,goals]=amounts;
  const room=extras+savings+investing-goals;
  return goals<=savings && positive(room)?room:0;
}

// The combined target can be met even while one card is close to its
// limit. Round allowable balances down to whole cents for both comparisons.
export function cardTargets(cards,target) {
  if(!Number.isInteger(target) || target<0 || target>100 || !cards?.length)return null;
  const needed=(balance,limit)=>Math.max(0,balance-Math.floor(limit*target/100));
  const rows=cards.map(c=>({label:c.label,amount:needed(c.balanceCents,c.limitCents)}))
    .filter(c=>c.amount>0).sort((a,b)=>b.amount-a.amount);
  return {
    rows,each:rows.reduce((sum,c)=>sum+c.amount,0),
    combined:needed(cards.reduce((sum,c)=>sum+c.balanceCents,0),cards.reduce((sum,c)=>sum+c.limitCents,0))
  };
}

function evidence(row,model) {
  // myFICO's $100 exclusion is for the ORIGINAL amount placed with a
  // third party. Neither a discounted settlement nor today's balance qualifies.
  const fico=['fico8','fico9','fico10'].includes(model);
  const vantage=['vantage3','vantage4'].includes(model);
  const lower=['Limited score relevance',2];
  const uncertain=['Effect uncertain',1];
  const stronger=['Higher potential',0];
  if(row.reported==='no')return [...lower,'You marked this absent from the report. Resolving it may still matter for the debt itself.'];
  if(row.reported!=='yes')return [...uncertain,'Check whether this account appears on the report you’re tracking.'];
  if(row.kind==='medical') {
    if(vantage)return [...lower,'VantageScore 3.0 and 4.0 exclude medical collections.'];
    return [...stronger,'A paid medical collection should come off U.S. bureau reports. Confirm the collector will report it paid.'];
  }
  if(row.kind!=='third')return [...uncertain,row.kind==='first'?
    'The original creditor may continue reporting a negative history after payoff.':'Check who owns this debt. Scoring rules vary by collector type.'];
  if(fico && !positive(row.originalCents))return [...uncertain,'The original amount is missing. It determines whether the small-collection exclusion applies.'];
  if(fico && row.originalCents<10000)return [...lower,models[model]+' ignores third-party collections originally under $100.'];
  if(model==='fico8')return [...uncertain,'FICO 8 can still count a paid collection. Check how the collector will report it.'];
  if(fico||vantage)return [...stronger,models[model]+' ignores a third-party collection reported as paid. Confirm the collector will report a zero balance.'];
  return [...uncertain,'The effect of settling a reported third-party collection depends on the scoring model.'];
}

function stage(row,today,{checking,bills=[],bank,now},bureau) {
  if(row.status==='resolved')return ['resolved','Resolved','Keep the confirmation and check the next report.'];
  if(row.status==='sent')return ['sent','Payment sent','Check for settlement with your bank and collector. Record the payment in Bills if needed.'];
  if(row.status==='disputed')return ['review','Disputed','Keep this out of the plan while the dispute is open.'];
  const name=normalize(row.label);
  const bill=bills.find(b=>b.creditAccountId===billKey(row.id)) || bills.find(b=>
    (!checking || !b.bankAccountId || b.bankAccountId===checking) && similar(name,normalize(b.label)));
  if(bill)return ['review','Check Bills','A bill may already cover this debt. Check for payment before counting it again.',bill.id];
  if(row.status!=='verified'||!row.written||!positive(row.balanceCents)||!positive(row.payoffCents))
    return ['review','Needs review','Verify who owns the debt, its age and the written amount to resolve it.'];
  if(row.bureau && row.bureau!==bureau && row.reported!=='unknown')
    return ['review','Report changed','Your latest score uses another bureau. Check this entry against that report.'];
  if(row.kind==='medical' && row.reported==='yes' && positive(row.originalCents) && row.originalCents<50000)
    return ['review','Check reporting','Medical collections initially under $500 generally should not appear. Check the report for a possible error.'];
  const verified=Date.parse(row.verifiedAt);
  const age=stamp(today)-stamp(row.date);
  // Membership and calendar dates come from the active household. The
  // instant check additionally invalidates old attestations across time zones.
  if(!(age>=0 && age<=30*DAY && Number.isFinite(verified) &&
      (now===undefined?verified>=stamp(today)-31*DAY && verified<stamp(today)+2*DAY:
        now-verified<=30*DAY && now>=verified-60000)))
    return ['review','Recheck payoff','Confirm the current written terms. Payoffs need a fresh check every 30 days.'];
  if(checking && bank?.transactions?.some(tx=>tx.accountId===checking && tx.amountCents>0 && !tx.transfer &&
      (tx.pending || stamp(tx.date)>=stamp(today)-30*DAY) && similar(name,normalize(tx.merchant))))
    return ['review','Possible payment','A recent checking debit has a similar name. Check for settlement before planning more.'];
}

// Sort by applicability of a known scoring rule, then the cost to resolve.
// No estimated future income, checking balance, or partial payments enter this schedule.
export function creditSummary(ledger,today,context={}) {
  const scores=[...(ledger?.scores||[])].sort((a,b)=>b.date.localeCompare(a.date));
  const score=scores[0]||null;
  const history=score && score.model!=='other' && score.bureau!=='other'?
    scores.filter(s=>s.model===score.model && s.bureau===score.bureau):score?[score]:[];
  const scoreLabel=score?models[score.model]+' · '+bureaus[score.bureau]:'No score added';
  const delta=history.length>=2?score.value-history[1].value:null;
  const cards=(ledger?.cards||[]).map(c=>({...c,percent:percent(c.balanceCents,c.limitCents)}))
    .sort((a,b)=>b.percent-a.percent||a.label.localeCompare(b.label));
  const balance=cards.reduce((sum,c)=>sum+c.balanceCents,0);
  const limit=cards.reduce((sum,c)=>sum+c.limitCents,0);
  const utilization=percent(balance,limit);
  const monthlyCents=positive(ledger?.monthlyCents)?ledger.monthlyCents:0;
  const groups={ranked:[],review:[],sent:[],resolved:[]};
  let outstanding=0;
  for(const row of ledger?.collections||[]) {
    const hold=stage(row,today,context,score?.bureau||'other');
    if(hold) {
      const [group,badge,reason,billId]=hold;
      groups[group].push({...row,badge,reason,billId});
    } else {
      const [badge,tier,reason]=evidence(row,score?.model);
      groups.ranked.push({...row,badge,tier,reason});
    }
    if(!['sent','resolved'].includes(row.status))outstanding+=row.balanceCents;
  }
  groups.ranked.sort((a,b)=>a.tier-b.tier||a.payoffCents-b.payoffCents||a.label.localeCompare(b.label,'en')||a.id.localeCompare(b.id));
  let total=0;
  for(const row of groups.ranked) {
    total+=row.payoffCents;
    row.months=monthlyCents?Math.ceil(total/monthlyCents):null;
    row.cumulative=total;
  }
  return {score,scoreLabel,delta,history,scores,cards,balance,limit,utilization,...groups,
    outstanding,total,monthlyCents,months:groups.ranked.at(-1)?.months??null};
}
