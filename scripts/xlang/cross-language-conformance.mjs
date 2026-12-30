#!/usr/bin/env node
/**
 * THE CROSS-LANGUAGE CONFORMANCE TEST.
 *
 * The problem it exists to solve: both SDK suites were green while the two
 * implementations diverged, because each suite validated an implementation
 * against vectors that the SAME implementation had generated. Self-referential.
 * This run is not: it spawns BOTH runtimes and makes each one verify what the
 * OTHER one just signed. Nothing here compares stored strings to stored
 * strings — every signature in phase 3 and 4 is produced live, in one process,
 * and consumed live, in the other.
 *
 * Six phases, in dependency order:
 *   1. ARTEFACT      both runtimes hash the vector document they ship; the two
 *                    hashes and the two CONFORMANCE_SHA256 maps must be equal,
 *                    key for key. (This is the check the spec asked for and
 *                    that `f3_1` vs `f3-1` made unpassable.) Each package's
 *                    OWN conformance runner is also run here and the two
 *                    summaries compared — same verdict AND same number of
 *                    checks, because 62-vs-67 off one file meant "conformance
 *                    passed" said two different things.
 *   2. POSTURE       `presetAsData(n)` === `preset_as_data(n)` === the shipped
 *                    `policies` block, for every preset.
 *   3. TS → PY       TypeScript signs every request in both wire profiles;
 *                    Python verifies. Bytes must also match the pinned vector.
 *   4. PY → TS       the same, the other way round.
 *   5. MATRIX        the shipped `verify_cases` matrix, run through BOTH
 *                    verifiers: same verdict, same error code, same observed
 *                    profile, or the run fails.
 *   6. ENVELOPE      the x402 request envelope. Both SDKs choose between the v1
 *                    and v2 shapes off the same wire and build the /verify and
 *                    /settle bodies; the version AND both bodies are compared
 *                    key for key. Phases 1-5 are all ERC-8128 -- signatures,
 *                    presets, verification -- and the envelope is where the two
 *                    implementations ACTUALLY diverged (September 2026), with
 *                    266 checks green the whole time. A conformance run that
 *                    cannot see the divergence that happened is the failure
 *                    mode this file was written to remove, so it now covers it.
 *
 * NO SKIPS. If the other runtime is missing, unbuilt or uninstallable, this
 * exits 1 with the fix printed. A "cross-language check" that quietly passes
 * when the other language is absent is the exact failure mode being fixed
 * (see execution-market's `test_erc8128_canonical_parity.py`, whose
 * byte-equality assertions never ran outside the monorepo).
 *
 * Usage:  node scripts/xlang/cross-language-conformance.mjs
 * Env:    UVD_PYTHON            python executable (default: python3, then python)
 *         UVD_X402_PY_ROOT      python SDK checkout (default ../uvd-x402-sdk-python)
 *                               its src/ is prepended to PYTHONPATH
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(join(HERE, '..', '..'));
const NODE_AGENT = join(HERE, 'agent.mjs');
const PY_AGENT = join(HERE, 'agent.py');
const PY_ROOT = resolve(process.env.UVD_X402_PY_ROOT ?? join(REPO, '..', 'uvd-x402-sdk-python'));

const failures = [];
let checked = 0;
function check(ok, label, detail) {
  checked += 1;
  if (ok) {
    console.log(`  ok   ${label}`);
  } else {
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
    failures.push(detail ? `${label}: ${detail}` : label);
  }
}

function fatal(message) {
  console.error('\n╳ CROSS-LANGUAGE CONFORMANCE COULD NOT RUN\n');
  console.error(message);
  console.error('\nThis is a FAILURE, not a skip: an unavailable runtime means');
  console.error('the two implementations are unchecked against each other.\n');
  process.exit(1);
}

function run(command, args, { input, env } = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (error) => resolveRun({ spawnError: error, stdout, stderr, code: -1 }));
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

/** Resolve a python executable, or die saying so. */
async function resolvePython() {
  const candidates = process.env.UVD_PYTHON
    ? [process.env.UVD_PYTHON]
    : ['python3', 'python', 'py'];
  for (const exe of candidates) {
    const probe = await run(exe, ['-c', 'import sys; print(sys.version.split()[0])']);
    if (!probe.spawnError && probe.code === 0) return { exe, version: probe.stdout.trim() };
  }
  fatal(
    `no Python interpreter found (tried ${candidates.join(', ')}).\n` +
      'Fix: install Python 3.9+ or set UVD_PYTHON=/path/to/python.'
  );
}

