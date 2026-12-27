from fastapi import HTTPException


def find_member(db, username, member_id):
    person = db.execute("SELECT id, name FROM members WHERE id = %s AND id <> %s",
                        (username, member_id)).fetchone()
    if person is None:
        raise HTTPException(404, "Username not found.")
    return person


def friend_requests(db, member_id):
    return db.execute("""
        SELECT f.id, m.id AS username, m.name, f.status, f.recipient_id = %s AS incoming
        FROM friend_requests f
        JOIN members m ON m.id = CASE WHEN f.sender_id = %s THEN f.recipient_id ELSE f.sender_id END
        WHERE f.sender_id = %s OR f.recipient_id = %s ORDER BY f.id DESC
    """, (member_id, member_id, member_id, member_id)).fetchall()


def send_friend_request(db, member_id, username):
    find_member(db, username, member_id)
    db.execute("""
        INSERT INTO friend_requests (sender_id, recipient_id) VALUES (%s, %s)
        ON CONFLICT DO NOTHING
    """, (member_id, username))
    return friend_requests(db, member_id)


def respond_to_friend_request(db, member_id, request_id, status):
    request = db.execute("""
        SELECT status FROM friend_requests WHERE id = %s AND recipient_id = %s FOR UPDATE
    """, (request_id, member_id)).fetchone()
    if request is None:
        raise HTTPException(404, "Friend request not found.")
    if request["status"] != status:
        if request["status"] != "pending":
            raise HTTPException(409, "This friend request has already been answered.")
        db.execute("UPDATE friend_requests SET status = %s WHERE id = %s", (status, request_id))
    return friend_requests(db, member_id)


def validate_invitees(db, member_id, invitees, visibility):
    if visibility == "public":
        if invitees:
            raise HTTPException(422, "Choose Invite only before selecting invitees.")
        return
    if not invitees or len(invitees) != len(set(invitees)):
        raise HTTPException(422, "Select each invited friend once.")
    accepted = db.execute("""
        SELECT count(*) AS friend_count FROM friend_requests
        WHERE status = 'accepted' AND
            ((sender_id = %s AND recipient_id = ANY(%s)) OR (recipient_id = %s AND sender_id = ANY(%s)))
    """, (member_id, invitees, member_id, invitees)).fetchone()
    if accepted["friend_count"] != len(invitees):
        raise HTTPException(422, "Invite only people on your accepted friends list.")
