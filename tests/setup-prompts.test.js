import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createSetupPrompts } from '../tools/setup.js';

function terminal(t, { term = 'xterm-256color' } = {}) {
  // Plain exec inherits TERM=dumb, which disables Node's readline editing even
  // when terminal:true is set. Model ANSI by default and exercise dumb mode
  // explicitly in the hidden-password regressions below.
  const previousTerm = process.env.TERM;
  process.env.TERM = term;
  const input = new PassThrough(), rawModes = [], chunks = [];
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = value => { input.isRaw = value; rawModes.push(value); return input; };
  const output = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk.toString('utf8')); done(); } });
  output.isTTY = true;
  output.columns = 80;
  t.after(() => {
    input.destroy(); output.destroy();
    if (previousTerm === undefined) delete process.env.TERM;
    else process.env.TERM = previousTerm;
  });
  return { input, output, rawModes, text: () => chunks.join(''), prompts: createSetupPrompts({ input, output }) };
}

async function type(input, value) {
  // Give confirm/choose time to create their next readline interface after a
  // rejected answer. This models distinct keystrokes instead of lost input.
  await nextTurn();
  input.write(value);
  await nextTurn();
}

test('setup prompts refuse non-interactive input or output before reading anything', () => {
  for (const [inputTTY, outputTTY] of [[false, true], [true, false], [false, false]]) {
    assert.throws(() => createSetupPrompts({ input: { isTTY: inputTTY }, output: { isTTY: outputTTY } }), /interactive terminal.*--check/);
  }
});

test('a pasted Unicode password with punctuation is returned intact and never echoed', { timeout: 3000 }, async t => {
  const tty = terminal(t), secret = 'pasted-密码-é-🔐-#=$-"-\'-`-\\';
  const pending = tty.prompts.password('Account password:');
  await type(tty.input, secret + '\r');
  assert.equal(await pending, secret);
  assert.equal(tty.text(), 'Account password: \n');
  assert.doesNotMatch(tty.text(), /pasted|密码|🔐/);
  assert.equal(tty.input.isRaw, false);
  assert.deepEqual(tty.rawModes, [true, false]);
  assert.equal(tty.input.listenerCount('keypress'), 0);
});

test('password backspace editing keeps both the typed and corrected values off the terminal', { timeout: 3000 }, async t => {
  const tty = terminal(t), pending = tty.prompts.password('Password:');
  await type(tty.input, 'secret-wrong');
  for (let index = 0; index < 5; index++) await type(tty.input, '\x7f');
  await type(tty.input, 'correct\r');
  assert.equal(await pending, 'secret-correct');
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
});

test('a TERM=dumb password treats backspace as editing rather than a literal credential character', { timeout: 3000 }, async t => {
  const tty = terminal(t, { term: 'dumb' }), pending = tty.prompts.password('Password:');
  await type(tty.input, 'synthetic-43');
  await type(tty.input, '\x7f');
  await type(tty.input, '2\r');
  const value = await pending;
  assert.equal(value, 'synthetic-42');
  assert.doesNotMatch(value, /[\x00-\x1f\x7f]/);
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
});

test('a TERM=dumb password ignores navigation/control input without saving terminal sequences', { timeout: 3000 }, async t => {
  const tty = terminal(t, { term: 'dumb' }), pending = tty.prompts.password('Password:');
  await type(tty.input, 'ab');
  await type(tty.input, '\x1b[A');
  await type(tty.input, '\x0c');
  await type(tty.input, 'c\r');
  const value = await pending;
  assert.equal(value, 'abc');
  assert.doesNotMatch(value, /[\x00-\x1f\x7f]/);
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
});

test('a TERM=dumb password backspace removes one displayed Unicode grapheme', { timeout: 3000 }, async t => {
  const tty = terminal(t, { term: 'dumb' }), pending = tty.prompts.password('Password:');
  await type(tty.input, 'secret-👩‍🔬');
  await type(tty.input, '\x08');
  await type(tty.input, '🔐\r');
  assert.equal(await pending, 'secret-🔐');
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
});

test('Ctrl-C cancels a password without leaking the partial input and restores terminal mode', { timeout: 3000 }, async t => {
  const tty = terminal(t), pending = tty.prompts.password('Password:');
  const rejected = assert.rejects(pending, error => error.code === 'SETUP_CANCELLED' && !error.message.includes('do-not-echo'));
  await type(tty.input, 'do-not-echo');
  await type(tty.input, '\x03');
  await rejected;
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
  assert.deepEqual(tty.rawModes, [true, false]);
  assert.equal(tty.input.listenerCount('keypress'), 0);
});

test('end of input cancels an unanswered prompt and releases its terminal mode', { timeout: 3000 }, async t => {
  const tty = terminal(t), pending = tty.prompts.password('Password:');
  const rejected = assert.rejects(pending, error => error.code === 'SETUP_CANCELLED');
  tty.input.end();
  await rejected;
  assert.equal(tty.text(), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
  assert.equal(tty.input.listenerCount('keypress'), 0);
});

test('ordinary questions remain visible and later password questions stay hidden', { timeout: 3000 }, async t => {
  const tty = terminal(t), email = tty.prompts.ask('Email:');
  await type(tty.input, 'person@example.invalid\r');
  assert.equal(await email, 'person@example.invalid');
  assert.match(tty.text(), /Email:.*person@example\.invalid/s);
  const beforePassword = tty.text(), password = tty.prompts.password('Password:');
  await type(tty.input, 'secret-second-question\r');
  assert.equal(await password, 'secret-second-question');
  assert.equal(tty.text().slice(beforePassword.length), 'Password: \n');
  assert.equal(tty.input.isRaw, false);
});

test('confirmation rejects invalid input, supports defaults and accepts explicit no', { timeout: 3000 }, async t => {
  const tty = terminal(t), answer = tty.prompts.confirm('Continue?', true);
  await type(tty.input, 'maybe\r');
  assert.match(tty.text(), /Enter y or n/);
  await type(tty.input, '\r');
  assert.equal(await answer, true);
  const no = tty.prompts.confirm('Replace?', true);
  await type(tty.input, 'NO\r');
  assert.equal(await no, false);
  const defaultNo = tty.prompts.confirm('Replace?', false);
  await type(tty.input, '\r');
  assert.equal(await defaultNo, false);
  assert.equal(tty.input.isRaw, false);
});

test('choice prompts reject non-numeric or out-of-range answers and return the selected value', { timeout: 3000 }, async t => {
  const tty = terminal(t), pending = tty.prompts.choose('Select an app:', [
    { label: 'First app', value: 'app-first' }, { label: 'Second app', value: 'app-second' },
  ]);
  for (const value of ['banana\r', '0\r', '3\r', '1.5\r']) await type(tty.input, value);
  await type(tty.input, '2\r');
  assert.equal(await pending, 'app-second');
  assert.match(tty.text(), /1\. First app/);
  assert.match(tty.text(), /2\. Second app/);
  assert.match(tty.text(), /Choose one of the listed numbers/);
  assert.equal(tty.input.isRaw, false);
});
