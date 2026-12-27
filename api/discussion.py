from fastapi import HTTPException
from psycopg import sql


def validate_content(body, limit):
    if not body.strip() or "\x00" in body or len(body) > limit:
        raise HTTPException(422, f"Enter text between 1 and {limit} characters.")


def withdraw_content(db, member_id, table, content_id):
    """Withdraw content after the caller locks and authorizes its parent."""
    relation = sql.Identifier(table)
    entry = db.execute(sql.SQL("SELECT author_id, withdrawn_at FROM {} WHERE id = %s").format(relation),
                       (content_id,)).fetchone()
    if entry["author_id"] != member_id:
        raise HTTPException(403, "Only the author can withdraw this post.")
    if not entry["withdrawn_at"]:
        changed = db.execute(sql.SQL("""
            UPDATE {} SET body = NULL, withdrawn_at = statement_timestamp()
            WHERE id = %s AND statement_timestamp() < created_at + interval '120 seconds'
        """).format(relation), (content_id,))
        if not changed.rowcount:
            raise HTTPException(409, "Posts can be withdrawn for 120 seconds after posting.")
