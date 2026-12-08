"""Reads the logged-in Discord user from the headers that Emerald Hosting adds to every
dashboard request. DO NOT remove the secret check: without it, other bots running on the
same machine could pretend to be any user."""
import hmac
import json
import os
from urllib.parse import unquote


def get_user(request):
    """Returns {id, name, avatar, isOwner, guilds} or None.
    guilds = servers where this person can manage the server (Manage Server / Administrator / owner)."""
    secret = os.environ.get("EMERALD_SECRET", "")
    sent = request.headers.get("x-emerald-secret", "")
    if not secret or not hmac.compare_digest(sent.encode(), secret.encode()):
        return None
    uid = request.headers.get("x-emerald-user-id")
    if not uid:
        return None
    try:
        guilds = json.loads(request.headers.get("x-emerald-guilds", "[]"))
    except Exception:
        guilds = []
    return {
        "id": uid,
        "name": unquote(request.headers.get("x-emerald-username", "")),
        "avatar": request.headers.get("x-emerald-avatar"),
        "isOwner": request.headers.get("x-emerald-is-owner") == "1",  # the person who hosts this bot
        "guilds": guilds,
    }
