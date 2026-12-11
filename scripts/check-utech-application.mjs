import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { APPLICATION_FIELDS, MAX_BODY_BYTES, RETRY_SAFE_MS, config, createHandler, validateApplication } from '../netlify/functions/utech-application.mjs';

// All storage and mail transport are isolated fakes. These checks never contact a provider.
const ORIGIN = 'https://hope1source.org';
const CONTEXT = { deploy: { context: 'production' } };
const ENV = {
  UTECH_APPLICATIONS_ENABLED: 'true', UTECH_APPLICATION_ORIGIN: ORIGIN,
  UTECH_APPLICATION_FROM: 'UTech <applications@example.org>', RESEND_API_KEY: 'test-only-token',
  UTECH_IDEMPOTENCY_SECRET: 'test-only-stable-secret-at-least-32-bytes',
};
const APPLICATION = {
  first: 'Taylor', last: 'Example', email: 'taylor@example.org', city: 'Fairfax', region: 'Virginia',
  education: 'High school diploma or equivalent', track: 'Robotics and skilled trades',
  format: 'Hybrid', goal: 'Build accessible tools.\nLearn practical skills.', military: 'Veteran',
  service: 'Previously served', serviceType: 'Public education', website: '',
};

function memoryStore() {
  const records = new Map();
  const operations = [];
  return {
    records, operations,
    async get(key, options) {
      assert.deepEqual(options, { type: 'json', consistency: 'strong' });
      operations.push(['get', key]);
      return records.has(key) ? structuredClone(records.get(key)) : null;
    },
    async setJSON(key, value, options) {
      assert.deepEqual(options, { onlyIfNew: true });
      operations.push(['set', key]);
      if (records.has(key)) return { modified: false };
      records.set(key, structuredClone(value));
      return { modified: true };
    },
  };
}

function fakeProvider() {
  const accepted = new Map();
  const attempts = [];
  const send = async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails/batch');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer test-only-token');
    assert.ok(options.signal instanceof AbortSignal);
    const key = options.headers['Idempotency-Key'];
    const body = JSON.parse(options.body);
    attempts.push({ key, body });
    const old = accepted.get(key);
    if (old && old.raw !== options.body) return Response.json({ name: 'invalid_idempotent_request' }, { status: 409 });
    const result = old || { raw: options.body, response: { data: body.map(() => ({ id: randomUUID() })) } };
    accepted.set(key, result);
    return Response.json(result.response);
  };
  return { accepted, attempts, send };
}

function fixture(options = {}) {
  const store = options.store || memoryStore();
  const provider = options.provider || fakeProvider();
  const env = { ...ENV, ...options.env };
  const state = { time: Date.UTC(2026, 11, 11, 12) };
  const handler = createHandler(key => env[key], {
    storeFactory: options.storeFactory || (() => store), mailFetch: options.mailFetch || provider.send,
    now: () => state.time, ...options.dependencies,
  });
  return { store, provider, env, state, handler };
}

function request(application = APPLICATION, { id = randomUUID(), origin = ORIGIN, url = `${ORIGIN}/api/utech/application`, method = 'POST', headers = {}, raw } = {}) {
  return new Request(url, { method, headers: {
    Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': id, ...headers,
  }, ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(application) }) });
}

async function invoke(f, application = APPLICATION, options = {}, context = CONTEXT) {
  const response = await f.handler(request(application, options), context);
  const body = await response.json();
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  if (body.retryable) assert.equal(response.headers.get('retry-after'), '15');
  return { response, body };
}

let passed = 0;
async function check(name, run) {
  await run();
  passed += 1;
  console.log(`PASS ${name}`);
}

