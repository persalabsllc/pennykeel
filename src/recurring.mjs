// Occurrence identity follows its original billing month even after a customer edits its due date.
const MAX_BILLS = 500;
const DAY_MS = 86400000;

export class RecurringLimitError extends RangeError {
  constructor() {
    super('Monthly bills exceed the 500-bill limit. Pause a schedule or remove unused bills before adding more.');
  }
}

function dateValue(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso.startsWith('0000')) return NaN;
  const stamp = Date.parse(iso + 'T00:00:00.000Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === iso ? stamp : NaN;
}

export function householdDay(nowISO, zone) {
  if (typeof nowISO !== 'string' || !/T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(nowISO)) return null;
  const now = Date.parse(nowISO);
  if (!Number.isFinite(now)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    const fields = Object.fromEntries(parts.map(p => [p.type,p.value]));
    return fields.year.padStart(4,'0')+'-'+fields.month+'-'+fields.day;
  } catch { return null; }
}

function monthNumber(date) {
  return Number(date.slice(0,4)) * 12 + Number(date.slice(5,7)) - 1;
}

function dueForMonth(firstDueDate, n) {
  const year = Math.floor(n / 12), month = n % 12 + 1;
  // A constrained day in February never becomes the recurrence's anchor.
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31,leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31];
  const day = Math.min(Number(firstDueDate.slice(8,10)),days[month-1]);
  return String(year).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
}

function validTemplate(t) {
  return t && typeof t.id==='string' && t.id.length>0 && t.id.length<=90 &&
    typeof t.label==='string' && t.label.trim().length>0 && Number.isInteger(t.revision) && t.revision>=1 &&
    Number.isSafeInteger(t.amountCents) && t.amountCents>0 && t.amountCents<=1e11 &&
    Number.isFinite(dateValue(t.firstDueDate)) && ['essential','normal'].includes(t.priority) &&
    ['sandbox','portal'].includes(t.provider) && ['fixed','variable'].includes(t.amountMode) &&
    typeof t.verified==='boolean' && typeof t.enabled==='boolean';
}

const occurrenceId = (templateId, month) => 'rec:'+templateId+':'+month;
const duplicateKey = (label,date) => JSON.stringify([label.trim().toLowerCase(),date]);

// Check the complete schedule, including dates beyond the current register.
// A skipped or manually moved installment no longer occupies its original date.
export function conflictsWithSchedule(state,t,bill) {
  const month=bill.dueDate.slice(0,7);
  if (!t.enabled || (t.id===bill.templateId && bill.occurrenceMonth===month) ||
      bill.dueDate<t.firstDueDate || t.label.trim().toLowerCase()!==bill.label.trim().toLowerCase() ||
      dueForMonth(t.firstDueDate,monthNumber(bill.dueDate))!==bill.dueDate) return false;
  const id=occurrenceId(t.id,month);
  if (state.skippedRecurringIds?.includes(id) || state.receipts?.some(r=>r.billId===id)) return false;
  const existing=state.bills.find(b=>b.templateId===t.id && b.occurrenceMonth===month);
  return !existing || duplicateKey(existing.label,existing.dueDate)===duplicateKey(bill.label,bill.dueDate);
}

export function standingEligible(state, bill, nowISO=new Date().toISOString()) {
  const m = state?.mandate;
  if (!bill?.templateId || m?.enabled!==true || !Array.isArray(m.templateIds) ||
    !m.templateIds.includes(bill.templateId) || !Number.isSafeInteger(m.limitCents) ||
    !Number.isSafeInteger(bill.amountCents) || bill.amountCents>m.limitCents || bill.provider!=='sandbox' ||
    bill.status!=='open' || bill.verified!==true || bill.reflected!==false ||
    bill.manualOverride!==false || bill.requiresReview!==false) return false;
  const t = state.billTemplates?.find(row=>row.id===bill.templateId);
  if (!validTemplate(t) || !t.enabled || t.provider!=='sandbox' || t.amountMode!=='fixed' || !t.verified ||
    t.revision!==bill.templateRevision || m.templateRevisions?.[t.id]!==t.revision ||
    t.amountCents!==bill.amountCents || t.label!==bill.label || t.priority!==bill.priority) return false;
  const today = householdDay(nowISO,state.profile?.timeZone);
  const due = bill.dueDate;
  return !!today && Number.isFinite(dateValue(due)) && due>=today && due>=t.firstDueDate &&
    bill.occurrenceMonth===due.slice(0,7) && bill.id===occurrenceId(t.id,bill.occurrenceMonth) &&
    due===dueForMonth(t.firstDueDate,monthNumber(due)) &&
    !(state.skippedRecurringIds||[]).includes(bill.id);
}

