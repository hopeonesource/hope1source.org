import assert from 'node:assert/strict'
import {
  STORAGE_KEY, JOURNAL_PREFIX, RETRY_OFFSETS, FIELD_LIMITS,
  emptyApplication, parseApplication, createSubmission, dueAttempt, failedSubmission,
  applyApplicationChange, readApplicationJournal, flushApplicationJournal,
} from '../preview-v4/src/pages/utechApplicationState.mjs'

// Pure state tests with an in-memory Storage interface: no React replacement, browser, network, or email calls.
let passed = 0
const test = (name, run) => { run(); passed++; console.log(`PASS ${name}`) }
const START = 1_796_968_800_000
const ID = '98ed8266-bfd3-48b3-901a-7fea15bb9b80'
const EXPECTED_SECONDS = [0, 15, 30, 45, 60, 75, 90, 105, 120, 720]
const values = () => ({
  ...emptyApplication().values,
  first: 'QA O’Neil', last: 'Preview Δ', email: 'intake-qa@example.invalid',
  city: 'Test City', region: 'Test Region',
  education: 'High school diploma or equivalent', track: 'AI agents and automation',
  format: 'Hybrid', goal: 'Synthetic test only.\nNo application or email.',
  military: 'Prefer not to say', service: 'Prefer not to say', serviceType: 'Prefer not to say',
})
const draft = (change = {}) => ({ ...emptyApplication(), values: values(), ...change })
const pending = (change = {}) => ({ ...createSubmission(values(), ID, START), ...change })
const restore = state => parseApplication(JSON.stringify(state))
const rejectPending = change => assert.equal(restore(draft({ pending: pending(change) })), null)
const snapshot = object => JSON.stringify(object)

// Product timing contract: retry every 15 seconds for 2 minutes, then 10 minutes later.
test('stable persisted key and exact retry schedule', () => {
  assert.equal(STORAGE_KEY, 'utech.application.v1')
  assert.deepEqual(RETRY_OFFSETS, EXPECTED_SECONDS.map(seconds => seconds * 1000))
  assert.equal(RETRY_OFFSETS[9] - RETRY_OFFSETS[8], 600_000)
})
test('new applications do not contain a submission or receipt', () => {
  const state = emptyApplication()
  assert.equal(state.version, 1)
  assert.equal(state.step, 0)
  assert.equal(state.pending, null)
  assert.equal(state.receipt, null)
  assert.deepEqual(Object.keys(state.values), Object.keys(FIELD_LIMITS))
  assert(Object.values(state.values).every(value => value === ''))
})
test('independent empty applications cannot overwrite one another', () => {
  const one = emptyApplication(), two = emptyApplication()
  one.values.first = 'Changed'
  one.step = 3
  assert.equal(two.values.first, '')
  assert.equal(two.step, 0)
})
for (const step of [0, 1, 2, 3]) test(`draft values and step ${step} survive serialization`, () => {
  const original = draft({ step })
  assert.deepEqual(restore(original), original)
  assert.equal(restore(original).pending, null)
})
test('incomplete and invalid input remains an unsent draft', () => {
  const state = draft({ values: { ...emptyApplication().values, first: 'A', email: 'unfinished@' }, step: 0 })
  assert.deepEqual(restore(state), state)
  assert.equal(restore(state).pending, null)
})
test('clearing a field persists the empty value', () => {
  const state = draft()
  state.values.city = ''
  state.values.goal = ''
  assert.equal(restore(state).values.city, '')
  assert.equal(restore(state).values.goal, '')
})
test('all field maxima can be persisted exactly', () => {
  const state = draft({ values: Object.fromEntries(Object.entries(FIELD_LIMITS).map(([key, limit]) => [key, 'x'.repeat(limit)])) })
  assert.deepEqual(restore(state).values, state.values)
})
for (const field of Object.keys(FIELD_LIMITS)) {
  test(`missing ${field} rejects a corrupted draft`, () => {
    const state = draft(); delete state.values[field]
    assert.equal(restore(state), null)
  })
  test(`non-string ${field} rejects a corrupted draft`, () => {
    assert.equal(restore(draft({ values: { ...values(), [field]: 42 } })), null)
  })
  test(`over-limit ${field} rejects a corrupted draft`, () => {
    assert.equal(restore(draft({ values: { ...values(), [field]: 'x'.repeat(FIELD_LIMITS[field] + 1) } })), null)
  })
}
test('unknown persisted fields and top-level properties are discarded', () => {
  const state = draft({ extraState: 'not part of the contract' })
  state.values.unrecognized = 'not forwarded'
  const result = restore(state)
  assert.deepEqual(result, draft())
  assert.equal(Object.hasOwn(result.values, 'unrecognized'), false)
})
test('unknown prototype-shaped JSON keys do not become application fields', () => {
  const raw = JSON.stringify(draft()).replace('"first":', '"__proto__":{"polluted":true},"first":')
  const result = parseApplication(raw)
  assert(result)
  assert.equal(Object.hasOwn(result.values, '__proto__'), false)
  assert.equal(result.values.polluted, undefined)
  assert.equal(Object.getPrototypeOf(result.values), Object.prototype)
})
for (const [name, raw] of [
  ['missing', null], ['empty', ''], ['malformed JSON', '{'], ['JSON null', 'null'],
  ['array', '[]'], ['primitive string', '"draft"'], ['primitive number', '3'],
  ['oversized text', JSON.stringify(draft()) + ' '.repeat(5_000_001)],
]) test(`${name} persisted input fails closed`, () => assert.equal(parseApplication(raw), null))
for (const [name, change] of [
  ['old version', { version: 0 }], ['future version', { version: 2 }],
  ['missing values', { values: undefined }], ['array values', { values: [] }],
  ['negative step', { step: -1 }], ['beyond-review step', { step: 4 }],
  ['fractional step', { step: 1.5 }], ['string step', { step: '1' }],
]) test(`${name} cannot restore as an application`, () => assert.equal(restore(draft(change)), null))

