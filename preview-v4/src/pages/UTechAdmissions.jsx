import { useRef, useState } from 'react'

const sections = [
  { title: 'About you', fields: [
    { key: 'first', label: 'First name', required: true, max: 80 },
    { key: 'last', label: 'Last name', required: true, max: 80 },
    { key: 'email', label: 'Email address', required: true, type: 'email', max: 254 },
    { key: 'city', label: 'City / locality', max: 100 },
    { key: 'region', label: 'State / region', max: 80 },
  ] },
  { title: 'Education and program', fields: [
    { key: 'education', label: 'Highest education completed', required: true, options: ['Some high school', 'High school diploma or equivalent', 'Some college or vocational training', 'Associate degree', 'Bachelor’s degree or higher', 'Other', 'Prefer not to say'] },
    { key: 'track', label: 'Primary area of interest', required: true, options: ['AI agents and automation', 'Robotics and skilled trades', 'Digital marketing or project management', 'Undecided'] },
    { key: 'format', label: 'Preferred class format', options: ['Remote', 'In person', 'Hybrid', 'No preference'] },
    { key: 'goal', label: 'What do you hope to learn or build?', multiline: true, max: 600 },
  ] },
  { title: 'Military and public service', fields: [
    { key: 'military', label: 'Military or veteran status', options: ['Veteran', 'Active duty', 'Reserve or National Guard', 'Military spouse or dependent', 'No military affiliation', 'Prefer not to say'] },
    { key: 'service', label: 'Public-service status', options: ['Currently serving', 'Previously served', 'Current and prior service', 'No public-service affiliation', 'Prefer not to say'] },
    { key: 'serviceType', label: 'Primary public-service area', options: ['Federal, state, local, or tribal government', 'Public education', 'Emergency response or public safety', 'AmeriCorps or other national service', 'Nonprofit or community volunteer service', 'Other', 'Prefer not to say'] },
  ] },
]

const stepTitles = ['About you', 'Education', 'Service', 'Review']
const lastStep = sections.length
const serviceStep = 2

function Field({ field, error, onChange }) {
  const id = 'utech-app-' + field.key
  const props = {
    id, name: field.key, required: field.required, onChange,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? id + '-error' : undefined,
  }
  return (
    <div className={field.multiline ? 'ut-field-wide' : undefined}>
      <label htmlFor={id}>{field.label}{!field.required && <small> (optional)</small>}</label>
      {field.options ? (
        <select {...props} defaultValue="">
          <option value="">Choose an option</option>
          {field.options.map(option => <option key={option}>{option}</option>)}
        </select>
      ) : field.multiline ? (
        <textarea {...props} maxLength={field.max} rows={3} />
      ) : (
        <input {...props} type={field.type || 'text'} maxLength={field.max} />
      )}
      {error && <p id={id + '-error'} className="ut-field-error">{error}</p>}
    </div>
  )
}

function fieldError(control) {
  if (control.required && !control.value.trim()) {
    return control.tagName === 'SELECT' ? 'Choose an option to continue.' : 'Enter ' + ({ first: 'your first name.', last: 'your last name.', email: 'your email address.' }[control.name])
  }
  if (control.type === 'email' && (control.validity.typeMismatch || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(control.value))) {
    return 'Enter an email address with a domain, such as name@example.invalid.'
  }
  return ''
}

