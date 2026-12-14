import {icon} from './mobile.mjs';
import {creditDay,creditSummary,models,bureaus,payoffRoom,cardTargets} from './credit-plan.mjs';

const full={month:'short',day:'numeric',year:'numeric'};
const plural=(n,unit)=>n+' '+unit+(n===1?'':'s');
const asPercent=n=>n===0?'0%':n+'%';
const sourceLink=(url,name)=>`<a target="_blank" rel="noopener noreferrer" href="${url}">${name}</a>`;
const sources=`<div class="cr-sources">
  ${sourceLink('https://www.myfico.com/credit-education/faq/negative-reasons/collections-affect-credit','FICO rules')}
  ${sourceLink('https://www.vantagescore.com/consumers/consumer-faqs/','VantageScore')}
  ${sourceLink('https://www.consumerfinance.gov/ask-cfpb/how-do-i-negotiate-a-settlement-with-a-debt-collector-en-1447/','CFPB settlement guide')}
</div>`;
const chart=points=>{
  if(points.length<2)return '';
  const series=points.slice(0,12).reverse();
  const values=series.map(p=>p.value), dates=series.map(p=>Date.parse(p.date));
  const least=Math.min(...values), range=Math.max(30,Math.max(...values)-least);
  const xy=values.map((v,i)=>[5+214*(dates[i]-dates[0])/(dates.at(-1)-dates[0]),67-56*(v-least)/range]);
  const d='M'+xy.map(([x,y])=>x.toFixed(1)+' '+y.toFixed(1)).join(' L');
  return `<svg class="cr-graph" viewBox="0 0 224 80" aria-hidden="true">
    <defs><linearGradient id="cr-fade" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#69f6ea" stop-opacity=".44"/><stop offset="1" stop-color="#8bf6fa" stop-opacity="0"/></linearGradient></defs>
    <path d="${d} V80 H5 Z" fill="url(#cr-fade)"/>
    <path d="${d}" fill="none" stroke="#8cfff6" stroke-width="3" stroke-linejoin="round"/>
    ${xy.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="${i===xy.length-1?4.5:2.4}" fill="white"/>`).join('')}</svg>`;
};
function scoreCard(s,{when,esc,edit}) {
  const {score,delta,history}=s;
  const more=delta===null?'Compare the same model and bureau over time.':
    (delta===0?'No change':(delta>0?'+':'')+delta+(Math.abs(delta)===1?' point':' points'))+' since '+when(history[1].date,full);
  return `<section class="cr-hero"><div class="cr-between"><h2>Credit score</h2>${edit('score','Add score')}</div>
    ${score?`<div class="cr-reading"><div><strong>${score.value}</strong><p>${esc(more)}</p></div>${chart(history)}</div>
        <p class="cr-byline">${esc(s.scoreLabel)} · ${when(score.date,full)}</p>`:
      `<strong class="cr-lead">Track your progress</strong><p>Enter a score from a statement or credit app. PennyKeel doesn’t pull a credit report.</p>`}
  </section>`;
}
function scoreHistory(s,{when,esc,edit}) {
  if(!s.score)return '';
  return `<details class="cr-panel cr-fold"><summary>Score history <span>${s.scores.length}</span></summary>
    <p class="cr-hint">The chart compares up to 12 scores from the latest model and bureau. Unknown sources are kept separate.</p>
    ${s.scores.map(r=>`<div class="cr-row"><div><b>${r.value} · ${when(r.date,full)}</b><small>${esc(models[r.model])} · ${esc(bureaus[r.bureau])}</small></div>
      ${edit('score','Edit',r.id,'Edit score from '+when(r.date,full)+' '+models[r.model]+' '+bureaus[r.bureau])}</div>`).join('')}</details>`;
}
export function targetResult(cards,target,{esc,usd}) {
  if(target==='')return '';
  const amounts=cardTargets(cards,Number(target));
  if(!amounts)return '<p>Use a whole percentage from 0 to 100.</p>';
  if(!amounts.rows.length)return '<p>Every card you entered is already at or below that target.</p>';
  return `<p>For the combined rate, balances would need to drop by <b>${usd(amounts.combined)}</b> in total.</p>
    <p>To bring each card to ${Number(target)}% or less, the total reduction would be <b>${usd(amounts.each)}</b>.</p>
    ${amounts.rows.map(r=>`<div class="cr-between"><span>${esc(r.label)}</span><b>${usd(r.amount)}</b></div>`).join('')}`;
}
function cardList(s,{esc,usd,when,edit}) {
  const {cards,balance,limit,utilization}=s;
  return `<section class="cr-panel"><div class="cr-between"><h2>Card utilization</h2>${edit('card','Add card')}</div>
    ${cards.length?`<div class="cr-use"><strong>${asPercent(utilization)}</strong><span>${usd(balance)} of ${usd(limit)}</span></div>
      <div class="cr-meter"><i style="width:${Math.min(utilization,100)}%"></i></div>
      <p class="cr-hint">Combined balances and limits for the cards you entered. Collections are separate.</p>
      ${cards.map(r=>`<div class="cr-row"><div><b>${esc(r.label)} · ${asPercent(r.percent)}</b><small>${usd(r.balanceCents)} of ${usd(r.limitCents)} · ${when(r.date,full)}</small></div>
        ${edit('card','Edit',r.id,'Edit '+r.label)}</div>`).join('')}
      <details class="cr-fold cr-target"><summary>Try a utilization target</summary>
        <label class="cr-between">Target utilization (%)<input id="cr-percent" type="number" inputmode="numeric" min="0" max="100" step="1" placeholder="0–100"></label>
        <div id="cr-reductions" aria-live="polite"></div>
        <p class="cr-hint">Uses your entered balances and limits. This estimate doesn’t predict points or change your budget.</p>
      </details>`:
      '<p>Enter each card’s balance and limit to see how much of your available credit you’re using.</p>'}
  </section>`;
}
function collectionLink(s,{nav,usd,esc}) {
  const count=s.ranked.length+s.review.length+s.sent.length+s.resolved.length;
  return `<section class="cr-panel cr-link"><div class="cr-between"><h2>Collections</h2>${icon('next',19)}</div>
    ${count?`<div class="cr-use"><strong>${usd(s.total)}</strong><span>in the payoff plan</span></div>
      <p>${s.ranked.length} ranked · ${s.review.length} to review · ${s.sent.length} sent · ${s.resolved.length} resolved</p>
      ${s.ranked.length?`<p class="cr-em">First in line · ${esc(s.ranked[0].label)} · ${usd(s.ranked[0].payoffCents)}</p>`:''}`:
      '<p>Separate collections from active accounts. Compare written payoffs and see which ones could matter most for your score.</p>'}
    ${nav('collections',count?'View payoff plan':'Open collections','cr-stretch')}
  </section>`;
}
function nextSteps(s,c,{nav,esc,action}) {
  const {plan,ready}=c, top=s.cards[0];
  const due=plan?.actions?.filter(a=>a.dueDate<=c.today && !a.inFlight && !['paid'].includes(a.decision))||[];
  const bills=due.length?plural(due.length,'bill')+' due or overdue. Check the status of each payment.':
    'Keep current accounts on time. Add each statement minimum and due date to Bills.';
  const card=top?.balanceCents?`${esc(top.label)} uses the most of its limit at ${asPercent(top.percent)}. Lower reported balances can help without carrying interest.`:
    'You don’t have to carry a card balance to build credit.';
  const first=!ready?'Check your cash plan before taking on another payment.':plan.shortfallCents?
    'Cover the cash shortfall before setting money aside for collections.':bills;
  return `<section class="cr-panel cr-steps"><h2>Ways to improve</h2>
    <div>${icon('calendar',20)}<p>${first} ${!ready||plan.shortfallCents?nav('details','Check plan'):nav('bills','See bills')}</p></div>
    <div>${icon('card',20)}<p>${card}</p></div>
    <div>${icon('review',20)}<p>Check your reports for errors before you plan a payoff. ${sourceLink('https://www.annualcreditreport.com/','Get free reports')}</p></div>
    ${action('ask','How can I improve my credit score?','cr-question')}
    </section>`;
}
function explanation(s,{esc}) {
  return `<details class="cr-panel cr-fold"><summary>How the order works</summary>
    <p>${s.score?'Using your latest entry, '+esc(s.scoreLabel)+'.':'Add your score model in Credit to apply its rules.'} Your lender may use a different score.</p>
    <p>Reported debts with a clear scoring rule for paid accounts come first. Uncertain cases follow, then items the model may already ignore. Within each group, smaller written payoffs come first.</p>
    <p>Only verified amounts to settle a whole debt enter the timeline. Each month’s unused amount rolls forward. No fees or interest are added. Check the terms again before paying.</p>
    <p>Paying a collection can raise, lower or leave a score unchanged. A paid account may stay on a report.</p>${sources}
  </details>`;
}
function collectionRow(row,i,{usd,esc,when,edit,action},allowDraft) {
  const ranked=i!==null;
  const amount=ranked?row.payoffCents:row.balanceCents;
  return `<article class="cr-item">
    <div class="cr-row">${ranked?`<span class="cr-index">${i+1}</span>`:''}
      <div><h3>${esc(row.label)}</h3><small>${esc(row.badge)}</small></div>
      <div class="cr-cost"><b>${usd(amount)}</b><small>${ranked?(row.months?'Month '+row.months:'Written payoff'):'Balance'}</small></div>
    </div>
    <p>${esc(row.reason)}</p>
    <div class="cr-between cr-item-foot">
      <small>${ranked?'Balance '+usd(row.balanceCents)+' · ':''}${when(row.date,full)}</small>
      <div>${row.billId?action('bill','Check bill','quiet','data-id="'+esc(row.billId)+'"'):''}
      ${i===0&&allowDraft?action('ledger-bill','Plan in Bills','quiet','data-id="'+esc(row.id)+'"'):''}
      ${edit('collection',ranked?'Update':'Review',row.id,'Review '+row.label)}</div>
    </div>
  </article>`;
}
function payoff(s,c,ui) {
  const {usd,edit,nav,action,esc}=ui;
  const {ranked,monthlyCents,months,total,review,sent,resolved}=s;
  const hasItems=ranked.length+review.length+sent.length+resolved.length>0;
  const funded=c.ready && !c.plan.shortfallCents && !c.plan.goalFunding?.gapCents;
  const room=funded?payoffRoom(c.plan):0;
  const canDraft=funded && ranked.length>0 && ranked[0].payoffCents<=room;
  const short=funded && ranked.length && !canDraft?
    '<p class="cr-warning">The first payoff needs '+usd(ranked[0].payoffCents-room)+' more than your plan can spare today. Keep it in the timeline for now.</p>':'';
  const other=(title,rows,opened)=>rows.length?`<details class="cr-panel cr-fold" ${opened?'open':''}>
    <summary>${title}<span>${rows.length}</span></summary>${rows.map(r=>collectionRow(r,null,ui,false)).join('')}</details>`:'';
  const progress=monthlyCents?usd(monthlyCents)+' / month':'Choose a monthly amount';
  return `<div class="cr-layout">
    <div class="cr-column">
      <section class="cr-hero">
        <div class="cr-between"><h2>Verified payoffs</h2>${edit('pace',monthlyCents?'Edit pace':'Set pace')}</div>
        <div class="cr-reading"><div><strong>${usd(total)}</strong><p>${progress}</p></div></div>
        <div class="cr-byline">${months?plural(months,'month')+' to cover '+plural(ranked.length,'payoff'):plural(ranked.length,'payoff')+' in order'} · ${resolved.length} resolved</div>
      </section>
      <section class="cr-panel cr-order"><div class="cr-between"><h2>Payoff order</h2>${edit('collection','Add collection')}</div>
        ${ranked.length?`<p class="cr-hint">${s.score?esc(s.scoreLabel):'Model unknown'} · Potential impact first, then lowest payoff. No score change is guaranteed.</p>
          ${short}${ranked.map((r,i)=>collectionRow(r,i,ui,canDraft)).join('')}`:
          `<p>${hasItems?'No eligible payoffs right now. Check the entries below.':'Add a collection to check it against the model you track. Keep disputed or unverified accounts outside the payoff order.'}</p>`}
      </section>
      ${explanation(s,ui)}
    </div>
    <div class="cr-column">
      <section class="cr-panel cr-advice"><h2>Before you pay</h2>
        <p>${!c.ready?'Spending guidance is on hold. Check your cash plan first.':!funded?'Your plan has a funding gap. Cover it before setting money aside.':'Cover bills, minimums, essentials and your cushion first.'}</p>
        <p>This timeline assumes you can set aside the monthly amount. It doesn’t reserve money. Add a bill only when you’ve confirmed terms and a due date.</p>
        ${nav('budget','Review budget')}${action('ask','Which collection should I pay off first?','cr-question')}</section>
      ${other('Needs review',review,true)}${other('Payments sent',sent,true)}${other('Resolved',resolved,false)}
    </div>
  </div>`;
}
export function creditView(c,ui) {
  const {state,credit,collections}=c;
  const {ledger,planning}=state;
  const {action,nav,esc}=ui;
  const practice=planning.source!=='live';
  const title=collections?'Collections':'Credit';
  const edit=(kind,label,id='',name='')=>action('ledger-edit',label,'cr-edit',
    'data-kind="'+kind+'" data-id="'+esc(id)+'"'+(name?' aria-label="'+esc(name)+'"':''));
  const tools={...ui,edit};
  const head=`<div class="cr-top"><h1>${title}</h1>${collections?nav('credit','Back to Credit'):nav('collections','Collections →')}</div>`;
  if(!ledger)return head+`<section class="panel"><h2>Start a credit plan</h2>
     <p>Confirm your checking plan to keep score history, card balances and collections together. Sample and sandbox plans use fictional data only.</p>
     ${nav('accounts','Open accounts','btn')}${practice?nav('monitor','Explore sample credit'):''}</section>`;
  const today=creditDay(state);
  const s=creditSummary(ledger,today,{checking:planning.primaryAccountId,bills:c.bills,bank:c.bank,now:Date.now()});
  const has=ledger.scores.length||ledger.cards.length||ledger.collections.length||ledger.monthlyCents;
  const demo=planning.source==='sample' && !has;
  const alert=credit?.connected && c.plan?.creditHoldReasons?.length;
  return `<div class="cr-page">${head}
    <div class="cr-mode">${practice?'Practice only · Use fictional entries':'Entered by you · No bureau connection'}
      ${demo?action('ledger-example','Load example','smallbtn secondary'):''}</div>
    ${alert?`<section class="cr-warning">${esc(c.plan.creditHoldReasons[0])} ${nav('monitor','Review sample report')}</section>`:''}
    ${collections?payoff(s,c,tools):`<div class="cr-layout">
      <div class="cr-column">${scoreCard(s,tools)}${scoreHistory(s,tools)}${collectionLink(s,tools)}</div>
      <div class="cr-column">${cardList(s,tools)}${nextSteps(s,{...c,today},tools)}</div>
    </div>`}
    <details class="cr-panel cr-fold cr-info"><summary>Data &amp; sources</summary>
      <p>${practice?'Use made-up numbers in this practice plan. The fictional report monitor is separate from these entries.':
        'Credit entries are encrypted with this private bank review. Erasing the review removes them. Access ends with the review. Your budget download excludes these entries.'}</p>
      <p>Use nicknames only. Removing an entry leaves bills you saved separately in place.</p>
      ${sources}${sourceLink('https://www.consumerfinance.gov/ask-cfpb/how-do-i-get-and-keep-a-good-credit-score-en-318/','CFPB credit guidance')}
      ${has?action('ledger-clear','Clear tracker','quiet danger'):''}
    </details>
    ${!collections && practice?nav('monitor',credit?.connected?'Open sample report & alerts':'Explore sample credit monitor','quiet cr-monitor'):''}
  </div>`;
}