test('creating a submission snapshots consented values without mutating the draft', () => {
  const input = values(), original = { ...input }
  const queue = createSubmission(input, ID, START)
  assert.deepEqual(input, original)
  assert.notEqual(queue.values, input)
  assert.deepEqual(queue, { id: ID, values: original, startedAt: START, nextAttempt: 0, nextAttemptAt: START, status: 'queued', error: '', code: '' })
  input.first = 'A later draft edit'
  assert.equal(queue.values.first, original.first)
  queue.values.goal = 'A separate object'
  assert.equal(input.goal, original.goal)
})
for (const [status, nextAttempt, nextAttemptAt] of [
  ['queued', 0, START], ['sending', 1, START + 15_000], ['waiting', 1, START + 15_000],
  ['exhausted', 10, null], ['blocked', 1, null],
]) test(`${status} queue survives reload with stable identifier and payload`, () => {
  const queue = pending({ status, nextAttempt, nextAttemptAt })
  const state = restore(draft({ step: 0, pending: queue }))
  assert.deepEqual(state.pending, queue)
  assert.deepEqual(state.values, queue.values)
  assert.equal(state.step, 3)
  assert.equal(state.receipt, null)
})
test('pending consented snapshot takes precedence over newer draft fields on hydration', () => {
  const queued = pending()
  const state = restore(draft({ values: { ...values(), first: 'Unconsented later value' }, step: 1, pending: queued }))
  assert.equal(state.values.first, queued.values.first)
  assert.notEqual(state.values, state.pending.values)
  state.values.first = 'Changed display copy'
  assert.equal(state.pending.values.first, queued.values.first)
  assert.equal(state.step, 3)
})
test('pending metadata is bounded before being rendered', () => {
  const queue = restore(draft({ pending: pending({ error: 'x'.repeat(500), code: 'y'.repeat(200) }) })).pending
  assert.equal(queue.error.length, 300)
  assert.equal(queue.code.length, 80)
})
test('untrusted non-string error metadata is discarded', () => {
  const queue = restore(draft({ pending: pending({ error: { message: 'not text' }, code: 500 }) })).pending
  assert.equal(queue.error, '')
  assert.equal(queue.code, '')
})
test('final in-flight attempt retains its deadline and consumed counter on reload', () => {
  const deadline = START + 732_000
  const result = restore(draft({ pending: pending({ status: 'sending', nextAttempt: 10, nextAttemptAt: deadline }) }))
  assert.equal(result.pending.status, 'sending')
  assert.equal(result.pending.id, ID)
  assert.equal(result.pending.nextAttemptAt, deadline)
  assert.equal(dueAttempt(result.pending, deadline), RETRY_OFFSETS.length)
  assert.equal(failedSubmission(result.pending, {}, deadline).status, 'exhausted')
})
test('legacy final in-flight record without a deadline restores exhausted without another automatic attempt', () => {
  const state = restore(draft({ pending: pending({ status: 'sending', nextAttempt: 10, nextAttemptAt: null }) }))
  assert.equal(state.pending.status, 'exhausted')
  assert.equal(state.pending.nextAttempt, RETRY_OFFSETS.length)
  assert.equal(state.pending.nextAttemptAt, null)
  assert.equal(state.pending.id, ID)
})
for (const [name, change] of [
  ['missing identifier', { id: undefined }], ['invalid identifier', { id: 'not-a-uuid' }],
  ['non-v4 identifier', { id: '98ed8266-bfd3-18b3-901a-7fea15bb9b80' }],
  ['invalid variant identifier', { id: '98ed8266-bfd3-48b3-101a-7fea15bb9b80' }],
  ['negative start', { startedAt: -1 }], ['non-number start', { startedAt: 'now' }],
  ['missing start', { startedAt: undefined }], ['negative next attempt', { nextAttempt: -1 }],
  ['excess next attempt', { nextAttempt: 11 }], ['fractional next attempt', { nextAttempt: 1.5 }],
  ['string next attempt', { nextAttempt: '1' }], ['unknown status', { status: 'accepted' }],
  ['negative next time', { nextAttemptAt: -1 }], ['non-number next time', { nextAttemptAt: 'later' }],
  ['missing next time', { nextAttemptAt: undefined }], ['array pending values', { values: [] }],
]) test(`${name} rejects a corrupt pending submission`, () => rejectPending(change))
test('invalid pending field data rejects the complete record', () => {
  rejectPending({ values: { ...values(), email: 'x'.repeat(255) } })
})
test('hydration does not manufacture acceptance for a pending queue', () => {
  const state = restore(draft({ pending: pending(), receipt: { id: 'old-receipt', at: START } }))
  assert(state.pending)
  assert.equal(state.receipt, null)
})
test('accepted receipt and original answers survive reload without a queue', () => {
  const original = draft({ step: 3, receipt: { id: 'opaque-receipt-123', at: START } })
  assert.deepEqual(restore(original), original)
  assert.equal(restore(original).pending, null)
})
for (const receipt of [
  { id: 123, at: START }, { id: '', at: START }, { id: '   ', at: START }, { id: 'x'.repeat(101), at: START },
  { id: 'receipt', at: -1 }, { id: 'receipt', at: 'now' }, { id: 'receipt' },
]) test(`invalid accepted receipt ${JSON.stringify(receipt)} fails closed`, () => assert.equal(restore(draft({ receipt })), null))

