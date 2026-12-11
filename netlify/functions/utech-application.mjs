import { createHmac, randomUUID } from 'node:crypto';
import { getStore } from '@netlify/blobs';

const PARTNERSHIPS = 'partnerships@hope1source.me';
const STORE_NAME = 'utech-applications-v1-production';
const SCHEMA = 'january-june-2027-v1';
const TEMPLATE_VERSION = 1;
export const MAX_BODY_BYTES = 6144;
// Resend retains idempotency keys for 24 hours. Stop early if acceptance is unknown.
export const RETRY_SAFE_MS = 23 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const APPLICATION_FIELDS = {
  first: { label: 'First name', limit: 80, required: true },
  last: { label: 'Last name', limit: 80, required: true },
  email: { label: 'Email address', limit: 254, required: true },
  city: { label: 'City / locality', limit: 100 },
  region: { label: 'State / region', limit: 80 },
  education: { label: 'Highest education', limit: 100, required: true, values: [
    'Some high school', 'High school diploma or equivalent', 'Some college or vocational training',
    'Associate degree', 'Bachelor’s degree or higher', 'Other', 'Prefer not to say',
  ] },
  track: { label: 'Area of interest', limit: 100, required: true, values: [
    'AI agents and automation', 'Robotics and skilled trades',
    'Digital marketing or project management', 'Undecided',
  ] },
  format: { label: 'Preferred format', limit: 40, values: ['Remote', 'In person', 'Hybrid', 'No preference'] },
  goal: { label: 'Learning goal', limit: 600 },
  military: { label: 'Military or veteran status', limit: 80, values: [
    'Veteran', 'Active duty', 'Reserve or National Guard', 'Military spouse or dependent',
    'No military affiliation', 'Prefer not to say',
  ] },
  service: { label: 'Public-service status', limit: 80, values: [
    'Currently serving', 'Previously served', 'Current and prior service',
    'No public-service affiliation', 'Prefer not to say',
  ] },
  serviceType: { label: 'Public-service area', limit: 100, values: [
    'Federal, state, local, or tribal government', 'Public education',
    'Emergency response or public safety', 'AmeriCorps or other national service',
    'Nonprofit or community volunteer service', 'Other', 'Prefer not to say',
  ] },
};

export const config = {
  path: '/api/utech/application', method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 6 },
};

function reply(status, payload) {
  return Response.json(payload, { status, headers: {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(payload.retryable ? { 'Retry-After': '15' } : {}),
    ...(status === 405 ? { Allow: 'POST' } : {}),
  } });
}

const failure = (status, code, error, retryable = false, extra = {}) =>
  reply(status, { accepted: false, code, error, retryable, ...extra });
const transient = () => failure(502, 'acceptance_unconfirmed', 'Submission could not be confirmed. Your saved application can retry safely.', true);
const unavailable = () => failure(503, 'admissions_unavailable', 'Applications are temporarily unavailable. Your application is saved in this browser.', true);
const uncertain = () => failure(409, 'acceptance_uncertain', 'We could not confirm this submission. Contact partnerships@hope1source.me before submitting again.', false, { status: 'uncertain' });

function validEmail(value) {
  if (value.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(value)) return false;
  const [local, domain] = value.split('@');
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    domain.split('.').every(label => label.length > 0 && label.length <= 63 && !label.startsWith('-') && !label.endsWith('-'));
}

function validSender(value) {
  if (typeof value !== 'string' || value.length > 320 || /[\r\n\x00-\x1F\x7F]/.test(value)) return false;
  const address = value.match(/^[^<>]+<([^<>]+)>$/)?.[1] ?? value;
  return validEmail(address);
}

