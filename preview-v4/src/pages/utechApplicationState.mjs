export const STORAGE_KEY = 'utech.application.v1'
export const JOURNAL_PREFIX = STORAGE_KEY + '.change.'
export const RETRY_OFFSETS = [0, 15000, 30000, 45000, 60000, 75000, 90000, 105000, 120000, 720000]
export const FIELD_LIMITS = { first: 80, last: 80, email: 254, city: 100, region: 80, education: 100, track: 100, format: 40, goal: 600, military: 80, service: 80, serviceType: 100, website: 200 }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const finiteTime = value => Number.isFinite(value) && value >= 0

export function emptyApplication() {
  return { version: 1, values: Object.fromEntries(Object.keys(FIELD_LIMITS).map(key => [key, ''])), step: 0, pending: null, receipt: null }
}

function validValues(values) {
  return values && typeof values === 'object' && !Array.isArray(values) && Object.entries(FIELD_LIMITS).every(([key, max]) => typeof values[key] === 'string' && values[key].length <= max)
}

export function parseApplication(raw) {
  if (!raw || raw.length > 5000000) return null
  try {
    const input = JSON.parse(raw)
    if (input.version !== 1 || !validValues(input.values) || !Number.isInteger(input.step) || input.step < 0 || input.step > 3) return null
    const state = { ...emptyApplication(), values: Object.fromEntries(Object.keys(FIELD_LIMITS).map(key => [key, input.values[key]])), step: input.step }
    if (Array.isArray(input.appliedChanges) && input.appliedChanges.length <= 100000 && input.appliedChanges.every(id => typeof id === 'string' && UUID.test(id))) state.appliedChanges = input.appliedChanges
    if (input.pending) {
      const p = input.pending
      if (!UUID.test(p.id) || !validValues(p.values) || !finiteTime(p.startedAt) || !Number.isInteger(p.nextAttempt) || p.nextAttempt < 0 || p.nextAttempt > RETRY_OFFSETS.length || !['queued', 'sending', 'waiting', 'exhausted', 'blocked'].includes(p.status) || !(p.nextAttemptAt === null || finiteTime(p.nextAttemptAt))) return null
      state.pending = { id: p.id, values: Object.fromEntries(Object.keys(FIELD_LIMITS).map(key => [key, p.values[key]])), startedAt: p.startedAt, nextAttempt: p.nextAttempt, nextAttemptAt: p.nextAttemptAt, status: p.status, error: typeof p.error === 'string' ? p.error.slice(0, 300) : '', code: typeof p.code === 'string' ? p.code.slice(0, 80) : '' }
      if (p.nextAttempt === RETRY_OFFSETS.length && p.status === 'sending' && p.nextAttemptAt === null) state.pending.status = 'exhausted'
      state.values = { ...state.pending.values }
      state.step = 3
    }
    if (input.receipt && !state.pending) {
      const r = input.receipt
      if (typeof r.id !== 'string' || !r.id.trim() || r.id.length > 100 || !finiteTime(r.at)) return null
      state.receipt = { id: r.id, at: r.at }
    }
    return state
  } catch { return null }
}

export function createSubmission(values, id, now = Date.now()) {
  return { id, values: { ...values }, startedAt: now, nextAttempt: 0, nextAttemptAt: now, status: 'queued', error: '', code: '' }
}

// Skip missed timer slots after a suspended/closed tab; never send a burst.
export function dueAttempt(pending, now) {
  let index = pending.nextAttempt
  for (let i = index + 1; i < RETRY_OFFSETS.length; i++) {
    if (pending.startedAt + RETRY_OFFSETS[i] <= now) index = i
  }
  return index
}

export function failedSubmission(pending, { retryable = true, code = '', error = '', retryAfter = 0 } = {}, now = Date.now()) {
  const status = !retryable ? 'blocked' : pending.nextAttempt >= RETRY_OFFSETS.length ? 'exhausted' : 'waiting'
  return { ...pending, status, code, error, nextAttemptAt: status === 'waiting' ? Math.max(pending.startedAt + RETRY_OFFSETS[pending.nextAttempt], now + retryAfter) : null }
}