for (const [index, seconds] of EXPECTED_SECONDS.entries()) test(`retry slot ${index} occurs at ${seconds}s`, () => {
  const queue = pending({ nextAttempt: index })
  const before = snapshot(queue)
  assert.equal(dueAttempt(queue, START + seconds * 1000), index)
  assert.equal(snapshot(queue), before)
})
for (let index = 1; index < EXPECTED_SECONDS.length; index++) test(`retry slot ${index} is not selected one millisecond early`, () => {
  assert.equal(dueAttempt(pending(), START + EXPECTED_SECONDS[index] * 1000 - 1), index - 1)
})
for (const [elapsed, expectedIndex] of [[61_000, 4], [119_999, 7], [120_000, 8], [719_999, 8], [720_000, 9], [3_600_000, 9]]) {
  test(`resume after ${elapsed}ms selects one latest due slot`, () => {
    assert.equal(dueAttempt(pending(), START + elapsed), expectedIndex)
  })
}
test('an already consumed slot is never selected again', () => {
  assert.equal(dueAttempt(pending({ nextAttempt: 5 }), START + 60_000), 5)
  assert.equal(dueAttempt(pending({ nextAttempt: 10 }), START + 3_600_000), 10)
})
test('complete failure schedule has exactly ten attempts with stable payload and identity', () => {
  let queue = pending()
  const payload = snapshot(queue.values), times = []
  for (const seconds of EXPECTED_SECONDS) {
    const now = START + seconds * 1000
    const index = dueAttempt(queue, now)
    times.push(now)
    const attempt = { ...queue, status: 'sending', nextAttempt: index + 1 }
    queue = failedSubmission(attempt, {}, now)
    assert.equal(queue.id, ID)
    assert.equal(snapshot(queue.values), payload)
    assert.equal(queue.startedAt, START)
  }
  assert.deepEqual(times.map(time => (time - START) / 1000), EXPECTED_SECONDS)
  assert.equal(queue.status, 'exhausted')
  assert.equal(queue.nextAttempt, 10)
  assert.equal(queue.nextAttemptAt, null)
})
test('missed short slots are skipped rather than replayed as a burst', () => {
  const queue = pending({ nextAttempt: 1, nextAttemptAt: START + 15_000 })
  const index = dueAttempt(queue, START + 68_000)
  assert.equal(index, 4)
  const afterFailure = failedSubmission({ ...queue, nextAttempt: index + 1 }, {}, START + 68_000)
  assert.equal(afterFailure.nextAttempt, 5)
  assert.equal(afterFailure.nextAttemptAt, START + 75_000)
})
test('Retry-After is a lower bound without restarting the submission window', () => {
  const attempt = pending({ status: 'sending', nextAttempt: 1 })
  const before = snapshot(attempt)
  const result = failedSubmission(attempt, { retryAfter: 60_000, code: 'rate_limited', error: 'Try later' }, START + 500)
  assert.equal(result.status, 'waiting')
  assert.equal(result.nextAttemptAt, START + 60_500)
  assert.equal(result.startedAt, START)
  assert.equal(result.id, ID)
  assert.equal(result.code, 'rate_limited')
  assert.equal(result.error, 'Try later')
  assert.equal(snapshot(attempt), before)
  assert.equal(dueAttempt(result, result.nextAttemptAt), 4)
})
test('short Retry-After cannot move the planned retry earlier', () => {
  assert.equal(failedSubmission(pending({ nextAttempt: 1 }), { retryAfter: 1000 }, START + 500).nextAttemptAt, START + 15_000)
})
test('the long retry remains scheduled 10 minutes after the 2-minute attempt', () => {
  const result = failedSubmission(pending({ nextAttempt: 9 }), {}, START + 120_000)
  assert.equal(result.nextAttemptAt, START + 720_000)
  assert.equal(result.status, 'waiting')
})
for (const code of ['invalid_application', 'acceptance_uncertain', 'submission_key_conflict']) test(`${code} terminal failure never schedules an automatic retry`, () => {
  const result = failedSubmission(pending({ nextAttempt: 1 }), { retryable: false, code, error: 'Action required', retryAfter: 60_000 }, START)
  assert.equal(result.status, 'blocked')
  assert.equal(result.nextAttemptAt, null)
  assert.equal(result.id, ID)
  assert.deepEqual(result.values, values())
  assert.equal(result.code, code)
})
test('retryable failure after the last slot exhausts automatic attempts', () => {
  const result = failedSubmission(pending({ nextAttempt: 10 }), { retryAfter: 60_000 }, START + 720_000)
  assert.equal(result.status, 'exhausted')
  assert.equal(result.nextAttemptAt, null)
})
test('manual retry can reuse the original identifier and exact consented payload', () => {
  const original = pending({ status: 'exhausted', nextAttempt: 10, nextAttemptAt: null })
  const later = START + 3_600_000
  const restarted = createSubmission(original.values, original.id, later)
  assert.equal(restarted.id, original.id)
  assert.deepEqual(restarted.values, original.values)
  assert.notEqual(restarted.values, original.values)
  assert.equal(restarted.startedAt, later)
  assert.equal(restarted.nextAttempt, 0)
  assert.equal(restarted.nextAttemptAt, later)
  assert.equal(restarted.status, 'queued')
})

