# Unified activity Ledger

The community/unified branch starts from Community revision 1125d7b. This worktree is the single-app local candidate. The private EC2 rehearsal package has its own files and source revisions.

## Supported journey

1. Sign in to a Community account and open a place in Local Guide.
2. Choose **Plan an activity here**. The form carries the county, location, and map link when present.
3. Publish the activity and have participants join using their Community accounts.
4. Create an **Activity Ledger** from the activity. The organizer selects a registered attendee and sends an explicit Ledger invitation.
5. The invited attendee opens the activity and accepts the Ledger invitation. An active Ledger member can record an expense and select the participants. Opening the expense shows the calculated split.

Activity registration and Ledger membership are separate permissions. Before acceptance, an invitee sees only their invitation status. An attendee outside the Ledger group receives HTTP 404 for both the billing view and expense endpoint. An accepted member keeps their access to the ledger after withdrawing from the activity, including any existing financial obligations.

## Implementation and setup

The API uses the current Community session. Community stores credentials and activity registrations. The same PostgreSQL database stores the Ledger engine in a dedicated sibling schema, named public_ledger for the default public Community schema. The activity link, ledger group, membership changes, expense records and request receipts use the same transaction.

The Ledger allocation, groups, coordination, expense logic, and migrations come from the standalone Ledger revision 104409d751b702f41d8c66018e8cf2c6132708b1. The copy uses Community's Psycopg 3 driver and Community-managed account identities. The standalone rehearsal keeps its source and data. The new schema begins with fresh ledgers.

With an isolated PostgreSQL database and the Community Python dependencies installed, set ROOMSYNC_DATABASE_URL, then run the following from this worktree.

    python -m api.setup --pilot-queens
    npm --prefix web ci
    npm --prefix web run build
    python -m uvicorn api.main:app --host 127.0.0.1 --port 8922

Use a separate database for API tests. Point ROOMSYNC_TEST_DATABASE_URL to that database and run python -m pytest -q. Set ROOMSYNC_BROWSER_URL to http://127.0.0.1:8922 for the browser check, then run npm --prefix web run test:browser -- unified-activity.spec.ts. The browser test registers three synthetic accounts in the candidate database. The Queens seed supplies the Local Guide place.
