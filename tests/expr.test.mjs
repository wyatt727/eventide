import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, evaluate, checkSyntax, calledFunctions } from '../src/runtime/expr.js';
import { makeProject, addObject, place, run, steps } from './helpers.mjs';

const env = {
  call: (name, args) => {
    if (name === 'Add') return args[0] + args[1];
    throw new Error('unknown ' + name);
  },
  ident: (n) => {
    if (n === 'PI') return Math.PI;
    throw new Error('unknown ' + n);
  },
};
const ev = (s) => evaluate(parse(s), env);

test('arithmetic and precedence', () => {
  assert.equal(ev('1 + 2 * 3'), 7);
  assert.equal(ev('(1 + 2) * 3'), 9);
  assert.equal(ev('2 ^ 3 ^ 2'), 512); // right associative
  assert.equal(ev('-2 ^ 2'), 4); // unary binds tighter in this language
  assert.equal(ev('10 % 4'), 2);
  assert.equal(ev('10 mod 4'), 2);
  assert.equal(ev('7 / 0'), 0); // division by zero is 0, never Infinity
  assert.equal(ev('1.5e2'), 150);
});

test('text joins with +, comparisons give 1/0, logic', () => {
  assert.equal(ev('"Score: " + 10'), 'Score: 10');
  assert.equal(ev("'a' + 'b'"), 'ab');
  assert.equal(ev('3 > 2'), 1);
  assert.equal(ev('3 <> 3'), 0);
  assert.equal(ev('1 = 1 and 2 = 3'), 0);
  assert.equal(ev('1 = 1 or 2 = 3'), 1);
  assert.equal(ev('not 0'), 1);
  assert.equal(ev('"a" = "a"'), 1);
});

test('function calls and identifiers', () => {
  assert.equal(ev('Add(2, 3) * 2'), 10);
  assert.ok(Math.abs(ev('PI') - Math.PI) < 1e-12);
  assert.deepEqual(calledFunctions('X("P") + Random(Y("Q"))').sort(), ['Random', 'X', 'Y']);
});

test('syntax errors are reported with a position', () => {
  assert.equal(checkSyntax('1 + 2'), null);
  const e = checkSyntax('1 + * 2');
  assert.ok(e && e.message);
  assert.ok(checkSyntax('"open'));
  assert.ok(checkSyntax('Foo(1, 2'));
});

test('runtime functions: objects, globals, random range, text', () => {
  const p = makeProject();
  const hero = addObject(p, 'active', 'Hero', { values: { A: 7 } });
  hero.valueNames = { B: 'Health' };
  hero.values.B = 3;
  place(p, hero, 100, 50);
  p.globals.values = [{ name: 'Score', value: 12 }];
  const rt = run(p);
  steps(rt, 1);
  assert.equal(rt.num('X("Hero") + Y("Hero")'), 150);
  assert.equal(rt.num('Value("Hero", "A")'), 7);
  assert.equal(rt.num('Value("Hero", "Health")'), 3);
  assert.equal(rt.num('Global("Score") * 2'), 24);
  assert.equal(rt.num('Score + 1'), 13); // bare global name
  assert.equal(rt.num('Count("Hero")'), 1);
  assert.equal(rt.num('Width("Hero")'), 32);
  assert.equal(rt.str('"Lives: " + Str(3)'), 'Lives: 3');
  assert.equal(rt.str('Upper(Mid("eventide", 0, 5))'), 'EVENT');
  assert.equal(rt.num('Max(1, 9, 4)'), 9);
  assert.equal(rt.num('Timer'), rt.time);
  for (let i = 0; i < 200; i++) {
    const r = rt.num('RandomRange(3, 5)');
    assert.ok(r >= 3 && r <= 5 && Number.isInteger(r));
  }
  // Broken expressions report once and evaluate to 0.
  assert.equal(rt.num('Nope(1)'), 0);
  assert.equal(rt.num('Nope(1)'), 0);
  assert.equal(rt.logs.filter(([l]) => l === 'error').length, 1);
});
