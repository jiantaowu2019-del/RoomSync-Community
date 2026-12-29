"""Exercise the public waitlist through two Uvicorn processes and a disposable PostgreSQL database."""
import argparse
import asyncio
from collections import Counter
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
from secrets import token_urlsafe
import subprocess
import sys
from sysconfig import get_path
from uuid import uuid4

import httpx
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

from api.accounts import digest, password_hash
from api.main import SESSION
from api.setup import initialize


def safe_database(dsn):
    settings = conninfo_to_dict(dsn)
    if settings.get("host") != "127.0.0.1" or not settings.get("dbname", "").startswith("roomsync_waitlist_"):
        raise ValueError("Use a disposable local database named roomsync_waitlist_*.")


class Trial:
    def __init__(self, dsn, ports):
        safe_database(dsn)
        self.dsn = dsn
        self.ports = ports
        self.origins = [f"http://127.0.0.1:{port}" for port in ports]
        self.tokens = {}
        self.prefix = "wl-" + uuid4().hex[:7]
        self.credential = password_hash(token_urlsafe(18))

    def seed(self, labels):
        rows = []
        for label in labels:
            account = self.prefix + "-" + label
            token = token_urlsafe(32)
            self.tokens[label] = token
            rows.append((account, label, digest(token)))
        with psycopg.connect(self.dsn) as db, db.cursor() as cur:
            cur.executemany("INSERT INTO members VALUES (%s, %s)", [(row[0], row[1]) for row in rows])
            cur.executemany("INSERT INTO account_credentials (member_id, password_hash) VALUES (%s, %s)",
                            [(row[0], self.credential) for row in rows])
            cur.executemany("INSERT INTO sessions (member_id, token_hash) VALUES (%s, %s)",
                            [(row[0], row[2]) for row in rows])

    def headers(self, label):
        return {"Cookie": f"{SESSION}={self.tokens[label]}"}

    async def request(self, node, member, method, path, data=None):
        response = await self.client.request(method, self.origins[node] + path, headers=self.headers(member), json=data)
        if response.status_code < 500:
            assert response.headers.get("X-Waitlist-Test-Pid") == str(self.processes[node].pid), response
        return response

    async def publish(self, title, capacity):
        response = await self.request(0, "host", "POST", "/api/activities", {
            "title": title, "kind": "sports", "starts": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat(),
            "place": "Queens handball court", "capacity": capacity, "note": "", "county_id": "us-ny-queens",
            "key": str(uuid4()),
        })
        assert response.status_code == 201, response.text
        return response.json()["id"]

    @staticmethod
    def path(activity):
        return "/api/activities/" + activity

    @staticmethod
    def consent():
        return {"auto_enroll": True, "schedule_revision": 1, "request_key": str(uuid4())}

    def snapshot(self, activity):
        with psycopg.connect(self.dsn) as db:
            regs = db.execute("""
                SELECT r.id, m.name, r.cancelled_at IS NULL FROM registrations r JOIN members m ON m.id = r.member_id
                WHERE r.activity_id = %s ORDER BY r.id
            """, (activity,)).fetchall()
            entries = db.execute("""
                SELECT w.id, m.name, w.status, w.confirmed_schedule_revision, w.promoted_registration_id
                FROM activity_waitlist w JOIN members m ON m.id = w.member_id
                WHERE w.activity_id = %s ORDER BY w.id
            """, (activity,)).fetchall()
            notices = db.execute("""
                SELECT u.id, u.revision, m.name
                FROM activity_updates u JOIN update_recipients r ON r.update_id = u.id
                JOIN members m ON m.id = r.member_id
                WHERE u.activity_id = %s AND u.is_waitlist_promotion ORDER BY u.id, m.name
            """, (activity,)).fetchall()
            revision = db.execute("SELECT revision FROM activities WHERE id = %s", (activity,)).fetchone()[0]
        return {"registrations": regs, "entries": entries, "notices": notices, "revision": revision}

    async def occupancy(self, arm, reverse):
        racers = [f"{arm}-member-{index:03}" for index in range(100)]
        reserve = [arm + "-reserve-1", arm + "-reserve-2"]
        self.seed(reserve + racers)
        activity = await self.publish("Capacity trial " + arm, 12)
        endpoint = self.path(activity) + "/registration"
        for member in reserve:
            response = await self.request(0, member, "PUT", endpoint)
            assert response.status_code == 200 and response.json()["registration"] == "joined", response.text

        departure = asyncio.Event()

        async def race(index, member):
            await departure.wait()
            return await self.request((index + reverse) % 2, member, "PUT", endpoint, self.consent())

        tasks = [asyncio.create_task(race(index, member)) for index, member in enumerate(racers)]
        await asyncio.sleep(0)
        departure.set()
        returned = await asyncio.gather(*tasks, return_exceptions=True)
        failures = [str(item) for item in returned if isinstance(item, Exception)]
        failures += [f"{item.status_code} {item.text}" for item in returned
                     if isinstance(item, httpx.Response) and item.status_code != 200]
        assert not failures, failures
        statuses = Counter("registered" if response.json()["registration"] == "joined"
                           else response.json()["waitlist_state"] for response in returned)
        expected_pids = {str(process.pid): 50 for process in self.processes}
        pids = Counter(response.headers["X-Waitlist-Test-Pid"] for response in returned)
        assert statuses == {"registered": 10, "queued": 90}, statuses
        assert pids == expected_pids, pids
        state = self.snapshot(activity)
        registrations = [row[1] for row in state["registrations"] if row[2]]
        queued = [row[1] for row in state["entries"] if row[2] == "queued" and row[3] == 1]
        assert len(registrations) == len(set(registrations)) == 12
        assert len(queued) == len(set(queued)) == len(state["entries"]) == 90
        assert len(state["registrations"]) == 12 and not set(queued).intersection(registrations)
        assert set(queued).union(registrations) == set(racers + reserve)
        assert not state["notices"], state["notices"]
        return {"activity": activity, "released_together": len(racers), "additional_registrations": 10,
                "active_total_and_capacity": len(registrations), "unique_eligible_waiters": len(queued),
                "oversell": 0, "duplicates": 0, "unexpected_failures": len(failures),
                "promotion_receipts": len(state["notices"]), "responses_by_pid": dict(pids)}

    async def queue_fixture(self, label):
        occupants = [label + "-" + item for item in ("seated", "first", "second", "new")]
        self.seed(occupants)
        seated, first, second, _ = occupants
        activity = await self.publish("Waitlist transition " + label, 1)
        endpoint = self.path(activity) + "/registration"
        assert (await self.request(0, seated, "PUT", endpoint)).status_code == 200
        for node, member in enumerate((first, second)):
            queued = await self.request(node, member, "PUT", endpoint, self.consent())
            assert queued.status_code == 200 and queued.json()["waitlist_state"] == "queued", queued.text
        state = self.snapshot(activity)
        assert [row[1] for row in state["entries"]] == [first, second]
        return activity, occupants, state

    def create_gate(self, db, activity, mode, key):
        db.execute("""
            CREATE OR REPLACE FUNCTION waitlist_audit_gate() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.activity_id = TG_ARGV[0] AND NEW.status = TG_ARGV[1] THEN
                    PERFORM pg_advisory_xact_lock(TG_ARGV[2]::bigint);
                END IF;
                RETURN NEW;
            END $$;
        """)
        db.execute(sql.SQL("""
            CREATE CONSTRAINT TRIGGER waitlist_audit_gate AFTER UPDATE ON activity_waitlist
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
            EXECUTE FUNCTION waitlist_audit_gate({}, {}, {})
        """).format(sql.Literal(activity), sql.Literal(mode), sql.Literal(str(key))))
        db.execute("SELECT pg_advisory_lock(%s)", (key,))

    async def wait_for_lock(self, db, key, contenders=0):
        # A bounded wait observes actual PostgreSQL locks without relying on a fixed delay.
        for _ in range(200):
            gate = db.execute("""
                SELECT pid FROM pg_locks
                WHERE locktype = 'advisory' AND classid = 0 AND objid = %s AND NOT granted
            """, (key,)).fetchone()
            others = db.execute("""
                SELECT pid FROM pg_stat_activity
                WHERE datname = current_database() AND application_name LIKE 'waitlist-audit-node-%%'
                    AND wait_event_type = 'Lock' AND pid <> %s
            """, (gate[0] if gate else 0,)).fetchall()
            if gate and len(others) >= contenders:
                return gate[0], [row[0] for row in others]
            await asyncio.sleep(.025)
        raise AssertionError("Timed out waiting for the PostgreSQL interleaving barrier")

    def assert_promotion(self, activity, winner, seated):
        state = self.snapshot(activity)
        [registration] = [row for row in state["registrations"] if row[2]]
        assert registration[1] == winner and len(state["registrations"]) == 2
        [promoted] = [row for row in state["entries"] if row[2] == "promoted"]
        assert promoted[1] == winner and promoted[4] == registration[0]
        assert [notice[2] for notice in state["notices"]] == [winner]
        assert [row[2] for row in state["registrations"] if row[1] == seated] == [False]
        return state

    async def interleave(self, label, leave_first, key):
        activity, (seated, first, second, new), before = await self.queue_fixture(label)
        origin = self.path(activity)
        release = (0, seated, "DELETE", origin + "/registration?registration_id=" + str(before["registrations"][0][0]))
        leave = (1, first, "DELETE", origin + "/waitlist/" + str(before["entries"][0][0]))
        direct = (0, new, "PUT", origin + "/registration")
        with psycopg.connect(self.dsn, autocommit=True) as control:
            self.create_gate(control, activity, "left" if leave_first else "promoted", key)
            lead = asyncio.create_task(self.request(*(leave if leave_first else release)))
            try:
                await self.wait_for_lock(control, key)
                others = [asyncio.create_task(self.request(*action)) for action in (release if leave_first else leave, direct)]
                barrier_pid, competing_pids = await self.wait_for_lock(control, key, contenders=2)
            finally:
                control.execute("SELECT pg_advisory_unlock(%s)", (key,))
            try:
                primary, alternate, fresh = await asyncio.gather(lead, *others)
            finally:
                control.execute("DROP TRIGGER waitlist_audit_gate ON activity_waitlist")
        assert (primary.status_code, alternate.status_code, fresh.status_code) == (200, 200, 409)
        winner = second if leave_first else first
        state = self.assert_promotion(activity, winner, seated)
        order = [(row[0], row[1], row[2]) for row in state["entries"]]
        assert [row[2] for row in order] == (["left", "promoted"] if leave_first else ["promoted", "queued"])
        assert (await self.request(1, *release[1:])).status_code == 200
        assert (await self.request(0, *leave[1:])).status_code == 200
        assert self.snapshot(activity) == state
        for member in (new, seated, second if winner == first else first):
            result = await self.request(0, member, "GET", "/api/inbox")
            assert not result.json()["updates"], result.text
        inbox = await self.request(1, winner, "GET", "/api/inbox")
        assert [row["kind"] for row in inbox.json()["updates"]] == ["waitlist_promotion"]
        return {"queue_in_durable_order": order, "winner": winner, "fresh_signup_status": fresh.status_code,
                "first_operation": "leave waitlist" if leave_first else "release registered seat",
                "database_gate_pid": barrier_pid, "database_contender_pids": competing_pids,
                "promotion_receipts": 1, "unrelated_receipts": 0, "retry_unchanged": True}

    async def backend_loss(self):
        activity, (seated, first, _, _), before = await self.queue_fixture("rollback")
        endpoint = self.path(activity) + "/registration?registration_id=" + str(before["registrations"][0][0])
        key = 21947
        with psycopg.connect(self.dsn, autocommit=True) as control:
            self.create_gate(control, activity, "promoted", key)
            request = asyncio.create_task(self.request(0, seated, "DELETE", endpoint))
            try:
                pid, _ = await self.wait_for_lock(control, key)
                assert self.snapshot(activity) == before
                assert control.execute("SELECT pg_terminate_backend(%s, 5000)", (pid,)).fetchone()[0]
                try:
                    failed = await request
                    assert failed.status_code == 500, failed.text
                    failure = "HTTP 500"
                except httpx.TransportError as error:
                    failure = type(error).__name__
                assert self.snapshot(activity) == before
            finally:
                control.execute("SELECT pg_advisory_unlock(%s)", (key,))
                control.execute("DROP TRIGGER waitlist_audit_gate ON activity_waitlist")
        assert self.processes[0].poll() is None
        success = await self.request(1, seated, "DELETE", endpoint)
        assert success.status_code == 200
        self.assert_promotion(activity, first, seated)
        return {"fault": "PostgreSQL backend terminated inside a deferred before-commit gate after the writes",
                "terminated_database_pid": pid, "app_pid_survived": self.processes[0].pid, "first_response": failure,
                "registration_waitlist_revision_and_inbox_rolled_back": True, "retry_http_status": success.status_code,
                "promotion_receipts_after_retry": 1}

    async def response_loss(self):
        activity, (seated, first, _, _), before = await self.queue_fixture("response-loss")
        endpoint = self.path(activity) + "/registration?registration_id=" + str(before["registrations"][0][0])
        upstream = asyncio.get_running_loop().create_future()

        async def drop_response(reader, writer):
            try:
                request_headers = await reader.readuntil(b"\r\n\r\n")
                app_reader, app_writer = await asyncio.open_connection("127.0.0.1", self.ports[0])
                try:
                    app_writer.write(request_headers)
                    await app_writer.drain()
                    headers = await app_reader.readuntil(b"\r\n\r\n")
                    upstream.set_result(headers.decode("ascii"))
                finally:
                    app_writer.close()
                    await app_writer.wait_closed()
            except Exception as error:
                if not upstream.done():
                    upstream.set_exception(error)
            finally:
                writer.close()
                await writer.wait_closed()

        async with await asyncio.start_server(drop_response, "127.0.0.1", 0) as proxy:
            port = proxy.sockets[0].getsockname()[1]
            try:
                await self.client.delete(f"http://127.0.0.1:{port}" + endpoint,
                                         headers={**self.headers(seated), "Connection": "close"})
            except httpx.RemoteProtocolError as error:
                lost = type(error).__name__
            else:
                raise AssertionError("The client received the intentionally dropped response")
            complete = (await asyncio.wait_for(upstream, 5)).lower()
            assert complete.startswith("http/1.1 200")
            assert f"x-waitlist-test-pid: {self.processes[0].pid}" in complete
        after_commit = self.assert_promotion(activity, first, seated)
        retry = await self.request(1, seated, "DELETE", endpoint)
        assert retry.status_code == 200 and self.snapshot(activity) == after_commit
        return {"fault": "Local TCP relay intentionally discarded the upstream success response after commit",
                "client_observed": lost, "upstream_http_status": 200, "first_app_pid": self.processes[0].pid,
                "retry_app_pid": self.processes[1].pid, "retry_http_status": retry.status_code,
                "promotion_receipts_before_and_after_retry": 1, "state_identical_after_retry": True}

    async def run(self, evidence):
        with psycopg.connect(self.dsn) as db:
            initialize(db)
        self.seed(["host"])
        with ExitStack() as stack:
            self.processes = []
            for index, port in enumerate(self.ports):
                log = stack.enter_context((evidence / f"app-{index + 1}.log").open("w", encoding="utf-8"))
                env = {**os.environ, "ROOMSYNC_DATABASE_URL": make_conninfo(
                    self.dsn, application_name=f"waitlist-audit-node-{index + 1}")}
                interpreter = sys.executable
                if os.name == "nt":
                    # Windows virtual environments launch a child interpreter with its own PID.
                    interpreter = sys._base_executable
                    env["PYTHONPATH"] = os.pathsep.join(filter(None, (get_path("purelib"), env.get("PYTHONPATH"))))
                process = subprocess.Popen([interpreter, "-m", "uvicorn", "verification.waitlist_server:app",
                                            "--host", "127.0.0.1", "--port", str(port)], env=env,
                                           stdout=log, stderr=subprocess.STDOUT,
                                           creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
                self.processes.append(process)
                stack.callback(stop, process)
            async with httpx.AsyncClient(timeout=35, limits=httpx.Limits(max_connections=120), trust_env=False) as client:
                self.client = client
                for node in range(len(self.ports)):
                    for attempt in range(100):
                        try:
                            response = await self.request(node, "host", "GET", "/api/session")
                            assert response.json()["name"] == "host"
                            break
                        except httpx.ConnectError:
                            if attempt == 99 or self.processes[node].poll() is not None:
                                raise
                            await asyncio.sleep(.05)
                result = {
                    "database": conninfo_to_dict(self.dsn)["dbname"],
                    "processes": [{"url": url, "pid": process.pid} for url, process in zip(self.origins, self.processes)],
                    "capacity_arms": {
                        "even_to_first_process": await self.occupancy("even-first", 0),
                        "even_to_second_process": await self.occupancy("even-second", 1),
                    },
                    "seat_release_races": {
                        "withdrawal_beats_release": await self.interleave("leave-first", True, 21945),
                        "release_beats_withdrawal": await self.interleave("release-first", False, 21946),
                    },
                    "before_commit_connection_loss": await self.backend_loss(),
                    "after_commit_response_loss": await self.response_loss(),
                }
            (evidence / "concurrency.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
            print(json.dumps(result, indent=2))


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dsn", required=True)
    parser.add_argument("--ports", nargs=2, type=int, default=(8891, 8892))
    parser.add_argument("--evidence", type=Path, default=Path("work/waitlist-trial"))
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=True)
    asyncio.run(Trial(args.dsn, args.ports).run(args.evidence))
