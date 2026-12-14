// A duration is a what-if, never permission to move cash. Keep only the
// user's inputs in chat context. Recompute any plan values on every answer.
import {roadmapData} from './roadmap.mjs';
import {purchaseAmount} from './purchase.mjs';

const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:0,maximumFractionDigits:2});
const usd=n=>dollars.format(n/100);
const months=n=>n+' '+(n===1?'month':'months');
const startQuestion=/\b(?:how long|how (?:many|much) (?:months?|time|years?)|how soon|when (?:can|could|will|would)|months? (?:to|until))\b/i;
const savings=/\b(?:sav(?:e|ed|ings?)|put (?:away|aside)|set aside|build (?:up )?(?:a |my )?reserve|emergency fund|nest egg)\b/i;
const rateAfter=/^(?:(?:a|each|every|per|\/)\s*(?:month|mo)|monthly)\b/i;
const rateBefore=/\b(?:monthly|per month|a month|each month|every month)(?: is| of| at)?$/i;
const savedBefore=/\b(?:already (?:have|saved|put away|set aside)|starting (?:with|at|from)|start (?:with|at|from)|currently have|i have|we have|i['’]ve saved|we['’]ve saved|so far i have|saved so far|have saved|my savings (?:are|is))(?: about| roughly)?$/i;
const positive=n=>Number.isSafeInteger(n) && n>0;
const explain=/^(?:what are you assuming|what is that based on|show (?:me )?(?:the )?math|how did you (?:get|calculate) that|explain|why)[?.! ]*$/i;

function inputs(raw,prior) {
  const text=raw.trim().replaceAll('’',"'");
  const opening=startQuestion.test(text) && savings.test(text);
  if(/\b(?:paycheck|paid|owe|spend|afford|buy|pay|send|move|transfer|withdraw|balance in checking|salary|bills?|loan|credit|debt|mortgage|rent|interest|apr|weekly|biweekly|daily|per week|a week|every week|each week|a day|every day|per day)\b/i.test(text) ||
     !opening && /\b(?:income|payroll)\b/i.test(text))return;
  if(!opening && !prior)return;
  if(prior && (explain.test(text) || /^(?:what about |compare )?(?:other |different )?(?:monthly )?(?:amounts|rates|examples)[?.! ]*$/i.test(text)))
    return explain.test(text)?{...prior}:{target:prior.target,start:prior.start};
  if(prior && /^(?:(?:i|we) (?:have |saved ))?(?:zero|none|nothing|not a cent)(?: saved| yet| so far)*[.! ]*$/i.test(text))
    return {...prior,start:0};
  if(prior && /^(?:what about |what if (?:i|we) (?:do it )?in |how about |in )?(\d{1,3}) months?[?.! ]*$/i.test(text)){
    const count=Number(text.match(/\d+/)[0]);
    if(count)return {...prior,deadline:count,rate:undefined};
  }
  const bare=prior && prior.start==null && /^(?:about |around |just )?\$?\d[\d,.]*k?[.! ]*$/i.test(text);
  if(!opening && !(bare || savedBefore.test(text.split(/[$\d]/)[0].trim()) || savings.test(text) ||
    rateAfter.test(text.replace(/.*\d\s*/,'')) || /\b(?:start(?:ing)? (?:with|at)|already have|each month|monthly|per month)\b/i.test(text)))return;
  const money=[...text.matchAll(/\$?\s*\d[\d,.]*\d[kK]?\b|\$?\s*\d[kK]?\b/g)];
  if(!money.length || money.length>3 || /[%/€£]|[-−]\s*\$?\d|\b(?:thousand|million|hundred|between|or|instead of)\b/i.test(text.replace(/\/\s*(?:month|mo)\b/gi,'')))return;
  const fields={};
  for(const m of money) {
    const left=text.slice(0,m.index).trim();
    const right=text.slice(m.index+m[0].length).trim().replace(/^[.,](?:\s+|$)/,'');
    const literal=m[0].trim().replace(/^\$\s*/,'').replace(/^(\d+)k$/i,(_,digits)=>digits+'000');
    const cents=purchaseAmount(literal) || (/^0(?:\.00?)?$/.test(literal)?0:null);
    if(cents===null || cents>1e10 || /^[\d.,%]|^(?:months?|days?|years?|weeks?|more|extra|additional|per week|per day)\b/i.test(right.replace(/[.,]$/,'')))return;
    let field;
    if(rateAfter.test(right) || rateBefore.test(left))field='rate';
    else if(bare || (!opening || /\b(?:already|starting|currently)\b/i.test(left)) && savedBefore.test(left) || /^already saved\b/i.test(right) ||
      !opening && /^(?:saved|set aside|put away)\b/i.test(right))field='start';
    else if(opening || /\b(?:goal|target|aiming for)\b/i.test(left))field='target';
    else return;
    if(Object.hasOwn(fields,field))return;
    fields[field]=cents;
  }
  const result={...(fields.target===undefined?prior:{}),...fields};
  if(fields.rate!==undefined)delete result.deadline;
  return positive(result.target)?result:null;
}