/** `payload` is an object, or the request text itself when its bytes matter. */
async function ask(runtime, payload) {
  const request = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const result =
    runtime.kind === 'node'
      ? await run(process.execPath, [NODE_AGENT], { input: request })
      : await run(runtime.exe, [PY_AGENT], {
          input: request,
          env: {
            PYTHONPATH: [join(PY_ROOT, 'src'), process.env.PYTHONPATH]
              .filter(Boolean)
              .join(process.platform === 'win32' ? ';' : ':'),
            PYTHONIOENCODING: 'utf-8',
            PYTHONUTF8: '1',
          },
        });

  if (result.spawnError) {
    fatal(`could not spawn the ${runtime.kind} agent: ${result.spawnError.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    fatal(
      `the ${runtime.kind} agent produced no parseable JSON (exit ${result.code}).\n` +
        `stdout: ${result.stdout.slice(0, 4000)}\nstderr: ${result.stderr.slice(0, 4000)}`
    );
  }
  if (parsed.error) {
    fatal(`the ${runtime.kind} agent refused to run:\n${parsed.error}\n${result.stderr}`);
  }
  if (result.code !== 0) {
    fatal(`the ${runtime.kind} agent exited ${result.code}\nstderr: ${result.stderr}`);
  }
  return parsed;
}

/**
 * Deep equality that is INSENSITIVE to object key order and SENSITIVE to array
 * order. A header set is a map, not a sequence: Python's `sign_request` returns
 * `Content-Digest` first and TypeScript's returns it last, and no verifier on
 * earth can tell. Comparing raw `JSON.stringify` output would report that as a
 * cross-language divergence and train everyone to ignore this run. Array order
 * IS kept, because `verify_cases` and `allowed_chain_ids` are sequences.
 */
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])])
    );
  }
  return value;
}
const eq = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/** Read a shipped vector document as BYTES and decode UTF-8 explicitly, so a
 *  non-ASCII path (`utf8_path`) survives a non-UTF-8 default locale. */
function readVectors(name) {
  return JSON.parse(readFileSync(join(REPO, 'src', 'erc8128', name)).toString('utf8'));
}

// ── preflight ──────────────────────────────────────────────────────────────
if (!existsSync(join(REPO, 'dist', 'erc8128', 'index.mjs'))) {
  fatal(
    'the TypeScript SDK is not built.\nFix: npm run build   (in ' + REPO + ')'
  );
}
if (!existsSync(join(PY_ROOT, 'src', 'uvd_x402_sdk', 'erc8128'))) {
  fatal(
    `the Python SDK checkout is not at ${PY_ROOT}.\n` +
      'Fix: clone UltravioletaDAO/uvd-x402-sdk-python beside this repo, or set\n' +
      '     UVD_X402_PY_ROOT=/path/to/uvd-x402-sdk-python'
  );
}

const python = await resolvePython();
const NODE = { kind: 'node' };
const PY = { kind: 'python', exe: python.exe };

console.log('ERC-8128 cross-language conformance');
console.log(`  node   ${process.version}  (${REPO})`);
console.log(`  python ${python.version} via ${python.exe}  (${PY_ROOT})\n`);

const tsInfo = await ask(NODE, { op: 'describe' });
const pyInfo = await ask(PY, { op: 'describe' });

// ── phase 1 · the artefact ─────────────────────────────────────────────────
console.log('phase 1 · one artefact, two packages');
check(
  eq(tsInfo.conformance_sha256, pyInfo.conformance_sha256),
  'CONFORMANCE_SHA256 is identical, key for key',
  `ts=${JSON.stringify(tsInfo.conformance_sha256)} py=${JSON.stringify(pyInfo.conformance_sha256)}`
);
check(
  eq(tsInfo.computed_sha256, pyInfo.computed_sha256),
  'the shipped vector BYTES hash the same in both packages',
  `ts=${JSON.stringify(tsInfo.computed_sha256)} py=${JSON.stringify(pyInfo.computed_sha256)}`
);
check(
  eq(tsInfo.computed_sha256, tsInfo.conformance_sha256),
  'typescript: shipped bytes match its own pinned map'
);
check(
  eq(pyInfo.computed_sha256, pyInfo.conformance_sha256),
  'python: shipped bytes match its own pinned map'
);
check(
  tsInfo.wire_contract_version === pyInfo.wire_contract_version,
  'both report the same WIRE_CONTRACT_VERSION',
  `ts=${tsInfo.wire_contract_version} py=${pyInfo.wire_contract_version}`
);

// The two packages' OWN conformance runners, over the one artefact. They used
// to report 62 and 67 checks off the same bytes — Python had an integrity
// section (vector hashes + pinned presets) that TypeScript did not — so
// "conformance passed" meant two different things and the weaker one was
// nobody's job to notice. The counts are compared here, not just the verdicts.
check(
  tsInfo.conformance.ok === true,
  "typescript's own runConformance() is green",
  `passed=${tsInfo.conformance.passed}/${tsInfo.conformance.total} failed=${JSON.stringify(tsInfo.conformance.failed)}`
);
check(
  pyInfo.conformance.ok === true,
  "python's own run_conformance() is green",
  `passed=${pyInfo.conformance.passed}/${pyInfo.conformance.total} failed=${JSON.stringify(pyInfo.conformance.failed)}`
);
check(
  tsInfo.conformance.total === pyInfo.conformance.total &&
    tsInfo.conformance.passed === pyInfo.conformance.passed,
  'both runners check the SAME NUMBER of things from the same file',
  `ts=${tsInfo.conformance.passed}/${tsInfo.conformance.total} py=${pyInfo.conformance.passed}/${pyInfo.conformance.total}`
);

// ── phase 2 · the postures ─────────────────────────────────────────────────
console.log('\nphase 2 · the postures, as data');
const f3_3 = readVectors('erc8128.f3-3.json');
const presetNames = Object.keys(f3_3.policies);
check(
  eq(Object.keys(tsInfo.presets).sort(), presetNames.slice().sort()),
  'both runtimes expose exactly the presets the vectors pin'
);
for (const name of presetNames) {
  check(
    eq(tsInfo.presets[name], pyInfo.presets[name]),
    `preset ${name}: typescript === python`,
    `ts=${JSON.stringify(tsInfo.presets[name])} py=${JSON.stringify(pyInfo.presets[name])}`
  );
  check(
    eq(tsInfo.presets[name], f3_3.policies[name]),
    `preset ${name}: typescript === shipped policies block`,
    `runtime=${JSON.stringify(tsInfo.presets[name])} pinned=${JSON.stringify(f3_3.policies[name])}`
  );
  check(
    eq(pyInfo.presets[name], f3_3.policies[name]),
    `preset ${name}: python === shipped policies block`,
    `runtime=${JSON.stringify(pyInfo.presets[name])} pinned=${JSON.stringify(f3_3.policies[name])}`
  );
}

// ── the signing work list ──────────────────────────────────────────────────
const FROZEN = f3_3.frozen;
const AUTHORITY = FROZEN.authority;
const NOW = FROZEN.created;
const VERIFY_AT = FROZEN.created + 1;

const f3_1 = readVectors('erc8128.f3-1.json');
const ALL_REQUESTS = { ...f3_1.requests, ...f3_3.requests };
const ALL_VECTORS = {};
for (const doc of [f3_1, f3_3]) {
  for (const [family, cases] of Object.entries(doc.vectors)) {
    for (const [name, vector] of Object.entries(cases)) ALL_VECTORS[`${family}/${name}`] = vector;
  }
}

/**
 * The `@authority` a URL derives, per RFC 9421 §2.2.3 — lowercased, with the
 * default port of THAT SCHEME dropped and any other port kept.
 *
 * Reimplemented here rather than imported: this driver is the referee, and a
 * referee that borrows the rule from one of the players cannot see that player
 * get it wrong. Six of the pinned requests exist precisely to separate this
 * rule from the scheme-blind "drop :443 and :80 always" one.
 */
const DEFAULT_PORTS = { http: '80', https: '443', ws: '80', wss: '443' };
function derivedAuthority(url) {
  const absolute = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)/.exec(url);
  if (!absolute) return undefined;
  const lower = absolute[2].toLowerCase();
  const portAt = lower.lastIndexOf(':');
  // `lastIndexOf(']')` keeps an IPv6 literal's own colons from reading as a port.
  const port = portAt > lower.lastIndexOf(']') ? lower.slice(portAt + 1) : undefined;
  return port !== undefined && port === DEFAULT_PORTS[absolute[1].toLowerCase()]
    ? lower.slice(0, portAt)
    : lower;
}

/**
 * Whether that derived authority is one an operator may CONFIGURE.
 *
 * `https` on `:80` signs `host:80` and `http` on `:443` signs `host:443` — both
 * legitimate, both ordinary ports for their scheme. But a CONFIGURED authority
 * carrying a default port of either scheme is refused (503 `authority_invalid`)
 * because the configured value is the expected OUTPUT of the rule above and
 * silently re-normalising it under a scheme it does not carry is the bug being
 * removed. So those two deployments verify to a 503, in BOTH runtimes, and that
 * agreement is itself worth checking.
 */
function configurable(authority) {
  const portAt = authority.lastIndexOf(':');
  if (portAt <= authority.lastIndexOf(']')) return true;
  const port = authority.slice(portAt + 1);
  return port !== '443' && port !== '80';
}

/** Every request × every EMITTABLE profile. The checksummed-keyid family is
 *  verify-only (both signers lowercase the keyid on purpose). */
const SIGN_CASES = [];
for (const [name, spec] of Object.entries(ALL_REQUESTS)) {
  for (const [family, profile] of [
    ['canonical', 'canonical'],
    ['legacy_no_alg', 'legacy-no-alg'],
  ]) {
    SIGN_CASES.push({
      id: `${family}/${name}`,
      method: spec.method,
      url: spec.url,
      body: spec.body,
      nonce: FROZEN.nonce,
      chainId: FROZEN.chain_id,
      profile,
      now: NOW,
      // The authority the verifier is CONFIGURED with for this request. It is
      // per-case because six of these requests sign a different one — a
      // single hard-coded value made every cross-verified case run against a
      // plain lowercase host, which is why no authority regression could show
      // up here.
      authority: derivedAuthority(spec.url) ?? AUTHORITY,
    });
  }
}

/** The posture each freshly-signed request is verified under. `em-lenient`
 *  accepts both wire profiles and every request shape, so a rejection here is
 *  a real cross-language disagreement and not a policy choice. */
const CROSS_POLICY = 'em-lenient';

async function crossCheck(signer, verifier, label) {
  console.log(`\n${label}`);
  const signed = await ask(signer.runtime, { op: 'sign', cases: SIGN_CASES });
  const byId = Object.fromEntries(signed.results.map((r) => [r.id, r.headers]));

  // The freshly produced bytes must also equal the pinned vector: that is what
  // ties this live run back to the one shared artefact.
  for (const c of SIGN_CASES) {
    check(
      eq(byId[c.id], ALL_VECTORS[c.id].headers),
      `${signer.name} signed ${c.id} to the pinned bytes`,
      `got=${JSON.stringify(byId[c.id])} pinned=${JSON.stringify(ALL_VECTORS[c.id].headers)}`
    );
  }

  const verifyCases = SIGN_CASES.map((c) => ({
    id: c.id,
    method: c.method,
    url: c.url,
    body: c.body,
    headers: byId[c.id],
    policy: CROSS_POLICY,
    authority: c.authority,
    now: VERIFY_AT,
  }));
  const verified = await ask(verifier.runtime, { op: 'verify', cases: verifyCases });

  const byCaseId = Object.fromEntries(SIGN_CASES.map((c) => [c.id, c]));
  for (const result of verified.results) {
    const expectedProfile = result.id.split('/')[0];
    const { authority } = byCaseId[result.id];
    if (configurable(authority)) {
      check(
        result.ok === true &&
          result.wallet === FROZEN.address &&
          result.observed_profile === expectedProfile,
        `${verifier.name} verified ${signer.name}'s ${result.id} @ ${authority}`,
        `ok=${result.ok} code=${result.code} wallet=${result.wallet} profile=${result.observed_profile}`
      );
    } else {
      // The deployment signs `host:80` under https (or `host:443` under http)
      // and therefore CANNOT be configured: both runtimes must refuse the
      // config with the same code and the same 503, rather than one of them
      // quietly stripping the port and accepting.
      check(
        result.ok === false && result.code === 'authority_invalid' && result.status === 503,
        `${verifier.name} refuses ${signer.name}'s ${result.id} config ${authority} with 503`,
        `ok=${result.ok} code=${result.code} status=${result.status}`
      );
    }
  }
}

const NODE_RT = { runtime: NODE, name: 'typescript' };
const PY_RT = { runtime: PY, name: 'python' };

// ── phase 3 · TypeScript signs, Python verifies ────────────────────────────
await crossCheck(NODE_RT, PY_RT, 'phase 3 · TypeScript signs → Python verifies');

// ── phase 4 · Python signs, TypeScript verifies ────────────────────────────
await crossCheck(PY_RT, NODE_RT, 'phase 4 · Python signs → TypeScript verifies');

// ── phase 5 · the shipped verify matrix, through BOTH verifiers ────────────
console.log('\nphase 5 · the shipped verify_cases matrix, through both verifiers');
const matrixCases = f3_3.verify_cases.map((c, index) => {
  const requestName = c.vector_id.split('/')[1];
  const spec = ALL_REQUESTS[requestName];
  return {
    id: `${index}:${c.vector_id}|${c.policy}`,
    method: spec.method,
    url: spec.url,
    body: spec.body,
    headers: ALL_VECTORS[c.vector_id].headers,
    policy: c.policy,
    // The CONFIGURED authority. A case that names one is testing R2 — what an
    // operator may write in `VerifyPolicy.authority` — and the rest run
    // against the value the fleet actually deploys. Ignoring this field is how
    // a matrix full of authority cases could still run every one of them
    // against the same well-formed string.
    authority: c.authority ?? AUTHORITY,
    now: VERIFY_AT,
    _expected: c,
  };
});
const stripped = matrixCases.map(({ _expected, ...rest }) => rest);
const tsMatrix = await ask(NODE, { op: 'verify', cases: stripped });
const pyMatrix = await ask(PY, { op: 'verify', cases: stripped });

/**
 * Fields the shared artefact PINS, and which therefore must agree or the build
 * breaks. On an accept that includes the wallet; on a reject the matrix pins
 * `code`, the HTTP `status` and `observed_profile`, and says nothing about the
 * rest. `status` is pinned because 401-vs-503 is the whole distinction the
 * authority rule turns on: a config typo answered 401 blames a client that
 * cannot see, let alone fix, it.
 */
const PINNED_FIELDS = (expect) =>
  expect === 'accept'
    ? ['ok', 'wallet', 'observed_profile']
    : ['ok', 'code', 'status', 'observed_profile'];

/**
 * The RATCHET. Fields the two runtimes are KNOWN to disagree on today, outside
 * anything the artefact pins. Listed one by one, with the decision each one is
 * waiting for. A divergence that is NOT on this list fails the build; that is
 * how a future drift gets caught without this run silently blessing today's.
 *
 * - `wallet` on a REJECT: Python's failure result carries the wallet, chain id,
 *   keyid and label parsed out of `Signature-Input`; TypeScript's carries only
 *   `observedProfile`. Both are deliberate (verifier.py:385-396,
 *   verifier.ts:518-527) and they are opposite calls about whether a failed
 *   verification may hand back an UNVERIFIED identity claim in the same field
 *   that means "authenticated wallet" on success. OWNER DECISION — it is a
 *   security contract, not a formatting detail, and changing either side is a
 *   behaviour change for live verifiers that log or rate-limit on it. Once
 *   decided, pin it in the artefact and delete this entry.
 */
