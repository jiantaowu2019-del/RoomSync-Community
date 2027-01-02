from uuid import uuid4

from fastapi.testclient import TestClient

from api.main import app
from test_community import clients, isolated_database, publish


def test_activity_registration_and_ledger_membership_are_independent(clients):
    host, invited, attendee = clients
    _, activity, _ = publish(host, title="Queens court session", kind="sports", capacity=3)
    billing = activity + "/billing"
    assert invited.put(activity + "/registration").status_code == 200
    assert attendee.put(activity + "/registration").status_code == 200
    assert TestClient(app).get(billing).status_code == 401
    assert attendee.get(billing).status_code == 404
    assert attendee.post(billing).status_code == 403

    assert host.post(billing).status_code == 201
    assert host.post(billing).status_code == 201
    assert host.put(billing + "/invitation", json={"member_id": "mina"}).status_code == 404
    assert host.put(billing + "/invitation", json={"member_id": "zhou"}).status_code == 200
    assert invited.get(billing).json() == {"status": "invited"}
    assert attendee.get(billing).status_code == 404
    assert attendee.post(billing + "/accept").status_code == 404
    assert invited.post(billing + "/accept").status_code == 200
    assert invited.post(billing + "/accept").status_code == 200

    view = host.get(billing).json()
    participants = [member["id"] for member in view["members"]]
    assert len(participants) == 2
    draft = {"description": "Court rental", "total_minor": 4000, "participant_ids": participants, "key": str(uuid4())}
    assert attendee.post(billing + "/expenses", json=draft).status_code == 404
    created = host.post(billing + "/expenses", json=draft)
    assert created.status_code == 201
    expense_id = created.json()["id"]
    assert host.post(billing + "/expenses", json=draft).json() == {"id": expense_id}
    assert host.post(billing + "/expenses", json={**draft, "total_minor": 4100}).status_code == 409
    assert [item["id"] for item in invited.get(billing).json()["expenses"]] == [expense_id]
    expense = billing + "/expenses/" + str(expense_id)
    allocations = invited.get(expense).json()["allocations"]
    assert sorted((row["display_name"], row["amount_minor"]) for row in allocations) == [("Casey", 2000), ("Zhou", 2000)]
    assert attendee.get(expense).status_code == 404

    assert invited.delete(activity + "/registration").status_code == 200
    assert invited.get(expense).status_code == 200
    assert attendee.get(activity).json()["registration"] == "joined"


def test_expenses_are_bound_to_their_activity_even_for_a_shared_member(clients):
    host, member, _ = clients
    _, first, _ = publish(host, title="First court session")
    _, second, _ = publish(host, title="Second court session")
    for activity in (first, second):
        assert member.put(activity + "/registration").status_code == 200
        assert host.post(activity + "/billing").status_code == 201
        assert host.put(activity + "/billing/invitation", json={"member_id": "zhou"}).status_code == 200
        assert member.post(activity + "/billing/accept").status_code == 200
    people = host.get(first + "/billing").json()["members"]
    created = host.post(first + "/billing/expenses", json={
        "description": "First rental", "total_minor": 2500,
        "participant_ids": [row["id"] for row in people], "key": str(uuid4()),
    })
    assert created.status_code == 201
    route = "/billing/expenses/" + str(created.json()["id"])
    assert member.get(first + route).status_code == 200
    assert member.get(second + route).status_code == 404
