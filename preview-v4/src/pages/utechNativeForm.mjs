import { FIELD_LIMITS } from './utechApplicationState.mjs'

export const FORM_NAME = 'utech-application'
export const FORM_PATH = '/__forms.html'
export const TEAM_EMAIL = 'partnerships@hope1source.me'
const REFERENCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LABELS = {
  first: 'First name', last: 'Last name', email: 'Email address', city: 'City / locality', region: 'State / region',
  education: 'Highest education completed', track: 'Primary area of interest', format: 'Preferred class format',
  goal: 'What I hope to learn or build', military: 'Military or veteran status', service: 'Public-service status', serviceType: 'Primary public-service area',
}

export function buildNativeSubmission(values, reference) {
  if (!REFERENCE.test(reference)) throw new Error('Invalid application reference')
  const body = new URLSearchParams()
  body.set('form-name', FORM_NAME)
  body.set('submissionId', reference)
  body.set('subject', `UTech application — January–June 2027 (${reference})`)
  for (const key of Object.keys(FIELD_LIMITS)) body.set(key, values[key] || '')
  return body.toString()
}

export function applicationEmailText(values, reference) {
  const heading = ['UTech application — January–June 2027', ...(REFERENCE.test(reference) ? [`Reference: ${reference}`] : [])].join('\n')
  return heading + '\n\n' + Object.entries(LABELS).map(([key, label]) => `${label}: ${values[key]?.trim() || 'Not provided'}`).join('\n\n')
}

export function applicationEmailLink(values, reference, copyOnly = false) {
  const email = values.email?.trim() || ''
  // A single address only: applicant input must never add mail headers/recipients.
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(email)) return ''
  const to = copyOnly ? email : TEAM_EMAIL
  const parameters = []
  if (!copyOnly && email.toLowerCase() !== TEAM_EMAIL) parameters.push(['cc', email])
  parameters.push(['subject', `${copyOnly ? 'My UTech application copy' : 'UTech application'} — January–June 2027${REFERENCE.test(reference) ? ` (${reference})` : ''}`])
  parameters.push(['body', applicationEmailText(values, reference)])
  return `mailto:${encodeURIComponent(to).replace('%40', '@')}?` + parameters.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')
}