// Empty on purpose. 'reject:wallet' lived here until it turned out not to be a
// reporting difference: Python was returning the client-declared keyid address
// in a rejected result's `wallet` field, where no check had confirmed it. That
// is fixed in the verifier, not tolerated here.
const KNOWN_UNPINNED = new Set([]);
const seenUnpinned = new Set();

for (let i = 0; i < matrixCases.length; i += 1) {
  const expected = matrixCases[i]._expected;
  const a = tsMatrix.results[i];
  const b = pyMatrix.results[i];
  // The authority is part of the identity of a case: several rows reuse one
  // (vector, policy) pair and differ ONLY in what the policy was configured
  // with, so a label without it names two different checks the same way.
  const configured =
    expected.authority === undefined ? '' : ` @ ${JSON.stringify(expected.authority)}`;
  const label = `${expected.vector_id} | ${expected.policy}${configured} → ${expected.expect}`;
  const pinned = PINNED_FIELDS(expected.expect);

  const pick = (r) => Object.fromEntries(pinned.map((f) => [f, r[f] ?? null]));
  check(
    eq(pick(a), pick(b)),
    `both verifiers agree on ${label}`,
    `ts=${JSON.stringify(pick(a))} py=${JSON.stringify(pick(b))}`
  );

  const wantOk = expected.expect === 'accept';
  const matchesPin =
    a.ok === wantOk &&
    (a.observed_profile ?? null) === (expected.observed_profile ?? null) &&
    (wantOk
      ? a.wallet === expected.wallet
      : a.code === expected.code &&
        (expected.status === undefined || a.status === expected.status));
  check(matchesPin, `the pinned verdict holds for ${label}`, `got=${JSON.stringify(a)}`);

  // Everything the artefact does NOT pin still has to be accounted for.
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (field === 'id' || pinned.includes(field)) continue;
    if ((a[field] ?? null) === (b[field] ?? null)) continue;
    const key = `${expected.expect}:${field}`;
    seenUnpinned.add(key);
    check(
      KNOWN_UNPINNED.has(key),
      `divergence on ${label} field '${field}' is a DECLARED one`,
      `ts=${JSON.stringify(a[field] ?? null)} py=${JSON.stringify(b[field] ?? null)} — ` +
        `add '${key}' to KNOWN_UNPINNED with the decision it needs, or fix it`
    );
  }
}

for (const key of KNOWN_UNPINNED) {
  if (!seenUnpinned.has(key)) {
    console.log(
      `  note  known divergence '${key}' no longer reproduces — delete it from KNOWN_UNPINNED`
    );
  }
}
if (seenUnpinned.size) {
  console.log(
    `\n  ⚠ ${seenUnpinned.size} declared divergence(s) outside what the artefact pins: ` +
      `${[...seenUnpinned].join(', ')} — see KNOWN_UNPINNED for the decision each is waiting on.`
  );
}

// ── phase 6 · the request envelope ─────────────────────────────────────────
//
// Phases 1-5 are ERC-8128 end to end. The envelope is the other wire contract
// the two SDKs share, and it is the one they actually drifted on: TypeScript
// 2.78.0 and Python 0.74.0 both taught their client to CHOOSE between the v1
// and v2 shapes, independently, days apart -- and the only way anyone noticed
// they had ended up with different bodies was a comparison run by hand while
// writing the Python handoff. This run had 266 green checks and said nothing,
// because it never looked at an envelope.
//
// Everything each agent needs is supplied HERE. If the driver let the agents
// fill in their own payload or requirements, the two SDKs' defaults would be
// what got compared, and a real divergence could hide behind a matching default.
console.log('\nphase 6 · the request envelope, chosen and built by both SDKs');

/** A signature that never existed, over an authorization that was never made.
 *  The envelope is what is under test; nothing here is signed or sent. */
const ENVELOPE_PAYLOAD = {
  signature: '0xdeadbeef',
  authorization: {
    from: '0x7052cA449702e5ffafbE3dc63b74C7b7d8aF402B',
    to: '0xe4dc963c56979E0260fc146b87eE24F18220e545',
    value: '100000',
    validAfter: '1761329327',
    validBefore: '1961829987',
    nonce: '0xa0c6b1edb9fed5b5cd99626dadf0e60b56013f94839d4fdcfa0117cce1f74485',
  },
};

/** Every field except `network`, which each case sets. Both SDKs type these as
 *  required, but both also fill in defaults when a caller omits them -- and two
 *  different defaults would be invisible if the driver omitted them too. */
const ENVELOPE_REQUIREMENTS = {
  scheme: 'exact',
  maxAmountRequired: '100000',
  resource: 'https://irc.meshrelay.xyz/channel/alpha-test',
  description: 'Alpha test channel',
  mimeType: 'application/json',
  payTo: '0xe4dc963c56979E0260fc146b87eE24F18220e545',
  maxTimeoutSeconds: 300,
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
};

/**
 * The wires. `marker` is what the PAYER declared, which is not the same thing as
 * which envelope the body has to travel in -- mistaking one for the other is the
 * defect this phase pins on both sides.
 */
const ENVELOPE_CASES = [
  // The v1 path. Plain names on both sides: a measured 200 that must not move.
  { id: 'plain/plain', payloadNetwork: 'base', requirementsNetwork: 'base' },
  // The ChatGPT wire: the buyer echoes the CAIP-2 id our own 402 advertised.
  { id: 'caip2/caip2', payloadNetwork: 'eip155:8453', requirementsNetwork: 'eip155:8453' },
  // CAIP-2 on one side only. A seller can build requirements from a v1 config
  // while the buyer answers with the CAIP-2 id, and the other way round.
  { id: 'caip2/plain', payloadNetwork: 'eip155:8453', requirementsNetwork: 'base' },
  { id: 'plain/caip2', payloadNetwork: 'base', requirementsNetwork: 'eip155:8453' },
  // Another EVM chain, so the answer is not a `base` special case.
  { id: 'caip2-avalanche', payloadNetwork: 'eip155:43114', requirementsNetwork: 'eip155:43114' },
  // THE MARKER. A payer that declares 2 over plain names stays on v1 (v2 cannot
  // carry a plain name), and the envelope's own marker must then read 1 in both
  // SDKs. This is the case that diverged.
  { id: 'marker-2/plain', payloadNetwork: 'base', requirementsNetwork: 'base', marker: 2 },
  {
    id: 'marker-2/caip2',
    payloadNetwork: 'eip155:8453',
    requirementsNetwork: 'eip155:8453',
    marker: 2,
  },
  // The pins. Choosing the version is the point of the option, so a pin has to
  // win over the wire in both SDKs -- including when it contradicts it.
  {
    id: 'pin-1-over-caip2',
    payloadNetwork: 'eip155:8453',
    requirementsNetwork: 'eip155:8453',
    pin: 1,
  },
  { id: 'pin-2-over-plain', payloadNetwork: 'base', requirementsNetwork: 'base', pin: 2 },
  // `extra` carries the EIP-712 domain for tokens the facilitator does not know
  // by address. An SDK that drops it in the conversion makes EURC unpayable.
  {
    id: 'eurc-extra',
    payloadNetwork: 'eip155:8453',
    requirementsNetwork: 'eip155:8453',
    extra: { name: 'EURC', version: '2' },
  },
  // XRPL has no CAIP-2 form -- its v1 string IS its network id. Auto must leave
  // it on v1 in both SDKs.
  { id: 'xrpl-auto', payloadNetwork: 'xrpl-mainnet', requirementsNetwork: 'xrpl-mainnet' },
  // ...and pinning 2 there asks for a body that cannot be built. Whatever the
  // two SDKs do about that, they have to do the same thing.
  {
    id: 'xrpl-pin-2',
    payloadNetwork: 'xrpl-mainnet',
    requirementsNetwork: 'xrpl-mainnet',
    pin: 2,
  },
  // THE V2 PAYLOAD. Everything above sends a v1-shaped payload -- flat, with a
  // top-level `network`. A buyer following a v2 402 sends this instead:
  // `{x402Version, resource, accepted, payload}` with **no top-level network at
  // all**, because v2 moved the chain id into `accepted`.
  //
  // Both SDKs threw on it (`Cannot read properties of undefined` in TypeScript,
  // `AttributeError` / `TypeError` in Python) -- the function that exists to
  // choose between v1 and v2 crashed on v2, so the `'auto'` default was the one
  // option no integrator could use. Fixed in TS 2.79.0 and PY 0.75.0, days
  // apart, which is exactly the pattern that produced the divergence phase 6
  // was written for. Now the fix itself is pinned in both at once.
  //
  // The requirements stay PLAIN here on purpose: a v2 answer can then only have
  // come from `accepted.network`, which is what separates "reads the right
  // place" from "swallowed the missing field".
  {
    id: 'v2-payload/caip2-accepted',
    payloadShape: 'v2',
    payloadNetwork: 'eip155:8453',
    requirementsNetwork: 'base',
    marker: 2,
    expectVersion: 2,
  },
  // …and the same shape with a PLAIN network inside `accepted`: tolerating the
  // missing top-level field must not have relaxed the measured rule. v2 cannot
  // carry a plain name, so this stays on v1 in both SDKs.
  {
    id: 'v2-payload/plain-accepted',
    payloadShape: 'v2',
    payloadNetwork: 'base',
    requirementsNetwork: 'base',
    marker: 2,
    expectVersion: 1,
  },
].map((c) => {
  const base = {
    scheme: 'exact',
    marker: 1,
    pin: 'auto',
    payload: ENVELOPE_PAYLOAD,
    ...c,
    requirements: { ...ENVELOPE_REQUIREMENTS, ...(c.extra ? { extra: c.extra } : {}) },
  };
  if (c.payloadShape !== 'v2') return base;

  // Assembled HERE, by the referee, and handed to both agents verbatim. If each
  // agent built this out of the flat fields, the shape under test would be the
  // one each SDK happens to construct rather than the one a buyer sends.
  return {
    ...base,
    payloadV2: {
      x402Version: base.marker,
      resource: {
        url: ENVELOPE_REQUIREMENTS.resource,
        description: ENVELOPE_REQUIREMENTS.description,
        mimeType: ENVELOPE_REQUIREMENTS.mimeType,
      },
      accepted: {
        scheme: ENVELOPE_REQUIREMENTS.scheme,
        network: c.payloadNetwork,
        asset: ENVELOPE_REQUIREMENTS.asset,
        amount: ENVELOPE_REQUIREMENTS.maxAmountRequired,
        payTo: ENVELOPE_REQUIREMENTS.payTo,
        maxTimeoutSeconds: ENVELOPE_REQUIREMENTS.maxTimeoutSeconds,
      },
      payload: ENVELOPE_PAYLOAD,
    },
  };
});

