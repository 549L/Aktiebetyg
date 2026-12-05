"""
Minimalt användarkonto-system - bara användarnamn + lösenord, ingen
e-post/verifiering. Används för att knyta egna betygsskalor och en egen
accentfärg till en person.

Lösenord lagras ALDRIG i klartext - bara en saltad hash via Werkzeug
(som redan följer med Flask, inget nytt beroende).

Sparas i Upstash Redis när UPSTASH_REDIS_REST_URL/-TOKEN är satta,
annars i en lokal JSON-fil (data/users.json) - se remote_store.py.

Ett admin-konto ("549L") skapas automatiskt första gången modulen
används, om det inte redan finns.
"""

import json
import os
import re
import time

from werkzeug.security import check_password_hash, generate_password_hash

import remote_store

_USERS_PATH = os.path.join(os.path.dirname(__file__), "data", "users.json")
_REDIS_KEY = "aktiebetyg:users"

_ADMIN_USERNAME = "549L"
_ADMIN_PASSWORD = "1"

# Egen accentfärg (ersätter appens gula standardfärg på knappar, ramar,
# highlights m.m. genom hela sidan, se --accent i style.css) - bara hex
# på formen #rrggbb accepteras, samma format som <input type="color"> ger.
_ACCENT_COLOR_PATTERN = re.compile(r"^#[0-9a-fA-F]{6}$")


def _load():
    if remote_store.enabled():
        return remote_store.get_json(_REDIS_KEY, {})
    if not os.path.exists(_USERS_PATH):
        return {}
    try:
        with open(_USERS_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def _save(users):
    if remote_store.enabled():
        remote_store.set_json(_REDIS_KEY, users)
        return
    os.makedirs(os.path.dirname(_USERS_PATH), exist_ok=True)
    with open(_USERS_PATH, "w", encoding="utf-8") as f:
        json.dump(users, f, ensure_ascii=False, indent=2)


def _ensure_admin_seeded():
    """Läser in alla konton och säkerställer att admin-kontot finns.
    Returnerar den inlästa dicten så anroparna nedan kan återanvända den
    direkt istället för att läsa in en gång till - annars gjorde varje
    anrop till create_user/verify_login/get_user två
    Redis-/fil-läsningar (en här, en till i anroparen) där en räcker."""
    users = _load()
    if _ADMIN_USERNAME not in users:
        users[_ADMIN_USERNAME] = {
            "password_hash": generate_password_hash(_ADMIN_PASSWORD),
            "is_admin": True,
            "created_at": time.time(),
        }
        _save(users)
    return users


def create_user(username, password):
    """Skapar ett nytt konto. Kastar ValueError (svensk text) om
    användarnamnet är upptaget eller fälten är ogiltiga."""
    username = (username or "").strip()
    if not username:
        raise ValueError("Ange ett användarnamn.")
    if not password:
        raise ValueError("Ange ett lösenord.")

    users = _ensure_admin_seeded()
    if username in users:
        raise ValueError("Användarnamnet är upptaget.")

    users[username] = {
        "password_hash": generate_password_hash(password),
        "is_admin": False,
        "created_at": time.time(),
    }
    _save(users)
    return {"username": username, "is_admin": False}


def verify_login(username, password):
    """Returnerar {"username", "is_admin"} vid lyckad inloggning, annars
    None. Kastar aldrig - fel användarnamn/lösenord ska bara ge None så
    anroparen kan visa ett generellt felmeddelande."""
    username = (username or "").strip()
    users = _ensure_admin_seeded()
    account = users.get(username)
    if not account or not check_password_hash(account["password_hash"], password or ""):
        return None
    return {
        "username": username,
        "is_admin": account.get("is_admin", False),
        "accent_color": account.get("accent_color"),
    }


def get_user(username):
    account = _ensure_admin_seeded().get(username)
    if not account:
        return None
    return {
        "username": username,
        "is_admin": account.get("is_admin", False),
        "created_at": account.get("created_at"),
        "accent_color": account.get("accent_color"),
    }


def set_accent_color(username, color):
    """Sätter `username`s egna accentfärg. `color` None/tom sträng
    återställer till appens standardfärg. Kastar ValueError (svensk text)
    om värdet inte är en giltig hex-färg på formen #rrggbb."""
    color = (color or "").strip()
    if color and not _ACCENT_COLOR_PATTERN.match(color):
        raise ValueError("Färgen måste anges som en hex-kod, t.ex. #f5c518.")

    users = _load()
    if username not in users:
        raise ValueError("Användaren hittades inte.")
    users[username]["accent_color"] = color.lower() or None
    _save(users)
    return users[username]["accent_color"]