await check('exact field allowlist, options, bounds, email and control-character validation', async () => {
  for (const input of [
    null, [], 'application', {}, { ...APPLICATION, to: ['attacker@example.org'] },
    { ...APPLICATION, cc: 'attacker@example.org' }, { ...APPLICATION, from: 'attacker@example.org' },
    { ...APPLICATION, website: 'spam' }, { ...APPLICATION, website: null },
    { ...APPLICATION, first: '' }, { ...APPLICATION, first: 42 }, { ...APPLICATION, first: 'a'.repeat(81) },
    { ...APPLICATION, goal: 'a'.repeat(601) }, { ...APPLICATION, city: null },
    { ...APPLICATION, education: 'invented option' }, { ...APPLICATION, track: 'invented option' },
    { ...APPLICATION, military: 'invented option' }, { ...APPLICATION, format: 'invented option' },
    { ...APPLICATION, first: 'Taylor\nBcc: other@example.org' }, { ...APPLICATION, region: 'VA\tDC' },
    { ...APPLICATION, goal: 'hidden\u0000control' }, { ...APPLICATION, email: 'x@example.org,other@example.org' },
    { ...APPLICATION, email: 'Name <x@example.org>' }, { ...APPLICATION, email: 'x@example.org\nBcc: other@example.org' },
    { ...APPLICATION, email: 'a..b@example.org' }, { ...APPLICATION, email: 'a@-example.org' },
    JSON.parse('{"__proto__": {"to": "attacker@example.org"}}'),
  ]) {
    assert.equal(validateApplication(input), null);
    const f = fixture();
    const { response, body } = await invoke(f, input);
    assert.equal(response.status, 400);
    assert.equal(body.retryable, false);
    assert.equal(f.store.operations.length, 0);
    assert.equal(f.provider.attempts.length, 0);
  }
  const normalized = validateApplication({ ...APPLICATION, first: '  Jose\u0301  ', email: 'Taylor@EXAMPLE.ORG', goal: 'one\r\ntwo' });
  assert.equal(normalized.first, 'José');
  assert.equal(normalized.email, 'taylor@example.org');
  assert.equal(normalized.goal, 'one\ntwo');
  assert.equal(normalized.website, undefined);
  assert.ok(validateApplication({ first: 'Taylor', last: 'Example', email: 'taylor@example.org', education: 'Other', track: 'Undecided' }));
  for (const [key, field] of Object.entries(APPLICATION_FIELDS)) {
    for (const value of field.values || []) assert.ok(validateApplication({ ...APPLICATION, [key]: value }), `${key}: ${value}`);
  }
});

await check('method, origin, content type, body bytes and malformed input fail before storage or mail', async () => {
  const cases = [
    [{ method: 'GET' }, 405], [{ origin: 'https://other.example' }, 403],
    [{ url: 'https://preview.netlify.app/api/utech/application' }, 403],
    [{ headers: { 'Content-Type': 'text/plain' } }, 415],
    [{ headers: { 'Content-Length': String(MAX_BODY_BYTES + 1) } }, 413],
    [{ headers: { 'Content-Length': '0' }, raw: ' '.repeat(MAX_BODY_BYTES + 1) }, 413],
    [{ raw: '{invalid' }, 400], [{ raw: new Uint8Array([0xff]) }, 400],
    [{ id: 'not-a-uuid' }, 400], [{ raw: 'null' }, 400],
  ];
  for (const [options, status] of cases) {
    const f = fixture();
    const result = await invoke(f, APPLICATION, options);
    assert.equal(result.response.status, status);
    assert.equal(f.provider.attempts.length, 0);
    assert.equal(f.store.operations.length, 0);
  }
  assert.equal(config.rateLimit.windowSize, 60);
  assert.equal(config.rateLimit.windowLimit, 6);
  assert.deepEqual(config.rateLimit.aggregateBy, ['ip']);
});

await check('disabled, misconfigured, preview and missing deployment contexts cannot send', async () => {
  for (const env of [
    { UTECH_APPLICATIONS_ENABLED: 'false' }, { RESEND_API_KEY: '' },
    { UTECH_APPLICATION_ORIGIN: '' }, { UTECH_APPLICATION_ORIGIN: `${ORIGIN}/` },
    { UTECH_APPLICATION_ORIGIN: 'http://hope1source.org' },
    { UTECH_APPLICATION_FROM: 'bad sender' }, { UTECH_APPLICATION_FROM: 'x@example.org\nBcc: y@example.org' },
    { UTECH_IDEMPOTENCY_SECRET: 'short' },
  ]) {
    const f = fixture({ env });
    assert.equal((await invoke(f)).response.status, 503);
    assert.equal(f.store.operations.length, 0);
    assert.equal(f.provider.attempts.length, 0);
  }
  for (const context of [{}, { deploy: { context: 'deploy-preview' } }, { deploy: { context: 'branch-deploy' } }]) {
    const f = fixture();
    assert.equal((await invoke(f, APPLICATION, {}, context)).response.status, 503);
    assert.equal(f.store.operations.length, 0);
    assert.equal(f.provider.attempts.length, 0);
  }
});