const tsEnvelopes = await ask(NODE, { op: 'build_envelope', cases: ENVELOPE_CASES });
const pyEnvelopes = await ask(PY, { op: 'build_envelope', cases: ENVELOPE_CASES });

/**
 * The referee's own rule, deliberately NOT imported from either SDK: the
 * top-level `x402Version` names the ENVELOPE, so it must equal the version that
 * was chosen, and the body must carry that version's keys and not the other's.
 *
 * A body marked 2 around a `paymentRequirements` is what TypeScript emitted
 * until 2.79.0. It was served correctly -- the facilitator's envelope enum is
 * untagged and matches on shape -- but the facilitator ALREADY picks the hint in
 * its 400 off that marker, so such a body, the day it fails for any other
 * reason, sends the integrator to fix the wrong shape.
 */
function envelopeShapeProblem(body, version) {
  if (body === undefined || body === null) return 'no body';
  if (body.x402Version !== version)
    return `marker ${JSON.stringify(body.x402Version)} on a v${version} envelope`;
  const hasV1 = Object.prototype.hasOwnProperty.call(body, 'paymentRequirements');
  const hasV2 =
    Object.prototype.hasOwnProperty.call(body, 'accepted') &&
    Object.prototype.hasOwnProperty.call(body, 'resource');
  if (version === 1 && !(hasV1 && !hasV2)) return 'v1 marker without the v1 shape';
  if (version === 2 && !(hasV2 && !hasV1)) return 'v2 marker without the v2 shape';
  return null;
}

const tsById = Object.fromEntries(tsEnvelopes.results.map((r) => [r.id, r]));
const pyById = Object.fromEntries(pyEnvelopes.results.map((r) => [r.id, r]));

for (const c of ENVELOPE_CASES) {
  const a = tsById[c.id];
  const b = pyById[c.id];
  const wire = c.payloadV2
    ? `v2 payload, accepted=${c.payloadNetwork} (no top-level network) / ` +
      `${c.requirementsNetwork} marker=${c.marker} pin=${c.pin}`
    : `${c.payloadNetwork} / ${c.requirementsNetwork} marker=${c.marker} pin=${c.pin}`;
  const label = `${c.id} (${wire})`;

  if (!a || !b) {
    check(false, `both SDKs answered for ${label}`, `ts=${!!a} py=${!!b}`);
    continue;
  }

  // A refusal is a result. Both SDKs must refuse the same wires: one of them
  // quietly building a body the other calls impossible is a divergence, and the
  // quiet one is the dangerous half -- it ships that body to the facilitator.
  check(
    (a.error === undefined) === (b.error === undefined),
    `both SDKs either build or refuse ${label}`,
    `ts=${a.error ? `refused: ${a.error}` : 'built'} py=${b.error ? `refused: ${b.error}` : 'built'}`
  );
  if (a.error || b.error) continue;

  check(
    a.version === b.version,
    `both chose the same envelope version for ${label}`,
    `ts=v${a.version} py=v${b.version}`
  );
  if (a.version !== b.version) continue;

  // Agreement is not correctness. Every other cable is graded by comparing the
  // two SDKs, which catches a DRIFT -- but this phase's newest cable covers a
  // defect BOTH SDKs had at the same time (v2 payloads crashed version
  // selection in TypeScript and Python alike, fixed days apart in 2.79.0 and
  // 0.75.0). Two runtimes regressing together would have agreed, and passed.
  // So where the right answer is known, it is pinned rather than inferred.
  if (c.expectVersion !== undefined) {
    check(
      a.version === c.expectVersion,
      `the pinned version v${c.expectVersion} holds for ${label}`,
      `both runtimes answered v${a.version}`
    );
  }

  check(
    eq(a.verify, b.verify),
    `identical /verify body for ${label}`,
    `ts=${JSON.stringify(a.verify)} py=${JSON.stringify(b.verify)}`
  );
  check(
    eq(a.settle, b.settle),
    `identical /settle body for ${label}`,
    `ts=${JSON.stringify(a.settle)} py=${JSON.stringify(b.settle)}`
  );

  // Byte-identical is not the same as right: both SDKs could agree on a body
  // that contradicts itself. The referee checks the shape rule separately.
  for (const [name, result] of [
    ['typescript', a],
    ['python', b],
  ]) {
    const problem =
      envelopeShapeProblem(result.verify, result.version) ??
      envelopeShapeProblem(result.settle, result.version);
    check(problem === null, `${name}'s body for ${label} says what it is`, problem ?? undefined);
  }
}

// -- phase 7: PRICE ---------------------------------------------------------
//
// What does each SDK CHARGE for a price written in dollars?
//
// Phases 1-6 compare how the two implementations SHAPE a request -- signatures,
// presets, verdicts, envelopes -- and not one of them ever asked what either
// side would bill. That blind spot had a name. Both SDKs turned a USD price
// into atomic units by scaling it with the settlement token's decimals, which
// is a currency conversion only when one whole unit IS one dollar. XRPL settles
// in native XRP, so `$10.00` came out as 10 XRP -- in BOTH languages, with
// every check above green, for as long as XRPL had been supported.
//
// So this phase exists because a conformance run that cannot see the defect
// that happened is not conformance. Two of the four cases are the defect and
// two are the control: a chain whose dollar really is a dollar has to keep
// converting, and identically in both languages.
//
// A refusal is a comparable RESULT. The two SDKs must refuse the same prices,
// and where they convert they must produce the same integer.
console.log('');
console.log('PHASE 7 - the price: what each SDK charges for $10.00');

const EVM_PAYTO = '0x1234567890123456789012345678901234567890';
const XRPL_PAYTO = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

const PRICE_CASES = [
  // The defect: the settlement asset is XRP, so there is no dollar to scale.
  { id: 'xrpl/usd-price', network: 'xrpl', amount: '10.00', payTo: XRPL_PAYTO, expect: 'refuse' },
  // ...and through the alias, so the old spelling is not a way around the guard.
  {
    id: 'xrpl-mainnet/usd-price',
    network: 'xrpl-mainnet',
    amount: '10.00',
    payTo: XRPL_PAYTO,
    expect: 'refuse',
  },
  // The controls. 6 decimals and 7 decimals, both genuinely dollar-pegged.
  { id: 'base/usd-price', network: 'base', amount: '10.00', payTo: EVM_PAYTO, expect: '10000000' },
  {
    id: 'stellar/usd-price',
    network: 'stellar',
    amount: '10.00',
    payTo: EVM_PAYTO,
    expect: '100000000',
  },
];

const tsPrices = await ask(NODE, { op: 'price_network', cases: PRICE_CASES });
const pyPrices = await ask(PY, { op: 'price_network', cases: PRICE_CASES });

const tsPriceById = Object.fromEntries(tsPrices.results.map((r) => [r.id, r]));
const pyPriceById = Object.fromEntries(pyPrices.results.map((r) => [r.id, r]));

for (const c of PRICE_CASES) {
  const a = tsPriceById[c.id];
  const b = pyPriceById[c.id];
  const label = `${c.id} ($${c.amount} on ${c.network})`;

  if (!a || !b) {
    check(false, `both SDKs answered for ${label}`, `ts=${!!a} py=${!!b}`);
    continue;
  }

  // One of them quietly billing a price the other calls impossible is the
  // dangerous half: the quiet one puts that number in a 402.
  check(
    !!a.error === !!b.error,
    `both SDKs either price or refuse ${label}`,
    `ts=${a.error ? 'refused' : `billed ${a.amount}`} py=${b.error ? 'refused' : `billed ${b.amount}`}`
  );

  if (c.expect === 'refuse') {
    check(!!a.error, `typescript refuses ${label}`, a.error ? undefined : `billed ${a.amount}`);
    check(!!b.error, `python refuses ${label}`, b.error ? undefined : `billed ${b.amount}`);
    // Refusing without naming the asset moves the dead end one layer up.
    for (const [name, r] of [
      ['typescript', a],
      ['python', b],
    ]) {
      check(
        !r.error || /XRP/.test(r.error),
        `${name}'s refusal for ${label} names the asset`,
        r.error
      );
    }
    continue;
  }

  check(!a.error && !b.error, `neither SDK refuses ${label}`, `ts=${a.error} py=${b.error}`);
  check(a.amount === c.expect, `typescript bills ${c.expect} for ${label}`, `got ${a.amount}`);
  check(b.amount === c.expect, `python bills ${c.expect} for ${label}`, `got ${b.amount}`);
  check(
    a.amount === b.amount,
    `both SDKs bill the same integer for ${label}`,
    `ts=${a.amount} py=${b.amount}`
  );
}

