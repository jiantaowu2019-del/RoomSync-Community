import psycopg

from test_community import clients, isolated_database


def test_question_answer_owner_scope_and_visibility(clients, isolated_database):
    owner, neighbor, reviewer = clients
    posts = "/api/local-posts"
    county = "us-ny-queens"
    question_feed = f"{posts}?county_id={county}&post_kind=question"
    general = owner.post(posts, json={"county_id": county, "body": "Keep this general post."}).json()
    question = owner.post(posts, json={
        "county_id": county, "body": "Where can a beginner borrow a racket?", "post_kind": "question",
    }).json()
    url = f"{posts}/{question['id']}"
    assert question["accepted_reply_id"] is None
    assert [row["id"] for row in neighbor.get(question_feed).json()] == [question["id"]]
    assert [row["id"] for row in neighbor.get(f"{posts}?county_id={county}").json()] == [general["id"]]
    assert neighbor.get(f"{posts}?county_id=us-ny-nassau&post_kind=question").json() == []
    general_reply = neighbor.post(f"{posts}/{general['id']}/replies", json={"body": "General reply."}).json()["replies"][0]
    answer = neighbor.post(url + "/replies", json={"body": "Ask at the equipment desk."}).json()["replies"][0]
    with psycopg.connect(isolated_database) as db:
        db.execute("INSERT INTO community_reviewers (member_id) VALUES ('lin')")
    endpoint = url + "/accepted-reply"
    assert neighbor.put(endpoint, json={"reply_id": answer["id"]}).status_code == 403
    assert owner.put(endpoint, json={"reply_id": general_reply["id"]}).status_code == 404
    assert owner.put(endpoint, json={"reply_id": answer["id"]}).json()["accepted_reply_id"] == answer["id"]
    assert neighbor.get(question_feed).json()[0]["accepted_reply_id"] == answer["id"]
    assert owner.put(endpoint, json={"reply_id": None}).json()["accepted_reply_id"] is None
    assert owner.put(endpoint, json={"reply_id": answer["id"]}).status_code == 200

    target = {"post_id": question["id"], "reply_id": answer["id"]}
    assert owner.post("/api/reports", json={**target, "reason": "other"}).status_code == 201
    assert reviewer.post("/api/moderation/decisions", json={
        **target, "action": "hide", "reason": "Hide this answer.",
    }).status_code == 201
    hidden = neighbor.get(url).json()
    assert hidden["accepted_reply_id"] is None and hidden["replies"][0]["body"] is None
    assert owner.put(endpoint, json={"reply_id": answer["id"]}).status_code == 404
    assert reviewer.post("/api/moderation/decisions", json={
        **target, "action": "restore", "reason": "Restore the visible reply.",
    }).status_code == 201
    assert neighbor.get(url).json()["accepted_reply_id"] is None
    assert owner.put(endpoint, json={"reply_id": answer["id"]}).status_code == 200
    withdrawn = neighbor.delete(url + f"/replies/{answer['id']}").json()
    assert withdrawn["accepted_reply_id"] is None and withdrawn["replies"][0]["withdrawn"]
    assert neighbor.get(question_feed).json()[0]["accepted_reply_id"] is None

    followup = neighbor.post(url + "/replies", json={"body": "The desk opens at noon."}).json()["replies"][-1]
    assert owner.put(endpoint, json={"reply_id": followup["id"]}).status_code == 200
    assert reviewer.post("/api/reports", json={"post_id": question["id"], "reason": "other"}).status_code == 201
    assert reviewer.post("/api/moderation/decisions", json={
        "post_id": question["id"], "action": "hide", "reason": "Hide this question.",
    }).status_code == 201
    assert neighbor.get(url).json()["accepted_reply_id"] is None
    assert owner.put(endpoint, json={"reply_id": followup["id"]}).status_code == 404
