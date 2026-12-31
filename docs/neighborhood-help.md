# Neighborhood Help

Open **Discover → Neighborhood Help** and choose a county. Members can ask a question, reply and report questions or answers through the existing community review workflow. Questions and general posts retain independent feeds. The county selector is shared with Discover and Local Posts.

The question author can accept a visible reply from that question. A solved question displays the accepted answer directly below the question, with its author, date and reply actions. The other replies stay in chronological order. The author can reopen the question and choose a different answer. When the answer is withdrawn or hidden, the question opens again. Restoring a moderated answer makes it visible and leaves the answer choice to the question author.

## Local checks

Use an isolated PostgreSQL database for each purpose. Install the Python requirements and web dependencies, then build the web assets before running the API suite.

```powershell
npm.cmd --prefix web run build
python -m api.setup --fixtures --reviewer lin
python -m uvicorn api.main:app --host 127.0.0.1 --port 8915
```

The setup and server use `ROOMSYNC_DATABASE_URL`. Sign in with the existing synthetic Casey and Zhou accounts. For automated tests, set `ROOMSYNC_TEST_DATABASE_URL` to a separate test database.

```powershell
python -m pytest -q tests/test_neighborhood_help.py tests/test_community.py -k "question_answer_owner or local_post or reply_reports or hide_and_restore_linked"
$env:ROOMSYNC_BROWSER_URL = 'http://127.0.0.1:8915'
npm.cmd --prefix web run test:browser -- browser/neighborhood-help.spec.ts browser/local-posts.spec.ts
```

For an upgrade check, initialize a disposable database at the Queens pilot revision, then insert a general post, a reply and a linked public activity. Run `python -m api.setup` from this revision. The original IDs, content and activity reference should remain intact. The post should appear under Local Posts with a general type.
