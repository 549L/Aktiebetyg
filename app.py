import os
import time

from flask import Flask, jsonify, render_template, request, session, url_for

import scales_store
import users_store
from scoring import analyze_ticker
from yahoo_client import search_symbols, search_by_industry, get_chart_data, CHART_RANGES
from history_store import record_result, recent_n
from config.metric_catalog import METRIC_CATALOG, BUILTIN_PROFILE_ROWS
from triggers_data import TRIGGERS_DISCLAIMER
from triggers_store import get_triggers
import feedback_store

app = Flask(__name__)


def _migrate_buffett_scale():
    """TILLFÄLLIG engångsuppdatering (tas bort efter driftsättning): Buffett-
    skalan får jämn tillväxt + beta och en egen teknikvariant, så att
    hypertillväxt/volatila bolag (t.ex. Nvidia) inte längre får toppbetyg.
    Idempotent - körs bara om skalan saknar steady_growth."""
    record = scales_store.get_scale("b34a70178e6e45e0b64a080deeb7e8ef")
    if not record or record.get("created_by") != "549L":
        return
    keys = [m["key"] for m in record["profiles"].get("default", {}).get("metrics", [])]
    if "steady_growth" in keys:
        return
    record["profiles"]["default"] = {"metrics": [{'key': 'roe', 'weight_pct': 20, 'ideal': 0.2, 'tolerance': 0.12}, {'key': 'profit_margin', 'weight_pct': 15, 'ideal': 0.2, 'tolerance': 0.15}, {'key': 'steady_growth', 'weight_pct': 15, 'ideal': 0.08, 'tolerance': 0.2}, {'key': 'debt_to_equity', 'weight_pct': 15, 'ideal': 30, 'tolerance': 60}, {'key': 'beta', 'weight_pct': 10, 'ideal': 1.0, 'tolerance': 0.8}, {'key': 'fcf_margin', 'weight_pct': 10, 'ideal': 0.15, 'tolerance': 0.12}, {'key': 'pe_ratio', 'weight_pct': 10, 'ideal': 15, 'tolerance': 20}, {'key': 'current_ratio', 'weight_pct': 5, 'ideal': 1.8, 'tolerance': 0.9}]}
    record["profiles"]["sector:Technology"] = {"metrics": [{'key': 'steady_growth', 'weight_pct': 25, 'ideal': 0.08, 'tolerance': 0.2}, {'key': 'beta', 'weight_pct': 20, 'ideal': 1.0, 'tolerance': 0.8}, {'key': 'pe_ratio', 'weight_pct': 15, 'ideal': 15, 'tolerance': 20}, {'key': 'roe', 'weight_pct': 10, 'ideal': 0.2, 'tolerance': 0.12}, {'key': 'profit_margin', 'weight_pct': 10, 'ideal': 0.2, 'tolerance': 0.15}, {'key': 'fcf_margin', 'weight_pct': 10, 'ideal': 0.15, 'tolerance': 0.12}, {'key': 'debt_to_equity', 'weight_pct': 5, 'ideal': 30, 'tolerance': 60}, {'key': 'current_ratio', 'weight_pct': 5, 'ideal': 1.8, 'tolerance': 0.9}]}
    scales_store.update_scale(record["id"], record["name"], record["profiles"])


try:
    _migrate_buffett_scale()
except Exception:
    pass

# Krävs för att signera inloggningskakan (Flask-sessionen). Sätt
# FLASK_SECRET_KEY på Render så inloggningar inte ogiltigförklaras vid
# varje omstart - lokalt räcker en hårdkodad utvecklingsnyckel.
app.secret_key = os.environ.get("FLASK_SECRET_KEY", "dev-only-osaker-nyckel-andra-i-produktion")

# Inloggnings-/registreringsflödet och statiska filer är alltid publika
# (annars skulle inte ens inloggningsformuläret gå att visa/stila). Se
# users_store.py för kontona - ett admin-konto ("549L") skapas automatiskt.
_PUBLIC_ENDPOINTS = {"index", "login", "register", "me", "static"}


@app.before_request
def _require_login():
    if request.endpoint in _PUBLIC_ENDPOINTS or request.endpoint is None:
        return None
    # Att LÄSA (GET) - söka, analysera, se skalor och triggers - är öppet
    # utan konto. Att SKRIVA något (skapa en skala, skicka feedback, ändra
    # sin färg) knyts alltid till ett användarnamn och kräver inloggning.
    if request.method in ("GET", "HEAD"):
        return None
    if not session.get("username"):
        return jsonify({"error": "Du måste logga in för att göra det här."}), 401
    return None