export function validateApplication(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const allowed = new Set([...Object.keys(APPLICATION_FIELDS), 'website']);
  if (Object.keys(input).some(key => !allowed.has(key))) return null;
  if (Object.hasOwn(input, 'website') && input.website !== '') return null;
  const output = {};
  for (const [key, field] of Object.entries(APPLICATION_FIELDS)) {
    const raw = Object.hasOwn(input, key) ? input[key] : '';
    if (typeof raw !== 'string' || raw.length > field.limit || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(raw)) return null;
    const value = raw.trim().normalize('NFC').replace(/\r\n?/g, '\n');
    if ((field.required && !value) || (key !== 'goal' && /[\n\t]/.test(value))) return null;
    if (field.values && value && !field.values.includes(value)) return null;
    output[key] = value;
  }
  if (!validEmail(output.email)) return null;
  // Treat address case consistently for duplicate protection and recipient comparison.
  output.email = output.email.toLowerCase();
  return output;
}

async function readBoundedJson(request) {
  if (!request.body) return { invalid: true };
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        return { tooLarge: true };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { value: JSON.parse(text + decoder.decode()) };
  } catch {
    return { invalid: true };
  } finally {
    reader.releaseLock();
  }
}

const hmac = (secret, value) => createHmac('sha256', secret).update(value).digest('hex');
const readRecord = (store, key) => store.get(key, { type: 'json', consistency: 'strong' });

// Records are immutable: onlyIfNew supplies create-once semantics, not a lease or counter.
async function createOnce(store, key, candidate) {
  const existing = await readRecord(store, key);
  if (existing !== null) return existing;
  const result = await store.setJSON(key, candidate, { onlyIfNew: true });
  if (result?.modified === true) return candidate;
  const winner = await readRecord(store, key);
  if (winner === null) throw new Error('Idempotency record unavailable');
  return winner;
}

function messagesFor(application, claim) {
  // Keep version 1 stable for unresolved claims across deployments. Any future template
  // version must retain its old renderer until all retry windows have closed.
  if (claim.templateVersion !== TEMPLATE_VERSION) return null;
  const details = Object.entries(APPLICATION_FIELDS)
    .map(([key, field]) => `${field.label}: ${application[key] || 'Not provided'}`).join('\n\n');
  const shared = `UTech application — January–June 2027\nReference: ${claim.receiptId}\n\n${details}`;
  const messages = [{
    from: claim.from, to: [PARTNERSHIPS], subject: 'UTech application — January–June 2027',
    text: `${shared}\n\nSubmitted through hope1source.org/utech.`,
  }];
  if (application.email !== PARTNERSHIPS) messages.push({
    from: claim.from, to: [application.email], subject: 'Your UTech application copy',
    text: `Thank you for applying to UTech. This is a copy of your application.\n\n${shared}\n\nQuestions or corrections? Email ${PARTNERSHIPS}.\nThis confirmation is not an admission decision.`,
  });
  return messages;
}

function validReceipt(receipt) {
  return receipt?.version === 1 && UUID.test(receipt.receiptId) && Number.isFinite(receipt.acceptedAt) &&
    Array.isArray(receipt.providerIds) && receipt.providerIds.length >= 1 && receipt.providerIds.length <= 2 &&
    receipt.providerIds.every(id => typeof id === 'string' && id.length > 0 && id.length < 200);
}