await check('acceptance sends separate applicant and fixed partner messages, stores no application values', async () => {
  const f = fixture();
  const { response, body } = await invoke(f);
  assert.equal(response.status, 200);
  assert.equal(body.accepted, true);
  assert.match(body.receiptId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(body).sort(), ['accepted', 'receiptId']);
  assert.equal(f.provider.accepted.size, 1);
  const messages = f.provider.attempts[0].body;
  assert.deepEqual(messages.map(message => message.to), [['partnerships@hope1source.me'], ['taylor@example.org']]);
  for (const message of messages) {
    assert.deepEqual(Object.keys(message).sort(), ['from', 'subject', 'text', 'to']);
    assert.equal(message.from, ENV.UTECH_APPLICATION_FROM);
    assert.ok(message.text.includes(body.receiptId));
    assert.ok(message.text.includes('Learning goal: Build accessible tools.\nLearn practical skills.'));
  }
  const persisted = JSON.stringify([...f.store.records.entries()]);
  for (const value of ['Taylor', 'Example', 'taylor@example.org', 'Fairfax', 'Virginia', 'Veteran', APPLICATION.goal, ENV.RESEND_API_KEY, ENV.UTECH_IDEMPOTENCY_SECRET]) {
    assert.ok(!persisted.includes(value), `Sensitive application value was persisted: ${value}`);
  }
  assert.equal(f.store.records.size, 3);
});

await check('partner address as applicant receives one message', async () => {
  const f = fixture();
  assert.equal((await invoke(f, { ...APPLICATION, email: 'Partnerships@Hope1Source.me' })).response.status, 200);
  assert.deepEqual(f.provider.attempts[0].body.map(message => message.to), [['partnerships@hope1source.me']]);
});

await check('retry and a new tab with a new key reuse the durable acceptance receipt indefinitely', async () => {
  const f = fixture();
  const id = randomUUID();
  const first = await invoke(f, APPLICATION, { id });
  f.state.time += 5 * 24 * 60 * 60 * 1000;
  assert.deepEqual((await invoke(f, APPLICATION, { id })).body, first.body);
  assert.deepEqual((await invoke(f, { ...APPLICATION, email: 'Taylor@EXAMPLE.ORG' })).body, first.body);
  assert.equal(f.provider.attempts.length, 1);
  const restarted = fixture({ store: f.store, provider: f.provider });
  assert.deepEqual((await invoke(restarted)).body, first.body);
  assert.equal(f.provider.attempts.length, 1);
});

await check('one client key cannot be reused for changed application content', async () => {
  const f = fixture();
  const id = randomUUID();
  await invoke(f, APPLICATION, { id });
  const changed = await invoke(f, { ...APPLICATION, email: 'different@example.org' }, { id });
  assert.equal(changed.response.status, 409);
  assert.equal(changed.body.code, 'submission_key_conflict');
  assert.equal(changed.body.retryable, false);
  assert.equal(f.provider.accepted.size, 1);
});

await check('simultaneous submissions in many tabs produce one provider batch and one receipt', async () => {
  const f = fixture();
  const responses = await Promise.all(Array.from({ length: 12 }, () => invoke(f)));
  assert.ok(responses.every(result => result.response.status === 200));
  assert.equal(new Set(responses.map(result => result.body.receiptId)).size, 1);
  assert.equal(f.provider.accepted.size, 1);
  assert.equal(new Set(f.provider.attempts.map(attempt => attempt.key)).size, 1);
  assert.equal([...f.store.records.keys()].filter(key => key.startsWith('claims/')).length, 1);
  assert.equal([...f.store.records.keys()].filter(key => key.startsWith('accepted/')).length, 1);
});

await check('provider acceptance with a lost response retries the same provider idempotency key', async () => {
  const provider = fakeProvider();
  let drop = true;
  const f = fixture({ provider, mailFetch: async (...args) => {
    const response = await provider.send(...args);
    if (drop) { drop = false; throw new Error('Simulated timeout after provider acceptance'); }
    return response;
  } });
  const id = randomUUID();
  const first = await invoke(f, APPLICATION, { id });
  assert.equal(first.response.status, 502);
  assert.equal(first.body.retryable, true);
  f.state.time += 15_000;
  assert.equal((await invoke(f, APPLICATION, { id })).response.status, 200);
  assert.equal(provider.accepted.size, 1);
  assert.equal(provider.attempts[0].key, provider.attempts[1].key);
  assert.deepEqual(provider.attempts[0].body, provider.attempts[1].body);
});