export function applyApplicationChange(state, change) {
  switch (change.type) {
    case 'field': return state.pending || state.receipt || !Object.hasOwn(FIELD_LIMITS, change.key) || typeof change.value !== 'string' || change.value.length > FIELD_LIMITS[change.key] ? state : { ...state, values: { ...state.values, [change.key]: change.value } }
    case 'step': return state.pending || state.receipt || !Number.isInteger(change.step) || change.step < 0 || change.step > 3 ? state : { ...state, step: change.step }
    case 'submit': return state.pending || state.receipt || !UUID.test(change.submissionId) || !validValues(change.values) ? state : { ...state, values: { ...change.values }, step: 3, pending: createSubmission(change.values, change.submissionId, change.at) }
    case 'attempt': return state.pending?.id !== change.pending.id || state.pending.code === 'email_backup' ? state : { ...state, pending: change.pending }
    case 'accepted': return state.pending?.id !== change.submissionId ? state : { ...state, pending: null, receipt: { id: change.receiptId, at: change.at } }
    case 'failed': return state.pending?.id !== change.pending.id || state.pending.code === 'email_backup' ? state : { ...state, pending: change.pending }
    case 'retry': return state.pending?.status !== 'exhausted' && state.pending?.code !== 'email_backup' ? state : { ...state, pending: createSubmission(state.pending.values, state.pending.id, change.at) }
    case 'email-backup': {
      if (state.receipt || !validValues(change.values) || !UUID.test(change.submissionId)) return state
      const pending = state.pending || createSubmission(change.values, change.submissionId, change.at)
      return { ...state, values: { ...pending.values }, step: 3, pending: { ...pending, status: 'blocked', code: 'email_backup', nextAttemptAt: null } }
    }
    case 'edit': return state.pending?.status !== 'blocked' || ['acceptance_uncertain', 'submission_key_conflict'].includes(state.pending.code) ? state : { ...state, pending: null, step: 0 }
    case 'clear': return state.pending ? state : emptyApplication()
    default: return state
  }
}

// Each change has its own synchronous localStorage entry. A closing tab cannot
// drop a keystroke while another tab holds the lock for the combined record.
export function readApplicationJournal(storage, fallback = emptyApplication()) {
  const raw = storage.getItem(STORAGE_KEY)
  const base = raw ? parseApplication(raw) : null
  let state = base || (raw ? fallback : emptyApplication())
  const entries = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key?.startsWith(JOURNAL_PREFIX)) continue
    try {
      const change = JSON.parse(storage.getItem(key))
      if (UUID.test(change.id) && finiteTime(change.at) && typeof change.type === 'string') entries.push({ key, change })
    } catch { /* Ignore malformed changes without sending or deleting them. */ }
  }
  entries.sort((a, b) => a.change.at - b.change.at || a.change.order - b.change.order || a.change.id.localeCompare(b.change.id))
  const applied = new Set(state.appliedChanges || [])
  for (const { change } of entries) if (!applied.has(change.id)) {
    try {
      const next = applyApplicationChange(state, change)
      if (parseApplication(JSON.stringify(next))) state = next
    } catch { /* Malformed pending changes are not applied. */ }
  }
  return { state, entries, corrupt: Boolean(raw && !base) }
}

export function flushApplicationJournal(storage, fallback = emptyApplication()) {
  const { state, entries } = readApplicationJournal(storage, fallback)
  const next = { ...state, appliedChanges: entries.map(entry => entry.change.id) }
  storage.setItem(STORAGE_KEY, JSON.stringify(next))
  // A crash between the combined write and these deletions is safe: the saved
  // IDs prevent an older change from being applied twice on the next read.
  for (const entry of entries) storage.removeItem(entry.key)
  const compact = { ...next, appliedChanges: [] }
  storage.setItem(STORAGE_KEY, JSON.stringify(compact))
  return compact
}
