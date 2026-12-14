// Each connection belongs to a single household. These balances are simulated.
const fixtures = {
  steady: {
    cash: 482000, savings: 95000, investment: 245000,
    bills: [
      ['Housing', 115000, 0, 'essential', 'open', 'sandbox'],
      ['Internet service', 6800, 0, 'normal', 'open', 'sandbox'],
    ],
  },
  tight: {
    cash: 51000, savings: 18000, investment: 0,
    bills: [
      ['Electric service', 14200, 0, 'essential', 'open', 'sandbox'],
      ['Issued repair check', 19500, 1, 'normal', 'issued', 'sandbox'],
      ['Membership renewal', 18000, 6, 'normal', 'open', 'sandbox'],
    ],
  },
  variable: {
    cash: 227500, savings: 43000, investment: 120000,
    bills: [
      ['Equipment lease', 32000, 0, 'essential', 'open', 'sandbox'],
      ['Workspace rent', 78000, 3, 'essential', 'open', 'portal'],
      ['Mobile service', 5800, 6, 'normal', 'scheduled', 'sandbox'],
    ],
  },
};

export function connectSandbox(scenario, nowISO, day=nowISO.slice(0,10)) {
  const fixture = fixtures[scenario];
  if (!Object.hasOwn(fixtures, scenario)) throw new Error('Choose a sample household.');
  const observedAt = new Date(nowISO).toISOString();
  const accounts = [
    ['checking', 'Everyday checking', fixture.cash],
    ['savings', 'Reserve savings', fixture.savings],
  ].map(([kind, label, availableCents]) => ({
    id: crypto.randomUUID(), kind, label, availableCents, observedAt,
  }));
  const bills = fixture.bills.map(([label, amountCents, days, priority, status, provider]) => {
    const date = new Date(day);
    date.setUTCDate(date.getUTCDate() + days);
    return {id: crypto.randomUUID(), label, amountCents, dueDate: date.toISOString().slice(0,10),
      priority,status,provider,bankSource:'sample',bankAccountId:accounts[0].id,verified:true,reflected:false};
  });
  return {accounts, bills};
}

// The sandbox ledger is authoritative for simulated funds. A refresh re-observes
// its existing balances, including all earlier simulated debits.
export function refreshSandbox(accounts, nowISO) {
  const observedAt = new Date(nowISO).toISOString();
  return accounts.map(account => ({...account, observedAt}));
}
