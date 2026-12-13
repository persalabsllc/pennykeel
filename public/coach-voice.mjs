// Only PennyKeel pairs verified figures with personal details. Neither the
// chosen name nor any user-written notes are part of the model input.
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const date=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const usd=n=>money.format(n/100);
const day=d=>date.format(new Date(d+'T12:00:00Z'));

export function address(personal,text) {
  const {tone='casual',nickname:name}=personal||{};
  if(tone==='direct' && !name) return text;
  const who=tone==='warm'?(name?'Hi '+name:'Hi'):tone==='direct'?name:'Hey '+(name||'bro');
  return who+', '+text[0].toLowerCase()+text.slice(1);
}

export function paycheckBrief(p,personal,focus='today') {
  const early=p.beforePayCents<0, low=p.lowBalanceCents<p.cushionCents, gap=p.marginCents<0;
  const tight=low || gap;
  const from=p.source==='history'?'Past checks suggest':'You’re expecting';
  const payday=from+' about '+usd(p.incomeCents)+' on '+day(p.date)+'.';
  if(focus==='payday') {
    const arrival=p.stressDate>p.followingDate?
      'That’s past '+day(p.followingDate)+', so this test counts no pay.':
      'That would leave checking '+(p.stressMarginCents?usd(Math.abs(p.stressMarginCents))+' '+(p.stressMarginCents<0?'below':'above'):'at')+' the cushion by '+day(p.followingDate)+'.';
    return address(personal,payday)+' What if only '+usd(p.stressIncomeCents)+' lands on '+day(p.stressDate)+'? '+arrival+
      ' The lowest projected balance would be '+usd(p.stressLowCents)+' on '+day(p.stressLowDate)+'.';
  }
  const lead=personal?.tone==='direct'?payday:early?'Let’s get you through payday first. '+payday:
    tight?'This one looks tight. '+payday:payday;
  const costs='From now through '+day(p.followingDate)+', we’re planning for '+usd(p.billsCents)+' in bills'+
    (p.gasCents==null?' and '+usd(p.essentialsCents)+' in living costs.':
      ', '+usd(p.gasCents)+' for gas and '+usd(p.groceriesCents)+' for groceries'+
      (p.otherCents?' plus '+usd(p.otherCents)+' for other essentials.':'.'));
  const result=early?'Before that check lands, checking could come up '+usd(-p.beforePayCents)+' short.':
    gap?'Even if it lands on time, we’d finish '+usd(-p.marginCents)+' short of your cushion.':
    low?'Even with that check, we could dip below your cushion on '+day(p.lowDate)+'.':
    'If it lands on time, we’d finish '+(p.marginCents?usd(p.marginCents)+' above':'right at')+' your cushion.';
  const warning=!tight && p.stressMarginCents<0 ? ' A smaller, late check could put us below it.' : '';
  return address(personal,lead)+' '+costs+' '+result+warning;
}
