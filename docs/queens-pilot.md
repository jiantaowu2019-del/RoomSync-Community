# Queens Community pilot

The pilot directory is loaded explicitly into a dedicated local PostgreSQL database. The seed provides three places with public source links. A standard setup starts with an empty directory. The fictional guide seed and the Queens pilot seed reject a database containing the other catalog.

| Venue | Address or court location | Directory category | Sources |
| --- | --- | --- | --- |
| Cunningham Tennis Center | 196-00 Union Turnpike, Fresh Meadows, NY 11366 | Tennis · Indoor | [NYC Parks tennis listing](https://nycgovparks.org/parks/cunningham-park/facilities/tennis) · [Facility address](https://cunninghamtennis.com/contact-us/) |
| Astoria Park Tennis Courts | 21st Street and Hoyt Avenue, Astoria, NY | Tennis · Outdoor | [NYC Parks tennis listing](https://nycgovparks.org/parks/astoria-park/facilities/tennis) · [NYC Parks concessions directory](https://nycgovparks.org/opportunities/concessions/directory) |
| Kissena Park Basketball Courts at 164th Street | 164th Street at Lithonia Avenue, Queens, NY | Basketball · Outdoor | [NYC Parks Kissena listing](https://nycgovparks.org/parks/kissena-park/facilities/basketball) · [NYC Parks basketball directory](https://nycgovparks.org/facilities/basketball) |

NYC Parks categorizes Cunningham as indoor and describes seasonal outdoor play. The Kissena address is the intersection opposite the courts, as identified by NYC Parks. Use the source links for current operating information. Each pilot venue starts with an empty notes list.

## Start a fresh trial

From the pilot worktree, point `$python` to a Community Python interpreter with `requirements.txt` installed. These commands assume the existing local PostgreSQL instance on port 55436.

```powershell
$pg = 'C:\Program Files\PostgreSQL\18\bin'
$database = 'roomsync_queens_trial_' + (Get-Date -Format yyyyMMddHHmmss)
& "$pg\createdb.exe" -h 127.0.0.1 -p 55436 -U roomsync $database
$env:ROOMSYNC_DATABASE_URL = "postgresql://roomsync@127.0.0.1:55436/$database"
& $python -m api.setup --pilot-queens --demo-accounts --reviewer lin
npm.cmd --prefix web ci
npm.cmd --prefix web run build
& $python -m uvicorn api.main:app --host 127.0.0.1 --port 8913
```

Open [Local Guide](http://127.0.0.1:8913/#/guide) and select Queens. Use the existing Casey, Zhou or Lin demo sign-in. In this local setup, Lin has the Community reviewer role. The pilot seed can be rerun in the same database. Existing guide entries, moderation states and user data are retained.

The browser specification `browser/queens-pilot.spec.ts` runs against the seeded trial. Run the activity, venue review, meet-up photo and waitlist browser scenarios against a separate `--fixtures` database.
