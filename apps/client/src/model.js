import { calculateExcelCompatible } from '../../../packages/calculation/index.js';
import { example } from '../../../tests/fixtures/excel-example.js';

export function createDraft() {
  const draft = JSON.parse(JSON.stringify(example));
  draft.rooms.forEach(room => room.residents.forEach(person => { person.days = String(person.days); }));
  return draft;
}
export function preview(draft) {
  try {
    const input = { ...draft, rooms: draft.rooms.map(room => ({ ...room,
      residents: room.residents.map(person => ({ ...person,
        days: /^\d+$/.test(String(person.days)) ? Number(person.days) : NaN })) })) };
    return { result: calculateExcelCompatible(input), error: '' };
  } catch (error) { return { result: null, error: error.message }; }
}