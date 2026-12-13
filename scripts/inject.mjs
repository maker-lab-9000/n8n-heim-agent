// Inline lib/*.js into n8n Code nodes. Each lib is wrapped in its own function
// scope (helpers with the same name in two libs never collide); the exports of
// the requested libs become top-level consts of the Code node.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const LIB = path.join(ROOT, 'lib');
const REQ = /^const\s*\{([^}]*)\}\s*=\s*require\('\.\/([\w-]+)'\);\s*\/\/\s*@node-only\s*$/;
const EXP = /^module\.exports\s*=\s*\{([^}]*)\};\s*\/\/\s*@node-only\s*$/;

export function parseLib(name) {
  const file = path.join(LIB, name + '.js');
  if (!fs.existsSync(file)) throw new Error(`@lib ${name}: lib/${name}.js not found`);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const deps = [];
  let exports = null;
  const body = [];
  for (const line of lines) {
    const r = REQ.exec(line);
    if (r) { deps.push({ lib: r[2], names: r[1].split(',').map((s) => s.trim()).filter(Boolean) }); body.push(`const {${r[1]}} = __lib_${r[2].replace(/-/g, '_')};`); continue; }
    const e = EXP.exec(line);
    if (e) { exports = e[1].split(',').map((s) => s.trim()).filter(Boolean); body.push(`return { ${exports.join(', ')} };`); continue; }
    if (/@node-only/.test(line)) throw new Error(`lib/${name}.js: unrecognised @node-only line: ${line}`);
    if (/^'use strict';$/.test(line.trim())) continue;
    body.push(line);
  }
  if (!exports) throw new Error(`lib/${name}.js has no "module.exports = {...}; // @node-only" line`);
  return { name, deps, exports, body: body.join('\n') };
}

/** Topologically ordered libs needed for `names`. */
export function resolveLibs(names) {
  const order = [];
  const seen = new Map();
  const visit = (n, stack) => {
    if (seen.get(n) === 'done') return;
    if (seen.get(n) === 'visiting') throw new Error(`lib dependency cycle: ${stack.concat(n).join(' -> ')}`);
    seen.set(n, 'visiting');
    const lib = parseLib(n);
    for (const d of lib.deps) visit(d.lib, stack.concat(n));
    seen.set(n, 'done');
    order.push(lib);
  };
  for (const n of names) visit(n, []);
  return order;
}

export function renderLibs(names) {
  const libs = resolveLibs(names);
  const out = ['// ---- injected by scripts/build.mjs from lib/ (edit there, not here) ----', "'use strict';"];
  for (const l of libs) out.push(`const __lib_${l.name.replace(/-/g, '_')} = (function () {\n${l.body.trim()}\n})();`);
  const exported = new Map();
  for (const n of names) {
    const l = libs.find((x) => x.name === n);
    for (const e of l.exports) {
      if (exported.has(e) && exported.get(e) !== n) throw new Error(`@lib: "${e}" is exported by both ${exported.get(e)} and ${n}`);
      exported.set(e, n);
    }
    out.push(`const { ${l.exports.join(', ')} } = __lib_${n.replace(/-/g, '_')};`);
  }
  out.push('// ---- end of injected code ----');
  return out.join('\n');
}

const MARKER = /^[ \t]*\/\/\s*@lib\s+([\w,\s-]+)$/m;

/** Replace the "// @lib a, b" marker of a Code node's source. */
export function injectCode(src) {
  const m = MARKER.exec(src);
  if (!m) return src;
  const names = m[1].split(',').map((s) => s.trim()).filter(Boolean);
  const code = renderLibs(names);
  return src.replace(MARKER, () => code);
}
