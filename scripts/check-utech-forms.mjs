import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FIELD_LIMITS, emptyApplication } from '../preview-v4/src/pages/utechApplicationState.mjs';
import { FORM_NAME, FORM_PATH, TEAM_EMAIL, buildNativeSubmission, applicationEmailLink } from '../preview-v4/src/pages/utechNativeForm.mjs';

// Pure integration-contract checks. No native submissions, API calls, or email.
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const html = read('public/__forms.html');
const id = '98ed8266-bfd3-48b3-901a-7fea15bb9b80';
const fields = [...Object.keys(FIELD_LIMITS), 'form-name', 'submissionId', 'subject'].sort();
let passed = 0;
const check = (name, run) => { run(); passed++; console.log(`PASS ${name}`); };
const attrs = tag => Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
const elements = [...html.matchAll(/<(?:input|textarea|select)\b[^>]*>/g)].map(match => attrs(match[0]));
const byName = Object.fromEntries(elements.map(element => [element.name, element]));

check('static blueprint is detectable with a stable form name and honeypot', () => {
  assert.equal(FORM_NAME, 'utech-application');
  assert.equal(FORM_PATH, '/__forms.html');
  const forms = [...html.matchAll(/<form\b[^>]*>/g)];
  assert.equal(forms.length, 1);
  const form = attrs(forms[0][0]);
  assert.equal(form.name, FORM_NAME);
  assert.equal(form.method, 'POST');
  assert.equal(form['data-netlify'], 'true');
  assert.equal(form['netlify-honeypot'], 'website');
  assert.match(forms[0][0], /\bhidden\b/);
  assert.equal(byName['form-name'].value, FORM_NAME);
});

check('every submitted field is registered exactly once, with matching browser limits', () => {
  assert.deepEqual(elements.map(element => element.name).sort(), fields);
  assert.equal(new Set(elements.map(element => element.name)).size, elements.length);
  for (const [name, max] of Object.entries(FIELD_LIMITS)) assert.equal(Number(byName[name].maxlength), max, name);
  assert.equal(byName.email.type, 'email'); // Netlify uses this named field for Reply-to.
  for (const name of ['form-name', 'submissionId', 'subject']) assert.equal(byName[name].type, 'hidden');
  assert.match(html, /<textarea\b[^>]*name="goal"/);
});

