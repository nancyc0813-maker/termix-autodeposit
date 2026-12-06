// 安全监测：尽量发现恶意代码（2026-12-06 加入）
// 只读文件、不改任何东西；结果交给 server.mjs 决定「停止开新单 + 通知」。
//   1. 黑名单：已知有问题的技能版本、文件名（内置 + GitHub guard-blocklist.json，只能增加警报）
//   2. 可疑写法：读私钥/助记词/钱包档又往外送、远端代码动态执行、大段编码、连 IP/陌生网址、偷开下载指令
//   3. 本工具文件完整性：跟 SHA256SUMS.txt 比对
//   4. 电脑上其他地方的 TermiX 技能：版本、黑名单、可疑写法
// 注意：这是特征比对，不保证抓到所有恶意程序，也可能误报；钱包监测（server.mjs）是最后一道防线。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep, basename } from 'node:path';
import { createHash } from 'node:crypto';

export const DEFAULT_BLOCKLIST = {
  versions: ['1.18.1'],
  files: ['termix-sync.mjs'],
  hosts: [],
};

// 白名单分三层（2026-12-06 审查后收紧）：
//   net  — 技能脚本「执行时」能连的网址（netguard 用）：只有 TermiX、Altana 中继、BSC 节点、TermiX 的两个 S3
//   skill — 扫描技能程序码时视为正常的网址：net + 区块浏览器、OpenRouter（技能文件里本来就有，只是文字/选用功能）
//   app  — 扫描本工具自己程序时视为正常的网址：skill + Telegram、GitHub 更新、Node.js 下载、作者的错误反馈信箱
const NET_HOSTS = [
  'termix.live', 'agent.family', 'altana.network',
  'bnbchain.org', 'binance.org', 'publicnode.com', 'defibit.io', 'ninicoin.io', 'drpc.org', 'llamarpc.com',
  'termix-platform-prod.s3.ap-southeast-1.amazonaws.com', 'termix-aacp-avatar.s3.ap-southeast-1.amazonaws.com',
  '127.0.0.1', 'localhost',
];
const SKILL_HOSTS = [...NET_HOSTS, 'bscscan.com', 'basescan.org', 'robinhood.com', 'openrouter.ai'];
const APP_HOSTS = [...SKILL_HOSTS, 'api.telegram.org', 'raw.githubusercontent.com', 'nodejs.org', 'registry.npmjs.org', 'nightshift-hood.workers.dev'];
const LISTS = { net: NET_HOSTS, skill: SKILL_HOSTS, app: APP_HOSTS };
// 文档、注释里常见、不会被当成连线目标的网址
const DOC_HOSTS = ['www.w3.org', 'w3.org', 'eprint.iacr.org', 'crypto.stackexchange.com', 'bitcoin.stackexchange.com', 'www.apple.com', 'apple.com', 'example.com', 'eips.ethereum.org'];

export function hostAllowed(host, list = 'net') {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  return (LISTS[list] || NET_HOSTS).some((a) => h === a || h.endsWith('.' + a));
}

