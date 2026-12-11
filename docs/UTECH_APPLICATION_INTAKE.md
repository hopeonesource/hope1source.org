# UTech application intake

The browser saves each field and the current step under `utech.application.v1` in localStorage. Answers remain after reload and after successful submission until the applicant chooses **Clear saved application**. A storage failure shows a warning and retains the in-memory form. Submission begins only when the applicant selects **Send application** on the review step.

## Submission and retry contract

The browser persists an immutable copy of the reviewed answers and a UUID before sending `POST /api/utech/application`. It reuses that payload and `Idempotency-Key` for every automatic or manual retry. Editing and clearing are disabled while confirmation is pending.

Attempts are scheduled at 0, 15, 30, 45, 60, 75, 90, 105, and 120 seconds, followed by one final attempt at 720 seconds: ten minutes after the initial two-minute retry period. Requests time out after 12 seconds. Network failures, HTTP 408/429, and server errors retry; server `Retry-After` is respected. Validation/permanent failures stop for correction. An unresolved duplicate-protection conflict stops for staff follow-up.

Browser timers cannot run on a closed page and may be delayed in background tabs. Reopening restores the explicitly submitted queue and makes one due attempt, skipping missed timer slots rather than sending a burst. It does not submit an unsubmitted draft. After the final failed attempt, **Retry submission** reuses the original payload/key. Successful confirmation persists a receipt and stops future retries, including after reload.

Every change first writes a unique synchronous localStorage journal entry. Web Locks then serialize merging those entries into the combined record; acknowledgments make replay safe if a tab closes between writing the combined record and removing its journal entries. A closing tab therefore retains its latest entry even while another tab holds the write lock. Submission attempts use a separate cross-tab lock where supported. Server-side duplicate protection remains authoritative when browser locking is unavailable. Applicants can review retained submitted answers or explicitly clear them on a shared device.

## Email endpoint

The endpoint validates exact field names/options, email format, lengths, body bytes, request origin, production deployment context, and an empty honeypot. Netlify rate limits requests per IP. Email secrets and email calls exist only in the function, outside the static publish directory.

Resend receives a batch of two separately addressed plain-text messages: the fixed `partnerships@hope1source.me` inbox and the validated applicant address. If those addresses are identical, it sends one message. The applicant copy is a submission confirmation, not an admission decision.

Strongly consistent, site-scoped Netlify Blobs hold immutable request bindings, claims, and acceptance receipts. They contain a keyed payload digest, timestamps, an opaque reference, sender/template metadata, and provider IDs; they do not contain application answers or applicant addresses. The same application content submitted with a new browser key resolves to its existing receipt. A stable provider idempotency key also covers a lost provider response or a receipt-storage outage.

Do not delete the store `utech-applications-v1-production`, change `UTECH_IDEMPOTENCY_SECRET`, or change the existing template renderer while applications may retry. If provider acceptance remains unknown after 23 hours, the endpoint stops instead of risking a duplicate beyond the provider's 24-hour key window. Staff must investigate those cases. Provider acceptance is not proof of inbox delivery; delivery/bounce status must be checked in the provider.

## Activation requirements

As of this change, no email provider credentials are configured for the Netlify site or team. The implementation is tested with an isolated provider stub; it must not be represented as active email delivery until configuration and a live acceptance check are complete.

Use a verified sending domain/address in Resend, preferably `partnerships@hope1source.me`, with an API key restricted to sending from that domain. Add the API key through Netlify's secure environment-variable settings, not in source, chat, a browser bundle, or an Oyen project file.

Required environment variables on site `hope1source-org` (`c12caaa2-7ce9-4538-bd5b-e07aa3d2e3f7`), **production context and Functions scope**:

| Variable | Value |
| --- | --- |
| `RESEND_API_KEY` | Secret sending API key |
| `UTECH_APPLICATION_FROM` | Verified sender, such as `UTech <partnerships@hope1source.me>` |
| `UTECH_APPLICATION_ORIGIN` | `https://hope1source.org` |
| `UTECH_IDEMPOTENCY_SECRET` | Secret stable cryptographically random value, at least 32 bytes |
| `UTECH_APPLICATIONS_ENABLED` | `true` only when provider setup is complete |

The code fails closed if these settings are absent. The browser build flag `VITE_UTECH_APPLICATIONS_ENABLED` is enabled only by Netlify's production context. Other builds retain a non-sending application preview; the offline preview also explicitly forces preview mode. This flag contains no secret and does not bypass the server gate.

After setup, run the tests, release the reviewed commit through the existing production workflow, and verify the exact published commit/function. A clearly labeled synthetic canary using `partnerships@hope1source.me` as the applicant tests acceptance without sending to an unrelated person. Repeat that exact key and payload to verify receipt reuse; check the provider/inbox separately for delivery. Do not use real applicant data for testing.

## Verification commands

```sh
npm run check:utech
VITE_UTECH_APPLICATIONS_ENABLED=true VITE_V4_BASE=/ VITE_SITE_ORIGIN=https://hope1source.org VITE_SITE_INDEXABLE=true VITE_ASSET_ORIGIN=https://hope1source-org.netlify.app node scripts/build-v4.mjs
node scripts/check-v4-prerender.mjs
node scripts/check-every-donate.mjs
```

Both the aggregate build and Netlify build run the backend/client contract checks. Browser verification must additionally cover typing/reload restoration, explicit-submit-only behavior, the timed retry sequence, an ambiguous response, accepted receipt readback after reload, storage denial, concurrent tabs, and phone/desktop layouts. Keep provider calls mocked during local testing. Oyen evidence is stored under `UTech-Oyen-Files/output/application-intake/` outside the repository.