class MemoryStorage {
  constructor(entries = []) { this.map = new Map(entries); this.sets = 0; this.removes = 0 }
  get length() { return this.map.size }
  key(index) { return [...this.map.keys()][index] ?? null }
  getItem(key) { return this.map.get(String(key)) ?? null }
  setItem(key, value) { if (++this.sets === this.failSet) throw new Error('Simulated interrupted write'); this.map.set(String(key), String(value)) }
  removeItem(key) { if (++this.removes === this.failRemove) throw new Error('Simulated interrupted deletion'); this.map.delete(String(key)) }
  clone() { return new MemoryStorage(this.map) }
}
const changeId = n => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
const change = (n, type, fields = {}) => ({ id: changeId(n), at: START + n, order: n, type, ...(type === 'submit' ? { values: values() } : {}), ...fields })
const append = (storage, operation) => storage.setItem(JOURNAL_PREFIX + operation.id, JSON.stringify(operation))
const storageWith = (state = draft()) => new MemoryStorage([[STORAGE_KEY, JSON.stringify(state)], ['unrelated.setting', 'preserve']])
const stripApplied = state => { const copy = { ...state }; delete copy.appliedChanges; return copy }
const recover = storage => stripApplied(readApplicationJournal(storage).state)

test('honeypot text is retained up to 200 characters in drafts and submission snapshots', () => {
  assert.equal(FIELD_LIMITS.website, 200)
  const state = draft({ values: { ...values(), website: 'x'.repeat(200) } })
  assert.equal(restore(state).values.website.length, 200)
  assert.equal(createSubmission(state.values, ID, START).values.website.length, 200)
})
test('journal prefix separates operation records from the combined record', () => assert.equal(JOURNAL_PREFIX, STORAGE_KEY + '.change.'))
test('closing before flush preserves each field and the latest step in a fresh reader', () => {
  const storage = storageWith()
  append(storage, change(1, 'field', { key: 'first', value: 'Close-safe' }))
  append(storage, change(2, 'field', { key: 'email', value: 'close@example.invalid' }))
  append(storage, change(3, 'step', { step: 2 }))
  const expected = draft({ values: { ...values(), first: 'Close-safe', email: 'close@example.invalid' }, step: 2 })
  assert.deepEqual(recover(storage.clone()), expected)
  assert.equal(parseApplication(storage.getItem(STORAGE_KEY)).values.first, values().first)
  assert.equal(storage.length, 5)
})
test('concurrent separate-field operations merge independent of storage insertion order', () => {
  const storage = storageWith()
  append(storage, change(3, 'field', { key: 'first', value: 'Newest first' }))
  append(storage, change(1, 'field', { key: 'first', value: 'Older first' }))
  append(storage, change(2, 'field', { key: 'last', value: 'Other tab' }))
  assert.equal(recover(storage).values.first, 'Newest first')
  assert.equal(recover(storage).values.last, 'Other tab')
})
test('same-timestamp operations use sequence then UUID for deterministic replay', () => {
  const storage = storageWith()
  append(storage, change(3, 'field', { at: START, order: 2, key: 'first', value: 'Final UUID' }))
  append(storage, change(2, 'field', { at: START, order: 2, key: 'first', value: 'Prior UUID' }))
  append(storage, change(1, 'field', { at: START, order: 1, key: 'first', value: 'Prior sequence' }))
  assert.equal(recover(storage).values.first, 'Final UUID')
})
test('only a submit operation creates a queue and replays a stable consented snapshot', () => {
  const storage = storageWith()
  append(storage, change(1, 'field', { key: 'first', value: 'Consented' }))
  append(storage, change(2, 'step', { step: 3 }))
  assert.equal(recover(storage).pending, null)
  append(storage, change(3, 'submit', { submissionId: ID, values: { ...values(), first: 'Consented' } }))
  append(storage, change(4, 'field', { key: 'first', value: 'Forbidden after send' }))
  const first = recover(storage), second = recover(storage.clone())
  assert.deepEqual(second, first)
  assert.equal(first.pending.id, ID)
  assert.equal(first.pending.startedAt, START + 3)
  assert.equal(first.pending.values.first, 'Consented')
  assert.equal(first.values.first, 'Consented')
  assert.equal(first.step, 3)
})
test('submit keeps the reviewed snapshot when another tab changes the draft before flush', () => {
  const reviewed = values(), storage = storageWith()
  append(storage, change(1, 'field', { key: 'goal', value: 'Other tab unreviewed change' }))
  append(storage, change(2, 'submit', { submissionId: ID, values: reviewed }))
  append(storage, change(3, 'field', { key: 'email', value: 'later@example.invalid' }))
  const result = recover(storage)
  assert.deepEqual(result.values, reviewed)
  assert.deepEqual(result.pending.values, reviewed)
  assert.equal(result.pending.id, ID)
  assert.deepEqual(stripApplied(flushApplicationJournal(storage)), result)
})
test('a submit journal entry without a valid reviewed snapshot never creates a queue', () => {
  const storage = storageWith()
  append(storage, change(1, 'submit', { submissionId: ID, values: undefined }))
  append(storage, change(2, 'submit', { submissionId: ID, values: { ...values(), email: 7 } }))
  assert.equal(recover(storage).pending, null)
})
test('replayed repeated submit cannot replace the first queued identity or payload', () => {
  const storage = storageWith()
  append(storage, change(1, 'submit', { submissionId: ID }))
  append(storage, change(2, 'submit', { submissionId: changeId(100) }))
  assert.equal(recover(storage).pending.id, ID)
  assert.equal(recover(storage).pending.startedAt, START + 1)
})
test('an accepted journal operation survives closing and cannot be revived by stale requests', () => {
  const storage = storageWith(draft({ step: 3, pending: pending() }))
  append(storage, change(1, 'accepted', { submissionId: ID, receiptId: 'journal-receipt' }))
  append(storage, change(2, 'failed', { pending: pending({ status: 'waiting' }) }))
  append(storage, change(3, 'attempt', { pending: pending({ status: 'sending' }) }))
  append(storage, change(4, 'submit', { submissionId: changeId(100) }))
  const result = recover(storage)
  assert.equal(result.pending, null)
  assert.deepEqual(result.receipt, { id: 'journal-receipt', at: START + 1 })
  assert.deepEqual(result.values, values())
})
test('journaled failure state and a final in-flight deadline survive reload exactly', () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  const waiting = pending({ status: 'waiting', nextAttempt: 9, nextAttemptAt: START + 720_000, error: 'Offline' })
  append(storage, change(1, 'failed', { pending: waiting }))
  assert.deepEqual(recover(storage).pending, waiting)
  const sending = { ...waiting, status: 'sending', nextAttempt: 10, nextAttemptAt: START + 732_000 }
  append(storage, change(2, 'attempt', { pending: sending }))
  assert.deepEqual(recover(storage).pending, sending)
})
test('journaled manual retry retains original identifier and immutable payload', () => {
  const queue = pending({ status: 'exhausted', nextAttempt: 10, nextAttemptAt: null })
  const storage = storageWith(draft({ pending: queue, step: 3 }))
  append(storage, change(1, 'retry', { at: START + 3_600_000 }))
  const result = recover(storage).pending
  assert.equal(result.id, ID)
  assert.deepEqual(result.values, queue.values)
  assert.equal(result.startedAt, START + 3_600_000)
  assert.equal(result.nextAttempt, 0)
})
for (const scenario of ['before combined write', 'before first deletion', 'during deletions', 'before compaction']) test(`interruption ${scenario} recovers without duplicating clear or submit`, () => {
  const storage = storageWith(draft({ receipt: { id: 'prior-receipt', at: START - 1 } }))
  append(storage, change(1, 'clear'))
  append(storage, change(2, 'field', { key: 'first', value: 'After clear' }))
  append(storage, change(3, 'field', { key: 'email', value: 'after@example.invalid' }))
  append(storage, change(4, 'submit', { submissionId: ID, values: { ...emptyApplication().values, first: 'After clear', email: 'after@example.invalid' } }))
  const expected = recover(storage)
  storage.sets = 0; storage.removes = 0
  if (scenario === 'before combined write') storage.failSet = 1
  if (scenario === 'before first deletion') storage.failRemove = 1
  if (scenario === 'during deletions') storage.failRemove = 3
  if (scenario === 'before compaction') storage.failSet = 2
  assert.throws(() => flushApplicationJournal(storage), /Simulated interrupted/)
  const reopened = storage.clone()
  assert.deepEqual(recover(reopened), expected)
  assert.equal(recover(reopened).pending.id, ID)
  assert.equal(recover(reopened).pending.startedAt, START + 4)
  assert.deepEqual(stripApplied(flushApplicationJournal(reopened)), expected)
  assert.deepEqual(recover(reopened.clone()), expected)
  assert.equal(reopened.getItem('unrelated.setting'), 'preserve')
  assert.equal([...reopened.map.keys()].some(key => key.startsWith(JOURNAL_PREFIX)), false)
  assert.deepEqual(parseApplication(reopened.getItem(STORAGE_KEY)).appliedChanges, [])
})
test('an already-applied retained clear cannot erase a subsequently saved draft', () => {
  const storage = storageWith(draft({ values: { ...values(), first: 'After prior clear' }, appliedChanges: [changeId(1)] }))
  append(storage, change(1, 'clear'))
  assert.equal(recover(storage).values.first, 'After prior clear')
  assert.equal(stripApplied(flushApplicationJournal(storage)).values.first, 'After prior clear')
})
test('an already-applied retained submit cannot create a new queue on replay', () => {
  const storage = storageWith(draft({ appliedChanges: [changeId(1)] }))
  append(storage, change(1, 'submit', { submissionId: ID }))
  assert.equal(recover(storage).pending, null)
  assert.equal(flushApplicationJournal(storage).pending, null)
})
test('flush is idempotent and never deletes unrelated or malformed records', () => {
  const storage = storageWith()
  append(storage, change(1, 'field', { key: 'city', value: 'Merged city' }))
  storage.setItem(JOURNAL_PREFIX + 'broken', '{broken')
  const once = flushApplicationJournal(storage), twice = flushApplicationJournal(storage)
  assert.deepEqual(twice, once)
  assert.equal(storage.getItem('unrelated.setting'), 'preserve')
  assert.equal(storage.getItem(JOURNAL_PREFIX + 'broken'), '{broken')
})
test('malformed journal envelopes do not alter state or create a submission', () => {
  const storage = storageWith()
  for (const [n, operation] of [
    [1, { id: 'bad', at: START, type: 'submit', submissionId: ID }],
    [2, { id: changeId(2), at: -1, type: 'submit', submissionId: ID }],
    [3, { id: changeId(3), at: 'now', type: 'submit', submissionId: ID }],
    [4, { id: changeId(4), at: START, type: 3, submissionId: ID }],
  ]) storage.setItem(JOURNAL_PREFIX + n, JSON.stringify(operation))
  const before = [...storage.map]
  assert.deepEqual(recover(storage), draft())
  assert.deepEqual([...storage.map], before)
})
test('malformed operation bodies are rejected by replay without losing good changes', () => {
  const storage = storageWith()
  append(storage, change(1, 'field', { key: 'first', value: 'Valid change' }))
  append(storage, change(2, 'field', { key: 'email', value: 'x'.repeat(255) }))
  append(storage, change(3, 'step', { step: 8 }))
  append(storage, change(4, 'attempt'))
  append(storage, change(5, 'accepted', { submissionId: ID, receiptId: 'unrequested' }))
  append(storage, change(6, 'submit', { submissionId: 'bad' }))
  assert.deepEqual(recover(storage), draft({ values: { ...values(), first: 'Valid change' } }))
})
test('invalid pending replacement is rejected by replay while valid queue remains', () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  append(storage, change(1, 'failed', { pending: pending({ nextAttempt: 99 }) }))
  assert.deepEqual(recover(storage).pending, pending())
})
test('corrupt combined record reports corruption while valid journal fields recover', () => {
  const storage = storageWith()
  storage.setItem(STORAGE_KEY, '{broken')
  append(storage, change(1, 'field', { key: 'first', value: 'Recovered from journal' }))
  const result = readApplicationJournal(storage)
  assert.equal(result.corrupt, true)
  assert.equal(result.state.values.first, 'Recovered from journal')
  assert.equal(result.state.pending, null)
  assert.equal(result.state.receipt, null)
})
test('journal-only history starts empty rather than replaying over a stale in-memory fallback', () => {
  const storage = new MemoryStorage()
  append(storage, change(1, 'field', { key: 'first', value: 'Journal first' }))
  const stale = draft({ values: { ...values(), city: 'Stale unrelated city' }, step: 2 })
  const result = readApplicationJournal(storage, stale).state
  assert.deepEqual(result, { ...emptyApplication(), values: { ...emptyApplication().values, first: 'Journal first' } })
  assert.deepEqual(readApplicationJournal(storage, result).state, result)
})
test('journal-only submit accept clear and new draft history replays deterministically', () => {
  const storage = new MemoryStorage()
  append(storage, change(1, 'submit', { submissionId: ID, values: values() }))
  append(storage, change(2, 'accepted', { submissionId: ID, receiptId: 'prior-receipt' }))
  append(storage, change(3, 'clear'))
  append(storage, change(4, 'field', { key: 'first', value: 'New application' }))
  const expected = { ...emptyApplication(), values: { ...emptyApplication().values, first: 'New application' } }
  for (const fallback of [draft(), draft({ pending: pending(), step: 3 }), expected]) {
    assert.deepEqual(readApplicationJournal(storage, fallback).state, expected)
  }
  assert.equal(storage.getItem(STORAGE_KEY), null)
})
test('corrupt combined record can use an explicit valid in-memory fallback', () => {
  const storage = storageWith(); storage.setItem(STORAGE_KEY, '{broken')
  assert.deepEqual(readApplicationJournal(storage, draft()).state, draft())
})
test('only matching submission identifiers can accept or update a queue', () => {
  const state = draft({ pending: pending(), step: 3 })
  for (const operation of [
    { type: 'accepted', submissionId: changeId(100), receiptId: 'wrong', at: START },
    { type: 'failed', pending: pending({ id: changeId(100), status: 'blocked' }) },
    { type: 'attempt', pending: pending({ id: changeId(100), status: 'sending' }) },
  ]) assert.equal(applyApplicationChange(state, operation), state)
})
for (const kind of ['pending', 'receipt']) test(`${kind} state locks field and step edits`, () => {
  const state = draft(kind === 'pending' ? { pending: pending() } : { receipt: { id: 'receipt', at: START } })
  assert.equal(applyApplicationChange(state, { type: 'field', key: 'first', value: 'No' }), state)
  assert.equal(applyApplicationChange(state, { type: 'step', step: 1 }), state)
})
test('clear cannot discard an outstanding submission', () => {
  const state = draft({ pending: pending(), step: 3 })
  assert.equal(applyApplicationChange(state, { type: 'clear' }), state)
  assert.deepEqual(applyApplicationChange(draft({ receipt: { id: 'receipt', at: START } }), { type: 'clear' }), emptyApplication())
})
for (const code of ['acceptance_uncertain', 'submission_key_conflict']) test(`${code} cannot be edited into a new submission`, () => {
  const state = draft({ pending: pending({ status: 'blocked', code, nextAttemptAt: null }) })
  assert.equal(applyApplicationChange(state, { type: 'edit' }), state)
  assert.equal(applyApplicationChange(state, { type: 'retry', at: START }), state)
})
test('definitive invalid application can return to editable answers without a queue', () => {
  const state = draft({ pending: pending({ status: 'blocked', code: 'invalid_application', nextAttemptAt: null }), step: 3 })
  const next = applyApplicationChange(state, { type: 'edit' })
  assert.equal(next.pending, null)
  assert.equal(next.step, 0)
  assert.deepEqual(next.values, state.values)
})

