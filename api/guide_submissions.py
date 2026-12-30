import re
from typing import Literal
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .local_guide import lookup_url


class SubmissionDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=3, max_length=100)
    county_id: Literal["us-ny-queens", "us-ny-kings", "us-ny-nassau"]
    neighborhood: str = Field(min_length=2, max_length=80)
    street_address: str = Field(min_length=4, max_length=150)
    postal_code: str = Field(pattern=r"^[0-9]{5}(-[0-9]{4})?$")
    sport: Literal["badminton", "basketball", "tennis", "pickleball"]
    setting: Literal["indoor", "outdoor"]
    evidence_url: str = Field(max_length=1000)
    description: str = Field(default="", max_length=280)
    cost: str = Field(default="", max_length=120)
    booking: str = Field(default="", max_length=120)
    entrance: str = Field(default="", max_length=120)
    facilities: str = Field(default="", max_length=180)

    @field_validator("*")
    @classmethod
    def no_nulls(cls, value):
        if isinstance(value, str) and "\x00" in value:
            raise ValueError("Enter valid text.")
        return value

    @field_validator("evidence_url")
    @classmethod
    def safe_evidence_link(cls, value):
        if any(char.isspace() or ord(char) < 32 or char == "\\" for char in value):
            raise ValueError("Enter a public HTTPS evidence link.")
        try:
            url = urlsplit(value)
            hostname = (url.hostname or "").encode("idna").decode("ascii").rstrip(".")
            public_host = (re.fullmatch(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)",
                                       hostname, re.IGNORECASE)
                           and not hostname.lower().endswith((".local", ".localhost", ".internal")))
            safe = (url.scheme == "https" and public_host
                    and url.username is None and url.password is None and url.port in (None, 443))
        except (ValueError, UnicodeError):
            safe = False
        if not safe:
            raise ValueError("Enter a public HTTPS evidence link.")
        return value


class Resubmission(SubmissionDraft):
    revision: int = Field(ge=1, strict=True)


class ReviewDraft(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    revision: int = Field(ge=1, strict=True)
    action: Literal["approve", "return"]
    reason: str = Field(default="", max_length=300)

    @model_validator(mode="after")
    def return_requires_reason(self):
        if "\x00" in self.reason or (self.action == "return" and not self.reason):
            raise ValueError("Give a reason when returning a venue.")
        return self


VIEW = """
    SELECT s.*, c.name AS county_name, m.name AS submitter,
           concat(s.street_address, ', ', s.neighborhood, ', NY ', s.postal_code) AS address,
           (SELECT d.reason FROM guide_submission_decisions d
            WHERE d.submission_id = s.id AND d.action = 'return'
            ORDER BY d.revision DESC LIMIT 1) AS feedback
    FROM guide_submissions s JOIN counties c ON c.id = s.county_id
    JOIN members m ON m.id = s.submitter_id
"""


def list_submissions(db, member_id=None):
    if member_id is None:
        rows = db.execute(VIEW + " WHERE s.status = 'pending' ORDER BY s.updated_at, s.id").fetchall()
    else:
        rows = db.execute(VIEW + " WHERE s.submitter_id = %s ORDER BY s.updated_at DESC, s.id", (member_id,)).fetchall()
    return [with_map(row) for row in rows]


def with_map(row):
    return {**row, "map_url": lookup_url(row["name"], row["address"])}


def submission(db, submission_id, member_id=None, *, lock=False):
    where = " WHERE s.id = %s"
    args = (submission_id,)
    if member_id is not None:
        where += " AND s.submitter_id = %s"
        args += (member_id,)
    row = db.execute(VIEW + where + (" FOR UPDATE OF s" if lock else ""), args).fetchone()
    if row is None:
        raise HTTPException(404, "Submission not found.")
    return with_map(row)


def create(db, member_id, draft):
    submission_id = uuid4().hex
    db.execute("""
        INSERT INTO guide_submissions
            (id, submitter_id, county_id, name, neighborhood, street_address, postal_code,
             sport, setting, evidence_url, description, cost, booking, entrance, facilities)
        VALUES
            (%(id)s, %(member_id)s, %(county_id)s, %(name)s, %(neighborhood)s, %(street_address)s, %(postal_code)s,
             %(sport)s, %(setting)s, %(evidence_url)s, %(description)s, %(cost)s, %(booking)s, %(entrance)s, %(facilities)s)
    """, {"id": submission_id, "member_id": member_id, **draft.model_dump()})
    return submission(db, submission_id, member_id)


def resubmit(db, member_id, submission_id, draft):
    current = submission(db, submission_id, member_id, lock=True)
    if current["revision"] != draft.revision or current["status"] != "returned":
        raise HTTPException(409, "Reopen the latest returned submission before editing.")
    db.execute("""
        UPDATE guide_submissions
        SET county_id = %(county_id)s, name = %(name)s, neighborhood = %(neighborhood)s,
            street_address = %(street_address)s, postal_code = %(postal_code)s, sport = %(sport)s,
            setting = %(setting)s, evidence_url = %(evidence_url)s, description = %(description)s,
            cost = %(cost)s, booking = %(booking)s, entrance = %(entrance)s, facilities = %(facilities)s,
            status = 'pending', revision = revision + 1, updated_at = clock_timestamp()
        WHERE id = %(id)s
    """, {"id": submission_id, **draft.model_dump()})
    return submission(db, submission_id, member_id)


def review(db, reviewer_id, submission_id, draft):
    current = submission(db, submission_id, lock=True)
    if current["revision"] != draft.revision:
        raise HTTPException(409, "The submission changed. Review the latest version.")
    if current["status"] != "pending":
        if draft.action == "approve" and current["status"] == "approved":
            return current
        raise HTTPException(409, "This version has already been reviewed.")
    approved = draft.action == "approve"
    if approved:
        db.execute("""
            INSERT INTO guide_venues
                (id, county_id, name, neighborhood, sport, setting, address, description, cost, booking, entrance, facilities)
            VALUES
                (%(id)s, %(county_id)s, %(name)s, %(neighborhood)s, %(sport)s, %(setting)s, %(address)s,
                 %(description)s, %(cost)s, %(booking)s, %(entrance)s, %(facilities)s)
        """, current)
    db.execute("""
        INSERT INTO guide_submission_decisions (submission_id, revision, reviewer_id, action, reason)
        VALUES (%s, %s, %s, %s, %s)
    """, (submission_id, draft.revision, reviewer_id, draft.action, draft.reason))
    db.execute("""
        UPDATE guide_submissions
        SET status = %s, published_venue_id = %s, updated_at = clock_timestamp()
        WHERE id = %s
    """, ("approved" if approved else "returned", submission_id if approved else None, submission_id))
    return submission(db, submission_id)