/** Inject storage, time, and provider transport for tests; the production path uses site-scoped Blobs. */
export function createHandler(env, {
  storeFactory = () => getStore({ name: STORE_NAME, consistency: 'strong' }),
  mailFetch = globalThis.fetch, now = Date.now, uuid = randomUUID,
} = {}) {
  return async (request, context = {}) => {
    if (request.method !== 'POST') return failure(405, 'invalid_method', 'Method not allowed.');
    if (env('UTECH_APPLICATIONS_ENABLED') !== 'true' || context.deploy?.context !== 'production') return unavailable();
    const origin = env('UTECH_APPLICATION_ORIGIN');
    const token = env('RESEND_API_KEY');
    const from = env('UTECH_APPLICATION_FROM');
    const secret = env('UTECH_IDEMPOTENCY_SECRET');
    let originUrl;
    try { originUrl = new URL(origin); } catch { return unavailable(); }
    if (originUrl.protocol !== 'https:' || originUrl.origin !== origin || !token || !validSender(from) ||
        typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) return unavailable();
    if (new URL(request.url).origin !== origin || request.headers.get('origin') !== origin) {
      return failure(403, 'invalid_origin', 'Origin not allowed.');
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
      return failure(415, 'invalid_content_type', 'Expected JSON.');
    }
    const declaredLength = request.headers.get('content-length');
    if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_BODY_BYTES)) {
      return failure(413, 'body_too_large', 'Application too large.');
    }
    const requestId = (request.headers.get('idempotency-key') || '').toLowerCase();
    if (!UUID.test(requestId)) return failure(400, 'invalid_submission_key', 'Invalid submission key.');
    const body = await readBoundedJson(request);
    if (body.tooLarge) return failure(413, 'body_too_large', 'Application too large.');
    const application = body.invalid ? null : validateApplication(body.value);
    if (!application) return failure(400, 'invalid_application', 'Check your application fields.');

    const digest = hmac(secret, `${SCHEMA}\n${JSON.stringify(application)}`);
    try {
      const store = storeFactory();
      const binding = await createOnce(store, `requests/${requestId}`, { version: 1, digest });
      if (binding?.version !== 1 || binding.digest !== digest) {
        return failure(409, 'submission_key_conflict', 'This submission key belongs to a different application.');
      }
      const receiptKey = `accepted/${digest}`;
      const existingReceipt = await readRecord(store, receiptKey);
      if (existingReceipt !== null) {
        return validReceipt(existingReceipt) ? reply(200, { accepted: true, receiptId: existingReceipt.receiptId }) : unavailable();
      }
      const candidate = { version: 1, templateVersion: TEMPLATE_VERSION, createdAt: now(), receiptId: uuid(), from };
      candidate.messageDigest = hmac(secret, JSON.stringify(messagesFor(application, candidate)));
      const claim = await createOnce(store, `claims/${digest}`, candidate);
      if (claim?.version !== 1 || !UUID.test(claim.receiptId) || !Number.isFinite(claim.createdAt) ||
          !validSender(claim.from) || claim.createdAt > now() + 300_000) return unavailable();
      const messages = messagesFor(application, claim);
      if (!messages || claim.messageDigest !== hmac(secret, JSON.stringify(messages)) || now() - claim.createdAt >= RETRY_SAFE_MS) return uncertain();

      const result = await mailFetch('https://api.resend.com/emails/batch', {
        method: 'POST', redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': `utech-v1/${claim.receiptId}` },
        body: JSON.stringify(messages), signal: AbortSignal.timeout(10_000),
      });
      let provider;
      try { provider = await result.json(); } catch { provider = null; }
      if (!result.ok) {
        if (result.status === 409 && provider?.name === 'invalid_idempotent_request') return uncertain();
        if ([400, 401, 403, 404, 422].includes(result.status)) {
          return failure(422, 'provider_rejected', 'The email service could not accept this application. Contact partnerships@hope1source.me.');
        }
        return transient();
      }
      const ids = provider?.data?.map?.(item => item?.id);
      if (!Array.isArray(ids) || ids.length !== messages.length || new Set(ids).size !== ids.length ||
          ids.some(id => typeof id !== 'string' || !id || id.length >= 200)) return transient();
      const receipt = await createOnce(store, receiptKey, {
        version: 1, receiptId: claim.receiptId, acceptedAt: now(), providerIds: ids,
      });
      if (!validReceipt(receipt) || receipt.receiptId !== claim.receiptId) return unavailable();
      // Provider acceptance is confirmed; this is not an inbox-delivery claim.
      return reply(200, { accepted: true, receiptId: receipt.receiptId });
    } catch {
      // Do not log applications, addresses, keys, provider responses, or storage errors.
      return transient();
    }
  };
}

export default async (request, context) => createHandler(
  key => globalThis.Netlify?.env?.get(key) ?? process.env[key],
)(request, context);
