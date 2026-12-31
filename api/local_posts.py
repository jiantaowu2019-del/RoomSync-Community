from fastapi import HTTPException


POSTS = """
    SELECT p.id, p.post_kind, p.accepted_reply_id, CASE WHEN NOT p.moderation_hidden THEN p.body END AS body,
           p.created_at, p.withdrawn_at IS NOT NULL AS withdrawn, p.moderation_hidden AS hidden,
           p.author_id = v.id AS is_author, ssub.member_id IS NOT NULL AS subscribed,
           m.name AS author, p.county_id, c.state_id,
           c.name || ', ' || s.name AS region_name, a.id AS activity_id,
           CASE WHEN p.author_id = v.id AND p.withdrawn_at IS NULL
                AND statement_timestamp() < p.created_at + interval '120 seconds'
                THEN p.created_at + interval '120 seconds' END AS withdraw_until,
           (SELECT count(*)::int FROM local_post_replies r WHERE r.post_id = p.id) AS reply_count
    FROM local_posts p
    CROSS JOIN (SELECT %s::text AS id) v
    LEFT JOIN local_post_subscriptions ssub ON ssub.post_id = p.id AND ssub.member_id = v.id
    JOIN members m ON p.author_id = m.id
    JOIN counties c ON p.county_id = c.id
    JOIN states s ON s.id = c.state_id
    LEFT JOIN activities a ON a.id = p.activity_id AND a.visibility = 'public'
"""


def lock_post(db, post_id, *, read=False):
    lock = "SHARE" if read else "UPDATE"
    post = db.execute(f"SELECT * FROM local_posts WHERE id = %s FOR {lock}", (post_id,)).fetchone()
    if post is None:
        raise HTTPException(404, "Local post not found.")
    return post


def clear_accepted_reply(db, post_id, reply_id=None):
    db.execute("""
        UPDATE local_posts SET accepted_reply_id = NULL
        WHERE id = %s AND accepted_reply_id IS NOT NULL AND (%s::bigint IS NULL OR accepted_reply_id = %s)
    """, (post_id, reply_id, reply_id))


def post_view(db, member_id, post_id):
    post = db.execute(POSTS + " WHERE p.id = %s", (member_id, post_id)).fetchone()
    if post is None:
        raise HTTPException(404, "Local post not found.")
    post["replies"] = db.execute("""
        SELECT r.id, CASE WHEN NOT r.moderation_hidden THEN r.body END AS body,
               r.created_at, r.withdrawn_at IS NOT NULL AS withdrawn, r.moderation_hidden AS hidden, m.name AS author,
               CASE WHEN r.author_id = %s AND r.withdrawn_at IS NULL
                    AND statement_timestamp() < r.created_at + interval '120 seconds'
                    THEN r.created_at + interval '120 seconds' END AS withdraw_until
        FROM local_post_replies r JOIN members m ON m.id = r.author_id
        WHERE r.post_id = %s ORDER BY r.id
    """, (member_id, post_id)).fetchall()
    return post
