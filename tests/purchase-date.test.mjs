import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePurchaseDate} from '../public/purchase-date.mjs';

const parse=(s,date='2026-12-13')=>parsePurchaseDate(s,date);

test('a purchase can specify a price and a date across New Year',()=>{
  const question='I meant can i buy an $800 fishtank january 15th';
  assert.deepEqual(parse(question),{date:'2027-01-15',text:'I meant can i buy an $800 fishtank'});
  assert.deepEqual(parse('can I spend $800 in january?'),{month:'2027-01',text:'can I spend $800?'});
  assert.match(parse('Can i afford to buy a new $800 paycheck in mid january?').error,/day in January/);
  assert.match(parse('Mid-January').error,/day in January/);
});

test('dates, ordinals and calendar years are removed before parsing currency',()=>{
  for(const when of ['January 15','Jan. 15th','15th of January','Jan the 15th','Jan 15, 2027','January 15th 2027','Jan 15th,2027',
    '01/15/2027','1/15/27','1/15','2027-01-15']) {
    assert.deepEqual(parse('Can I buy it for $1,200.55 on '+when),
      {date:'2027-01-15',text:'Can I buy it for $1,200.55'},when);
  }
  assert.deepEqual(parse('January 2027 spend $15.50'),{month:'2027-01',text:'spend $15.50'});
  assert.equal(parse('January 15.50').text,'15.50');
  assert.equal(parse('Can I spend $15 January?').text,'Can I spend $15?');
  assert.equal(parse('December').month,'2026-12');
  assert.equal(parse('December 13th').date,'2026-12-13');
  assert.equal(parse('December 12th').date,'2027-12-12');
  assert.equal(parse('Sept. 1st').date,'2027-09-01');
  assert.equal(parse('Feb 29, 2028').date,'2028-02-29');
});

test('relative day and month references use only the household calendar',()=>{
  for(const term of ['today','tonight']) assert.equal(parse(term).date,'2026-12-13');
  assert.equal(parse('tomorrow','2026-12-31').date,'2027-01-01');
  assert.equal(parse('day after tomorrow','2027-03-13').date,'2027-03-15');
  assert.equal(parse('this month').month,'2026-12');
  assert.equal(parse('next month').month,'2027-01');
  assert.equal(parse('tomorrow','2028-02-28').date,'2028-02-29');
  assert.deepEqual(parse('Can I spend $800 in 2 weeks?'),{date:'2026-12-27',text:'Can I spend $800?'});
  assert.equal(parse('in two weeks','2026-12-30').date,'2027-01-13');
  assert.equal(parse('in 7 days','2027-03-08').date,'2027-03-15');
  assert.equal(parse('in a week').date,'2026-12-20');
  assert.equal(parse('Next Friday').date,'2026-12-18');
  assert.equal(parse('next Friday','2026-12-25').date,'2027-01-01');
  for(const timing of ['next week','this weekend','in 3 months','next year','in 0 days','tomorrow or next Friday'])
    assert.ok(parse('Can I spend $800 '+timing)?.error,timing);
});

test('standalone day replies use the pending month, with strict limits on inferring a date from a price',()=>{
  const follow=(q,month='2027-01')=>parsePurchaseDate(q,'2026-12-13',month);
  for(const q of ['the 15th','15th','the 15th instead','15','on the 15th?','15 please!'])
    assert.deepEqual(follow(q),{date:'2027-01-15',text:''},q);
  for(const q of ['$15','15.00','Can I spend 15?','What about $15 instead?','150'])
    assert.equal(follow(q),null,q);
  assert.equal(parse('15'),null);
  assert.ok(parse('the 15th').error);
  assert.ok(follow('31','2027-02').error);
  assert.ok(follow('12','2026-12').error);
  assert.ok(follow('0').error);
  assert.ok(follow('7','unknown').error);
  assert.deepEqual(follow('Feb 2'),{date:'2027-02-02',text:''});
});

test('conversational date answers and corrections carry the selected month across New Year',()=>{
  const {month}=parse('Next month, will I be able to afford an $800 aquarium?');
  const follow=q=>parsePurchaseDate(q,'2026-12-13',month);
  for(const q of ['I was thinking around the 15th','I was thinking around the 15','Maybe the 15th?',
    'Around the fifteenth','How about the 15th instead?', 'Actually, on the 15th please!'])
    assert.deepEqual(follow(q),{date:'2027-01-15',text:''},q);
  assert.equal(follow('No, I meant the 16th').date,'2027-01-16');
  assert.equal(follow('Actually the twenty-first').date,'2027-01-21');
  assert.equal(follow('Change that to February 12th').date,'2027-02-12');
  assert.deepEqual(parse('Can I buy an $800 aquarium on the 15th next month?'),
    {date:'2027-01-15',text:'Can I buy an $800 aquarium?'});
  assert.deepEqual(follow('By the 15th I should have an additional 6500 in income deposits'),
    {date:'2027-01-15',text:'I should have an additional 6500 in income deposits'});
  assert.deepEqual(follow('By January 15th I should have an additional 6500 in income deposits'),
    {date:'2027-01-15',text:'I should have an additional 6500 in income deposits'});
  assert.deepEqual(follow('January 15 and 6,500 in deposits'),{date:'2027-01-15',text:'and 6,500 in deposits'});
  assert.deepEqual(follow('I expect $1,240.50 on the 15th'),{date:'2027-01-15',text:'I expect $1,240.50'});
});

test('day clarification avoids ambiguous ranges, conflicting months and bare prices',()=>{
  const follow=q=>parsePurchaseDate(q,'2026-12-13','2027-01');
  for(const q of ['the 15th or the 16th','15th-20','between the 14th and 17','15 to 18th',
    'Jan 15th or the 16th','January 15 or the 16','around the 32nd','January 15th or February 15th'])
    assert.ok(follow(q)?.error,q);
  for(const q of ['I was thinking around 15','about $15','I meant 15.50','6500','I expect 6500 in deposits',
    'I was thinking $15 instead','about 15 dollars','the $15 one'])assert.equal(follow(q),null,q);
  assert.deepEqual(parse('Can I spend 15 next month?'),{month:'2027-01',text:'Can I spend 15?'});
});

test('ambiguous, invalid and explicitly past dates require a clarification',()=>{
  for(const when of ['Jan 0','Feb 30','Feb 29, 2027','02/29/27','13/15','2027-02-30','01/15/7',
    'January 15 to 18','Jan 15th or 16th','01/15 or 1/20','on the 15th','tomorrow or January',
    '$1/15','1.25/31','January 2026','December 12, 2026','2025-05-12']) {
    assert.ok(parse('Can I buy it for $800 '+when)?.error,when);
  }
  assert.ok(parse('January 15','2026-13-01').error);
});

test('normal dollar amounts, decimals and undated questions remain unchanged',()=>{
  for(const q of ['May I spend $15.00?', 'Can I spend $800?', 'And $25.50 instead?', '$1,800.55', 'Try $45/$60', 'gas and groceries?'])
    assert.equal(parse(q),null,q);
});
