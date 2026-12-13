import {structuredReply} from './responses.mjs';
import { calculate, emptyAllocation } from './engine.mjs';

const fields = ['savingsCents', 'investingCents', 'funCents'];
const strictObject = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false
});
const schema = strictObject({
  pay: { type: 'array', items: { type: 'integer' } },
  savingsCents: { type: 'integer' }, investingCents: { type: 'integer' }, funCents: { type: 'integer' },
  reason: { type: 'string' }
});

function requestContext(state, base) {
  return {
    clock: base.checkedAt,
    availableCents: base.availableCents, committedCents: base.committedCents, shortfallCents: base.shortfallCents,
    maximumDiscretionaryCents: base.discretionaryCents, funAlreadyEarmarkedCents: base.funEarmarkedCents,
    goal: state.profile.goal, cushionCents: state.profile.cushionCents, essentialsCents: state.profile.essentialsCents,
    horizonDays: state.profile.horizonDays,
    allowSavings: state.mandate?.allowSavings !== false,
    allowInvesting: state.mandate?.allowInvesting !== false,
    allowFun: state.mandate?.allowFun !== false,
    savingsBalances: state.accounts.filter(a => a.kind === 'savings').map(a => ({
      asOf: a.observedAt, availableCents: a.availableCents
    })),
    bills: base.actions.map((a, index) => ({
      index, amountCents: a.amountCents, eligibleToPay: a.decision === 'pay', decision: a.decision,
      due: state.bills[index].dueDate, priority: state.bills[index].priority,
      status: state.bills[index].status, reflected: state.bills[index].reflected
    }))
  };
}

function hold(base) {
  const allocation = emptyAllocation();
  allocation.retainCents = base.discretionaryCents;
  return { ...base, status: 'hold', modelStatus: 'unavailable', allocation,
    issues: [...base.issues, 'A validated model decision is unavailable. Retry after refreshing checking.'],
    summary: 'The model did not produce a validated decision. Hold new payments and allocations.',
    actions: base.actions.map(a => a.decision === 'pay' ? { ...a, decision: 'hold', executionEligible: false,
      executionReason: 'A validated decision is required.', reason: 'Wait for a validated model decision.' } : a)
  };
}

function applyReply(result, proposal, mandate) {
  if (!proposal || typeof proposal !== 'object' ||
    Object.keys(proposal).sort().join() !== ['pay', 'reason', ...fields].sort().join() ||
    !Array.isArray(proposal.pay) || new Set(proposal.pay).size !== proposal.pay.length ||
    !proposal.pay.every(i => Number.isInteger(i) && result.actions[i]?.decision === 'pay') ||
    typeof proposal.reason !== 'string' || !proposal.reason.trim() || proposal.reason.length > 1200) {
    throw new Error('Invalid proposed payment or reason.');
  }
  const caps = [mandate?.allowSavings, mandate?.allowInvesting, mandate?.allowFun];
  for (const [i, key] of fields.entries()) {
    if (!Number.isSafeInteger(proposal[key]) || proposal[key] < 0 ||
      proposal[key] > result.discretionaryCents || (caps[i] === false && proposal[key] !== 0)) {
      throw new Error('Allocation exceeds authorized bounds.');
    }
  }
  const allocated = fields.reduce((n, key) => n + proposal[key], 0);
  if (!Number.isSafeInteger(allocated) || allocated > result.discretionaryCents) throw new Error('Insufficient surplus.');
  const selected = new Set(proposal.pay);
  const chosen = { ...result, engine: 'model', modelStatus: 'validated', modelReason: proposal.reason.trim(),
    actions: result.actions.map((a, i) => (a.decision === 'pay' && !selected.has(i)) ? { ...a, decision: 'hold',
      reason: 'The agent deferred this funded bill for this review.', executionEligible: false, executionReason: 'The agent deferred this payment.' } : a),
    allocation: { savingsCents: proposal.savingsCents, investingCents: proposal.investingCents,
      funCents: proposal.funCents, retainCents: result.discretionaryCents - allocated }
  };
  if (!selected.size && result.status === 'pay_bills') chosen.status = 'hold';
  chosen.summary = chosen.modelReason;
  return chosen;
}

const instructions = [
  'Recommend household cash-flow actions for a single pay period. The cash is in US cents.',
  'Choose which eligible bills should be paid now, using zero-based bill indexes. You can defer any of them.',
  'Consider timing, essential expenses, current savings reserves and goals. Recommend variable amounts for each permitted category.',
  'You can retain some or all cash. The total allocated must be no more than maximumDiscretionaryCents.',
  'Use only current available cash, never expected income. A stale or uncertain savings balance should be treated conservatively.',
  'Give a brief specific explanation of your choice. All actions are prospective. You cannot submit a payment or a trade.'
].join(' ');

export async function decide(state, nowISO = new Date().toISOString(), env = {}) {
  const base = calculate(state, nowISO);
  if (!env.OPENAI_API_KEY && !env.OPENAI_MODEL) return { ...base, modelStatus: 'not_configured' };
  if (!base.actions.some(a => a.decision === 'pay') && !base.discretionaryCents) {
    return { ...base, modelStatus: 'no_eligible_actions' };
  }
  if (!env.OPENAI_API_KEY) return hold(base);
  const clock = env.CLOCK || Date.now;
  const started = clock();
  try {
    const reply = await structuredReply(env, {name:'cashflow_decision', schema, instructions,
      input: requestContext(state, base)});
    // Bound the decision to an observation that stays fresh throughout the model call.
    // The executor must fetch the latest persisted data and recompute before payment.
    const finished = Date.parse(nowISO) + Math.max(0, clock() - started);
    const current = calculate(state, new Date(finished).toISOString());
    if (current.issues.length) return hold(current);
    return applyReply(current, reply, state.mandate);
  } catch {
    return hold(base);
  }
}
