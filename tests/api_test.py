# © 2026 Сергей Андреевич (Sharper92), разработчик проекта. Все права защищены.
"""Black-box API tests for the Worker/D1 or Node/PostgreSQL. Python 3.9+.

From the project directory after installing Node dependencies, run:

    python3 tests/api_test.py

Each test starts the built server on 127.0.0.1 with a fresh Miniflare D1 or
(IPANEMA_PG_TEST=1) an isolated PostgreSQL database on a local test cluster.
"""
import concurrent.futures
import datetime as dt
import hashlib
import http.client
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import unittest
from http.cookies import SimpleCookie
from pathlib import Path

POSTGRES = os.environ.get("IPANEMA_PG_TEST") == "1"
LAUNCHER = "tests/pg-server.mjs" if POSTGRES else "scripts/serve.mjs"
ARTIFACT = "release/index.cjs" if POSTGRES else "dist/server/index.js"


def person(n, first="Мария", last="Лебедева"):
    return dict(first=first, last=last, phone=f"+7900{n:07d}", code="0000")


def rule(day, at, size=1, title="Бачата"):
    return dict(day=day, time=at, title=title, capacity=size)


def race(actions):
    """Launch independent sessions at the same time and surface worker errors."""
    gate = threading.Barrier(len(actions), timeout=15)

    def contender(action):
        gate.wait()
        return action()

    with concurrent.futures.ThreadPoolExecutor(len(actions)) as pool:
        return list(pool.map(contender, actions))


class Server:
    def __init__(self, base):
        self.base = base
        self.proc = None

    def start(self):
        log = self.base / "console.log"
        data = (self.base / "database").resolve()
        data.mkdir(exist_ok=True)
        args = ["node", LAUNCHER, "--port", "0", "--data", str(data)]
        with log.open("wb") as stream:
            self.proc = subprocess.Popen(args, cwd=PROJECT, stdout=stream, stderr=stream)
        until = time.monotonic() + 45
        while time.monotonic() < until and self.proc.poll() is None:
            match = re.search(rb"(?m)^http://127\.0\.0\.1:(\d+)/?\s*$", log.read_bytes())
            if match:
                self.port = int(match[1])
                return
            time.sleep(.05)
        raise RuntimeError(f"Server failed to start: {log.read_bytes()[-2000:]!r}")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
                raise

    def restart(self):
        self.stop()
        self.start()


class Session:
    def __init__(self, server):
        self.server = server
        self.cookies = {}

    def copy(self):
        other = Session(self.server)
        other.cookies = self.cookies.copy()
        return other

    def request(self, route, data=None, headers=None):
        method = "GET" if data is None else "POST"
        body = data if data is None or isinstance(data, bytes) else json.dumps(data).encode()
        h = {"Cookie": "; ".join(f"{k}={v}" for k, v in self.cookies.items())}
        if body is not None:
            h["Content-Type"] = "application/json"
            h["Origin"] = f"http://127.0.0.1:{self.server.port}"
        h.update(headers or {})
        conn = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=15)
        try:
            conn.request(method, "/api/" + route, body, h)
            response = conn.getresponse()
            for name, value in response.getheaders():
                if name.lower() == "set-cookie":
                    cookie = SimpleCookie(value)
                    for key, entry in cookie.items():
                        if entry.value and entry["max-age"] != "0":
                            if not entry["httponly"]:
                                raise AssertionError(f"Cookie {key} lacks HttpOnly")
                            self.cookies[key] = entry.value
                        else:
                            self.cookies.pop(key, None)
            return response.status, response.read()
        finally:
            conn.close()

    def api(self, route, data=None, expected=(200, 201)):
        status, raw = self.request(route, data)
        if status not in expected:
            raise AssertionError(f"{route} expected {expected}, got {status}: {raw.decode()[:500]}")
        obj = json.loads(raw)
        if not isinstance(obj, dict):
            raise AssertionError(f"{route}: expected a JSON object")
        if status >= 400 and not re.search("[а-яА-ЯёЁ]", obj.get("error", "")):
            raise AssertionError(f"{route}: missing Russian error message: {obj}")
        return obj

    def login(self, role, n):
        self.api("login", dict(role=role, phone=person(n)["phone"], code="0000"))
        return self

    def bookings(self):
        return {b["id"]: b for b in self.api("bookings")["bookings"]}

    def slots(self, slug):
        return self.api("calendar/" + slug)["slots"]

    def save(self, *rules, version=None, expected=(200, 201)):
        if version is None:
            version = self.api("state")["admin"]["version"]
        self.api("schedule", dict(version=version, rules=rules), expected)


class BookingTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="ipanema-api-")
        self.addCleanup(folder.cleanup)
        self.server = Server(Path(folder.name))
        self.addCleanup(self.server.stop)
        self.server.start()
        self.guest = self.new()
        self.today = dt.date.fromisoformat(self.guest.api("state")["today"])
        self.day = self.today + dt.timedelta(days=3)
        self.date = self.day.isoformat()
        self.group = rule(self.day.isoweekday(), "18:00", 3)
        self.solo = rule(self.day.isoweekday(), "19:00", 1, "Сальса")

    def new(self):
        return Session(self.server)

    def create(self, n=100):
        owner = self.new()
        owner.api("register", person(n, "Антон", "Петров"))
        admin = owner.api("state")["admin"]
        self.assertEqual(admin["phone"], person(n)["phone"])
        self.assertEqual(admin["rules"], [])
        return owner, admin["slug"]

    def order(self, slug, n, at="18:00", **changes):
        return {**person(n), "slug": slug, "date": self.date, "time": at, **changes}

    def taken(self, slug, at="18:00"):
        slots = self.guest.slots(slug)
        return next(s["taken"] for s in slots if s["date"] == self.date and s["time"] == at)

    def delivered(self, owner, ids):
        until = time.monotonic() + 16
        while True:
            dash = owner.api("dashboard")
            events = dash["events"]
            if len(events) == len(ids) and all(e["delivered"] for e in events):
                break
            if time.monotonic() > until:
                self.fail(f"Webhook delivery timeout for {ids}: {events}")
            time.sleep(.1)
        self.assertCountEqual([e["bookingId"] for e in events], ids)
        self.assertCountEqual([b["id"] for b in dash["bookings"]], ids)
        by_id = {b["id"]: b for b in dash["bookings"]}
        self.assertEqual(len({e["id"] for e in events}), len(ids))
        self.assertEqual(len({e["payload"]["eventId"] for e in events}), len(ids))
        for event in events:
            self.assertEqual(event["type"], "booking.created")
            self.assertGreaterEqual(event["attempts"], 1)
            stamp = re.sub(r"\.\d+", "", event["createdAt"]).replace("Z", "+00:00")
            self.assertIsNotNone(dt.datetime.fromisoformat(stamp).tzinfo)
            payload = event["payload"]
            booking = by_id[event["bookingId"]]
            self.assertEqual(payload["type"], "booking.created")
            self.assertEqual(payload["bookingId"], booking["id"])
            self.assertEqual(payload["createdAt"], event["createdAt"])
            self.assertEqual(payload["durationMinutes"], 60)
            self.assertEqual(payload["timezone"], "Europe/Moscow")
            for key in ("admin", "client", "date", "time", "title", "capacity"):
                self.assertEqual(payload[key], booking[key])
            self.assertNotIn("code", payload["client"])
            self.assertNotIn("phone", payload["admin"])
        return events

    def test_auth_validation_and_isolation(self):
        guest = self.guest
        state = guest.api("state")
        self.assertIsNone(state["admin"])
        self.assertIsNone(state["client"])
        self.assertEqual([x["slug"] for x in state["studios"]], ["anna", "dmitry"])
        for route, data in [("bookings", None), ("dashboard", None),
                            ("cancel", {"id": 1}), ("schedule", {"version": 0, "rules": [self.group]})]:
            guest.api(route, data, (401,))
        for changes in (dict(first=" "), dict(last=""), dict(phone="+7123"), dict(phone="invalid"),
                        dict(phone="+79000000011a"), dict(code="0001"), dict(code="")):
            guest.api("register", {**person(11), **changes}, (400, 401, 403))
        self.assertIsNone(guest.api("state")["admin"])
        guest.api("login", dict(role="admin", phone=person(1)["phone"], code="1234"), (400, 401, 403))
        guest.api("login", dict(role="admin", phone=person(11)["phone"], code="0000"), (400, 401, 404))
        guest.api("register", {**person(11), "phone": "8 (900) 000-00-11", "business": "Ритм"})
        admin = guest.api("state")["admin"]
        self.assertEqual((admin["phone"], admin["business"]), (person(11)["phone"], "Ритм"))
        self.new().api("register", person(11), (409,))
        guest.api("bookings", expected=(401,))
        guest.api("book", self.order("anna", 15))
        both = guest.api("state")
        self.assertEqual(both["admin"], admin)
        self.assertEqual(both["client"]["phone"], person(15)["phone"])
        before = guest.copy()
        guest.api("logout", {"role": "admin"})
        before.api("dashboard", expected=(401,))
        self.assertIsNone(guest.api("state")["admin"])
        self.assertEqual(len(guest.bookings()), 1)
        guest.api("login", dict(role="admin", phone="9000000011", code="0000"))
        before = guest.copy()
        guest.api("logout", {"role": "client"})
        before.api("bookings", expected=(401,))
        self.assertEqual(guest.api("state")["admin"], admin)
        self.assertIsNone(guest.api("state")["client"])

    def test_request_validation_and_origin(self):
        status, _ = self.guest.request("register", person(12), {"Origin": "https://example.invalid"})
        self.assertIn(status, (400, 403, 421))
        status, _ = self.guest.request("register", person(12), {"Content-Type": "text/plain"})
        self.assertIn(status, (400, 403, 415))
        for body in (b"{", b"{}", b"null", b"[]", b'{"phone":"' + b"x" * 70000 + b'"}'):
            status, _ = self.guest.request("register", body)
            self.assertIn(status, (400, 413))
        self.assertIsNone(self.guest.api("state")["admin"])
        self.guest.api("register", person(12))

    def test_publish_schedule_and_conflicting_updates(self):
        owner, slug = self.create()
        self.guest.api("calendar/" + slug, expected=(404,))
        self.assertNotIn(slug, [x["slug"] for x in self.guest.api("state")["studios"]])
        old = owner.api("state")["admin"]
        for changes in (dict(day=0), dict(day=8), dict(time="23:01"), dict(time="24:00"),
                        dict(time="bad"), dict(title=" "), dict(capacity=0), dict(capacity=51)):
            owner.save({**self.group, **changes}, expected=(400,))
        owner.save(expected=(400,))
        owner.save(self.group, self.group, expected=(400, 409))
        owner.save(self.group, {**self.solo, "time": "18:59"}, expected=(400, 409))
        self.assertEqual(owner.api("state")["admin"], old)
        late = {**self.solo, "time": "23:00"}
        owner.save(self.group, self.solo, late)
        updated = owner.api("state")["admin"]
        self.assertGreater(updated["version"], old["version"])
        self.assertCountEqual(updated["rules"], [self.solo, self.group, late])
        self.assertNotIn(slug, [x["slug"] for x in self.guest.api("state")["studios"]])
        self.assertEqual(self.guest.api("calendar/"+slug)["admin"]["slug"],slug)
        public = self.guest.api("calendar/" + slug)
        self.assertNotIn("phone", json.dumps(public))
        self.assertNotIn("phone", json.dumps(self.guest.api("state")["studios"]))
        expected = [((self.day + dt.timedelta(weeks=i)).isoformat(), at)
                    for i in range(4) for at in ("18:00", "19:00", "23:00")]
        self.assertEqual([(s["date"], s["time"]) for s in public["slots"]], expected)
        second = self.new().login("admin", 100)

        def change(session, new_rule):
            body = {"version": updated["version"], "rules": [new_rule]}
            return session.request("schedule", body)[0]

        results = race([lambda: change(owner, self.solo), lambda: change(second, self.group)])
        self.assertCountEqual(results, [200, 409])
        current = owner.api("state")["admin"]
        self.assertIn(current["rules"], [[self.group], [self.solo]])
        owner.save(late, version=old["version"], expected=(409,))
        self.assertEqual(owner.api("state")["admin"], current)
        self.assertEqual(len(self.guest.slots(slug)), 4)

    def test_booking_validation_and_schedule_protection(self):
        admin, slug = self.create()
        admin.save(self.group, self.solo)
        target = self.order(slug, 11)
        for changes in (dict(first=""), dict(last=" "), dict(phone="123"), dict(code="1234"),
                        dict(date="bad"), dict(date=(self.day - dt.timedelta(days=7)).isoformat()),
                        dict(date=(self.day + dt.timedelta(days=28)).isoformat()), dict(time="18:15"),
                        dict(time="19:99"), dict(slug="missing")):
            self.guest.api("book", {**target, **changes}, (400, 401, 403, 404, 409))
        self.assertIsNone(self.guest.api("state")["client"])
        self.assertEqual(self.taken(slug), 0)
        self.delivered(admin, [])
        first = self.guest.api("book", target)["id"]
        self.new().api("book", {**target, "phone": "8 (900) 000-00-11"}, (409,))
        for rules in ([self.solo], [{**self.group, "title": "Вальс"}], [{**self.group, "capacity": 1}]):
            admin.save(*rules, expected=(409,))
        other = self.new()
        second = other.api("book", self.order(slug, 12))["id"]
        third = self.new().api("book", self.order(slug, 13))["id"]
        self.assertEqual(self.taken(slug), 3)
        admin.save({**self.group, "capacity": 2}, expected=(409,))
        self.new().api("book", self.order(slug, 14), (409,))
        admin.save({**self.group, "capacity": 4}, self.solo)
        self.assertEqual(self.taken(slug), 3)
        fourth = self.new().api("book", self.order(slug, 14))["id"]
        self.assertEqual(self.taken(slug), 4)
        self.assertEqual(self.taken(slug, "19:00"), 0)
        self.assertEqual(set(other.bookings()), {second})
        self.assertEqual(self.guest.bookings()[first]["title"], self.group["title"])
        self.delivered(admin, [first, second, third, fourth])
        self.assertNotIn("phone", json.dumps(self.new().api("calendar/" + slug)))

    def test_client_across_admins_cancel_rebook_and_restart(self):
        a, one = self.create(21)
        b, two = self.create(22)
        self.assertNotEqual(one, two)
        a.save(self.group)
        b.save(self.solo)
        client = self.new()
        first = client.api("book", self.order(one, 11))["id"]
        second = client.api("book", self.order(two, 11, "19:00", first="Марина"))["id"]
        mine = self.new().login("client", 11)
        bookings = mine.bookings()
        self.assertEqual(set(bookings), {first, second})
        self.assertEqual(bookings[first]["client"]["first"], "Мария")
        self.assertEqual(bookings[second]["client"]["first"], "Марина")
        self.assertEqual(bookings[first]["admin"]["slug"], one)
        self.assertEqual(bookings[second]["admin"]["slug"], two)
        mine.api("dashboard", expected=(401,))
        mine.save(self.group, version=1, expected=(401,))
        first_event = self.delivered(a, [first])[0]
        second_event = self.delivered(b, [second])[0]
        other = self.new()
        third = other.api("book", self.order(one, 12))["id"]
        other.api("cancel", {"id": second}, (403, 404))
        other.api("book", self.order(two, 12, "19:00"), (409,))
        self.assertEqual(self.taken(two, "19:00"), 1)
        mine.api("cancel", {"id": second})
        mine.api("cancel", {"id": second}, (404, 409))
        self.assertEqual(self.taken(two, "19:00"), 0)
        fourth = other.api("book", self.order(two, 12, "19:00"))["id"]
        self.assertNotEqual(fourth, second)
        self.server.restart()
        self.assertEqual(self.taken(two, "19:00"), 1)
        self.assertEqual(self.taken(one), 2)
        reopened = self.new().login("client", 11).bookings()
        self.assertEqual(set(reopened), {first, second})
        self.assertEqual(reopened[first], bookings[first])
        self.assertEqual(reopened[second], {**bookings[second], "status": "cancelled"})
        self.assertEqual(set(self.new().login("client", 12).bookings()), {third, fourth})
        a, b = self.new().login("admin", 21), self.new().login("admin", 22)
        self.assertIn(first_event, self.delivered(a, [first, third]))
        self.assertIn(second_event, self.delivered(b, [second, fourth]))
        self.assertEqual(a.api("state")["admin"]["rules"], [self.group])

    def test_competing_group_and_individual_bookings(self):
        owner, slug = self.create()
        owner.save(self.group, self.solo)
        ids = []
        for at, seats in [("18:00", 3), ("19:00", 1)]:
            def attempt(n):
                session = self.new()
                status, raw = session.request("book", self.order(slug, n, at))
                return status, json.loads(raw), session

            replies = race([lambda i=i: attempt(i) for i in range(40, 56)])
            winners = [(data["id"], session) for status, data, session in replies if status in (200, 201)]
            self.assertEqual(len(winners), seats)
            self.assertEqual(sum(r[0] == 409 for r in replies), 16 - seats)
            self.assertEqual(self.taken(slug, at), seats)
            ids.extend(booking_id for booking_id, _ in winners)
            booking_id, customer = winners[0]
            actions = [lambda: customer.copy().request("cancel", {"id": booking_id})[0] for _ in range(6)]
            outcomes = race(actions)
            self.assertEqual(outcomes.count(200), 1)
            self.assertTrue(all(x in (200, 404, 409) for x in outcomes))
            self.assertEqual(self.taken(slug, at), seats - 1)
            winner_phone = customer.api("state")["client"]["phone"]
            replacement = customer.api("book", self.order(slug, 40, at, phone=winner_phone))["id"]
            self.assertNotIn(replacement, ids)
            ids.append(replacement)
            self.assertEqual(self.taken(slug, at), seats)
        self.delivered(owner, ids)

    def test_duplicate_identity_race(self):
        owner, slug = self.create()
        owner.save({**self.group, "capacity": 12})

        def same_client(n):
            phone = ("+79000000011", "8 (900) 000-00-11", "9000000011")[n % 3]
            return self.new().request("book", self.order(slug, 11, phone=phone))[0]

        results = race([lambda i=i: same_client(i) for i in range(12)])
        self.assertEqual(results.count(409), 11)
        self.assertEqual(self.taken(slug), 1)
        bookings = self.new().login("client", 11).bookings()
        self.assertEqual(len(bookings), 1)
        self.delivered(owner, list(bookings))

    def test_booking_racing_schedule_change(self):
        # If publication wins, the deleted slot must be unavailable. If booking
        # wins, the owner cannot erase the slot under a confirmed reservation.
        owner, slug = self.create()
        owner.save(self.group)
        version = owner.api("state")["admin"]["version"]
        replacement = {"version": version, "rules": [self.solo]}
        saved, booked = race([
            lambda: owner.request("schedule", replacement)[0],
            lambda: self.guest.request("book", self.order(slug, 11))[0],
        ])
        final = owner.api("state")["admin"]
        if saved in (200, 201):
            self.assertIn(booked, (400, 404, 409))
            self.assertEqual(final["rules"], [self.solo])
            self.assertEqual(self.taken(slug, "19:00"), 0)
            self.delivered(owner, [])
        else:
            self.assertEqual(saved, 409)
            self.assertIn(booked, (200, 201))
            self.assertEqual(final["rules"], [self.group])
            self.assertEqual(self.taken(slug), 1)
            bookings = self.guest.bookings()
            self.assertEqual(len(bookings), 1)
            self.delivered(owner, list(bookings))

    def test_account_and_slot_switched_in_another_tab(self):
        # Two tabs share the login cookie. A form from the previous account
        # must not update the current one, even if both versions are equal.
        original, slug1 = self.create(21)
        switched, slug2 = self.create(22)
        original.save(self.group)
        switched.save(self.group)
        old = original.api("state")["admin"]
        current = switched.api("state")["admin"]
        self.assertEqual(old["version"], current["version"])
        edit = dict(slug=slug1, version=old["version"], rules=[self.solo])
        switched.api("schedule", edit, (403, 409))
        self.assertEqual(switched.api("state")["admin"], current)
        self.assertEqual(original.api("state")["admin"], old)

        # A booking form must refer to the class the customer actually saw.
        offer = self.order(slug2, 11, title=self.group["title"], capacity=self.group["capacity"])
        renamed = {**self.group, "title": "Танго"}
        switched.api("schedule", dict(slug=slug2, version=current["version"], rules=[renamed]))
        self.guest.api("book", offer, (409,))
        self.assertEqual(self.taken(slug2), 0)
        switched.save({**self.group, "capacity": 1})
        self.guest.api("book", offer, (409,))
        self.assertEqual(self.taken(slug2), 0)
        self.delivered(switched, [])
        self.assertIsNone(self.guest.api("state")["client"])
        booked = self.guest.api("book", {**offer, "capacity": 1})["id"]
        self.delivered(switched, [booked])
        self.delivered(original, [])

    def test_virtual_calendar_first_edit_racing_booking(self):
        # There is no stored admin row before a demo owner's first publication.
        owner = self.new().login("admin", 1)
        old = owner.api("state")["admin"]
        replacement = dict(slug="anna", version=old["version"], rules=[self.solo])
        target = self.order("anna", 15, title="Бачата", capacity=8)
        saved, booked = race([
            lambda: owner.request("schedule", replacement)[0],
            lambda: self.guest.request("book", target)[0],
        ])
        current = owner.api("state")["admin"]
        if saved == 200:
            self.assertIn(booked, (400, 409))
            self.assertEqual(current["version"], old["version"] + 1)
            self.assertEqual(current["rules"], [self.solo])
            self.assertIsNone(self.guest.api("state")["client"])
            self.delivered(owner, [])
        else:
            self.assertEqual(saved, 409)
            self.assertEqual(booked, 200)
            self.assertEqual(current, old)
            self.assertEqual(self.taken("anna"), 1)
            ids = list(self.guest.bookings())
            self.assertEqual(len(ids), 1)
            self.delivered(owner, ids)

    def test_cancel_unknown_large_id_keeps_active_seat(self):
        booking_id = self.guest.api("book", self.order("anna", 11))["id"]
        self.guest.api("cancel", {"id": 2**53 - 1}, (404,))
        self.guest.api("cancel", {"id": 2**53}, (400,))
        self.assertEqual(self.guest.bookings()[booking_id]["status"], "active")
        self.assertEqual(self.taken("anna"), 1)

    def test_register_same_admin_race(self):
        def register(n):
            phone = ("+79000000011", "8 (900) 000-00-11", "9000000011")[n % 3]
            account = self.new()
            status, _ = account.request("register", {**person(11), "phone": phone})
            return status, account.api("state")["admin"]

        results = race([lambda i=i: register(i) for i in range(9)])
        self.assertEqual(sum(status == 409 for status, _ in results), 8)
        winners = [admin for status, admin in results if status in (200, 201)]
        self.assertEqual(len(winners), 1)
        self.assertEqual(winners[0]["phone"], person(11)["phone"])
        self.assertTrue(all(admin is None for status, admin in results if status == 409))
        self.assertEqual(self.new().login("admin", 11).api("state")["admin"], winners[0])


PROJECT = Path(__file__).resolve().parents[1]
if not (PROJECT / LAUNCHER).is_file():
    PROJECT = Path.cwd()


if __name__ == "__main__":
    if not (PROJECT / LAUNCHER).is_file():
        raise SystemExit(f"Run this test from the project directory containing {LAUNCHER}.")
    print(ARTIFACT, "SHA-256", hashlib.sha256((PROJECT / ARTIFACT).read_bytes()).hexdigest(), flush=True)
    unittest.main(verbosity=2)