export default function UTechAdmissions() {
  const formRef = useRef(null)
  const headingRef = useRef(null)
  const attempt = useRef(null)
  // Publishing this page does not enable application or email intake.
  const liveIntake = false
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [step, setStep] = useState(0)
  const [editing, setEditing] = useState(false)
  const [review, setReview] = useState(null)
  const [errors, setErrors] = useState({})
  const [message, setMessage] = useState('')
  const [done, setDone] = useState(false)
  const focus = () => requestAnimationFrame(() => headingRef.current?.focus())
  function go(index) {
    setStep(index)
    setMessage('')
    setErrors({})
    focus()
  }
  function openReview() {
    setReview(Object.fromEntries(new FormData(formRef.current)))
    setEditing(false)
    go(lastStep)
  }
  function advance(event) {
    event.preventDefault()
    if (step >= lastStep || done) return
    const issues = {}
    let first
    for (const field of sections[step].fields) {
      const control = formRef.current.elements.namedItem(field.key)
      const reason = fieldError(control)
      if (reason) {
        issues[field.key] = reason
        first ??= control
      }
    }
    if (first) {
      setErrors(issues)
      requestAnimationFrame(() => first.focus())
      return
    }
    if (editing || step === serviceStep) openReview()
    else go(step + 1)
  }
  async function finish() {
    if (busy) return
    if (liveIntake) {
      const values = Object.fromEntries(new FormData(formRef.current))
      const payload = JSON.stringify(values)
      if (!attempt.current || attempt.current.payload !== payload) {
        attempt.current = { payload, id: crypto.randomUUID() }
      }
      setBusy(true)
      setMessage('')
      try {
        const result = await fetch('/api/utech/application', {
          method: 'POST', credentials: 'same-origin',
          headers: {'Content-Type': 'application/json', 'Idempotency-Key': attempt.current.id},
          body: payload
        })
        if (!result.ok || !(await result.json()).accepted) throw new Error('not accepted')
        setSent(true)
      } catch {
        setMessage('We couldn’t confirm delivery. Your answers are still here. You can retry.')
        return
      } finally { setBusy(false) }
    }
    attempt.current = null
    formRef.current.reset()
    setMessage('')
    setReview(null)
    setDone(true)
    focus()
  }
  return (
    <section className="ut-block ut-application-section" id="utech-admissions-section" aria-labelledby="utech-admissions-title">
      <div className="ut-reflect ut-admissions">
        <div className="ut-form-header">
          <p className="ut-pill">{liveIntake ? 'Admissions' : 'Application preview'}</p>
          <h2 id="utech-admissions-title">UTech application</h2>
          <p id="utech-apply-help">{liveIntake ? 'Review your answers before sending. Completed applications are emailed only to partnerships@hope1source.me.' : 'Try the form. Nothing is sent. Answers clear when you finish or reload.'}</p>
          {!done && <details className="ut-help">
            <summary>Help with the application</summary>
            <p>Use sample details. Choose your education and interests, skip optional questions, and review your answers.</p>
          </details>}
        </div>
        <div className="ut-step-body">
          {!done && <>
            <p className="ut-progress" aria-hidden="true">Step {step + 1} of {stepTitles.length}</p>
            <div className="ut-progress-track" aria-hidden="true">
              {stepTitles.map((title, i) => <span key={title} data-reached={i <= step} />)}
            </div>
          </>}
          <h3 ref={headingRef} tabIndex={-1} id="utech-step-title">
            {!done && <span className="ut-sr">Step {step + 1} of {stepTitles.length}. </span>}
            {done ? (sent ? 'Application received' : 'Preview complete') : sections[step]?.title || 'Review your answers'}
          </h3>
          {!done && step === serviceStep && <p>These questions are separate and optional. Skip any or all.</p>}
          <form ref={formRef} hidden={done || step === lastStep} onSubmit={advance} noValidate autoComplete="off" aria-labelledby="utech-step-title" method="post" action="about:blank">
            <input type="text" name="website" tabIndex={-1} autoComplete="off" hidden aria-hidden="true" />
            {sections.map((section, i) => (
              <fieldset hidden={step !== i} key={section.title}>
                <legend className="ut-sr">{section.title}</legend>
                <div className="ut-form-grid">
                  {section.fields.map(field => (
                    <Field key={field.key} field={field} error={errors[field.key]} onChange={event => {
                      if (errors[field.key]) setErrors({ ...errors, [field.key]: fieldError(event.currentTarget) })
                    }} />
                  ))}
                </div>
              </fieldset>
            ))}
            <div className="ut-form-actions">
              <button type="submit" className="ut-primary">
                {editing ? 'Return to review' : step === serviceStep ? 'Review answers' : 'Continue'}
              </button>
              {!editing && step > 0 && <button type="button" onClick={() => go(step - 1)}>Back</button>}
            </div>
          </form>
          {!done && step === lastStep && review && (
            <>
              {sections.map((section, i) => {
                const answered = section.fields.filter(field => review[field.key]?.trim())
                return <section key={section.title} className="ut-review-group" aria-labelledby={'ut-review-' + i}>
                  <div className="ut-review-heading">
                    <h4 id={'ut-review-' + i}>{section.title}</h4>
                    <button type="button" disabled={busy} aria-label={'Edit ' + section.title} onClick={() => { setEditing(true); go(i) }}>Edit</button>
                  </div>
                  {answered.length ? <dl className="ut-review-list">{answered.map(field => (
                    <div key={field.key}><dt>{field.label}</dt><dd>{review[field.key].trim()}</dd></div>
                  ))}</dl> : <p>Skipped</p>}
                </section>
              })}
              <div className="ut-form-actions">
                <button type="button" className="ut-primary" disabled={busy} onClick={finish}>
                  {busy ? 'Sending…' : liveIntake ? 'Send application' : 'Finish and clear answers'}
                </button>
              </div>
              <p role="status" className="ut-form-error">{message}</p>
            </>
          )}
          {done && <>
            <p>{sent ? 'The email service accepted your application for partnerships@hope1source.me. Your answers have been cleared from this page.' : 'Your answers have been cleared. No application was sent.'}</p>
            {!sent && <button type="button" onClick={() => { setDone(false); go(0) }}>Start a new preview</button>}
          </>}
        </div>
      </div>
    </section>
  )
}