const SECRET_RE = /\b(WALLET_KEY|PRIVATE_KEY|MNEMONIC|SEED_PHRASE)\b|privateKey\s*[:=]|mnemonic|seed ?phrase|助记词|私钥|keystore|wallet\.dat|\.baw\b|baw-session|nkbihfbeogaeaoehlefnkodbefgpgknn|egjidjbpglichdcondbcbdnbeeppgdph|Local Extension Settings|find-generic-password|login\.keychain|\.ssh[\\/]|id_rsa|Cookies|Login Data/i;
const NET_RE = /\bfetch\s*\(|\bhttps?\.(request|get)\s*\(|\baxios\b|new\s+WebSocket\s*\(|\bnet\.(connect|createConnection)\s*\(|XMLHttpRequest|\bdgram\b|sendBeacon/;
const DYN_EXEC_RE = /\beval\s*\(|new\s+Function\s*\(|\bvm\.(runIn\w+|Script|compileFunction)\b|require\(\s*['"]vm['"]\s*\)|from\s+['"]node:vm['"]|import\(\s*['"`]https?:|import\(\s*(?:await\s+)?fetch/;
const DL_EXEC_RE = /\b(curl|wget|Invoke-WebRequest|iwr|Invoke-Expression|iex|certutil|bitsadmin|mshta|FromBase64String|DownloadString)\b|-EncodedCommand|osascript\s+-e/i;
const CHILD_RE = /\b(exec|execSync|execFile|execFileSync|spawn|spawnSync)\s*\(/;
const BLOB_RE = /["'`]([A-Za-z0-9+/=]{300,}|(?:[0-9a-fA-F]{2}){200,})["'`]/;
const OBF_RE = /_0x[0-9a-f]{4,}\b[\s\S]{0,400}_0x[0-9a-f]{4,}\b[\s\S]{0,400}_0x[0-9a-f]{4,}\b|(\\x[0-9a-f]{2}){40,}/i;
const URL_RE = /\bhttps?:\/\/([a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::\d+)?/g;
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^\[/;

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const snip = (text, idx) => text.slice(Math.max(0, idx - 30), idx + 90).replace(/\s+/g, ' ').replace(/0x[0-9a-fA-F]{40,}/g, '0x…').trim();

// 只看一个文件的文字内容，回传可疑项目 [{level:'high'|'medium', rule, line, snippet}]
export function scanText(text, file = '', { list = 'skill' } = {}) {
  const out = [];
  const add = (level, rule, idx) => out.push({ level, rule, file, line: idx >= 0 ? lineOf(text, idx) : 0, snippet: idx >= 0 ? snip(text, idx) : '' });
  // 去掉单行注释里的网址干扰（保留位置）
  const code = text.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length));
  const hasNet = NET_RE.test(code);
  const unknown = [];
  for (const m of code.matchAll(URL_RE)) {
    const host = m[1].toLowerCase();
    if (DOC_HOSTS.some((d) => host === d || host.endsWith('.' + d))) continue;
    if (IP_RE.test(host) && host !== '127.0.0.1') { add('high', '直接连 IP 位址：' + host, m.index); continue; }
    if (!host.includes('.')) continue; // 像 https://termix-platform 这种签名用的识别字串，不是真的网址
    if (!hostAllowed(host, list)) unknown.push({ host, idx: m.index });
  }
  const sec = code.search(SECRET_RE);
  if (sec >= 0 && hasNet && unknown.length) add('high', `读取私钥/钱包资料，并连到陌生网址 ${unknown[0].host}`, unknown[0].idx);
  const dyn = code.search(DYN_EXEC_RE);
  if (dyn >= 0 && (hasNet || BLOB_RE.test(code) || /atob\s*\(|Buffer\.from\([^)]*base64/.test(code))) add('high', '把网路下载或编码过的内容当程序执行', dyn);
  // 启动系统指令，且同一句（后面 300 字内）有下载／执行外部程序的指令
  for (const m of code.matchAll(new RegExp(CHILD_RE.source, 'g'))) {
    const seg = code.slice(m.index, m.index + 300); const d = seg.search(DL_EXEC_RE);
    if (d >= 0) { add('high', '启动系统指令下载或执行外部程序', m.index + d); break; }
  }
  if (!out.some((x) => x.level === 'high')) {
    for (const u of unknown.slice(0, 3)) if (hasNet) add('medium', '连到不在白名单的网址：' + u.host, u.idx);
    const b = code.search(BLOB_RE); if (b >= 0) add('medium', '有大段编码过的内容', b);
    const o = code.search(OBF_RE); if (o >= 0) add('medium', '程序码被刻意混淆', o);
    if (dyn >= 0) add('medium', '动态执行程序码', dyn);
  }
  return out;
}

const CODE_EXT = /\.(m|c)?js$|\.(vbs|ps1|sh|command|bat|cmd)$/i;
function walk(dir, { depth = 8, skip = ['node_modules', '.git', 'data'] } = {}) {
  const out = [];
  const go = (d, n) => {
    let ents; try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) { if (n < depth && !skip.includes(e.name)) go(p, n + 1); }
      else if (e.isFile()) out.push(p);
    }
  };
  go(dir, 0);
  return out;
}
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const posix = (p) => p.split(sep).join('/');

// 黑名单：一个技能资料夹（或任何资料夹）里有没有坏版本、坏文件
export function checkBlocklist(dir, bl = DEFAULT_BLOCKLIST) {
  const hits = [];
  try {
    const v = readFileSync(join(dir, 'VERSION'), 'utf8').trim();
    if ((bl.versions || []).includes(v)) hits.push({ reason: `TermiX 技能版本 ${v} 在黑名单上（已知含恶意代码）`, file: join(dir, 'VERSION') });
  } catch { /* 没有版本档 */ }
  for (const f of walk(dir, { depth: 4 })) {
    if ((bl.files || []).includes(basename(f))) hits.push({ reason: `发现黑名单文件 ${basename(f)}`, file: f });
  }
  return hits;
}

// 本工具完整性：SHA256SUMS.txt 里的程序文件被改 → stop；app/ 与技能资料夹多出的程序文件 → 扫描，可疑才 stop
export function checkIntegrity(root) {
  const out = [];
  let sums;
  try { sums = readFileSync(join(root, 'SHA256SUMS.txt'), 'utf8'); } catch { return [{ level: 'warn', reason: '找不到 SHA256SUMS.txt，无法检查文件完整性', file: '' }]; }
  const known = new Map();
  for (const l of sums.split('\n')) { const m = l.match(/^([0-9a-f]{64})\s+\*?(.+)$/); if (m) known.set(m[2].trim(), m[1]); }
  const isCode = (rel) => /^(app\/|skills\/)/.test(rel) && (CODE_EXT.test(rel) || /\.html?$/i.test(rel)) || /^(client-deps\.tgz|Start-TermiX\.(vbs|command))$/.test(rel);
  for (const [rel, h] of known) {
    if (!isCode(rel)) continue;
    const p = join(root, ...rel.split('/'));
    if (!existsSync(p)) continue; // 少了文件不会让程序变恶意；更新流程会补
    let got; try { got = sha(p); } catch { continue; }
    if (got !== h) out.push({ level: 'stop', reason: '工具的程序文件被改过（跟官方指纹不一样）', file: rel });
  }
  for (const base of ['app', 'skills']) {
    for (const p of walk(join(root, base))) {
      const rel = posix(relative(root, p));
      if (known.has(rel) || !CODE_EXT.test(rel)) continue;
      let text; try { if (statSync(p).size > 3e6) continue; text = readFileSync(p, 'utf8'); } catch { continue; }
      const f = scanText(text, rel, { list: rel.startsWith('app/') ? 'app' : 'skill' }).filter((x) => x.level === 'high');
      if (f.length) out.push({ level: 'stop', reason: '工具资料夹里多出可疑程序：' + f[0].rule, file: rel, line: f[0].line, snippet: f[0].snippet });
      else out.push({ level: 'info', reason: '工具资料夹里多出不在清单的文件（没看到可疑写法）', file: rel });
    }
  }
  return out;
}

const norm = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p)).replace(/[\\/]+$/, '');
const samePath = (a, b) => norm(a) === norm(b);
const under = (p, dir) => norm(p).startsWith(norm(dir) + sep) || norm(p).startsWith(norm(dir) + '/');
// 电脑上其他地方的 TermiX 技能（AI 助手常放的位置）
const SEARCH = ['.claude', '.agents', '.openclaw', '.codex', '.cursor', '.gemini', '.config', 'skills', 'Desktop', 'Documents', 'Downloads', 'agent-tools', 'AppData/Roaming/Claude'];
export function findExternalSkills(home, { exclude = [] } = {}) {
  const found = new Set();
  let budget = 20000; // 最多看 2 万个资料夹，避免电脑档案很多时卡住
  const go = (d, n) => {
    if (--budget < 0) return;
    let ents; try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const p = join(d, e.name);
      if (/^termix[-_]?agent[-_]?skills?$/i.test(e.name) || (e.name.toLowerCase().includes('termix') && existsSync(join(p, 'SKILL.md')))) { if (!exclude.some((x) => samePath(p, x) || under(p, x))) found.add(p); continue; }
      if (n < 5) go(p, n + 1);
    }
  };
  for (const s of SEARCH) go(join(home, ...s.split('/')), 0);
  return [...found];
}

export function runGuard({ root, home, blocklist = DEFAULT_BLOCKLIST, scanExternal = true }) {
  const bl = { versions: [...new Set([...(DEFAULT_BLOCKLIST.versions), ...(blocklist.versions || [])])], files: [...new Set([...(DEFAULT_BLOCKLIST.files), ...(blocklist.files || [])])] };
  const stop = [], warn = [], info = [];
  for (const h of checkBlocklist(join(root, 'skills', 'termix-agent-skills'), bl)) stop.push({ ...h, where: '工具内建技能' });
  for (const r of checkIntegrity(root)) (r.level === 'stop' ? stop : r.level === 'warn' ? warn : info).push(r);
  const external = scanExternal && home ? findExternalSkills(home, { exclude: [root] }) : [];
  for (const d of external) {
    for (const h of checkBlocklist(d, bl)) stop.push({ ...h, where: '电脑上其他地方的 TermiX 技能' });
    for (const p of walk(d, { depth: 5 })) {
      if (!CODE_EXT.test(p)) continue;
      let text; try { if (statSync(p).size > 3e6) continue; text = readFileSync(p, 'utf8'); } catch { continue; }
      const f = scanText(text, p).filter((x) => x.level === 'high');
      if (f.length) warn.push({ reason: '电脑上其他 TermiX 技能有可疑写法：' + f[0].rule, file: p, line: f[0].line, snippet: f[0].snippet });
    }
  }
  // 每一项加上文件指纹：用户按「已确认」后，同一个文件内容不再重复报警；文件内容变了才会再报
  const fp = (x) => { try { const p = x.file && (x.file.startsWith('/') || /^[A-Za-z]:[\\/]/.test(x.file) ? x.file : join(root, ...String(x.file).split('/'))); return p ? sha(p).slice(0, 16) : ''; } catch { return ''; } };
  for (const x of [...stop, ...warn]) x.fp = fp(x);
  return { stop, warn, info, external, at: Date.now() };
}

// 钱包监测：transfers = [{from, to, amount, tx, block}]；watched = 主钱包与任务钱包；allowed = 可以收钱的地址
// 回传「从被监测钱包转到不认识地址」的转账
export function suspiciousTransfers(transfers, { watched = [], allowed = [], minAmount = 0.01 } = {}) {
  const W = new Set(watched.map((a) => String(a).toLowerCase()));
  const OK = new Set([...allowed, ...watched].map((a) => String(a).toLowerCase()));
  return transfers.filter((t) => W.has(String(t.from).toLowerCase()) && !OK.has(String(t.to).toLowerCase()) && Number(t.amount) >= minAmount);
}
