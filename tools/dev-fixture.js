import { randomUUID } from 'node:crypto';
import { emptyModel } from '../packages/billing-v3/storage-schema.js';
import { executeWorkflow } from '../packages/billing-v3/workflow.js';
import { shiftMonth } from '../packages/billing-v3/billing-month.js';
import { developmentAccounts } from '../apps/client/src/development-accounts.js';

export const developmentIssuer = 'https://securetoken.google.com/coliving-local-development';
export const developmentClaims = account => ({ issuer: developmentIssuer, subject: `fictional-${account.id}`, email: account.email });

export function createDevelopmentModel(now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const month = today.slice(0, 7), previous = shiftMonth(month, -1);
  const range = value => ({ start: `${value}-01`, end: new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 0)).toISOString().slice(0, 10) });
  let model = emptyModel({ id: `local-${randomUUID()}`, revision: 0, primaryOwnerId: 'A', name: 'Local fictional household', currency: 'SGD', writesPaused: false,
    policies: { electricity: { method: 'room-max-days', roomSplits: { shared: { B: 1, C: 1 } } }, water: { method: 'person-days' }, gas: { method: 'person-days' }, refuse: { method: 'equal-rooms', roomSplits: { shared: { B: 1, C: 1 } } }, internet: { method: 'equal-people' } },
    roomNames: { owner: 'Owner room', shared: 'Shared room', former: 'Former room' }, entryPresets: [], checklistTemplate: ['internet'] });
  model.members = developmentAccounts.map(account => ({ id: account.id, name: account.name.split(' — ')[0], role: account.role, active: true, current: true, roomId: account.id === 'A' ? 'owner' : 'shared' }));
  model.members.push({ id: 'H', name: 'Harper — former resident', role: 'historical', active: false, current: false, roomId: 'former', tenancyEnd: range(previous).end });
  model.loginIdentities = developmentAccounts.map(account => ({ id: `development-${account.id}`, memberId: account.id, provider: 'firebase', ...developmentClaims(account), active: true }));
  model = executeWorkflow(model, 'A', { type: 'createInvoice', commandId: 'fictional-initial-invoice', expectedRevision: 0,
    invoice: { id: 'fictional-current-invoice', billingMonth: month, paidOn: today, bills: [{ id: 'fictional-current-internet', category: 'internet', amount: '30.00', taxBasis: 'inclusive', ...range(month), participantIds: ['A', 'B', 'C'] }] } }).state;

  const periodId = 'fictional-historical-period', invoiceId = 'fictional-historical-invoice';
  const roster = model.members.map(member => ({ id: member.id, name: member.name, roomId: member.roomId, roomName: model.household.roomNames[member.roomId] }));
  model.billingPeriods.unshift({ id: periodId, label: 'Fictional historical review', month: previous, ...range(previous), order: -1, status: 'historical-review', checklist: [],
    sourceEvidence: { kind: 'fictional-history', baseline: { roster, label: 'Fictional historical review', periodStart: range(previous).start, periodEnd: range(previous).end } } });
  model.invoices.push({ id: invoiceId, periodId, kind: 'imported', billingMonth: previous, amountCents: 14000, amountSource: 'provider', reviewed: false, roomSplits: { shared: { B: 1, C: 1 } } });
  for (const [position, [category, amount]] of Object.entries({ electricity: '50.00', water: '30.00', gas: '10.00', refuse: '10.00', internet: '40.00' }).entries()) {
    model.bills.push({ id: `fictional-history-${category}`, periodId, invoiceId, position, category, amount, multiplier: '1', ...range(previous), participantIds: roster.map(person => person.id), status: 'draft', attendanceMode: 'count', sourceKind: 'workbook', sourceEvidence: { kind: 'fictional-history' } });
  }
  model.attendance.push(...roster.map(person => ({ id: `fictional-count-${person.id}`, memberId: person.id, mode: 'count', periodId, ...range(previous), days: 15, status: 'review', sourceEvidence: { kind: 'fictional-count' } })));
  return model;
}
