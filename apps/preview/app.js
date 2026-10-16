import { calculateExcelCompatible } from '/engine.js';
import { example } from '/example.js';

const input = structuredClone(example);
const names = { electricity: 'Electricity', water: 'Water', gas: 'Gas', refuse: 'Refuse', internet: 'Internet' };
const roomNames = ['Master room', 'Room B', 'Room C'];
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
function field(parent, label, value, update, days = false) {
  const wrapper = element('label', label);
  const control = element('input');
  control.value = value;
  control.type = 'text';
  control.inputMode = days ? 'numeric' : 'decimal';
  control.autocomplete = 'off';
  control.addEventListener('input', () => {
    update(days ? (/^\d+$/.test(control.value) ? Number(control.value) : NaN) : control.value);
    render();
  });
  wrapper.append(control);
  parent.append(wrapper);
}
for (const [key, bill] of Object.entries(input.bills)) {
  const row = element('div'); row.className = 'bill-row';
  field(row, `${names[key]} amount`, bill.amount, value => { bill.amount = value; });
  field(row, `${names[key]} multiplier`, bill.multiplier, value => { bill.multiplier = value; });
  document.querySelector('#bills').append(row);
}
input.rooms.forEach((room, index) => {
  room.residents.forEach((resident, i) => field(document.querySelector('#attendance'),
    `${roomNames[index]} — resident ${i + 1} days`, resident.days, value => { resident.days = value; }, true));
});
function render() {
  const target = document.querySelector('#results');
  target.replaceChildren();
  try {
    const result = calculateExcelCompatible(input);
    const table = element('table');
    table.append(element('caption', 'All amounts use the currency of your inputs'));
    const head = element('tr');
    for (const text of ['Room', 'Utilities', 'Internet', 'Total']) {
      const cell = element('th', text); cell.scope = 'col'; head.append(cell);
    }
    const thead = element('thead'); thead.append(head); table.append(thead);
    const body = element('tbody');
    result.rooms.forEach((room, i) => {
      const row = element('tr');
      const label = element('th', roomNames[i]); label.scope = 'row'; row.append(label);
      for (const key of ['utilities', 'internet', 'total']) row.append(element('td', room[key].display));
      body.append(row);
    });
    table.append(body); target.append(table);
    const total = element('p', `Household total: ${result.total.display}`); total.className = 'total'; target.append(total);
    target.append(element('p', `Person-days: ${result.personDays} · Room-days: ${result.roomDays}`));
    const warning = element('p', result.warnings[0]); warning.className = 'notice'; target.append(warning);
  } catch (error) {
    const message = element('p', error.message); message.className = 'error'; message.setAttribute('role', 'alert'); target.append(message);
  }
}
document.querySelector('#calculator').addEventListener('submit', event => { event.preventDefault(); render(); });
render();