check('registration page remains hidden, unindexed, and free of active scripts', () => {
  assert.match(html, /<meta name="robots" content="noindex, nofollow"\s*\/>/);
  assert.doesNotMatch(html, /<script\b|\bon\w+\s*=/i);
  assert.match(read('preview-v4/vite.config.js'), /publicDir:[^\n]+new URL\('\.\.\/public'/);
});

const values = {
  ...emptyApplication().values,
  first: 'QA O’Neil & Example', last: 'Preview Δ', email: 'intake+qa@example.invalid',
  city: 'A&B = Town', region: 'Test Region', education: 'High school diploma or equivalent',
  track: 'AI agents and automation', format: 'Hybrid', goal: 'Synthetic test only.\nA + B = C & D. No email.',
  military: 'Prefer not to say', service: 'Prefer not to say', serviceType: 'Prefer not to say',
};

check('URL encoding round-trips all answers and the stable submission reference', () => {
  const before = JSON.stringify(values);
  const body = buildNativeSubmission(values, id);
  assert.equal(typeof body, 'string');
  const decoded = new URLSearchParams(body);
  assert.deepEqual([...decoded.keys()].sort(), fields);
  assert.equal(decoded.get('form-name'), FORM_NAME);
  assert.equal(decoded.get('submissionId'), id);
  for (const name of Object.keys(FIELD_LIMITS)) assert.equal(decoded.get(name), values[name], name);
  assert.ok(decoded.get('subject').includes('UTech'));
  assert.doesNotMatch(decoded.get('subject'), /[\r\n]/);
  assert.equal(JSON.stringify(values), before);
  assert.equal(buildNativeSubmission(values, id), body);
});

check('encoding does not introduce unregistered fields or alternate recipients', () => {
  const decoded = new URLSearchParams(buildNativeSubmission({ ...values, to: 'other@example.invalid', bcc: 'other@example.invalid', extra: 'unregistered' }, id));
  assert.deepEqual([...decoded.keys()].sort(), fields);
  assert.equal(decoded.has('to'), false);
  assert.equal(decoded.has('bcc'), false);
  assert.equal(decoded.getAll('website').length, 1);
  assert.equal(decoded.get('website'), '');
});

check('different explicit submissions retain distinct reference numbers', () => {
  const second = '12345678-1234-4234-9234-123456789abc';
  assert.equal(new URLSearchParams(buildNativeSubmission(values, second)).get('submissionId'), second);
  assert.equal(new URLSearchParams(buildNativeSubmission(values, id)).get('submissionId'), id);
});

check('invalid references cannot alter native notification subjects', () => {
  for (const reference of ['', 'not-a-reference', `${id}\nBcc: other@example.invalid`]) {
    assert.throws(() => buildNativeSubmission(values, reference), /Invalid application reference/);
  }
});

check('email backup has a fixed team destination, one applicant copy, and an encoded body', () => {
  assert.equal(TEAM_EMAIL, 'partnerships@hope1source.me');
  const link = new URL(applicationEmailLink(values, id));
  assert.equal(link.protocol, 'mailto:');
  assert.equal(decodeURIComponent(link.pathname), TEAM_EMAIL);
  assert.equal(link.searchParams.get('cc'), values.email);
  assert.deepEqual([...link.searchParams.keys()].sort(), ['body', 'cc', 'subject']);
  assert.ok(link.searchParams.get('subject').includes(id));
  assert.ok(link.searchParams.get('body').includes(values.goal));
  assert.ok(link.searchParams.get('body').includes(values.first));
  assert.equal(link.searchParams.has('bcc'), false);
  const same = new URL(applicationEmailLink({ ...values, email: 'Partnerships@Hope1Source.me' }, id));
  assert.equal(same.searchParams.has('cc'), false);
});

check('copy-only draft targets the applicant without sending another team copy', () => {
  const link = new URL(applicationEmailLink(values, id, true));
  assert.equal(decodeURIComponent(link.pathname), values.email);
  assert.equal(link.searchParams.has('cc'), false);
  assert.equal(link.searchParams.has('bcc'), false);
  assert.deepEqual([...link.searchParams.keys()].sort(), ['body', 'subject']);
});

check('applicant input cannot inject email recipients or mail headers', () => {
  for (const email of ['', 'name@example.invalid,other@example.invalid', 'Name <name@example.invalid>', 'name@example.invalid\r\nBcc: other@example.invalid']) {
    assert.equal(applicationEmailLink({ ...values, email }, id), '');
    assert.equal(applicationEmailLink({ ...values, email }, id, true), '');
  }
  const goal = 'Text &bcc=other@example.invalid\nSubject: stay in the body';
  const link = new URL(applicationEmailLink({ ...values, goal }, id));
  assert.equal(link.searchParams.has('bcc'), false);
  assert.ok(link.searchParams.get('body').includes(goal));
});

check('provider backend and runtime dependency are removed', () => {
  assert.equal(existsSync(new URL('netlify/functions/utech-application.mjs', root)), false);
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies?.['@netlify/blobs'], undefined);
  assert.equal(pkg.dependencies?.resend, undefined);
  assert.doesNotMatch(read('package-lock.json'), /"(?:@netlify\/blobs|resend)"/);
  assert.ok(pkg.scripts['check:utech'].includes('check-utech-client.mjs'));
  assert.ok(pkg.scripts['check:utech'].includes('check-utech-forms.mjs'));
});

if (process.argv.includes('--built')) check('published artifact contains the exact static registration blueprint', () => {
  const path = new URL('dist/v4/__forms.html', root);
  assert.equal(existsSync(path), true, `Missing ${fileURLToPath(path)}`);
  assert.equal(readFileSync(path, 'utf8'), html);
});

console.log(`Verified ${passed} native UTech Forms contracts without sending a submission or email.`);
