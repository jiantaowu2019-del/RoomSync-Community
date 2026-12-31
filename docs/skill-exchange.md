# Skill Exchange

Open **Discover → Skill Exchange**, choose a county and publish a listing with the skill you can teach, the skill you want to learn and a brief description. **My listings** shows your open and closed listings. Closing a listing removes it from browse and pauses new requests. The owner can reopen it. Use **Report listing** to send a listing to the existing review queue.

## Request access and states

| Member | Entry point | Available actions |
| --- | --- | --- |
| Requester | Listing, My exchanges and Inbox Updates | Send a private note, withdraw while pending, and view the outcome |
| Listing owner | Inbox To Do and My exchanges | Read the full proposal alongside the listing and accept or decline in Inbox. Open the request for its detail and history. |
| Other Community members, including reviewers | Public directory and listings | Browse public listings. Private request links return an unavailable response and the request contributes zero entries to their Inbox. |

Requests start pending. The owner can accept or decline, and the requester can withdraw. Each outcome is final for that request. A requester can start a new request after a decline or withdrawal. A pending or accepted request fills that requester’s slot on the listing. Retries with the same submission key return the same request, and repeated decisions keep the original resolution and Inbox read state. Inbox To Do reflects actionable requests. Accepting or declining produces one Update for the requester. Opening that Update marks it as read and preserves the outcome.

If a reviewer hides a listing, its public text and links disappear from the directory, listing endpoint, Inbox card and request detail. The two participants retain their private request history and can resolve a pending exchange. The moderation queue contains the listing and its report evidence.

## Verify locally

Use separate PostgreSQL databases for the local preview and the automated API suite. Set `ROOMSYNC_DATABASE_URL` to the local preview database and `ROOMSYNC_TEST_DATABASE_URL` to the API test database. Build the web assets first.

```powershell
npm.cmd --prefix web run build
python -m pytest -q
python -m pytest -q tests/test_skill_exchange.py
python -m api.setup --fixtures --reviewer lin
python -m uvicorn api.main:app --host 127.0.0.1 --port 8916
```

For a manual walkthrough, use the Casey, Zhou and Lin synthetic sign-ins. The focused Chrome scenario creates three fresh synthetic accounts and takes each role through the normal entry points. It uses a Queens listing and an unrelated Nassau listing.

```powershell
$env:ROOMSYNC_BROWSER_URL = 'http://127.0.0.1:8916'
npm.cmd --prefix web run test:browser -- browser/skill-exchange.spec.ts browser/unified-inbox.spec.ts
```

To check an upgrade, copy a disposable Neighborhood Help database that contains a local post, an activity link, a question and an accepted reply. Run `python -m api.setup` twice on the copy. Compare the existing tables and confirm the accepted reply remains attached to the same question. The two Skill Exchange tables should start empty.