// -- phase 8: THE ESCROW LIFECYCLE ORDER -------------------------------------
//
// Who may move money that is ALREADY deposited?
//
// Phases 1-7 are ERC-8128 signatures, presets, verdicts, envelopes and prices.
// Not one of them touches escrow. So when both SDKs learned to sign the
// `LifecycleOrder` that gates `release` and `refundInEscrow`, a TypeScript that
// signed a DIFFERENT struct than Python -- one reordered field, a `salt` signed
// as a hex string instead of a uint256, a domain carrying a `verifyingContract`
// that should not be there -- would have left every check above green, while
// every order it emitted was rejected by the facilitator as `bad_signature`,
// with no symptom the caller can see.
//
// This is the one place in this file where the two runtimes must produce the
// SAME BYTES rather than merely agree on a verdict: the digest is over a struct
// whose field ORDER is part of its type hash, and the facilitator recovers one
// address from it. Both SDKs sign the same orders here, live, each in its own
// process, and the signatures are compared to each other AND to the vector that
// the facilitator's own `lifecycle_auth.rs` fixes.
//
// AND THE BYTES ARE NOT ENOUGH (2026-09-07). `primaryType` names the root struct
// of the document. It does NOT enter the EIP-712 digest -- domain, types and
// message do -- so every signature check above was green while Python emitted no
// `primaryType` at all and TypeScript emitted one. viem refuses to sign such a
// document, which closed the browser route on the Python side; the gate could not
// see it because the gate only compared what the digest covers. So the agents now
// return the DOCUMENT the SDK handed the wallet, and it is compared too.
//
// The message travels through a real `json.dumps` -> `JSON.parse` boundary here,
// which is the second thing bytes cannot show: a uint written as a JSON number is
// identical to the digest and destroyed by the parser once a salt is 32 bytes
// wide. `release/real-salt` is the case that exercises it -- the pinned vector's
// salt is 12345, which fits in a double and proves nothing.
//
// The key is the synthetic 0x11*32 test key. It has never held funds.
console.log('');
console.log('PHASE 8 - the escrow lifecycle order: both SDKs sign the same bytes');

const LIFECYCLE_VECTOR = JSON.parse(
  readFileSync(join(REPO, 'src', 'lifecycle-auth.vectors.json'), 'utf8')
);

// The root struct of the signed document. Written here rather than imported so
// that an SDK renaming its own constant cannot rename what this gate expects.
const LIFECYCLE_PRIMARY_TYPE = 'LifecycleOrder';

const LIFECYCLE_CASES = [
  {
    id: 'release/the-pinned-vector',
    action: 'release',
    paymentInfo: LIFECYCLE_VECTOR.paymentInfo,
    payer: LIFECYCLE_VECTOR.payer,
    amount: LIFECYCLE_VECTOR.amount,
    chainId: LIFECYCLE_VECTOR.chainId,
    deadline: LIFECYCLE_VECTOR.deadline,
    nonce: LIFECYCLE_VECTOR.nonce,
    now: LIFECYCLE_VECTOR.deadline - 60,
    privateKey: LIFECYCLE_VECTOR.privateKey,
    expectSignature: LIFECYCLE_VECTOR.signature,
  },
  {
    // The partial settle: amount != maxAmount. The pinned vector cannot tell
    // apart an SDK that signs the amount SENT from one that signs maxAmount,
    // because in that vector they are equal. A stream emits one order per
    // delta, so this is the normal case, not the edge one.
    id: 'release/partial-amount',
    action: 'release',
    paymentInfo: LIFECYCLE_VECTOR.paymentInfo,
    payer: LIFECYCLE_VECTOR.payer,
    amount: '250000',
    chainId: LIFECYCLE_VECTOR.chainId,
    deadline: LIFECYCLE_VECTOR.deadline,
    nonce: LIFECYCLE_VECTOR.nonce,
    now: LIFECYCLE_VECTOR.deadline - 60,
    privateKey: LIFECYCLE_VECTOR.privateKey,
  },
  {
    // The other action. `action` is a signed field, so two orders over an
    // otherwise identical escrow must differ -- an SDK that hardcoded
    // "release" would be caught only here.
    id: 'refundInEscrow/same-escrow',
    action: 'refundInEscrow',
    paymentInfo: LIFECYCLE_VECTOR.paymentInfo,
    payer: LIFECYCLE_VECTOR.payer,
    amount: LIFECYCLE_VECTOR.amount,
    chainId: LIFECYCLE_VECTOR.chainId,
    deadline: LIFECYCLE_VECTOR.deadline,
    nonce: LIFECYCLE_VECTOR.nonce,
    now: LIFECYCLE_VECTOR.deadline - 60,
    privateKey: LIFECYCLE_VECTOR.privateKey,
  },
  {
    // A REAL salt: 32 random bytes, which is what `build_escrow_pre_auth`
    // mints. The pinned vector's salt is 12345 -- it fits in a double, so it
    // cannot tell apart a document whose uints survive JSON from one whose
    // uints do not. This one can: as a JSON number, 0xab*32 comes out of
    // `JSON.parse` as 7.76e+76 and the browser signs a different struct with
    // no error. Python emitted numbers until 0.80.0.
    id: 'release/real-salt',
    action: 'release',
    paymentInfo: { ...LIFECYCLE_VECTOR.paymentInfo, salt: `0x${'ab'.repeat(32)}` },
    payer: LIFECYCLE_VECTOR.payer,
    amount: LIFECYCLE_VECTOR.amount,
    chainId: LIFECYCLE_VECTOR.chainId,
    deadline: LIFECYCLE_VECTOR.deadline,
    nonce: LIFECYCLE_VECTOR.nonce,
    now: LIFECYCLE_VECTOR.deadline - 60,
    privateKey: LIFECYCLE_VECTOR.privateKey,
  },
  {
    // A different chainId is a different domain separator. Same everything
    // else; the bytes have to move.
    id: 'release/other-chain',
    action: 'release',
    paymentInfo: LIFECYCLE_VECTOR.paymentInfo,
    payer: LIFECYCLE_VECTOR.payer,
    amount: LIFECYCLE_VECTOR.amount,
    chainId: 84532,
    deadline: LIFECYCLE_VECTOR.deadline,
    nonce: LIFECYCLE_VECTOR.nonce,
    now: LIFECYCLE_VECTOR.deadline - 60,
    privateKey: LIFECYCLE_VECTOR.privateKey,
  },
];

const tsLifecycle = await ask(NODE, { op: 'sign_lifecycle', cases: LIFECYCLE_CASES });
const pyLifecycle = await ask(PY, { op: 'sign_lifecycle', cases: LIFECYCLE_CASES });

const tsLcById = Object.fromEntries(tsLifecycle.results.map((r) => [r.id, r]));
const pyLcById = Object.fromEntries(pyLifecycle.results.map((r) => [r.id, r]));

for (const c of LIFECYCLE_CASES) {
  const a = tsLcById[c.id];
  const b = pyLcById[c.id];

  if (!a || !b) {
    check(false, `both SDKs answered for ${c.id}`, `ts=${!!a} py=${!!b}`);
    continue;
  }
  check(!a.error, `typescript signs ${c.id}`, a.error);
  check(!b.error, `python signs ${c.id}`, b.error);
  if (a.error || b.error) continue;

  check(
    a.signature === b.signature,
    `both SDKs produce the SAME signature bytes for ${c.id}`,
    `ts=${a.signature} py=${b.signature}`
  );
  check(
    a.signer.toLowerCase() === b.signer.toLowerCase(),
    `both SDKs claim the same signer for ${c.id}`,
    `ts=${a.signer} py=${b.signer}`
  );
  check(
    a.nonce === b.nonce && Number(a.deadline) === Number(b.deadline),
    `both SDKs echo the same nonce and deadline for ${c.id}`,
    `ts=${a.nonce}/${a.deadline} py=${b.nonce}/${b.deadline}`
  );

  // THE DOCUMENT, not just the bytes. `primaryType` is metadata for the
  // signer: EIP-712 hashes domain + types + message, so the field never
  // reaches the digest and every signature check above stays green without
  // it. Python shipped 0.78.0 and 0.79.0 with no `primaryType` at all while
  // this gate passed, and viem -- which does NOT derive the root struct the
  // way ethers and eth-account do -- refuses to sign such a document. The
  // browser route was closed on one side and nothing here said so.
  const da = a.document;
  const db = b.document;
  check(!!da && !!db, `both SDKs report the document they signed for ${c.id}`,
    `ts=${JSON.stringify(da)} py=${JSON.stringify(db)}`);
  if (da && db) {
    check(
      da.primaryType === LIFECYCLE_PRIMARY_TYPE && db.primaryType === LIFECYCLE_PRIMARY_TYPE,
      `both SDKs name the root struct '${LIFECYCLE_PRIMARY_TYPE}' for ${c.id} (viem will not sign without it)`,
      `ts=${da.primaryType} py=${db.primaryType}`
    );
    check(
      da.primaryType === db.primaryType,
      `both SDKs declare the SAME primaryType for ${c.id}`,
      `ts=${da.primaryType} py=${db.primaryType}`
    );
    // A primaryType that names a type the document does not carry is as
    // unsignable as a missing one.
    check(
      da.typeNames.includes(String(da.primaryType)) &&
        db.typeNames.includes(String(db.primaryType)),
      `each primaryType names a type the document carries for ${c.id}`,
      `ts=${da.primaryType} in [${da.typeNames.join(',')}] py=${db.primaryType} in [${db.typeNames.join(',')}]`
    );
    check(
      da.keys.join(',') === db.keys.join(','),
      `both documents carry the same top-level keys for ${c.id}`,
      `ts=${da.keys.join(',')} py=${db.keys.join(',')}`
    );
    // The messages, compared AFTER each crossed its own JSON boundary. The
    // signature bytes already prove the two runtimes hashed the same values;
    // this proves the two DOCUMENTS survive being shipped as JSON, which is
    // the only way a browser ever sees one. A uint written as a number rather
    // than a string is identical to the digest and destroyed by `JSON.parse`
    // once the salt is 32 bytes wide -- so no signature check can see it.
    check(
      JSON.stringify(da.message) === JSON.stringify(db.message),
      `both documents survive JSON with the same message for ${c.id}`,
      `ts=${JSON.stringify(da.message)} py=${JSON.stringify(db.message)}`
    );
    // ethers throws `ambiguous primary types` when EIP712Domain is written
    // out; both runtimes derive it from `domain`.
    check(
      !da.typeNames.includes('EIP712Domain') && !db.typeNames.includes('EIP712Domain'),
      `neither document writes EIP712Domain into types for ${c.id}`,
      `ts=${da.typeNames.join(',')} py=${db.typeNames.join(',')}`
    );
  }

  if (c.expectSignature) {
    // Against the facilitator's own vector, not just against each other: two
    // SDKs that agree with each other and disagree with `lifecycle_auth.rs`
    // are two SDKs whose every order gets rejected.
    check(
      a.signature === c.expectSignature,
      `typescript matches the facilitator's pinned vector for ${c.id}`,
      a.signature
    );
    check(
      b.signature === c.expectSignature,
      `python matches the facilitator's pinned vector for ${c.id}`,
      b.signature
    );
  }
}