@app.after_request
def _cache_control(response):
    # API-svar och själva sidan (index.html) är personliga eller ändras
    # ofta (svaret skiljer sig per inloggat konto) - utan no-store kan
    # webbläsaren återanvända ett cachat svar från en annan användare efter
    # att man loggat in som någon annan i samma flik.
    #
    # /static/* (app.js/style.css/favicon.svg) är däremot samma för alla
    # och fick tidigare också no-store av misstag, vilket tvingade
    # webbläsaren att hämta om hela app.js (~90 kB) och style.css (~35 kB)
    # på nytt vid VARJE sidladdning. index.html länkar till dem med en
    # "?v=<filens ändringstidpunkt>"-parameter (se asset_url ovan) - byter
    # alltså URL automatiskt så fort filen verkligen ändras (t.ex. vid en
    # omdeploy) - så de kan cachas i väldigt lång tid (immutable, ett år)
    # helt utan risk för inaktuell JS/CSS: en gammal sidvisning fortsätter
    # peka på den gamla (fortfarande cachade) URL:en, en ny sidvisning får
    # den nya URL:en och hämtar filen på nytt.
    if request.endpoint == "static":
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
    else:
        response.headers["Cache-Control"] = "no-store"
    return response


@app.context_processor
def _inject_asset_version():
    # Lägger till "?v=<filens ändringstidpunkt>" på statiska filers URL:er
    # i index.html (se asset_url nedan) - byter URL varje gång filen
    # verkligen ändras (t.ex. vid en omdeploy), så webbläsaren aldrig kan
    # visa en gammal cachad app.js/style.css av misstag. Det gör att de
    # kan cachas väldigt länge (se /static/*-fallet i _cache_control) utan
    # att riskera inaktuell JS/CSS efter en omdeploy.
    def asset_url(filename):
        path = os.path.join(app.static_folder, filename)
        try:
            version = int(os.path.getmtime(path))
        except OSError:
            version = 0
        return f"{url_for('static', filename=filename)}?v={version}"

    return {"asset_url": asset_url, "current_year": time.localtime().tm_year}


@app.route("/")
def index():
    return render_template("index.html", methodology=_METHODOLOGY)


_METHODOLOGY_APPLIES = {
    "Finanstjänster": "Betalbolag och börser – undantag inom Finans",
    "Telekom": "Telekomoperatörer – undantag inom Kommunikation",
}


def _build_methodology():
    """Branschskalorna i den form "Så räknas betyget"-sidan visar dem -
    byggs direkt ur config/metrics.py så sidan aldrig kan glida isär från
    hur betyget faktiskt räknas. Skalor med samma namn visas en gång."""
    from config.metrics import PROFILES
    from config.industries import translate_industry

    rows, seen = [], set()
    for key, profile in PROFILES.items():
        if profile["label"] in seen:
            continue
        seen.add(profile["label"])
        if key == "default":
            applies = "Bolag utan egen branschskala"
        elif key.startswith("industry:"):
            applies = _METHODOLOGY_APPLIES.get(profile["label"]) or translate_industry(key.split(":", 1)[1], "")
        else:
            applies = None
        metrics = sorted(profile["scoring"], key=lambda m: -m["weight"])
        total = sum(m["weight"] for m in metrics)
        rows.append({
            "label": profile["label"],
            "applies": applies,
            "metrics": [{"label": m["label"], "weight": round(m["weight"] / total * 100)} for m in metrics],
        })
    rows.sort(key=lambda r: (r["label"] == "Övrigt", r["label"]))
    return rows


_METHODOLOGY = _build_methodology()


@app.route("/api/register", methods=["POST"])
def register():
    body = request.get_json(silent=True) or {}
    try:
        account = users_store.create_user(body.get("username"), body.get("password"))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    session["username"] = account["username"]
    return jsonify(account), 201


@app.route("/api/login", methods=["POST"])
def login():
    body = request.get_json(silent=True) or {}
    account = users_store.verify_login(body.get("username"), body.get("password"))
    if not account:
        return jsonify({"error": "Fel användarnamn eller lösenord."}), 401
    session["username"] = account["username"]
    return jsonify(account)


@app.route("/api/logout", methods=["POST"])
def logout():
    session.clear()
    return jsonify({"loggedOut": True})


@app.route("/api/me")
def me():
    username = session.get("username")
    account = users_store.get_user(username) if username else None
    if not account:
        session.clear()
        return jsonify({"username": None})
    return jsonify(account)


@app.route("/api/search/<query>")
def search(query):
    if len(query.strip()) < 2:
        return jsonify([])
    industry = request.args.get("industry", "").strip()
    try:
        if industry:
            results = search_by_industry(query, industry)
        else:
            results = search_symbols(query)
    except Exception:
        results = []
    return jsonify(results)


@app.route("/api/analyze/<ticker>")
def analyze(ticker):
    # ?scale= ersätter gamla ?style= - "growth"/"stability" är de inbyggda
    # tillväxt-/stabil-vyerna (viktar om profilen), "custom:<id>" en egen
    # sparad betygsskala (byter ut profilen helt). Allt annat/utelämnat =
    # appens vanliga skala, oförändrat.
    scale_param = request.args.get("scale")
    view_style = scale_param if scale_param in ("growth", "stability") else None

    custom_scale_profiles = None
    if scale_param and scale_param.startswith("custom:"):
        custom_scale_profiles = scales_store.resolve_profiles(scale_param.split(":", 1)[1])
        if custom_scale_profiles is None:
            return jsonify({"error": "Betygsskalan kunde inte hittas - den kan ha tagits bort."}), 404

    try:
        result = analyze_ticker(ticker, view_style=view_style, custom_scale_profiles=custom_scale_profiles)
    except Exception as exc:
        return jsonify({"error": f"Något gick fel: {exc}"}), 500

    if "error" in result:
        return jsonify(result), 404

    record_result(session.get("username"), result)
    return jsonify(result)


