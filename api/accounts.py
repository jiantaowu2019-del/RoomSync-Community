import secrets
from hashlib import sha256
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

ACTIVITY_ID = Annotated[str, Field(pattern=r"^[a-z0-9]{1,64}$")]
INVITATION_TOKEN = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{43}$")]
INVITATION_UNAVAILABLE = "This account invitation is invalid, expired or already used."
PASSWORDS = PasswordHasher()


class Login(BaseModel):
    account: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")
    password: SecretStr = Field(max_length=128)

    @field_validator("account", mode="before")
    @classmethod
    def normalize_account(cls, value):
        return value.strip().lower() if isinstance(value, str) else value


class AccountDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{2,31}$")
    name: str = Field(min_length=1, max_length=80)
    password: SecretStr = Field(min_length=12, max_length=128)
    invitation_token: INVITATION_TOKEN | None = None
    return_activity_id: ACTIVITY_ID | None = None

    @field_validator("username", mode="before")
    @classmethod
    def normalize_username(cls, value):
        return value.strip().lower() if isinstance(value, str) else value

    @field_validator("name")
    @classmethod
    def validate_name(cls, value):
        if not value.strip() or "\x00" in value:
            raise ValueError("Enter a display name.")
        return value


class AccountInvitationDraft(BaseModel):
    model_config = ConfigDict(extra="forbid")
    return_activity_id: ACTIVITY_ID | None = None


class InvitationLookup(BaseModel):
    token: INVITATION_TOKEN


def digest(token):
    return sha256(token.encode()).hexdigest()


def password_hash(password):
    return PASSWORDS.hash(password)


def verify_password(saved, password):
    try:
        return PASSWORDS.verify(saved, password)
    except (VerificationError, InvalidHashError):
        return False


def public_activity_id(db, activity_id):
    if activity_id and db.execute("SELECT 1 FROM activities WHERE id = %s AND visibility = 'public'",
                                  (activity_id,)).fetchone():
        return activity_id
    return None


def issue_invitation(db, member_id, activity_id):
    destination = public_activity_id(db, activity_id)
    if activity_id is not None and destination is None:
        raise HTTPException(404, "Activity not found.")
    token = secrets.token_urlsafe(32)
    invitation = db.execute("""
        INSERT INTO account_invitations (token_hash, created_by, return_activity_id)
        VALUES (%s, %s, %s) RETURNING expires_at
    """, (digest(token), member_id, destination)).fetchone()
    return {"token": token, "expires_at": invitation["expires_at"]}


def find_invitation(db, token_hash, *, redeem=False):
    lock = " FOR UPDATE" if redeem else ""
    invitation = db.execute("""
        SELECT return_activity_id FROM account_invitations
        WHERE token_hash = %s AND redeemed_at IS NULL AND expires_at > clock_timestamp()
    """ + lock, (token_hash,)).fetchone()
    if invitation is None:
        raise HTTPException(410, INVITATION_UNAVAILABLE)
    return invitation


def create_account(db, body):
    if body.invitation_token:
        token_hash = digest(body.invitation_token)
        invitation = find_invitation(db, token_hash, redeem=True)
        destination = invitation["return_activity_id"]
    else:
        token_hash = None
        destination = body.return_activity_id

    member = db.execute("""
        INSERT INTO members (id, name) VALUES (%s, %s)
        ON CONFLICT (id) DO NOTHING RETURNING id, name
    """, (body.username, body.name)).fetchone()
    if member is None:
        raise HTTPException(409, "That username is already in use. Choose another or sign in.")
    db.execute("INSERT INTO account_credentials (member_id, password_hash) VALUES (%s, %s)",
               (member["id"], password_hash(body.password.get_secret_value())))
    if token_hash:
        redeemed = db.execute("""
            UPDATE account_invitations SET redeemed_by = %s, redeemed_at = statement_timestamp()
            WHERE token_hash = %s AND expires_at > statement_timestamp()
        """, (member["id"], token_hash))
        if not redeemed.rowcount:
            raise HTTPException(410, INVITATION_UNAVAILABLE)
    return member, public_activity_id(db, destination)
