# UTech application intake

UTech uses native Netlify Forms for online applications. Netlify stores the submitted answers and can notify the fixed `partnerships@hope1source.me` inbox for verified submissions. There is no separate email provider, custom submission function, server-side duplicate store, or email API secret.

The browser saves each answer and the current step in localStorage under `utech.application.v1`. Answers remain after reload and successful submission until the applicant clears them. A storage failure displays a warning and keeps the current answers in memory. Sending begins only after the applicant selects **Submit application** on the review step.

## Native form registration

`public/__forms.html` is the static registration blueprint. Vite copies the shared `public/` directory into `dist/v4`, so Netlify can detect the `utech-application` form at deploy time. The blueprint includes every application field, `form-name`, `submissionId`, `subject`, and the `website` honeypot. It is hidden and marked `noindex`.

The application sends an `application/x-www-form-urlencoded` POST to `/__forms.html`. It must include `form-name=utech-application`, use exactly the registered field names, and include the honeypot. JSON submissions are not supported by Netlify Forms. The `email` field supplies the Reply-to address on the team's notification. The subject is supplied by the application and remains stable for retries.

Netlify's normal spam filtering remains enabled. A submission filtered as spam may appear only in the **Spam submissions** list; honeypot failures are quietly rejected. Missing submissions should be investigated through Netlify's Forms interface. There is no custom spam-recovery endpoint or automatic bypass.

## Saved answers, submissions, and retries

Each change first writes a unique synchronous localStorage journal entry. When Web Locks are available, the browser merges entries into the combined record, records acknowledgments, removes the processed entries, and compacts the record. A tab closing before it acquires the lock therefore retains its latest entry. Without a usable write lock, journal entries remain available for replay instead of being deleted by an unsafe concurrent compaction.

The final submission stores a copy of the exact reviewed answers and a UUID reference before the first request. Every retry uses that same snapshot and `submissionId`. An unsubmitted draft never sends on reload. A separate browser lock prevents simultaneous sends from ordinary tabs where Web Locks are available.

Attempts are scheduled at 0, 15, 30, 45, 60, 75, 90, 105, and 120 seconds, followed by one final attempt at 720 seconds: ten minutes after the first two-minute period. Requests time out after 12 seconds. Transient failures retry and respect `Retry-After`; permanent failures stop. Closed or suspended pages cannot keep precise timers. Reopening restores the explicit submission and skips missed timer slots instead of sending a burst.

**Native Netlify Forms does not document an idempotency key or a browser receipt lookup. The hidden reference is not server-side duplicate protection.** If Netlify processes a request but its response is lost, a retry can create another submission and another notification. Browser locking, the retained reference, and stopping after an acknowledged response reduce ordinary duplicate clicks and reloads; they do not provide exactly-once delivery. Staff can recognize repeated references in Netlify submissions and notification details. The code does not automatically delete or merge native submission records.

An HTTP success records a local acknowledgment and stops the queue. It is not proof that a notification reached an inbox, and it does not prove that a submission passed spam filtering. Netlify does not automatically email each applicant a confirmation through this setup.

## Email copy and backup

The applicant can open their own email application with the reviewed answers prefilled. A backup draft is addressed to `partnerships@hope1source.me`, with the applicant copied, and carries the same reference when available. The applicant must review and send the draft themselves. Opening an email draft pauses the automatic online queue so it does not continue retrying while the applicant uses the backup.

An email draft is not proof of sending or delivery. A mail client may be unavailable or may limit the length of a `mailto:` link; the retained answers remain available on the page. An ambiguous earlier online request may still have been captured, so a backup email can also duplicate it. Staff should compare the reference.

## Activation and notification setup

1. Enable **Forms > Form detection** for the `hope1source-org` Netlify site, then deploy the reviewed build. Enabling detection alone does not register the form until a deployment is processed.
2. Verify that the deployed `/__forms.html` exists and the Forms interface lists `utech-application` with the expected fields.
3. Configure a notification specifically for `utech-application` to `partnerships@hope1source.me`. The inbox must belong to an active team member or complete Netlify's external-recipient confirmation. A pending confirmation does not receive submission notifications.
4. Confirm the notification recipient and perform one coordinated, clearly labeled test with a real controlled address and realistic text. Inspect verified and spam submissions and the receiving inbox separately. Do not repeatedly post a test to work around filtering.

The build flag `VITE_UTECH_APPLICATIONS_ENABLED` is true only in Netlify's production context. Other builds keep a non-sending preview; the offline preview also explicitly forces preview mode. No provider credentials or new DNS records are required for native Forms. Form detection and notification confirmation must be verified before describing online intake or notification email as operational.

## Verification

```sh
npm run check:utech
VITE_UTECH_APPLICATIONS_ENABLED=true VITE_V4_BASE=/ VITE_SITE_ORIGIN=https://hope1source.org VITE_SITE_INDEXABLE=true VITE_ASSET_ORIGIN=https://hope1source-org.netlify.app node scripts/build-v4.mjs
node scripts/check-utech-forms.mjs --built
node scripts/check-v4-prerender.mjs
node scripts/check-every-donate.mjs
```

Both aggregate and Netlify builds run the native form and client state checks. Browser verification additionally covers field restoration after reload and tab closure, the reviewed snapshot, request encoding, transient retries, local acknowledgment after reload, concurrent tabs, storage denial, phone/desktop layout, and opening an email draft without claiming it was sent. Local tests mock submission responses and never contact Netlify Forms. Oyen evidence lives under `UTech-Oyen-Files/output/application-intake/` outside this repository.

See [Netlify Forms setup](https://docs.netlify.com/manage/forms/setup/), [submission handling](https://docs.netlify.com/manage/forms/submissions/), and [notification requirements](https://docs.netlify.com/manage/forms/notifications/).