@app.route("/api/recent")
def recent():
    return jsonify(recent_n(session.get("username"), 5))


@app.route("/api/metric-catalog")
def metric_catalog():
    return jsonify(list(METRIC_CATALOG.values()))


@app.route("/api/builtin-profiles")
def builtin_profiles():
    return jsonify(BUILTIN_PROFILE_ROWS)


@app.route("/api/triggers")
def triggers():
    # Se triggers_data.py/triggers_store.py - en handplockad, självpåfyllande
    # lista, INTE en live datakälla. disclaimer skickas alltid med så
    # frontend kan visa den synligt. get_triggers() fyller redan på utgångna
    # platser med nya, men filtrerar ändå till "nu och max ~2 månader
    # framåt" här också som ett extra skyddsnät.
    now = time.time()
    window_end = now + 60 * 86400
    upcoming = [t for t in get_triggers() if now <= t["date"] <= window_end]
    return jsonify({"disclaimer": TRIGGERS_DISCLAIMER, "triggers": upcoming})


@app.route("/api/feedback", methods=["GET", "POST"])
def feedback():
    if request.method == "POST":
        body = request.get_json(silent=True) or {}
        try:
            feedback_store.add_feedback(body.get("text"), session.get("username"), body.get("category"))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify({"ok": True}), 201

    # GET är annars öppet även för gäster (se _require_login), men
    # feedback är en brevlåda bara 549L (och ingen annan, oavsett
    # is_admin-flaggan) ska kunna läsa - kollas därför explicit här
    # istället för att förlita sig på hooken.
    if session.get("username") != "549L":
        return jsonify({"error": "Du har inte behörighet att se det här."}), 403
    return jsonify(feedback_store.list_feedback())


# Skalorna som skapats av sajtens ägare (549L) är sajtens publika,
# kuraterade skalor. Alla andra användares skalor är privata för den som
# skapade dem - listan avslöjar alltså aldrig vilka eller hur många andra
# konton som finns.
_PUBLIC_SCALE_OWNER = "549L"


def _can_view_scale(record):
    owner = record.get("created_by")
    return owner == _PUBLIC_SCALE_OWNER or (owner and owner == session.get("username"))


@app.route("/api/scales", methods=["GET", "POST"])
def scales():
    if request.method == "GET":
        return jsonify([s for s in scales_store.list_scales() if _can_view_scale(s)])

    body = request.get_json(silent=True) or {}
    try:
        record = scales_store.create_scale(
            body.get("name"), body.get("profiles") or {}, created_by=session.get("username")
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(record), 201


@app.route("/api/scales/<scale_id>", methods=["GET", "PUT", "DELETE"])
def scale_detail(scale_id):
    if request.method == "GET":
        record = scales_store.get_scale(scale_id)
        if record is None or not _can_view_scale(record):
            return jsonify({"error": "Betygsskalan hittades inte."}), 404
        return jsonify(record)

    # Ändra/ta bort är bara tillåtet för den som skapade skalan (eller en
    # admin) - annars skulle vem som helst inloggad kunna redigera eller
    # radera andras betygsskalor via samma API som ägaren själv använder.
    existing = scales_store.get_scale(scale_id)
    if existing is None:
        return jsonify({"error": "Betygsskalan hittades inte."}), 404

    username = session.get("username")
    account = users_store.get_user(username)
    is_owner = existing.get("created_by") == username
    if not is_owner and not (account and account.get("is_admin")):
        return jsonify({"error": "Du kan bara ändra dina egna betygsskalor."}), 403

    if request.method == "DELETE":
        scales_store.delete_scale(scale_id)
        return jsonify({"deleted": True})

    body = request.get_json(silent=True) or {}
    try:
        record = scales_store.update_scale(
            scale_id, body.get("name"), body.get("profiles") or {}
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    if record is None:
        return jsonify({"error": "Betygsskalan hittades inte."}), 404
    return jsonify(record)


@app.route("/api/me/color", methods=["POST"])
def me_color():
    body = request.get_json(silent=True) or {}
    try:
        color = users_store.set_accent_color(session.get("username"), body.get("color"))
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"accent_color": color})


@app.route("/api/chart/<ticker>")
def chart(ticker):
    period = request.args.get("period", "1y")
    if period not in CHART_RANGES:
        period = "1y"
    try:
        data = get_chart_data(ticker, period)
    except Exception:
        data = {"points": [], "currency": ""}
    return jsonify(data)


if __name__ == "__main__":
    app.run(debug=True, port=5000)
