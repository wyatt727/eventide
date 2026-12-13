// Eventide expression language: a small, safe parser and evaluator (no eval).
//
//   numbers 12, 3.5   strings "text" or 'text'   operators + - * / % ^ ( )
//   comparisons = != <> < <= > >=   logic and / or / not (also && || !)
//   function calls Name(arg, ...) such as X("Player"), Random(10), Value("Player", "A")
//   constants PI, true, false
// "+" joins text when either side is a string.

export class ExprError extends Error {
  constructor(message, pos = -1) {
    super(message);
    this.name = 'ExprError';
    this.pos = pos;
  }
}

const OPS = ['<=', '>=', '!=', '<>', '==', '&&', '||', '+', '-', '*', '/', '%', '^', '(', ')', ',', '=', '<', '>', '!'];

export function tokenize(src) {
  const toks = [];
  let i = 0;
  const s = String(src ?? '');
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if ((c >= '0' && c <= '9') || (c === '.' && s[i + 1] >= '0' && s[i + 1] <= '9')) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j++;
      if (s[j] === 'e' || s[j] === 'E') {
        let k = j + 1;
        if (s[k] === '+' || s[k] === '-') k++;
        if (/[0-9]/.test(s[k] || '')) { j = k; while (j < s.length && /[0-9]/.test(s[j])) j++; }
      }
      const text = s.slice(i, j);
      const v = Number(text);
      if (Number.isNaN(v)) throw new ExprError(`Bad number "${text}"`, i);
      toks.push({ k: 'num', v, pos: i });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let out = '';
      while (j < s.length && s[j] !== c) {
        if (s[j] === '\\' && j + 1 < s.length) { j++; out += s[j] === 'n' ? '\n' : s[j]; } else out += s[j];
        j++;
      }
      if (j >= s.length) throw new ExprError('Text is missing its closing quote', i);
      toks.push({ k: 'str', v: out, pos: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_$.]/.test(s[j])) j++;
      toks.push({ k: 'id', v: s.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const op = OPS.find((o) => s.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected character "${c}"`, i);
    toks.push({ k: 'op', v: op, pos: i });
    i += op.length;
  }
  toks.push({ k: 'eof', pos: s.length });
  return toks;
}

const BIN_PREC = {
  or: 1, '||': 1,
  and: 2, '&&': 2,
  '=': 3, '==': 3, '!=': 3, '<>': 3, '<': 3, '<=': 3, '>': 3, '>=': 3,
  '+': 4, '-': 4,
  '*': 5, '/': 5, '%': 5, mod: 5,
  '^': 6,
};

export function parse(src) {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const opOf = (t) => {
    if (t.k === 'op') return t.v;
    if (t.k === 'id') {
      const l = t.v.toLowerCase();
      if (l === 'and' || l === 'or' || l === 'mod') return l;
    }
    return null;
  };
  function expect(v) {
    const t = next();
    if (t.k !== 'op' || t.v !== v) throw new ExprError(`Expected "${v}"`, t.pos);
  }
  function primary() {
    const t = next();
    if (t.k === 'num') return { t: 'num', v: t.v };
    if (t.k === 'str') return { t: 'str', v: t.v };
    if (t.k === 'op' && t.v === '(') {
      const e = expr(0);
      expect(')');
      return e;
    }
    if (t.k === 'op' && (t.v === '-' || t.v === '+' || t.v === '!')) {
      return { t: 'un', op: t.v, a: unary() };
    }
    if (t.k === 'id') {
      const lower = t.v.toLowerCase();
      if (lower === 'not') return { t: 'un', op: '!', a: unary() };
      if (peek().k === 'op' && peek().v === '(') {
        next();
        const args = [];
        if (!(peek().k === 'op' && peek().v === ')')) {
          args.push(expr(0));
          while (peek().k === 'op' && peek().v === ',') { next(); args.push(expr(0)); }
        }
        expect(')');
        return { t: 'call', name: t.v, args, pos: t.pos };
      }
      return { t: 'id', name: t.v, pos: t.pos };
    }
    if (t.k === 'eof') throw new ExprError('The expression ended too early', t.pos);
    throw new ExprError(`Unexpected "${t.v}"`, t.pos);
  }
  function unary() {
    return primary();
  }
  function expr(minPrec) {
    let left = unary();
    for (;;) {
      const op = opOf(peek());
      const prec = op ? BIN_PREC[op] : undefined;
      if (prec === undefined || prec < minPrec || prec === 0) break;
      next();
      const right = op === '^' ? expr(prec) : expr(prec + 1);
      left = { t: 'bin', op, a: left, b: right };
    }
    return left;
  }
  if (toks.length === 1) return { t: 'num', v: 0 };
  const ast = expr(1);
  if (peek().k !== 'eof') throw new ExprError(`Unexpected "${peek().v}"`, peek().pos);
  return ast;
}

const cache = new Map();
export function compile(src) {
  const key = String(src ?? '');
  let ast = cache.get(key);
  if (!ast) {
    ast = parse(key);
    if (cache.size > 5000) cache.clear();
    cache.set(key, ast);
  }
  return ast;
}

const truthy = (v) => (typeof v === 'string' ? v.length > 0 : !!v);

function binop(op, a, b) {
  switch (op) {
    case '+': return typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b === 0 ? 0 : a / b;
    case '%': case 'mod': return b === 0 ? 0 : a % b;
    case '^': return Math.pow(a, b);
    case '=': case '==': return a == b ? 1 : 0; // eslint-disable-line eqeqeq
    case '!=': case '<>': return a != b ? 1 : 0; // eslint-disable-line eqeqeq
    case '<': return a < b ? 1 : 0;
    case '<=': return a <= b ? 1 : 0;
    case '>': return a > b ? 1 : 0;
    case '>=': return a >= b ? 1 : 0;
    default: throw new ExprError(`Unknown operator ${op}`);
  }
}

/**
 * Evaluate an AST. `env.call(name, args)` resolves functions, `env.ident(name)` resolves bare names.
 */
export function evaluate(ast, env) {
  switch (ast.t) {
    case 'num': return ast.v;
    case 'str': return ast.v;
    case 'un': {
      const v = evaluate(ast.a, env);
      if (ast.op === '-') return -toNum(v);
      if (ast.op === '+') return toNum(v);
      return truthy(v) ? 0 : 1;
    }
    case 'bin': {
      if (ast.op === 'and' || ast.op === '&&') return truthy(evaluate(ast.a, env)) && truthy(evaluate(ast.b, env)) ? 1 : 0;
      if (ast.op === 'or' || ast.op === '||') return truthy(evaluate(ast.a, env)) || truthy(evaluate(ast.b, env)) ? 1 : 0;
      const a = evaluate(ast.a, env);
      const b = evaluate(ast.b, env);
      if (ast.op === '+' || ast.op === '=' || ast.op === '==' || ast.op === '!=' || ast.op === '<>') return binop(ast.op, a, b);
      if (typeof a === 'string' && typeof b === 'string' && /[<>]/.test(ast.op)) return binop(ast.op, a, b);
      return binop(ast.op, toNum(a), toNum(b));
    }
    case 'call': {
      const args = ast.args.map((x) => evaluate(x, env));
      return env.call(ast.name, args, ast);
    }
    case 'id': return env.ident(ast.name, ast);
    default: throw new ExprError('Bad expression');
  }
}

export function toNum(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}

/** Check an expression for syntax errors. Returns null when fine, or {message, pos}. */
export function checkSyntax(src) {
  try {
    parse(src);
    return null;
  } catch (e) {
    return { message: e.message, pos: e.pos };
  }
}

/** Collect the function names an expression calls (used by the editor to flag unknown functions). */
export function calledFunctions(src) {
  const out = new Set();
  const walk = (n) => {
    if (!n) return;
    if (n.t === 'call') { out.add(n.name); n.args.forEach(walk); }
    if (n.t === 'bin') { walk(n.a); walk(n.b); }
    if (n.t === 'un') walk(n.a);
  };
  walk(parse(src));
  return [...out];
}
