# Lead Desk incident report

This report records the root causes found in the supplied codebase and the corresponding fixes. The fixes are intentionally narrow and retain the existing React, Express, and SQLite architecture.

## 1. Leads missing from the morning digest

**How it was found:** `server/lib/digest.js` constructed the start of the reporting day with `new Date(\`${ymd}T00:00:00\`)`, which interprets the timestamp in the host machine's local timezone. The end of the window was explicitly expressed with the IST offset. The two boundaries therefore depended on different timezone rules.

**Cause:** The digest relied on the Lambda host's local timezone being IST. A cloud region does not guarantee that the runtime's local timezone is IST. The inclusive end-of-day comparison also made the window less robust than a half-open interval.

**Fix:** Calculate the previous IST calendar date explicitly, convert its midnight and the following midnight to UTC instants, and query using `created_at >= start AND created_at < end`. The same helper is reusable for other IST calendar-day queries.

**Regression test:** A fixed 9:00 AM IST clock verifies the exact UTC boundaries and confirms that leads at both ends of the previous IST day are included while the next day's first instant is excluded.

## 2. Today's counter resets or differs between live instances

**How it was found:** `server/app.js` stored `leadsToday` and `counterDay` in module-local variables and incremented them only when a lead was submitted to that particular process.

**Cause:** Process memory is neither durable nor shared. A restarted process loses the count, and multiple Lambda instances maintain different values.

**Fix:** Remove the in-memory counter. Calculate the count from the shared SQLite database on every `/api/stats` request, using the current IST calendar day's UTC boundaries. The count survives restarts and is consistent across instances.

**Regression test:** Insert records inside and outside a fixed IST day and assert that `/api/stats` counts only the records in that day.

## 3. Leads list becomes slow as records grow

**How it was found:** The `/api/leads` route first loaded all matching leads, then issued an owner lookup and a notes-count query separately for every lead.

**Cause:** The route generated an N+1 query pattern, causing many database round trips. The relevant filter/order and foreign-key lookup columns also had no supporting indexes.

**Fix:** Fetch leads, owner names, and note counts in one `LEFT JOIN`/aggregate query. Add indexes for `created_at`, `(team, created_at)`, and `notes.lead_id` in a new migration.

**Regression test:** Verify the list still returns the owner and note-count fields and that the supporting indexes exist. The route implementation now contains one list query rather than per-row lookups.

## 4. Sales managers can see Accounts leads

**How it was found:** `server/lib/access.js` returned an unrestricted predicate for both admins and managers. In addition, the lead-detail and add-note routes fetched a lead by ID without applying the caller's access scope.

**Cause:** The manager role was treated like the admin role, and authorization was enforced on the list route only.

**Fix:** Keep unrestricted access for admins, scope managers to their own team, and retain the existing team-plus-owner rule for members. Apply the same visibility predicate to lead details and note creation.

**Regression test:** A sales manager can list and open a Sales lead but receives 404 for an Accounts lead, including when trying to add a note to it.

## 5. Existing notes appear empty after migration

**How it was found:** `server/migrations/003_notes_content.sql` adds the nullable `content` column and then runs `UPDATE notes SET content = body WHERE content IS NOT NULL`.

**Cause:** Immediately after adding the column, legacy rows have `content = NULL`. The condition therefore excludes exactly the rows that need to be backfilled.

**Fix:** Do not edit migration 003 because the README states migrations 001–003 have already run in production. Add migration 004 to copy `body` into `content` wherever `content IS NULL`. New notes continue writing both columns for compatibility.

**Regression test:** Insert a legacy-style note with a non-empty `body` and NULL `content`, execute migration 004, and assert that the content is preserved.

## 6. Duplicate leads and thank-you messages after repeated submissions

**How it was found:** The form generated and sent `submission_id`, and the database had a `submission_id` column, but the API ignored it when inserting. The API also sent the thank-you email before attempting the insert.

**Cause:** Repeated taps or network retries were treated as new requests. There was no database uniqueness constraint or idempotent request handling.

**Fix:** Add a partial unique index for non-NULL submission IDs. Insert with SQLite's conflict-safe `ON CONFLICT ... DO NOTHING RETURNING` form. Send the thank-you message only when a new row was inserted; for a retry, return the existing lead ID without sending another message. Requests without a submission ID remain supported.

**Regression test:** Submit the same payload and submission ID twice and assert one lead, one outbox message, and the same lead ID in both responses.

## Verification notes

Run `npm test` from the repository root. The test suite includes the existing checks plus regression tests for the six incidents. The migration is additive; already-applied migrations 001–003 are left unchanged.