// THE SALT AS A JSON NUMBER (2026-10-10). `release/real-salt` proves both SDKs
// sign the same bytes when the salt travels as hex. This is the same order with
// the salt written as a JSON NUMBER, as Python emitted it before 0.80.0. Python's
// `json` reads the 77 digits exactly and signs the release/real-salt bytes.
// JavaScript's `JSON.parse` has rounded them before the SDK sees the value, so
// TypeScript must REFUSE: it used to sign `BigInt(7.76e+76)`, a different
// struct, without a word. The request is written by hand because
// `JSON.stringify` cannot emit an integer that wide.
const REAL_SALT_CASE = LIFECYCLE_CASES.find((c) => c.id === 'release/real-salt');
const numberSaltRequest = JSON.stringify({
  op: 'sign_lifecycle',
  cases: [
    {
      ...REAL_SALT_CASE,
      id: 'release/real-salt-as-json-number',
      paymentInfo: { ...REAL_SALT_CASE.paymentInfo, salt: '__SALT__' },
    },
  ],
}).replace('"__SALT__"', BigInt(REAL_SALT_CASE.paymentInfo.salt).toString());
const tsNumberSalt = (await ask(NODE, numberSaltRequest)).results[0];
const pyNumberSalt = (await ask(PY, numberSaltRequest)).results[0];
check(
  typeof tsNumberSalt?.error === 'string' &&
    tsNumberSalt.error.includes('paymentInfo.salt') &&
    tsNumberSalt.error.includes('MAX_SAFE_INTEGER'),
  'typescript refuses a 32-byte salt that arrived as a JSON number, naming the salt',
  tsNumberSalt?.error ?? `signed ${tsNumberSalt?.signature}`
);
check(
  !pyNumberSalt?.error && pyNumberSalt?.signature === pyLcById['release/real-salt']?.signature,
  'python reads the same digits exactly and signs the release/real-salt bytes',
  pyNumberSalt?.error ?? pyNumberSalt?.signature
);

// THE SAME DIGITS IN TEXT THE SDK READS ITSELF (2026-10-16). Above, the agent's
// own `JSON.parse` of the request rounded the salt before the SDK saw it, and
// refusing is all the SDK can do. A signer handed typed data as a STRING parses
// it itself: `EnvKeyAdapter.signTypedData` reads an integer written as a JSON
// number digit for digit (`parseJsonExact`), as Python's `json.loads` does. So
// the release/real-salt document, written as a number-writing producer writes
// it -- the salt as 77 bare digits -- must sign the release/real-salt bytes in
// BOTH runtimes. The document is written out here with the facilitator's
// struct (lifecycle_auth.rs), not taken from either SDK, around the message
// both SDKs reported for release/real-salt. The same text with the salt as a
// decimal string is the control: if it fails too, the document is wrong, not
// the parser.
const LIFECYCLE_STRUCT = {
  LifecycleOrder: [
    { name: 'action', type: 'string' },
    { name: 'amount', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'paymentInfo', type: 'PaymentInfo' },
  ],
  PaymentInfo: [
    { name: 'operator', type: 'address' },
    { name: 'payer', type: 'address' },
    { name: 'receiver', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'maxAmount', type: 'uint120' },
    { name: 'preApprovalExpiry', type: 'uint48' },
    { name: 'authorizationExpiry', type: 'uint48' },
    { name: 'refundExpiry', type: 'uint48' },
    { name: 'minFeeBps', type: 'uint16' },
    { name: 'maxFeeBps', type: 'uint16' },
    { name: 'feeReceiver', type: 'address' },
    { name: 'salt', type: 'uint256' },
  ],
};
const realSaltSignature = pyLcById['release/real-salt']?.signature;
const realSaltMessage = pyLcById['release/real-salt']?.document?.message;
const realSaltDigits = BigInt(REAL_SALT_CASE.paymentInfo.salt).toString();
check(
  !!realSaltSignature && !!realSaltMessage?.paymentInfo,
  'python reported the release/real-salt signature and message the text cases are built from',
  JSON.stringify(pyLcById['release/real-salt'])
);
const lifecycleText = (saltLiteral) =>
  JSON.stringify({
    domain: { name: 'x402 escrow lifecycle', version: '1', chainId: REAL_SALT_CASE.chainId },
    types: LIFECYCLE_STRUCT,
    primaryType: LIFECYCLE_PRIMARY_TYPE,
    message: { ...realSaltMessage, paymentInfo: { ...realSaltMessage?.paymentInfo, salt: '__SALT__' } },
  }).replace('"__SALT__"', saltLiteral);
const TEXT_CASES = [
  {
    id: 'release/real-salt-as-json-number-text',
    typedData: lifecycleText(realSaltDigits),
    privateKey: REAL_SALT_CASE.privateKey,
  },
  {
    id: 'release/real-salt-as-decimal-string-text',
    typedData: lifecycleText(JSON.stringify(realSaltDigits)),
    privateKey: REAL_SALT_CASE.privateKey,
  },
];
check(
  TEXT_CASES[0].typedData.includes(`"salt":${realSaltDigits}`) &&
    TEXT_CASES[1].typedData.includes(`"salt":"${realSaltDigits}"`),
  `the text cases carry the salt as ${realSaltDigits.length} bare digits and as a decimal string`,
  TEXT_CASES.map((c) => c.typedData).join(' | ')
);
const tsText = Object.fromEntries(
  (await ask(NODE, { op: 'sign_typed_data_text', cases: TEXT_CASES })).results.map((r) => [r.id, r])
);
const pyText = Object.fromEntries(
  (await ask(PY, { op: 'sign_typed_data_text', cases: TEXT_CASES })).results.map((r) => [r.id, r])
);
for (const c of TEXT_CASES) {
  check(
    !tsText[c.id]?.error && tsText[c.id]?.signature === realSaltSignature,
    `typescript (EnvKeyAdapter.signTypedData) signs ${c.id} with the release/real-salt bytes`,
    tsText[c.id]?.error ?? tsText[c.id]?.signature
  );
  check(
    !pyText[c.id]?.error && pyText[c.id]?.signature === realSaltSignature,
    `python (EnvKeyAdapter.sign_typed_data) signs ${c.id} with the release/real-salt bytes`,
    pyText[c.id]?.error ?? pyText[c.id]?.signature
  );
}

// Every case is a distinct order, so no two may collide. A collision means one
// of the signed fields is not actually reaching the digest.
const lifecycleSignatures = LIFECYCLE_CASES.map((c) => tsLcById[c.id]?.signature).filter(Boolean);
check(
  new Set(lifecycleSignatures).size === lifecycleSignatures.length,
  'every lifecycle case produces a distinct signature (action, amount and chainId all reach the digest)',
  lifecycleSignatures.join(' ')
);


// -- phase 9: THE USDC DOMAIN OF THE ESCROW PRE-AUTH -------------------------
//
// The pre-auth lock is signed under the USDC EIP-712 domain the server's
// config gives (`usdc_domain_name` / `usdc_domain_version`). A wrong pair is a
// signature that never settles. Both SDKs check it against a table of domains
// read on-chain, VERIFIED_USDC_DOMAINS; until 2.104.2 the TypeScript table had
// 2 rows and Python's 11, so on Base the TypeScript SDK signed a domain Python
// refused, and nothing above could see it. Here both tables are compared row by
// row, and on every chain of the table both SDKs sign the table's domain and
// refuse the same domain with its name or its version changed, before anything
// is handed to the wallet.
//
// The key is the synthetic 0x11*32 test key. It has never held funds.
console.log('');
console.log('PHASE 9 - the USDC domain of the escrow pre-auth: same table, same verdicts');

const tsDomains = await ask(NODE, { op: 'usdc_domains' });
const pyDomains = await ask(PY, { op: 'usdc_domains' });
const DOMAIN_CHAINS = Object.keys(pyDomains.table);
check(DOMAIN_CHAINS.length > 0, 'python carries a VERIFIED_USDC_DOMAINS table', JSON.stringify(pyDomains.table));
check(
  eq(tsDomains.table, pyDomains.table),
  'both SDKs carry the same VERIFIED_USDC_DOMAINS, row for row',
  `ts=${JSON.stringify(stable(tsDomains.table))} py=${JSON.stringify(stable(pyDomains.table))}`
);
check(
  eq(Object.keys(tsDomains.configs).sort(), [...DOMAIN_CHAINS].sort()),
  'every chain with a typescript escrow operator row has a python domain row, and no other',
  `operators=${Object.keys(tsDomains.configs).sort()} domains=${[...DOMAIN_CHAINS].sort()}`
);

const DOMAIN_KEY = '0x' + '11'.repeat(32);
const DOMAIN_RECEIVER = '0x' + '33'.repeat(20);
const otherDomainName = (name) => (name === 'USD Coin' ? 'USDC' : 'USD Coin');
const DOMAIN_CASES = DOMAIN_CHAINS.filter((chainId) => tsDomains.configs[chainId]).flatMap((chainId) => {
  const { network, networkConfig } = tsDomains.configs[chainId];
  const { name, version } = pyDomains.table[chainId];
  const at = (kind, domainName, domainVersion, expectSigned) => ({
    id: `${network}/${kind}`,
    chainId,
    expectSigned,
    network,
    networkConfig: { ...networkConfig, usdc_domain_name: domainName, usdc_domain_version: domainVersion },
    receiver: DOMAIN_RECEIVER,
    amountAtomic: '250000',
    privateKey: DOMAIN_KEY,
  });
  return [
    at('table-domain', name, version, true),
    at('other-name', otherDomainName(name), version, false),
    at('other-version', name, String(Number(version) + 1), false),
  ];
});
const strippedDomainCases = DOMAIN_CASES.map(({ chainId, expectSigned, ...rest }) => rest);
const tsPreAuth = await ask(NODE, { op: 'escrow_pre_auth', cases: strippedDomainCases });
const pyPreAuth = await ask(PY, { op: 'escrow_pre_auth', cases: strippedDomainCases });
const tsPreAuthById = Object.fromEntries(tsPreAuth.results.map((r) => [r.id, r]));
const pyPreAuthById = Object.fromEntries(pyPreAuth.results.map((r) => [r.id, r]));
const signedDomain = (domain) =>
  domain && {
    name: domain.name,
    version: domain.version,
    chainId: Number(domain.chainId),
    verifyingContract: String(domain.verifyingContract).toLowerCase(),
  };