export function isTimeline(raw,prior) {
  return !!inputs(raw,prior);
}

export function savingsTime(raw,c,previous,held) {
  const input=inputs(raw,previous);
  if(!input)return;
  return calculateTimeline(input,c,held);
}

export function calculateTimeline(input,c,held) {
  const data=held || c.waiting || c.bankError?null:roadmapData(c);
  const usable=data?.ready && !data.overcommitted;
  const reserve=usable?data.reserveCents:null;
  const start=input.start??reserve??0;
  const left=Math.max(0,input.target-start);
  const target=usd(input.target);
  const base=input.start!=null?'Starting with '+usd(start):
    reserve!=null?'Counting '+usd(start)+' in savings outside your other goals':'Starting from zero';
  const note=held?'These examples use no bank balance or expected pay.':
    reserve==null && input.start==null?'I don’t have a verified savings starting point. These are examples.':
    'This assumes steady monthly deposits, with no withdrawals or interest.';
  const answer={context:{timeline:input},next:[],note};
  if(!left)return {...answer,text:base+', you’ve already reached '+target+'.'};
  if(input.deadline)return {...answer,text:base+', you’d need to save '+usd(Math.ceil(left/input.deadline))+
    ' each month to reach '+target+' in '+months(input.deadline)+'.',next:['half','otherTime']};
  const rate=input.rate??(usable?data.monthlyPaceCents:null);
  if(rate===0)return {...answer,text:base+', you still need '+usd(left)+'. Without new savings there’s no finish date.',next:['half','year']};
  if(positive(rate)){
    const n=Math.ceil(left/rate);
    const reason=input.rate==null?' That pace comes from testing 90 days of expenses with a smaller, late paycheck. It can change.':'';
    return {...answer,text:base+', you’d reach '+target+' in '+months(n)+' at '+usd(rate)+' a month.'+reason,
      parts:[['Still to save',left],['Final deposit',left-(n-1)*rate]],next:['year','otherTime']};
  }
  // These are illustration amounts, independent of checking, a one-off
  // allocation, or payroll estimates. Use smaller examples for small goals.
  const rates=left<100000?[12,6,3].map(n=>Math.ceil(left/n)):[25000,50000,100000];
  const unique=[...new Set(rates)];
  const text=base+', you could reach '+target+' in '+months(Math.ceil(left/rates[1]))+' by saving '+usd(rates[1])+
    ' a month.'+(input.start==null && reserve==null?' How much have you already set aside?':'');
  return {...answer,text,monthlyExamples:true,note:held?note:'Example rates only. Check your budget before setting money aside.',
    parts:unique.map(n=>[months(Math.ceil(left/n)),n]),
    next:left<100000?['year','otherTime']:['half','year']};
}
