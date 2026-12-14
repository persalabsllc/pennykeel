// Shared by the advisory cap and the browser's read-only scenario explorer.
// Use calendar days, never elapsed local hours across a DST transition.
const DAY=86_400_000;
const stamp=day=>Date.parse(day+'T00:00:00Z');
const iso=ms=>new Date(ms).toISOString().slice(0,10);
const periods={weekly:7,biweekly:14,semimonthly:15,monthly:30};

export function assumptions(calendar) {
  const {pattern,nextPayday}=calendar;
  // An early deposit might already be in available cash. Ask for a new
  // assumption instead of immediately counting it a second time.
  const early=!!calendar.confirmPayday || (!!pattern && stamp(nextPayday)-stamp(pattern.lastDate)<periods[pattern.cadence]*DAY*.6);
  if((pattern?.nextDate && pattern.nextDate!==nextPayday) || calendar.incomeHold)
    return {amountCents:0,cadence:'once',early};
  return {amountCents:early?0:pattern?.amountCents??0,cadence:pattern?.cadence??'once',early};
}

function payday({nextPayday:first,pattern},cadence,index) {
  if(index===0) return first;
  if(cadence==='once') return null;
  // Use both observed anchors (including clipped month ends) everywhere a
  // detected schedule applies. The fallback is for hypothetical frequencies.
  if(pattern?.nextDate===first && pattern.cadence===cadence && pattern.payDates?.[0]===first)
    return pattern.payDates[index]??null;
  if(cadence==='weekly'||cadence==='biweekly')
    return iso(stamp(first)+periods[cadence]*index*DAY);
  const [year,month,anchor]=first.split('-').map(Number);
  const twice=cadence==='semimonthly';
  const m=month-1+(twice?Math.floor((index+Number(anchor>15))/2):index);
  const last=new Date(Date.UTC(year,m+1,0)).getUTCDate();
  // Keep the original monthly anchor after February. A twice-monthly
  // projection alternates two dates, e.g. the 1st/16th or 15th/month end.
  const monthEnd=anchor===new Date(Date.UTC(year,month,0)).getUTCDate();
  let ordinal=monthEnd?last:anchor;
  if(twice && index%2) ordinal=monthEnd?15:anchor>15?Math.min(15,anchor-15):anchor===15?last:anchor+15;
  return iso(Date.UTC(year,m,Math.min(ordinal,last)));
}

export function simulate(calendar,{amountCents,cadence,scenario='expected',purchaseCents=0,purchaseDate}) {
  if(![amountCents,purchaseCents].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e11) ||
    !(cadence==='once'||Object.hasOwn(periods,cadence)) ||
    !['expected','stress','missed','none'].includes(scenario)) throw new RangeError('Check the forecast inputs.');
  const {days,openingCents,cushionCents,delayDays}=calendar;
  // The calendar starts on the household's date, which can differ from the
  // browser's date. Reject out-of-range dates instead of charging today.
  const purchaseIndex=purchaseDate===undefined?0:days.findIndex(d=>d.date===purchaseDate);
  if(purchaseIndex<0) throw new RangeError('Choose a purchase date within the forecast.');
  const credits=new Map();
  if(scenario!=='none' && amountCents) {
    for(let i=0;i<days.length;i++) {
      const date=payday(calendar,cadence,i);
      if(!date||date>days.at(-1).date) break;
      if(!i && scenario==='missed') continue;
      const stress=!i && scenario==='stress';
      const arrival=stress?iso(stamp(date)+delayDays*DAY):date;
      credits.set(arrival,stress?Math.floor(amountCents*3/4):amountCents);
    }
  }
  let balance=openingCents;
  const series=days.map((day,i)=>{
    // A debit can post before payroll on the same date.
    const purchase=i===purchaseIndex?purchaseCents:0;
    const lowCents=balance-day.billsCents-day.essentialsCents-purchase;
    const payCents=credits.get(day.date)??0;
    balance=lowCents+payCents;
    return {...day,...(purchase?{purchaseCents:purchase}:{}),lowCents,payCents,closingCents:balance};
  });
  const low=series.reduce((a,b)=>a.lowCents<=b.lowCents?a:b);
  const breach=series.find(d=>d.lowCents<cushionCents);
  return {series,low,breach,headroomCents:low.lowCents-cushionCents,closingCents:balance};
}