export function materializeRecurring(state, nowISO=new Date().toISOString()) {
  const templates = state.billTemplates || [];
  if (!Array.isArray(templates)) throw new RangeError('Review the monthly bill definitions.');
  if (!templates.length) return { created:0, flagged:0 };
  const today = householdDay(nowISO,state.profile?.timeZone);
  const horizon = state.profile?.horizonDays;
  // A one-year payday can require three more calendar days of reserve estimates.
  if (!today || !Number.isInteger(horizon) || horizon<1 || horizon>368) {
    throw new RangeError('Check the planning horizon, time zone and clock before expanding monthly bills.');
  }
  if (templates.length>MAX_BILLS || !templates.every(validTemplate) ||
    new Set(templates.map(t=>t.id)).size!==templates.length || !Array.isArray(state.bills)) {
    throw new RangeError('Review the monthly bill definitions.');
  }
  const end = new Date(dateValue(today)+horizon*DAY_MS).toISOString().slice(0,10);
  if (!Number.isFinite(dateValue(end))) throw new RangeError('The planning date is outside the supported range.');
  let flagged = 0, created = 0;
  const staleIds = new Set();
  // A previously projected occurrence may be past due when an offline agent next runs.
  // Existing pending, issued, manually reviewed and settled records retain their exact state.
  const output = state.bills.map(b=>{
    if (b.templateId && !b.manualOverride && b.status==='open' && !b.reflected && b.dueDate<today
      && (!b.requiresReview || b.verified)) {
      flagged++;
      staleIds.add(b.id);
      return {...b,verified:false,requiresReview:true};
    }
    return b;
  });
  const ids = new Set([...output.map(b=>b.id), ...(state.skippedRecurringIds||[]), ...(state.receipts||[]).map(r=>r.billId)]);
  for (const b of output) {
    if (b.templateId && b.occurrenceMonth) ids.add(occurrenceId(b.templateId,b.occurrenceMonth));
  }
  const byLabel = new Set(output.map(b=>duplicateKey(b.label,b.dueDate)));
  for (const t of templates) {
    if (!t.enabled) continue;
    const first = monthNumber(t.firstDueDate);
    const last = monthNumber(end);
    for (let n=first;n<=last;n++) {
      const dueDate=dueForMonth(t.firstDueDate,n);
      if (dueDate>end) break;
      const month=dueDate.slice(0,7);
      const id=occurrenceId(t.id,month);
      const key=duplicateKey(t.label,dueDate);
      if (ids.has(id) || byLabel.has(key)) continue;
      if (output.length>=MAX_BILLS) throw new RecurringLimitError();
      const requiresReview=dueDate<today || t.amountMode==='variable' || !t.verified;
      output.push({id,templateId:t.id,templateRevision:t.revision,occurrenceMonth:month,
        manualOverride:false,requiresReview,label:t.label,amountCents:t.amountCents,dueDate,
        bankSource:t.bankSource,bankAccountId:t.bankAccountId,bankMerchant:t.bankMerchant,creditAccountId:t.creditAccountId,
        priority:t.priority,provider:t.provider,status:'open',reflected:false,verified:!requiresReview});
      ids.add(id);byLabel.add(key);created++;
    }
  }
  if (created || flagged) {
    state.bills=output;
    if (staleIds.size && Array.isArray(state.mandate?.billIds)) {
      state.mandate.billIds=state.mandate.billIds.filter(id=>!staleIds.has(id));
    }
  }
  return {created,flagged};
}
