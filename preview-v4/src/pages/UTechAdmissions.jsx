import { useRef, useState } from 'react'
import useUTechApplication from './useUTechApplication.js'
import { applicationEmailText, applicationEmailLink } from './utechNativeForm.mjs'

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

function Field({ field, value, error, onChange }) {
  const id = 'utech-app-' + field.key
  const props = {
    id, name: field.key, value, required: field.required, onChange,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? id + '-error' : undefined,
  }
  return (
    <div className={field.multiline ? 'ut-field-wide' : undefined}>
      <label htmlFor={id}>{field.label}{!field.required && <small> (optional)</small>}</label>
      {field.options ? (
        <select {...props}>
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

function Review({ values, editable = false, onEdit }) {
  return sections.map((section, i) => {
    const answered = section.fields.filter(field => values[field.key]?.trim())
    return <section key={section.title} className="ut-review-group" aria-labelledby={'ut-review-' + i}>
      <div className="ut-review-heading">
        <h4 id={'ut-review-' + i}>{section.title}</h4>
        {editable && <button type="button" aria-label={'Edit ' + section.title} onClick={() => onEdit(i)}>Edit</button>}
      </div>
      {answered.length ? <dl className="ut-review-list">{answered.map(field => <div key={field.key}><dt>{field.label}</dt><dd>{values[field.key].trim()}</dd></div>)}</dl> : <p>Skipped</p>}
    </section>
  })
}

function EmailOptions({ values, reference, copyOnly = false, disabled = false, onOpen }) {
  const textRef = useRef(null)
  const [copyMessage, setCopyMessage] = useState('')
  const [showText, setShowText] = useState(false)
  const text = applicationEmailText(values, reference)
  const href = applicationEmailLink(values, reference, copyOnly)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopyMessage('Copied. You can paste the full application into your email.')
    } catch {
      setShowText(true)
      setCopyMessage('Select and copy the application text below.')
      requestAnimationFrame(() => { textRef.current?.focus(); textRef.current?.select() })
    }
  }
  return <div className="ut-email-options">
    <div className="ut-form-actions">
      <a className="ut-email-link" href={!disabled && href ? href : undefined} aria-disabled={disabled || !href} onClick={event => { if (disabled || !href) event.preventDefault(); else onOpen?.() }}>{copyOnly ? 'Email yourself a copy' : 'Open email backup'}</a>
      <button type="button" onClick={copy}>Copy application</button>
    </div>
    <p className="ut-small">{copyOnly ? 'Opens a draft to your email address. Press Send in your email app to keep a copy.' : 'Opens a draft to partnerships@hope1source.me with you copied. Review it and press Send in your email app.'}</p>
    <p role="status" className="ut-small">{copyMessage}</p>
    <details className="ut-help" open={showText} onToggle={event => setShowText(event.currentTarget.open)}>
      <summary>Full application text</summary>
      <textarea ref={textRef} className="ut-email-text" readOnly rows={9} aria-label="Application email text" value={text} />
    </details>
  </div>
}

export default function UTechAdmissions() {
  const formRef = useRef(null)
  const headingRef = useRef(null)
  const previewOnly = import.meta.env.VITE_UTECH_PREVIEW === 'true' || import.meta.env.VITE_UTECH_APPLICATIONS_ENABLED !== 'true'
  const { state, ready, storageWarning, canSave, reference, setField, setStep, submit, retry, edit, clear, emailBackup } = useUTechApplication({ previewOnly })
  const { values, step, pending, receipt } = state
  const [editing, setEditing] = useState(false)
  const [errors, setErrors] = useState({})
  const done = Boolean(receipt)
  const focus = () => requestAnimationFrame(() => headingRef.current?.focus())
  function go(index) { setStep(index); setErrors({}); focus() }
  function validate(index) {
    const issues = {}
    let first
    for (const field of sections[index].fields) {
      const control = formRef.current.elements.namedItem(field.key)
      const reason = fieldError(control)
      if (reason) { issues[field.key] = reason; first ??= control }
    }
    if (first) {
      setStep(index)
      setErrors(issues)
      requestAnimationFrame(() => first.focus())
      return false
    }
    return true
  }
  function advance(event) {
    event.preventDefault()
    if (!ready || pending || done || step >= lastStep || !validate(step)) return
    if (editing || step === serviceStep) { setEditing(false); go(lastStep) }
    else go(step + 1)
  }
  function finish() {
    if (!ready || pending || done || previewOnly) return
    for (let i = 0; i < sections.length; i++) if (!validate(i)) return
    submit(values)
  }
  const uncertain = pending && ['acceptance_uncertain', 'submission_key_conflict'].includes(pending.code)
  const retained = canSave ? 'Your application is saved here.' : 'Keep this page open; browser saving is unavailable.'
  const queuedMessage = pending?.status === 'sending' ? 'Sending your application…'
    : pending?.status === 'exhausted' ? `We couldn’t confirm submission. ${retained} Retry now or contact partnerships@hope1source.me.`
    : pending?.code === 'email_backup' ? 'Online retries are paused. Review the email draft and press Send in your email app. This page cannot confirm an email was sent.'
    : pending?.status === 'blocked' ? uncertain ? 'We couldn’t confirm whether your application was sent. Please contact partnerships@hope1source.me before submitting again.' : 'Your application was not submitted. Check your answers or contact partnerships@hope1source.me.'
    : pending?.nextAttempt >= 9 ? `Submission is not confirmed. ${retained} We’ll try once more ten minutes after the initial retries.`
    : `Submission is not confirmed. ${retained} We’ll retry every 15 seconds for two minutes.`
  return (
    <section className="ut-block ut-application-section" id="utech-admissions-section" aria-labelledby="utech-admissions-title">
      <div className="ut-reflect ut-admissions">
        <div className="ut-form-header">
          <p className="ut-pill">{previewOnly ? 'Application preview' : 'Admissions'}</p>
          <h2 id="utech-admissions-title">UTech application</h2>
          <p id="utech-apply-help">{canSave ? 'Saved in this browser as you type. ' : ''}{previewOnly ? 'Sending is disabled in this preview.' : 'Review, then submit to UTech. You can email yourself a copy or use the email backup.'}</p>
          {storageWarning && <p className="ut-form-error" role="status">{storageWarning}</p>}
          {!done && !pending && <details className="ut-help"><summary>Help with the application</summary><p>Choose your education and interests, skip optional questions, and review your answers before sending.</p></details>}
        </div>
        <div className="ut-step-body">
          {!done && <>
            <p className="ut-progress" aria-hidden="true">Step {step + 1} of {stepTitles.length}</p>
            <div className="ut-progress-track" aria-hidden="true">{stepTitles.map((title, i) => <span key={title} data-reached={i <= step} />)}</div>
          </>}
          <h3 ref={headingRef} tabIndex={-1} id="utech-step-title">
            {!done && <span className="ut-sr">Step {step + 1} of {stepTitles.length}. </span>}
            {done ? 'Application submitted' : sections[step]?.title || 'Review your answers'}
          </h3>
          {!done && step === serviceStep && <p>These questions are separate and optional. Skip any or all.</p>}
          <form ref={formRef} hidden={done || step === lastStep} onSubmit={advance} noValidate autoComplete="on" aria-labelledby="utech-step-title" method="post" action="about:blank">
            <input type="text" name="website" tabIndex={-1} autoComplete="off" hidden aria-hidden="true" value={values.website} onChange={event => setField('website', event.currentTarget.value)} />
            {sections.map((section, i) => <fieldset hidden={step !== i} disabled={!ready || Boolean(pending)} key={section.title}>
              <legend className="ut-sr">{section.title}</legend>
              <div className="ut-form-grid">{section.fields.map(field => <Field key={field.key} field={field} value={values[field.key]} error={errors[field.key]} onChange={event => {
                setField(field.key, event.currentTarget.value)
                if (errors[field.key]) setErrors({ ...errors, [field.key]: fieldError(event.currentTarget) })
              }} />)}</div>
            </fieldset>)}
            <div className="ut-form-actions">
              <button type="submit" className="ut-primary" disabled={!ready}>{editing ? 'Return to review' : step === serviceStep ? 'Review answers' : 'Continue'}</button>
              {!editing && step > 0 && <button type="button" onClick={() => go(step - 1)}>Back</button>}
            </div>
          </form>
          {!done && step === lastStep && <>
            <Review values={pending?.values || values} editable={!pending} onEdit={index => { setEditing(true); go(index) }} />
            {pending ? <div className="ut-submission-status">
              <p role="status" aria-live="polite">{queuedMessage}</p>
              {!['blocked', 'exhausted'].includes(pending.status) && <p className="ut-small">{canSave ? 'Keep this page open for automatic retries. If you close it, the saved submission resumes when you return.' : 'Automatic retries work while this page stays open. Closing it will lose these answers.'}</p>}
              {pending.status === 'exhausted' && <button type="button" className="ut-primary" onClick={retry}>Retry submission</button>}
              {pending.code === 'email_backup' && <button type="button" className="ut-primary" onClick={retry}>Resume online submission</button>}
              {pending.status === 'blocked' && !uncertain && <button type="button" onClick={() => { edit(); setEditing(false); focus() }}>Edit application</button>}
            </div> : <div className="ut-form-actions"><button type="button" className="ut-primary" disabled={!ready || previewOnly} onClick={finish}>Submit application</button></div>}
            <EmailOptions values={pending?.values || values} reference={reference} disabled={!ready || previewOnly} onOpen={() => emailBackup(values)} />
          </>}
          {done && <>
            <p role="status">Your application was submitted to UTech. You can email yourself a copy below.</p>
            <EmailOptions values={values} reference={reference} copyOnly disabled={!ready || previewOnly} />
            <details className="ut-help"><summary>View submitted answers</summary><Review values={values} /></details>
          </>}
          {!pending && <div className="ut-saved-actions">{canSave && <p className="ut-small">Your answers stay in this browser. Clear them when finished on a shared device.</p>}<button type="button" disabled={!ready} onClick={() => { clear(); setEditing(false); setErrors({}); focus() }}>{canSave ? 'Clear saved application' : 'Clear application'}</button></div>}
        </div>
      </div>
    </section>
  )
}