for (const c of DOMAIN_CASES) {
  const ts = tsPreAuthById[c.id];
  const py = pyPreAuthById[c.id];
  if (c.expectSigned) {
    const expected = {
      ...pyDomains.table[c.chainId],
      chainId: Number(c.chainId),
      verifyingContract: String(c.networkConfig.usdc).toLowerCase(),
    };
    check(
      !ts?.error && !py?.error && eq(signedDomain(ts.domain), expected) && eq(signedDomain(py.domain), expected),
      `${c.id}: both SDKs sign it, under the table's domain`,
      `ts=${ts?.error ?? JSON.stringify(signedDomain(ts?.domain))} py=${py?.error ?? JSON.stringify(signedDomain(py?.domain))}`
    );
    check(
      ts?.network === `eip155:${c.chainId}` && py?.network === ts?.network,
      `${c.id}: both headers name eip155:${c.chainId}`,
      `ts=${ts?.network} py=${py?.network}`
    );
  } else {
    check(
      Boolean(ts?.error) && Boolean(py?.error) && ts.signed === false && py.signed === false,
      `${c.id}: both SDKs refuse it, with nothing handed to the wallet`,
      `ts=${ts?.error ?? 'signed'} (signed=${ts?.signed}) py=${py?.error ?? 'signed'} (signed=${py?.signed})`
    );
    check(
      /domain/i.test(ts?.error ?? '') && /domain/i.test(py?.error ?? ''),
      `${c.id}: both refusals name the domain`,
      `ts=${ts?.error} py=${py?.error}`
    );
  }
}


// A MEASURED divergence, kept visible: the version as a JSON number. Python
// compares `str(value)` and signs the string "2"; TypeScript compares exactly
// and refuses (until 2.104.1 it signed `"version": 2`, a domain that is not
// the token's). Neither signs a wrong domain. If either side changes, this fails.
const NUMBER_VERSION_CASES = ['8453', '5042']
  .filter((chainId) => tsDomains.configs[chainId] && pyDomains.table[chainId])
  .map((chainId) => {
    const { network, networkConfig } = tsDomains.configs[chainId];
    const { name, version } = pyDomains.table[chainId];
    return {
      id: `${network}/number-version`,
      network,
      networkConfig: { ...networkConfig, usdc_domain_name: name, usdc_domain_version: Number(version) },
      receiver: DOMAIN_RECEIVER,
      amountAtomic: '250000',
      privateKey: DOMAIN_KEY,
      _version: version,
    };
  });
const strippedNumberCases = NUMBER_VERSION_CASES.map(({ _version, ...rest }) => rest);
const tsNumberVersion = await ask(NODE, { op: 'escrow_pre_auth', cases: strippedNumberCases });
const pyNumberVersion = await ask(PY, { op: 'escrow_pre_auth', cases: strippedNumberCases });
check(NUMBER_VERSION_CASES.length === 2, 'the number-version divergence is measured on Base and Arc', NUMBER_VERSION_CASES.map((c) => c.id).join(' '));
for (const [index, c] of NUMBER_VERSION_CASES.entries()) {
  const ts = tsNumberVersion.results[index];
  const py = pyNumberVersion.results[index];
  check(
    Boolean(ts?.error) && ts.signed === false && /domain/i.test(ts.error),
    `${c.id}: typescript refuses a version written as a JSON number, with nothing signed`,
    ts?.error ?? `signed ${JSON.stringify(ts?.domain)}`
  );
  check(
    !py?.error && py?.domain?.version === c._version,
    `${c.id}: python signs it, under the string version "${c._version}"`,
    py?.error ?? JSON.stringify(py?.domain)
  );
}


// -- phase 10: THE ESCROW SALT ------------------------------------------------
//
// How does each SDK READ a salt it is handed?
//
// `PaymentInfo.salt` is a uint256 in the escrow struct and a bytes32 on the
// facilitator's wire, and every reader of it -- the ERC-3009 nonce, the
// lifecycle order, the operator calldata, the /settle and /escrow/state bodies
// -- has to read the SAME integer, or one escrow gets two nonces. Until TS
// 2.117.0 and PY 0.115.0 neither SDK even agreed with itself: `"12345"` was hex
// to one reader and decimal to another. Each now reads the salt through ONE
// canonicalizer (`canonicalEscrowSalt`, `canonical_salt`) with the edges c0der
// decided for both on 2026-11-30 -- written twice, in two languages, in two
// PRs, which is the pattern that produced the divergence phase 6 was written
// for. Phase 8 reaches one of these edges -- a salt past 2**53 as a JSON
// number, which TypeScript refuses -- and none of the others.
//
// So the rules are a TABLE here, written by the referee and taken from neither
// SDK: each input with the canonical hex it must read as, or REFUSED. Both
// canonicalizers run every shared row, and a row that either SDK reads
// differently from the table, or from the other SDK, fails the run. An input
// with no twin in the other language is marked `only`: a JavaScript number,
// exact only up to 2**53 - 1, runs in TypeScript alone, and a Python float in
// Python alone (a bigint and a Python int both go to 2**256 - 1, and share
// their rows).
//
// A refusal must be the SDK's OWN -- X402Error INVALID_CONFIG in TypeScript, a
// ValueError in Python -- and name `paymentInfo.salt`: a TypeError escaping the
// canonicalizer is a crash, not a rule. And a refused string or integer longer
// than 8 characters must not come back with more than its first 8 in the
// message: 64 hex digits with no 0x is also what a private key looks like, and
// both SDKs show only its start.
console.log('');
console.log('PHASE 10 - the escrow salt: the same canonical hex and the same refusals in both SDKs');

const REFUSED = 'refused';
/** The canonical form: 0x + the given lowercase hex digits, left-padded to 64. */
const canon = (digits) => `0x${digits.padStart(64, '0')}`;
const str = (value) => ({ type: 'str', value });
/** A bigint in TypeScript, an int in Python. */
const int = (value) => ({ type: 'int', value: String(value) });
const bytes = (hex) => {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) fatal(`salt table: ${JSON.stringify(hex)} is not whole bytes of lowercase hex`);
  return { type: 'bytes', hex };
};
/** A JavaScript number: no Python input is this type (a float is not an int there). */
const num = (value) => ({ type: 'number', value: String(value) });

