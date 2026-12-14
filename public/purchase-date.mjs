// Extract calendar terms before reading the price. All relative dates use the
// first local day of the plan, independent of the browser's clock or time zone.
const months='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const weekdays='sunday monday tuesday wednesday thursday friday saturday'.split(' ');
const relative=/\b(?:(?:(?:this|next|last) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in (?:\d{1,3}|a|one|two|three|four) (?:days?|weeks?))\b/gi;
const terms=/\b(?:day after tomorrow|tomorrow|today|tonight|(?:this|next) month|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(?:\/(?:\d{4}|\d{2}))?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?!\s+(?:i|we)\b)|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;
const invalid=()=>({error:'Which purchase date should I use? Please give one month and day, like January 15.'});
const iso=(y,m,d)=>new Date(Date.UTC(y,m-1,d)).toISOString().slice(0,10);
const pad=n=>String(n).padStart(2,'0');
const ordinals='first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth'.split(' ');
ordinals.push(...ordinals.slice(0,9).map(word=>'twenty '+word),'thirtieth','thirty first');
const rangeAfter=/^\s*(?:[-–—/]|or|to|through|and)\s*(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b(?![.,]\d)/i;

// An ordinal can sit inside a sentence. Remove only the calendar phrase, so
// a price or deposit in the same message is still available to the caller.
function dayInMonth(raw,period,today,allowBare) {
  const words=raw.toLowerCase().trim()
    .replace(/^(?:(?:i was thinking|i meant|how about|what about|actually|no|maybe|probably|let['’]s try|on|by|around|about|the)[,\s]+)+/,'')
    .replace(/(?:\s+(?:instead|please|would work|works|sounds good))?[.!?]*$/,'').replaceAll('-',' ');
  const spelled=ordinals.indexOf(words)+1;
  const bare=allowBare && (raw.match(/^\s*(?:on\s+)?(?:the\s+)?(\d{1,2})(?:\s+(?:instead|please))?\s*[.!?]?\s*$/i) ||
    /\bthe\s+\d/i.test(raw) && words.match(/^(\d{1,2})$/));
  const answers=[...raw.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi)];
  if(!bare && !answers.length && !spelled) return null;
  if(answers.length>1 || !/^\d{4}-\d\d$/.test(period)) return invalid();
  const answer=answers[0];
  const date=period+'-'+pad(spelled || Number((bare||answer)[1]));
  const [y,m,d]=date.split('-').map(Number);
  if(iso(y,m,d)!==date || date<today) return invalid();
  if(!answer) return {date,text:''};
  const before=raw.slice(0,answer.index), after=raw.slice(answer.index+answer[0].length);
  if(/\$\s*$|\d[.,]$|\b\d{1,2}\s*(?:[-–—/]|or|to|through|and)\s*(?:the\s+)?$/i.test(before) ||
    rangeAfter.test(after)) return invalid();
  const text=(before.replace(/\b(?:(?:on|by|for|around|about)\s+(?:the\s+)?|the\s+)$/i,'')+' '+after)
    .replace(/\s+/g,' ').replace(/\s+([?.!,])/g,'$1').trim();
  return {date,text:/^\d{1,2}(?:st|nd|rd|th)$/.test(words)?'':text};
}

export function parsePurchaseDate(raw,today,pendingMonth) {
  const hits=[...raw.matchAll(terms),...raw.matchAll(relative)];
  // Interpret bare digits as a day only when answering a month clarification.
  const answer=!hits.length && pendingMonth && dayInMonth(raw,pendingMonth,today,true);
  if(!hits.length && !answer) {
    const unclear=/\b(?:\d{1,2}(?:st|nd|rd|th)|(?:this|next|last) (?:week|weekend|year)|in (?:\d+|\w+) (?:days?|weeks?|months?|years?)|next payday)\b/i;
    return unclear.test(raw)?invalid():null;
  }
  if(hits.length>1 || !/^\d{4}-\d\d-\d\d$/.test(today)) return invalid();
  const [year,month,day]=today.split('-').map(Number);
  if(iso(year,month,day)!==today) return invalid();
  if(answer) return answer;
  const term=hits[0][0].toLowerCase();
  let start=hits[0].index, end=start+term.length;
  const before=raw.slice(0,start), after=raw.slice(end);
  const clean=()=> (raw.slice(0,start).replace(/\b(?:on|by|in|for)\s+$/i,'')+' '+raw.slice(end))
    .replace(/\s+/g,' ').replace(/\s+([?.!,])/g,'$1').trim();
  if(/^(today|tonight|tomorrow|day after tomorrow)$/.test(term))
    return {date:iso(year,month,day+(term==='tomorrow'?1:term==='day after tomorrow'?2:0)),text:clean()};
  if(/ month$/.test(term)) {
    const period=iso(year,month+(term==='next month'?1:0),1).slice(0,7), text=clean();
    return dayInMonth(text,period,today,false) || {month:period,text};
  }
  const target=weekdays.indexOf(term.split(' ').at(-1));
  if(target!==-1) {
    if(term.startsWith('last '))return invalid();
    const weekday=new Date(today+'T00:00:00Z').getUTCDay();
    const ahead=(target-weekday+7)%7 || (term.startsWith('next ')?7:0);
    return {date:iso(year,month,day+ahead),text:clean()};
  }
  if(term.startsWith('in ')) {
    const [,n,unit]=term.split(' ');
    const count=Number(n)||({a:1,one:1,two:2,three:3,four:4})[n];
    if(!count) return invalid();
    return {date:iso(year,month,day+count*(unit.startsWith('week')?7:1)),text:clean()};
  }

  let y,m,d;
  if(/^\d/.test(term)) {
    if(/\$\s*$|\d[.,]$/.test(before) || /^[/\d-]|^\.\d/.test(after)) return invalid();
    if(term.includes('-')) [y,m,d]=term.split('-').map(Number);
    else {
      const [mm,dd,yy]=term.split('/');
      m=Number(mm); d=Number(dd);
      if(yy) y=Number(yy)+(yy.length===2?2000:0);
    }
  } else {
    m=months.indexOf(term.slice(0,3))+1;
    if(/\b(?:mid|early|late)[ -]*$/i.test(before))
      return {error:'Which day in '+term[0].toUpperCase()+term.slice(1)+' should I check for the purchase?'};
    // A named month can follow an ordinal ("15th of January") or precede
    // a day and optional year. Leave currency and decimal amounts untouched.
    const ordinal=before.match(/\b(\d{1,2})(?:st|nd|rd|th)(?:\s+of)?\s+$/i);
    const suffix=after.match(/^\.?(?:\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\b(?!\.\d|,\d{1,3}\b))?(?:(?:,\s*|\s+)(\d{4})\b(?![.,]\d))?/i);
    if(ordinal && suffix[1]) return invalid();
    if(ordinal) start-=ordinal[0].length;
    end+=suffix[0].length;
    if(ordinal || suffix[1]) d=Number(ordinal?.[1]??suffix[1]);
    if(suffix[2]) y=Number(suffix[2]);
  }
  // A missing year means the next occurrence. An explicit past date stays past.
  y??=year+Number(m<month || (m===month && d<day));
  const period=y+'-'+pad(m);
  const date=period+'-'+pad(d??1);
  if(iso(y,m,d??1)!==date || rangeAfter.test(raw.slice(end))) return invalid();
  if(period<today.slice(0,7) || (d!=null && date<today))
    return {error:'That date has already passed. Which upcoming date should I check?'};
  const text=clean();
  if(d==null)return dayInMonth(text,period,today,false) || {month:period,text};
  if(/\b\d{1,2}(?:st|nd|rd|th)\b/i.test(text))return invalid();
  return {date,text};
}
