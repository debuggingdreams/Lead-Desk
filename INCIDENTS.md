# INCIDENTS

This file contains the six issues I investigated for the Lead Desk assignment. I checked the related code, made the changes, and added regression tests so the same problems can be caught in future runs.

## 1. Leads submitted late at night were missing from the morning digest

**What I checked:** I looked at the date range used by the daily digest in `server/lib/digest.js`.

**What caused it:** The start of the day was created using the machine's local timezone, while the other boundary used an explicit IST offset. This could give the wrong date range when the code runs on a server that is not using IST.

**What I changed:** I changed the date calculation to work with the IST calendar day explicitly. The database query now uses a start-inclusive and end-exclusive range, so it checks `created_at >= start` and `created_at < end`.

**Test added:** I added a test using a fixed clock to check the UTC boundaries for an IST day, including records at the beginning and end of the range.

## 2. Today's lead counter could reset on the live site

**What I checked:** I checked how `/api/stats` calculated the number of leads received today.

**What caused it:** The counter was kept in variables inside the running Node.js process. Those values are lost when the process restarts, and separate server instances do not share them.

**What I changed:** I removed the in-memory counter and calculate the total from the database using the current IST day's date range.

**Test added:** I added a test with records inside and outside the selected IST day and checked that only the records from that day are counted.

## 3. The leads list was making too many database queries

**What I checked:** I reviewed the query used by the leads list endpoint.

**What caused it:** The application first loaded the leads and then ran extra queries for each lead to get the owner and notes count. This creates an N+1 query problem and becomes slower as the list grows.

**What I changed:** I changed the list query to fetch the lead information, owner name, and notes count together using joins and aggregation. I also added indexes for the columns used for filtering, sorting, and looking up notes.

**Test added:** I added checks for the returned owner and notes-count information and for the required indexes.

## 4. Managers could see leads belonging to another team

**What I checked:** I checked the shared access logic and the routes for viewing a lead and adding a note.

**What caused it:** Managers were given the same unrestricted scope as admins. Also, checking access only in the list was not enough because a lead could be requested directly by its ID.

**What I changed:** Admins keep access to all leads. Managers are limited to their own team, and members are limited by their team and ownership rules. I applied the access check to the individual lead and note routes as well.

**Test added:** I added tests to check that a Sales manager can access a Sales lead but cannot access an Accounts lead through the list or direct lead routes.

## 5. Existing notes appeared empty after the migration

**What I checked:** I reviewed `server/migrations/003_notes_content.sql` and the later note handling code.

**What caused it:** The migration added a `content` column and then tried to copy old note text using a condition that selected rows where `content` was not NULL. Newly added columns are NULL for the existing rows, so those rows were skipped.

**What I changed:** I left migration 003 unchanged because the assignment says it has already run in production. I added a new migration that copies `body` into `content` where `content` is NULL. New notes continue to support the existing fields.

**Test added:** I added a test with an old-style note that has text in `body` and NULL in `content`, then checked that the migration preserves the note text.

## 6. Repeated form submissions created duplicate leads and thank-you messages

**What I checked:** I followed the submission ID from the enquiry form to the API and database insert.

**What caused it:** The form sent a submission ID, and the database had a column for it, but the API did not use it to identify a retry. Repeated requests could therefore create another lead. The thank-you message was also queued before the insert was confirmed.

**What I changed:** I added a uniqueness rule for non-NULL submission IDs and made the insert safe to retry. The thank-you message is added only when a new lead is inserted. If the same submission is received again, the API returns the existing lead instead of creating another one. The form also disables its Send button while a request is in progress.

**Test added:** I added a regression test that submits the same submission ID more than once and checks that there is only one lead and one thank-you message.

## Additional note about the sample data

While manually checking the Leads page, I noticed that the sample data generator reused display names. The records had different IDs and email addresses, so they were not duplicate form submissions, but the repeated names made the list look duplicated. I updated the sample data generator to create distinct names and email addresses so the demo data is easier to check.

## How I checked the changes

I ran the project's automated tests locally and checked the application manually. The manual checks included submitting an enquiry, refreshing the leads list, checking the dashboard count, switching between sample users, checking notes, and trying repeated submissions.

The test command is:

```bash
npm test
```

The project setup and run instructions are in [README.md](./README.md).