const SALT_CASES = [
  // 0x + 64 lowercase hex digits comes out, whatever the case or length that went in.
  { rule: 'form', input: str(`0x${'ab'.repeat(32)}`), expect: `0x${'ab'.repeat(32)}` },
  { rule: 'form', input: str(`0x${'AB'.repeat(32)}`), expect: `0x${'ab'.repeat(32)}` },
  { rule: 'form', input: str('0xC0ffEE'), expect: canon('c0ffee') },
  // Only decimal digits after the 0x, and still hex: a reader that took them as
  // decimal would give 0x3039. The hex-or-decimal split is what made one escrow
  // two nonces.
  { rule: 'form', input: str('0x12345'), expect: canon('12345') },
  { rule: 'form', input: str('0x1'), expect: canon('1') },
  { rule: 'form', input: str('0xabc'), expect: canon('abc') }, // odd: the integer 0xabc
  { rule: 'form', input: str('0x0'), expect: canon('0') },
  { rule: 'form', input: str(`0x${'0'.repeat(64)}`), expect: canon('0') },
  // A string with no 0x is refused, with hex letters or without.
  { rule: 'no 0x', input: str('12345'), expect: REFUSED },
  { rule: 'no 0x', input: str('abcdef'), expect: REFUSED },
  { rule: 'no 0x', input: str('ab'.repeat(32)), expect: REFUSED }, // the shape of a private key
  { rule: 'no 0x', input: str('0'), expect: REFUSED },
  // 0X is 0x, and comes out lowercase.
  { rule: '0X', input: str('0XABC'), expect: canon('abc') },
  { rule: '0X', input: str(`0X${'Ab'.repeat(32)}`), expect: `0x${'ab'.repeat(32)}` },
  // Whitespace around the salt is refused, never trimmed; inside it, it is not hex.
  { rule: 'whitespace', input: str(' 0xabc'), expect: REFUSED },
  { rule: 'whitespace', input: str('0xabc '), expect: REFUSED },
  { rule: 'whitespace', input: str('\t0xabc'), expect: REFUSED },
  // A regex `$` matches before a final newline in Python: a `match` that used it would take this.
  { rule: 'whitespace', input: str('0xabc\n'), expect: REFUSED },
  { rule: 'whitespace', input: str(`${String.fromCharCode(0xa0)}0xabc`), expect: REFUSED }, // a no-break space
  { rule: 'whitespace', input: str('0x abc'), expect: REFUSED },
  { rule: 'whitespace', input: str('0xab c'), expect: REFUSED },
  // Empty is refused, in every type that can be empty.
  { rule: 'empty', input: str(''), expect: REFUSED },
  { rule: 'empty', input: str('0x'), expect: REFUSED },
  { rule: 'empty', input: str('0X'), expect: REFUSED },
  { rule: 'empty', input: bytes(''), expect: REFUSED },
  // More than 64 hex digits is refused, even when the extra ones are leading zeros.
  { rule: 'over 64 digits', input: str(`0x${'0'.repeat(65)}`), expect: REFUSED },
  { rule: 'over 64 digits', input: str(`0x0${'f'.repeat(64)}`), expect: REFUSED },
  { rule: 'over 64 digits', input: str(`0x1${'0'.repeat(64)}`), expect: REFUSED },
  // 1 to 32 bytes, big-endian, left-padded to 32.
  { rule: 'bytes', input: bytes('01'), expect: canon('01') },
  { rule: 'bytes', input: bytes('00'), expect: canon('0') },
  // Big-endian, and a byte under 0x10 keeps both digits: 0x010f, not 0x0f01 or 0x01f.
  { rule: 'bytes', input: bytes('010f'), expect: canon('010f') },
  { rule: 'bytes', input: bytes('ab'.repeat(32)), expect: `0x${'ab'.repeat(32)}` },
  { rule: 'bytes', input: bytes('00'.repeat(32)), expect: canon('0') },
  { rule: 'bytes', input: bytes('00'.repeat(33)), expect: REFUSED },
  // An integer from 0 to 2**256 - 1; negative or larger is refused.
  { rule: 'integer', input: int(0), expect: canon('0') },
  { rule: 'integer', input: int(12345), expect: canon('3039') },
  { rule: 'integer', input: int(2n ** 53n), expect: canon('20000000000000') },
  { rule: 'integer', input: int(2n ** 256n - 1n), expect: `0x${'f'.repeat(64)}` },
  { rule: 'integer', input: int(2n ** 256n), expect: REFUSED },
  { rule: 'integer', input: int(-1), expect: REFUSED },
  { rule: 'integer', input: str('-0x1'), expect: REFUSED },
  // A JavaScript number is exact up to 2**53 - 1, and refused past it: JSON.parse
  // has already rounded it. Python has no such type, so these rows are TypeScript's.
  { rule: 'number', only: 'typescript', input: num(0), expect: canon('0') },
  { rule: 'number', only: 'typescript', input: num(12345), expect: canon('3039') },
  { rule: 'number', only: 'typescript', input: num(2 ** 53 - 1), expect: canon('1fffffffffffff') },
  { rule: 'number', only: 'typescript', input: num(2 ** 53), expect: REFUSED },
  { rule: 'number', only: 'typescript', input: num(-1), expect: REFUSED },
  { rule: 'number', only: 'typescript', input: num(1.5), expect: REFUSED },
  // A Python float is refused even when whole. The same JSON text `1.0` is the
  // number 1 to JavaScript, read as 0x...01 above: a wire asymmetry that a
  // producer writing the salt as a JSON number would see, kept visible here.
  { rule: 'float', only: 'python', input: { type: 'float', value: '1.0' }, expect: REFUSED },
  // Not hex, and not a salt.
  { rule: 'not hex', input: str('0xg1'), expect: REFUSED },
  // Each one is read by Python's int() somewhere: int('0x_1', 16) is 1, int of
  // the digits after the first 0x of '0x0x1' is 1, and int() reads Unicode
  // digits (Arabic-Indic 1 2 is 18, fullwidth 0 1 is 1).
  { rule: 'not hex', input: str('0x_1'), expect: REFUSED },
  { rule: 'not hex', input: str('0x0x1'), expect: REFUSED },
  { rule: 'not hex', input: str(`0x${String.fromCharCode(0x661, 0x662)}`), expect: REFUSED },
  { rule: 'not hex', input: str(`0x${String.fromCharCode(0xff10, 0xff11)}`), expect: REFUSED },
  { rule: 'type', input: { type: 'bool', value: true }, expect: REFUSED },
  { rule: 'type', input: { type: 'null' }, expect: REFUSED },
].map((c, index) => ({ ...c, id: `${index}:${c.rule}` }));

const SALT_RUNTIMES = ['typescript', 'python'];
const saltRunsIn = (c, name) => c.only === undefined || c.only === name;
const SALT_SHARED = SALT_CASES.filter((c) => c.only === undefined);
check(
  SALT_CASES.every((c) => c.only === undefined || SALT_RUNTIMES.includes(c.only)),
  'every single-language salt row names its language',
  JSON.stringify(SALT_CASES.filter((c) => c.only !== undefined && !SALT_RUNTIMES.includes(c.only)))
);

const saltRequest = (name) => ({
  op: 'canonical_salt',
  cases: SALT_CASES.filter((c) => saltRunsIn(c, name)).map(({ id, input }) => ({ id, input })),
});
const tsSalts = await ask(NODE, saltRequest('typescript'));
const pySalts = await ask(PY, saltRequest('python'));
console.log(`  python uvd-x402-sdk ${pySalts.version} (canonical_salt) / typescript dist (canonicalEscrowSalt)`);
const saltAnswers = {
  typescript: Object.fromEntries(tsSalts.results.map((r) => [r.id, r])),
  python: Object.fromEntries(pySalts.results.map((r) => [r.id, r])),
};

/** The refusal each SDK throws for a salt it will not read: anything else is a crash. */
const OWN_SALT_REFUSAL = { typescript: 'INVALID_CONFIG', python: 'ValueError' };
/** Both SDKs show at most this many characters of a refused value. */
const SALT_SHOWN_CHARS = 8;

/** Printable and ASCII: tabs, newlines and non-ASCII characters escaped. */
const ascii = (text) =>
  text.replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** `text`, or its first 24 characters and the length of what it shows. */
const clip = (text, length, unit) => (text.length > 24 ? `${text.slice(0, 24)}... (${length} ${unit})` : text);
function saltLabel(c) {
  const { input } = c;
  const shown =
    input.type === 'str'
      ? `str ${clip(ascii(JSON.stringify(input.value)), input.value.length, 'chars')}`
      : input.type === 'bytes'
        ? `${input.hex.length / 2} bytes${input.hex ? ` ${clip(input.hex, input.hex.length, 'hex digits')}` : ''}`
        : ['int', 'number', 'float', 'bool'].includes(input.type)
          ? `${input.type} ${clip(String(input.value), String(input.value).length, 'digits')}`
          : input.type;
  return `${c.id} ${shown}${c.only ? ` [${c.only} only]` : ''}`;
}
/** A canonical salt by its significant digits: the zeros that pad it to 64 are named, not printed. */
function shortHex(hex) {
  const significant = hex.slice(2).replace(/^0+(?=.)/, '');
  return significant.length === 64
    ? clip(hex, 64, 'hex digits')
    : `0x${clip(significant, significant.length, 'hex digits')} left-padded to 64 digits`;
}
const saltOutcome = (r) => (r === undefined ? 'no answer' : r.error !== undefined ? REFUSED : r.salt);
const saltDetail = (r) =>
  r === undefined ? 'no answer' : r.error !== undefined ? `${r.errorType}: ${r.error}` : `read it as ${r.salt}`;

for (const c of SALT_CASES) {
  const label = saltLabel(c);
  for (const name of SALT_RUNTIMES) {
    if (!saltRunsIn(c, name)) continue;
    const r = saltAnswers[name][c.id];
    if (c.expect !== REFUSED) {
      check(
        r?.error === undefined && r?.salt === c.expect,
        `${name} reads ${label} as ${shortHex(c.expect)}`,
        `${saltDetail(r)}; the table says ${c.expect}`
      );
      continue;
    }
    check(
      r?.error !== undefined && r.errorType === OWN_SALT_REFUSAL[name] && r.error.includes('paymentInfo.salt'),
      `${name} refuses ${label} with its own ${OWN_SALT_REFUSAL[name]}, naming paymentInfo.salt`,
      saltDetail(r)
    );
    const refusedText = c.input.type === 'str' || c.input.type === 'int' ? String(c.input.value) : '';
    if (refusedText.length > SALT_SHOWN_CHARS && r?.error !== undefined) {
      check(
        !r.error.includes(refusedText.slice(0, SALT_SHOWN_CHARS + 1)),
        `${name}'s refusal of ${label} shows at most its first ${SALT_SHOWN_CHARS} characters`,
        r.error
      );
    }
  }
  if (c.only === undefined) {
    const a = saltOutcome(saltAnswers.typescript[c.id]);
    const b = saltOutcome(saltAnswers.python[c.id]);
    check(a === b, `both SDKs read ${label} the same way`, `ts=${a} py=${b}`);
  }
}


// ── report ─────────────────────────────────────────────────────────────────
console.log('\n────────────────────────────────────────────────────────────');
if (failures.length) {
  console.error(`CROSS-LANGUAGE CONFORMANCE FAILED — ${failures.length} check(s):\n`);
  for (const failure of failures) console.error(`  · ${failure}`);
  process.exit(1);
}
console.log(
  `CROSS-LANGUAGE CONFORMANCE PASSED — ${checked} checks across 10 phases.\n` +
    `  ${SIGN_CASES.length} signatures produced live by TypeScript and verified live by Python,\n` +
    `  ${SIGN_CASES.length} produced live by Python and verified live by TypeScript,\n` +
    `  ${f3_3.verify_cases.length} matrix verdicts compared verifier to verifier,\n` +
    `  ${ENVELOPE_CASES.length} wires whose envelope both SDKs chose and built, compared body to body,\n` +
    `  ${PRICE_CASES.length} prices each SDK either billed or refused, compared integer to integer.\n` +
    `  ${LIFECYCLE_CASES.length} escrow lifecycle orders both SDKs signed, compared signature byte to byte
  AND document to document -- primaryType included, which no signature can prove.
  1 order with a 32-byte salt written as a JSON number: TypeScript refused it, Python signed it exactly.
  ${TEXT_CASES.length} orders handed to each SDK's signer as JSON text, the salt as bare digits and as a string:
  both SDKs read every digit and signed the release/real-salt bytes.
  ${DOMAIN_CASES.length} escrow pre-auths over the ${DOMAIN_CHAINS.length} rows of VERIFIED_USDC_DOMAINS: the table's domain
  signed by both, the same domain with its name or version changed refused by both.
  ${NUMBER_VERSION_CASES.length} pre-auths with the version as a JSON number: TypeScript refused them, Python signed "2".
  ${SALT_SHARED.length} escrow salts read by both canonicalizers against the referee's table, hex for hex and
  refusal for refusal; ${SALT_CASES.filter((c) => c.only === 'typescript').length} JavaScript numbers read by TypeScript alone, ${SALT_CASES.filter((c) => c.only === 'python').length} Python float by Python alone.
` +
    '  Nothing here was a stored-string comparison; both runtimes were invoked.'
);
