/** Guard mutations of the Arras escrow registries: which contracts the SDK signs for on each network (escrow.ts,
 * storage.ts) and which of them take the v2 msg. Run from a clean committed tree, under the CI Node version.
 * Each test process has a 120s timeout. A mutant is KILLED only when a named test fails; a timeout is UNMEASURED and,
 * like SURVIVED or INVALID, makes the run fail. Every edit is restored with git checkout.
 * Usage: node scripts/mutate-near-escrow.mjs [E01 E02 ...]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const escrow = 'src/providers/near/escrow.ts', storage = 'src/providers/near/storage.ts';
function git(...args) {
  const p = spawnSync('git', args, { encoding: 'utf8', timeout: 30000 });
  if (p.status !== 0) throw new Error(p.stderr || 'git failed');
  return p.stdout;
}
if (git('status', '--porcelain').trim()) throw new Error('Commit changes before mutation testing');
const sources = new Map([escrow, storage].map((f) => [f, readFileSync(f, 'utf8').replace(/\r\n/g, '\n')]));
const mutations = [];
function add(label, before, after, file = escrow) {
  if (sources.get(file).split(before).length !== 2) throw new Error(`Mutation must match once: ${label}`);
  mutations.push({ id: 'E' + String(mutations.length + 1).padStart(2, '0'), label, before, after, file });
}
const mainnet = "'v1.arras-escrow.near', 'v2.arras-escrow.near', 'v3.arras-escrow.near'";
const v2Code = "Object.freeze(['v2.arras-escrow.near', 'v3.arras-escrow.near'])";
// 2.119.0: v3 joins mainnet after v1 and v2, and runs v2 code. v1 and v2 do not move; testnet has no v3.
add('mainnet registers v3', mainnet, "'v1.arras-escrow.near', 'v2.arras-escrow.near'");
add('mainnet keeps v2', mainnet, "'v1.arras-escrow.near', 'v3.arras-escrow.near'");
add('mainnet keeps v1', mainnet, "'v2.arras-escrow.near', 'v3.arras-escrow.near'");
add('mainnet order v1, v2, v3', mainnet, "'v1.arras-escrow.near', 'v3.arras-escrow.near', 'v2.arras-escrow.near'");
add('mainnet registers no lookalike of v3', mainnet, mainnet + ", 'v4.arras-escrow.near'");
add('testnet registers no v3', "Object.freeze(['arras-v1b-1101.testnet'])", "Object.freeze(['arras-v1b-1101.testnet', 'v3.arras-escrow.near'])");
add('v3 takes the v2 msg', v2Code, "Object.freeze(['v2.arras-escrow.near'])");
add('v2 takes the v2 msg', v2Code, "Object.freeze(['v3.arras-escrow.near'])");
add('v1 does not take the v2 msg', v2Code, "Object.freeze(['v1.arras-escrow.near', 'v2.arras-escrow.near', 'v3.arras-escrow.near'])");
add('v2 first among v2-code contracts', v2Code, "Object.freeze(['v3.arras-escrow.near', 'v2.arras-escrow.near'])");
add('testnet has no v2-code contract', "'near:testnet': Object.freeze([]),", "'near:testnet': Object.freeze(['arras-v1b-1101.testnet']),");
add('signing refuses an unregistered contract', '!NEAR_ESCROW_CONTRACTS[o.network].includes(o.escrowContract)', 'false');
add('v2 fields only toward a v2-code contract', 'hasV2Fields(msg) && !NEAR_ESCROW_V2_CONTRACTS[o.network].includes(o.escrowContract)', 'false');
add('storage refuses an unregistered contract', '!NEAR_ESCROW_CONTRACTS[o.network].includes(o.escrowContract)', 'false', storage);

const chosen = process.argv.slice(2);
const selected = mutations.filter((m) => !chosen.length || chosen.includes(m.id));
const env = { ...process.env, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' };
const files = ['escrow.test.ts', 'escrow-v2.test.ts', 'escrow-v3.test.ts', 'escrow-v1-bytes.test.ts', 'near-kk.test.ts', 'erc8004.test.ts']
  .map((f) => `src/providers/near/${f}`);
const test = () => spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...files], { encoding: 'utf8', timeout: 120000, env });
const baseline = test();
if (baseline.status !== 0) throw new Error('Unmutated tests failed: ' + baseline.stdout + baseline.stderr);
const failures = [];
for (const m of selected) {
  let result;
  try { writeFileSync(m.file, sources.get(m.file).replace(m.before, m.after)); result = test(); }
  finally { git('checkout', '--', m.file); }
  const output = (result.stdout || '') + (result.stderr || '');
  const timeout = result.error?.code === 'ETIMEDOUT';
  // A failed test reads ` FAIL  <file> > <describe> > <test>`; a suite that does not load reads ` FAIL  <file> [ <file> ]`.
  const named = [...new Set([...output.matchAll(/^ FAIL {2}(\S+ > .+)$/gm)].map((x) => x[1].trim()))];
  const invalid = /Transform failed|Failed Suites/.test(output);
  const verdict = timeout ? 'UNMEASURED (timeout 120s)' : invalid ? 'INVALID' : result.status !== 0 && named.length ? 'KILLED' : 'SURVIVED';
  console.log(`${m.id} | ${m.label} | ${verdict}${named.length ? ` | ${named[0]}${named.length > 1 ? ` (+${named.length - 1})` : ''}` : ''}`);
  if (verdict !== 'KILLED') { failures.push(m.id); console.log(output.slice(-1000)); }
}
if (git('status', '--porcelain').trim()) throw new Error('Mutation restore left changes');
console.log(`${selected.length - failures.length}/${selected.length} killed; failures: ${failures.join(', ') || 'none'}`);
process.exitCode = failures.length ? 1 : 0;
