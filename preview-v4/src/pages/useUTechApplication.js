import { useCallback, useEffect, useRef, useState } from 'react'
import { STORAGE_KEY, JOURNAL_PREFIX, RETRY_OFFSETS, emptyApplication, applyApplicationChange, readApplicationJournal, flushApplicationJournal, dueAttempt, failedSubmission } from './utechApplicationState.mjs'
import { FORM_PATH, buildNativeSubmission } from './utechNativeForm.mjs'

export default function useUTechApplication({ previewOnly = false } = {}) {
  const [state, setState] = useState(emptyApplication)
  const [ready, setReady] = useState(false)
  const [storageWarning, setStorageWarning] = useState('')
  const [canSave, setCanSave] = useState(true)
  const [emailReference, setEmailReference] = useState('')
  const [wake, setWake] = useState(0)
  const current = useRef(state)
  const committed = useRef(state)
  const writes = useRef(Promise.resolve())
  const revision = useRef(0)
  const savedRevision = useRef(0)
  const mounted = useRef(false)
  const flight = useRef(false)
  const storageHealthy = useRef(true)
  const storageFailed = useCallback(() => {
    storageHealthy.current = false
    if (mounted.current) {
      setCanSave(false)
      setStorageWarning('Browser saving is unavailable. Keep this page open until your application is submitted.')
    }
  }, [])

  const read = useCallback(() => {
    if (!storageHealthy.current) return committed.current
    try {
      const saved = readApplicationJournal(localStorage, committed.current)
      if (saved.corrupt && mounted.current) setStorageWarning('The saved application could not be read. Please check your answers before sending.')
      committed.current = saved.state
      return saved.state
    } catch { storageFailed() }
    return committed.current
  }, [storageFailed])

  const update = useCallback(input => {
    const number = ++revision.current
    const change = { id: crypto.randomUUID(), at: Date.now(), order: number, ...input }
    // A unique, synchronous journal entry protects this edit even if the tab
    // closes before it can obtain the cross-tab combined-record write lock.
    if (storageHealthy.current) {
      try { localStorage.setItem(JOURNAL_PREFIX + change.id, JSON.stringify(change)) }
      catch { storageFailed() }
    }
    const optimistic = applyApplicationChange(current.current, change)
    current.current = optimistic
    if (mounted.current) setState(optimistic)
    const persist = (canCompact = true) => {
      let next
      if (storageHealthy.current) {
        next = read()
        try { if (canCompact) next = flushApplicationJournal(localStorage, next) }
        catch { storageFailed() }
      } else next = applyApplicationChange(committed.current, change)
      committed.current = next
      savedRevision.current = number
      if (number === revision.current) {
        current.current = next
        if (mounted.current) setState(next)
      }
      return next
    }
    // Serialize read/modify/write across tabs, while updating the input immediately.
    const save = () => navigator.locks?.request ? navigator.locks.request(STORAGE_KEY + '.write', () => persist(true)).catch(error => {
      if (['SecurityError', 'NotSupportedError'].includes(error.name)) return persist(false)
      throw error
    }) : persist(false)
    writes.current = writes.current.then(save, save)
    return writes.current
  }, [read, storageFailed])

  useEffect(() => {
    mounted.current = true
    const restored = read()
    current.current = restored
    setState(restored)
    setEmailReference(crypto.randomUUID())
    update({ type: 'restore' })
    setReady(true)
    const changed = event => {
      if (event.key !== STORAGE_KEY && event.key !== null && !event.key?.startsWith(JOURNAL_PREFIX)) return
      if (revision.current !== savedRevision.current) return
      // An older event may arrive after our own newer write; read current storage.
      const next = read()
      committed.current = next; current.current = next; setState(next)
    }
    const wakeUp = () => setWake(value => value + 1)
    window.addEventListener('storage', changed)
    window.addEventListener('online', wakeUp)
    document.addEventListener('visibilitychange', wakeUp)
    return () => {
      mounted.current = false
      window.removeEventListener('storage', changed)
      window.removeEventListener('online', wakeUp)
      document.removeEventListener('visibilitychange', wakeUp)
    }
  }, [read, update])

  useEffect(() => {
    const p = state.pending
    if (!ready || previewOnly || !p || ['blocked', 'exhausted'].includes(p.status) || p.nextAttemptAt === null) return
    let disposed = false
    let timer
    const run = async () => {
      if (flight.current) return
      flight.current = true
      const send = async () => {
        const latest = read()
        const pending = latest.pending
        if (!pending || latest.receipt || ['blocked', 'exhausted'].includes(pending.status) || pending.nextAttemptAt === null || pending.nextAttemptAt > Date.now()) return
        const index = dueAttempt(pending, Date.now())
        if (index >= RETRY_OFFSETS.length) {
          update({ type: 'failed', pending: { ...pending, status: 'exhausted', nextAttemptAt: null } })
          return
        }
        const attempt = { ...pending, nextAttempt: index + 1, status: 'sending', nextAttemptAt: index + 1 < RETRY_OFFSETS.length ? pending.startedAt + RETRY_OFFSETS[index + 1] : Date.now() + 12000 }
        const savedAttempt = await update({ type: 'attempt', pending: attempt })
        if (savedAttempt.receipt || savedAttempt.pending?.id !== attempt.id || savedAttempt.pending.status === 'blocked' || savedAttempt.pending.code === 'email_backup') return
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 12000)
        try {
          const response = await fetch(FORM_PATH, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: buildNativeSubmission(attempt.values, attempt.id), signal: controller.signal,
          })
          if (response.ok) {
            // Native Forms confirms submission by HTTP status, not an email receipt.
            await update({ type: 'accepted', submissionId: attempt.id, receiptId: attempt.id })
          } else {
            const retryable = response.status >= 500 || [408, 429].includes(response.status)
            const header = response.headers.get('Retry-After')
            const retryAfter = header ? (/^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now())) : 0
            await update({ type: 'failed', pending: failedSubmission(attempt, { retryable, code: retryable ? '' : 'submission_rejected', retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0 }) })
          }
        } catch {
          await update({ type: 'failed', pending: failedSubmission(attempt) })
        } finally { clearTimeout(timeout) }
      }
      try {
        if (navigator.locks?.request) {
          try {
            await navigator.locks.request(STORAGE_KEY + '.send', { ifAvailable: true }, async lock => { if (lock) await send() })
          } catch (error) {
            if (['SecurityError', 'NotSupportedError'].includes(error.name)) await send()
            else throw error
          }
        } else await send()
      } finally {
        flight.current = false
        if (!disposed && mounted.current) timer = setTimeout(() => setWake(value => value + 1), 1000)
      }
    }
    timer = setTimeout(run, Math.max(0, p.nextAttemptAt - Date.now()))
    return () => { disposed = true; clearTimeout(timer) }
  }, [state.pending, ready, wake, previewOnly, read, update])

  const setField = (key, value) => update({ type: 'field', key, value })
  const setStep = step => update({ type: 'step', step })
  const submit = values => {
    if (!ready || previewOnly) return
    update({ type: 'submit', submissionId: crypto.randomUUID(), values: { ...values } })
  }
  const retry = () => {
    update({ type: 'retry' })
  }
  const edit = () => update({ type: 'edit' })
  const clear = () => { setEmailReference(crypto.randomUUID()); return update({ type: 'clear' }) }
  const reference = state.pending?.id || state.receipt?.id || emailReference
  const emailBackup = values => { if (ready && !previewOnly) update({ type: 'email-backup', submissionId: reference, values: { ...values } }) }
  return { state, ready, storageWarning, canSave, reference, setField, setStep, submit, retry, edit, clear, emailBackup }
}
