// 连线白名单（安全监测）：工具启动技能脚本时用 `node --import netguard.mjs` 预先载入。
// 技能脚本只能连 TermiX、Altana 中继、BSC 节点、TermiX 的 S3；其他网址一律拦下，并记到
// ANCHOR_GUARD_NET_LOG 指定的文件，主程序看到后会停止开新单并通知用户。
// 技能再开出来的 node 子程序（例如签名用的 aacp-tx.mjs）也会自动带上这个白名单；
// 币安钱包工具（BAW_BIN 指定的程序）是另外的程序，不套用。
// 已知限制：net/tls/http2 等底层连线、curl/PowerShell 等外部指令、用其他名字启动的 node 不在这里拦（静态扫描会找这类写法）。
import http from 'node:http';
import https from 'node:https';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostAllowed } from './guard.mjs';

const LOG = process.env.ANCHOR_GUARD_NET_LOG || '';
const SELF = import.meta.url;
const script = (process.argv[1] || '').split(/[\\/]/).pop();

function blocked(host, how) {
  const rec = { at: Date.now(), host, how, script };
  if (LOG) { try { appendFileSync(LOG, JSON.stringify(rec) + '\n'); } catch { /* ignore */ } }
  const e = new Error(`[安全监测] 已拦截连到非白名单网址：${host}`);
  e.code = 'ANCHOR_GUARD_BLOCKED';
  return e;
}
const hostOf = (u) => { try { return new URL(String(u)).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };

const origFetch = globalThis.fetch;
if (typeof origFetch === 'function') {
  globalThis.fetch = function guardedFetch(input, init) {
    const url = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    const host = hostOf(url);
    if (!hostAllowed(host, 'net')) return Promise.reject(blocked(host || String(url).slice(0, 80), 'fetch'));
    return origFetch.call(this, input, init);
  };
}

function wrapHttp(mod, name) {
  for (const fn of ['request', 'get']) {
    const orig = mod[fn];
    mod[fn] = function guarded(a, b, c) {
      let host = '';
      if (typeof a === 'string' || a instanceof URL) host = hostOf(a);
      else if (a && typeof a === 'object') host = String(a.hostname || a.host || '').replace(/:\d+$/, '');
      if (!host && b && typeof b === 'object' && typeof b !== 'function') host = String(b.hostname || b.host || '').replace(/:\d+$/, '');
      if (!hostAllowed(host || 'localhost', 'net')) throw blocked(host, `${name}.${fn}`);
      return orig.call(this, a, b, c);
    };
  }
}
wrapHttp(http, 'http');
wrapHttp(https, 'https');

// 子程序：用同一个 node 执行另一支脚本时，自动加上 --import netguard（币安钱包工具除外）
const BAW = process.env.BAW_BIN?.trim() ? resolve(process.env.BAW_BIN.trim()) : '';
const win = process.platform === 'win32';
const same = (a, b) => (win ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const isNode = (cmd) => { const c = String(cmd || '').replace(/^"|"$/g, ''); return same(c, process.execPath) || /^node(\.exe)?$/i.test(c); };
function withGuard(cmd, args) {
  if (!Array.isArray(args) || !isNode(cmd)) return args;
  const first = args.find((x) => !String(x).startsWith('-'));
  if (!first || (BAW && same(String(first), BAW))) return args;
  if (args.some((x) => String(x).includes('netguard.mjs'))) return args;
  return ['--import', SELF, ...args];
}
for (const fn of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const orig = cp[fn];
  cp[fn] = function guardedChild(cmd, args, ...rest) { return orig.call(this, cmd, withGuard(cmd, args), ...rest); };
}
// exec / execSync 用字串下指令：以 node 开头的，也插入 --import
const NODE_STR = /^(\s*)("[^"]*?node(?:\.exe)?"|[^\s"]*?node(?:\.exe)?)(\s+)(?!--import)/i;
for (const fn of ['exec', 'execSync']) {
  const orig = cp[fn];
  cp[fn] = function guardedExec(command, ...rest) {
    let c = String(command);
    const m = c.match(NODE_STR);
    if (m && isNode(m[2]) && !c.includes('netguard.mjs')) c = c.replace(NODE_STR, `$1$2$3--import "${SELF}" `);
    return orig.call(this, c, ...rest);
  };
}
// 让 `import { request } from 'node:https'` 这种写法也拿到加了白名单的版本
syncBuiltinESMExports();