await check('receipt storage outage after provider acceptance does not cause another email batch', async () => {
  const store = memoryStore();
  const original = store.setJSON.bind(store);
  let fail = true;
  store.setJSON = async (key, ...args) => {
    if (key.startsWith('accepted/') && fail) { fail = false; throw new Error('Simulated storage outage'); }
    return original(key, ...args);
  };
  const f = fixture({ store });
  const id = randomUUID();
  assert.equal((await invoke(f, APPLICATION, { id })).response.status, 502);
  assert.equal((await invoke(f, APPLICATION, { id })).response.status, 200);
  assert.equal(f.provider.accepted.size, 1);
});

await check('claim or key-binding storage outage fails before mail', async () => {
  for (const prefix of ['requests/', 'claims/']) {
    const store = memoryStore();
    const original = store.setJSON.bind(store);
    store.setJSON = async (key, ...args) => {
      if (key.startsWith(prefix)) throw new Error('Simulated storage outage');
      return original(key, ...args);
    };
    const f = fixture({ store });
    assert.equal((await invoke(f)).response.status, 502);
    assert.equal(f.provider.attempts.length, 0);
  }
  const f = fixture({ storeFactory: () => { throw new Error('No store'); } });
  assert.equal((await invoke(f)).response.status, 502);
  assert.equal(f.provider.attempts.length, 0);
});

await check('unresolved claim stops before provider keys expire, including a new tab', async () => {
  const f = fixture({ mailFetch: async () => { throw new Error('Timeout'); } });
  const id = randomUUID();
  assert.equal((await invoke(f, APPLICATION, { id })).response.status, 502);
  f.state.time += RETRY_SAFE_MS;
  for (const submissionId of [id, randomUUID()]) {
    const response = await invoke(f, APPLICATION, { id: submissionId });
    assert.equal(response.response.status, 409);
    assert.equal(response.body.status, 'uncertain');
    assert.equal(response.body.retryable, false);
  }
});

await check('sender config change preserves the original request while a retry is pending', async () => {
  const provider = fakeProvider();
  let timeout = true;
  const f = fixture({ provider, mailFetch: async (...args) => {
    const response = await provider.send(...args);
    if (timeout) { timeout = false; throw new Error('Timeout'); }
    return response;
  } });
  assert.equal((await invoke(f)).response.status, 502);
  f.env.UTECH_APPLICATION_FROM = 'New Sender <new@example.org>';
  assert.equal((await invoke(f)).response.status, 200);
  assert.equal(provider.accepted.size, 1);
  assert.equal(provider.attempts[1].body[0].from, ENV.UTECH_APPLICATION_FROM);
});

await check('message template mismatch fails closed without resending', async () => {
  const f = fixture({ mailFetch: async () => { throw new Error('Timeout'); } });
  await invoke(f);
  const [key, claim] = [...f.store.records].find(([key]) => key.startsWith('claims/'));
  f.store.records.set(key, { ...claim, messageDigest: 'changed' });
  const result = await invoke(f);
  assert.equal(result.response.status, 409);
  assert.equal(result.body.status, 'uncertain');
});

await check('transient and permanent provider failures expose no provider details or false acceptance', async () => {
  for (const status of [408, 409, 425, 429, 500, 503]) {
    const f = fixture({ mailFetch: async () => Response.json({ name: 'concurrent_idempotent_requests', message: 'private provider detail' }, { status }) });
    const result = await invoke(f);
    assert.equal(result.response.status, 502);
    assert.equal(result.body.retryable, true);
    assert.ok(!JSON.stringify(result.body).includes('private provider detail'));
    assert.equal([...f.store.records.keys()].filter(key => key.startsWith('accepted/')).length, 0);
  }
  for (const status of [400, 401, 403, 404, 422]) {
    const f = fixture({ mailFetch: async () => Response.json({ message: 'private provider detail' }, { status }) });
    const result = await invoke(f);
    assert.equal(result.response.status, 422);
    assert.equal(result.body.retryable, false);
    assert.equal(result.body.accepted, false);
  }
  const f = fixture({ mailFetch: async () => Response.json({ name: 'invalid_idempotent_request' }, { status: 409 }) });
  assert.equal((await invoke(f)).body.status, 'uncertain');
});

await check('partial, malformed or duplicate provider IDs never create an acceptance receipt', async () => {
  for (const payload of [{}, { data: [{ id: 'one' }] }, { data: [{ id: 'same' }, { id: 'same' }] }, { data: [{ id: null }, { id: 'two' }] }]) {
    const f = fixture({ mailFetch: async () => Response.json(payload) });
    assert.equal((await invoke(f)).response.status, 502);
    assert.equal([...f.store.records.keys()].filter(key => key.startsWith('accepted/')).length, 0);
  }
});

console.log(`Verified ${passed} UTech application backend checks without sending email.`);