// Native Forms email backup is an explicit, paused state, never an acceptance.
const emailBackupChange = (fields = {}) => ({ type: 'email-backup', submissionId: changeId(700), values: { ...values(), first: 'Unreviewed other draft' }, at: START + 5000, ...fields })
for (const [status, nextAttempt, nextAttemptAt] of [
  ['queued', 0, START], ['waiting', 3, START + 45_000],
  ['sending', 1, START + 15_000], ['exhausted', 10, null], ['blocked', 1, null],
]) test(`email backup pauses ${status} while retaining the consented ID and answers`, () => {
  const queue = pending({ status, nextAttempt, nextAttemptAt }), state = draft({ pending: queue, step: 3 })
  const before = snapshot(state)
  const result = applyApplicationChange(state, emailBackupChange())
  assert.equal(snapshot(state), before)
  assert.equal(result.pending.id, ID)
  assert.deepEqual(result.pending.values, queue.values)
  assert.deepEqual(result.values, queue.values)
  assert.equal(result.pending.status, 'blocked')
  assert.equal(result.pending.code, 'email_backup')
  assert.equal(result.pending.nextAttemptAt, null)
  assert.equal(result.pending.nextAttempt, nextAttempt)
  assert.equal(result.pending.startedAt, START)
  assert.equal(result.receipt, null)
  assert.equal(result.step, 3)
})
test('direct draft email backup creates only a paused reviewed snapshot', () => {
  const reviewed = values(), state = draft({ step: 3 })
  const result = applyApplicationChange(state, emailBackupChange({ values: reviewed }))
  assert.equal(result.pending.id, changeId(700))
  assert.equal(result.pending.status, 'blocked')
  assert.equal(result.pending.code, 'email_backup')
  assert.equal(result.pending.nextAttemptAt, null)
  assert.equal(result.pending.nextAttempt, 0)
  assert.equal(result.receipt, null)
  assert.deepEqual(result.pending.values, reviewed)
  assert.notEqual(result.pending.values, reviewed)
  reviewed.goal = 'Changed after preparing email'
  assert.equal(result.pending.values.goal, values().goal)
  assert.equal(state.pending, null)
})
test('email backup without valid reviewed values or reference cannot create a queue', () => {
  const state = draft()
  for (const invalid of [
    { values: undefined }, { values: null }, { values: { ...values(), first: 'x'.repeat(81) } },
    { submissionId: '' }, { submissionId: 'not-a-reference' },
  ]) assert.equal(applyApplicationChange(state, emailBackupChange(invalid)), state)
  assert.equal(applyApplicationChange(state, { type: 'email-backup' }), state)
})
test('email backup cannot change an accepted receipt or create a new pending item', () => {
  const state = draft({ step: 3, receipt: { id: ID, at: START } })
  assert.equal(applyApplicationChange(state, emailBackupChange()), state)
  assert.equal(applyApplicationChange(state, { type: 'retry', at: START + 1000 }), state)
})
test('repeated email backup keeps the original paused reference and payload', () => {
  const first = applyApplicationChange(draft({ pending: pending(), step: 3 }), emailBackupChange())
  const second = applyApplicationChange(first, emailBackupChange({ submissionId: changeId(701), at: START + 10_000 }))
  assert.deepEqual(second, first)
})
test('late attempt and failure cannot restart or overwrite an email-backup pause', () => {
  const paused = applyApplicationChange(draft({ pending: pending(), step: 3 }), emailBackupChange())
  for (const operation of [
    { type: 'attempt', pending: pending({ status: 'sending', nextAttempt: 2, nextAttemptAt: START + 30_000 }) },
    { type: 'failed', pending: pending({ status: 'waiting', nextAttempt: 1, nextAttemptAt: START + 15_000, error: 'Late network failure' }) },
  ]) assert.equal(applyApplicationChange(paused, operation), paused)
})
test('an already in-flight native acceptance can finish a paused application', () => {
  const paused = applyApplicationChange(draft({ pending: pending({ status: 'sending' }), step: 3 }), emailBackupChange())
  const accepted = applyApplicationChange(paused, { type: 'accepted', submissionId: ID, receiptId: ID, at: START + 7000 })
  assert.equal(accepted.pending, null)
  assert.deepEqual(accepted.receipt, { id: ID, at: START + 7000 })
  assert.deepEqual(accepted.values, values())
  assert.deepEqual(restore(accepted), accepted)
})
test('paused email backup restores without manufacturing native acceptance', () => {
  const paused = applyApplicationChange(draft({ pending: pending(), step: 3 }), emailBackupChange())
  assert.deepEqual(restore(paused), paused)
  assert.equal(restore(paused).receipt, null)
  assert.equal(restore(paused).pending.nextAttemptAt, null)
})
test('explicit resume starts a new retry window using the same immutable reference and answers', () => {
  const paused = applyApplicationChange(draft({ pending: pending({ nextAttempt: 8, error: 'Old network error' }), step: 3 }), emailBackupChange())
  const before = snapshot(paused), now = START + 3_600_000
  const resumed = applyApplicationChange(paused, { type: 'retry', at: now })
  assert.equal(snapshot(paused), before)
  assert.equal(resumed.pending.id, ID)
  assert.deepEqual(resumed.pending.values, paused.pending.values)
  assert.notEqual(resumed.pending.values, paused.pending.values)
  assert.equal(resumed.pending.status, 'queued')
  assert.equal(resumed.pending.nextAttempt, 0)
  assert.equal(resumed.pending.nextAttemptAt, now)
  assert.equal(resumed.pending.startedAt, now)
  assert.equal(resumed.pending.code, '')
  assert.equal(resumed.pending.error, '')
  assert.equal(resumed.receipt, null)
})
test('email-backup pause locks fields steps submit and clear', () => {
  const paused = applyApplicationChange(draft({ pending: pending(), step: 3 }), emailBackupChange())
  for (const operation of [
    { type: 'field', key: 'email', value: 'changed@example.invalid' }, { type: 'step', step: 0 },
    { type: 'submit', submissionId: changeId(701), values: values(), at: START + 6000 }, { type: 'clear' },
  ]) assert.equal(applyApplicationChange(paused, operation), paused)
})
test('closing before email-backup flush restores a paused queue and blocks stale failure and clear', () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  append(storage, change(801, 'email-backup', { submissionId: changeId(700), values: values() }))
  append(storage, change(802, 'failed', { pending: pending({ status: 'waiting', nextAttempt: 1, nextAttemptAt: START + 15_000 }) }))
  append(storage, change(803, 'clear'))
  const result = recover(storage.clone())
  assert.equal(result.pending.code, 'email_backup')
  assert.equal(result.pending.nextAttemptAt, null)
  assert.equal(result.pending.id, ID)
  assert.deepEqual(result.pending.values, values())
  assert.equal(result.receipt, null)
  assert.deepEqual(stripApplied(flushApplicationJournal(storage)), result)
  assert.deepEqual(recover(storage.clone()), result)
})
test('journal-only direct email backup survives close without scheduling a POST', () => {
  const storage = new MemoryStorage()
  append(storage, change(801, 'email-backup', { submissionId: ID, values: values() }))
  const result = recover(storage.clone())
  assert.equal(result.pending.code, 'email_backup')
  assert.equal(result.pending.status, 'blocked')
  assert.equal(result.pending.id, ID)
  assert.equal(result.pending.nextAttemptAt, null)
  assert.equal(result.receipt, null)
  assert.deepEqual(result.pending.values, values())
})
test('resume journal survives close with the same reference and one restarted queue', () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  append(storage, change(801, 'email-backup', { submissionId: ID, values: values() }))
  append(storage, change(802, 'retry', { at: START + 3_600_000 }))
  const result = recover(storage.clone())
  assert.equal(result.pending.id, ID)
  assert.equal(result.pending.status, 'queued')
  assert.equal(result.pending.code, '')
  assert.equal(result.pending.nextAttempt, 0)
  assert.equal(result.pending.nextAttemptAt, START + 3_600_000)
  assert.deepEqual(result.pending.values, values())
  assert.deepEqual(recover(storage.clone()), result)
  assert.deepEqual(stripApplied(flushApplicationJournal(storage)), result)
})
for (const acceptanceFirst of [true, false]) test(`native acceptance wins over email backup with acceptance ${acceptanceFirst ? 'first' : 'last'} in journal`, () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  append(storage, change(acceptanceFirst ? 801 : 802, 'accepted', { submissionId: ID, receiptId: ID }))
  append(storage, change(acceptanceFirst ? 802 : 801, 'email-backup', { submissionId: changeId(700), values: values() }))
  const result = recover(storage)
  assert.equal(result.pending, null)
  assert.equal(result.receipt.id, ID)
  assert.deepEqual(result.values, values())
})
test('interrupted email-backup compaction replays once and retains the paused reference', () => {
  const storage = storageWith(draft({ pending: pending(), step: 3 }))
  append(storage, change(801, 'email-backup', { submissionId: ID, values: values() }))
  storage.failRemove = 1
  assert.throws(() => flushApplicationJournal(storage), /Simulated interrupted/)
  const reopened = storage.clone(), result = recover(reopened)
  assert.equal(result.pending.code, 'email_backup')
  assert.equal(result.pending.id, ID)
  assert.equal(result.pending.nextAttemptAt, null)
  assert.deepEqual(stripApplied(flushApplicationJournal(reopened)), result)
})
test('native receipt reference survives hydration without implying email delivery metadata', () => {
  const accepted = applyApplicationChange(draft({ pending: pending(), step: 3 }), { type: 'accepted', submissionId: ID, receiptId: ID, at: START + 1000 })
  const result = restore(accepted)
  assert.deepEqual(result.receipt, { id: ID, at: START + 1000 })
  assert.equal(result.pending, null)
  assert.deepEqual(Object.keys(result.receipt).sort(), ['at', 'id'])
})

console.log(`${passed} UTech client state checks passed. Pure functions only; browser autosave, HTTP classification, and email delivery require separate integration verification.`)
