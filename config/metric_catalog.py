"""
Katalog över alla nyckeltal som redan används någonstans i appens inbyggda
betygsskalor (config/metrics.py) - underlaget för "Egna betygsskalor", där
en användare väljer bland dessa och sätter egen vikt/idealvärde/tolerans.

Byggs automatiskt genom att gå igenom PROFILES en gång och deduplicera på
nyckeltalets "key", med "default"-profilens version företrädd och annars
första förekomst i den ordning profilerna är deklarerade i PROFILES. Så
länge ett nytt nyckeltal läggs till i config/metrics.py dyker det
automatiskt upp här också - ingen egen lista att hålla i synk.

Toleransen (hur långt värdet får avvika från idealet innan betyget blir
dåligt) räknas ut ur nyckeltalets "scale"/"floor"/"ceiling" - samma
underliggande tal som redan styr kurvans branthet i scoring.py, bara
uttryckt som en enda vänlig siffra istället för tre olika fältnamn.
"""

from config.metrics import PROFILES

# Ett fåtal nyckeltal förekommer bara i en bransch-specifik variant med
# ordval som passar just den branschen (t.ex. bankers "kreditkvalitet-
# proxy"), vilket skulle se märkligt ut i en generell katalog. Skriver bara
# över de fält som behöver bytas - resten kommer från den deriverade posten.
_CATALOG_OVERRIDES = {
    "operating_margin": {"label": "Rörelsemarginal"},
    "roa": {"label": "Avkastning på totala tillgångar (ROA)"},
    "profit_margin": {
        "label": "Vinstmarginal",
        "positive_text": "Vinstmarginalen på {value} visar god lönsamhet.",
        "negative_text": "Vinstmarginalen på {value} är svag.",
    },
    "current_ratio": {
        "label": "Kassalikviditet (Current ratio)",
        "positive_text": "Kassalikviditeten på {value} visar god kortsiktig betalningsförmåga.",
        "negative_text": "Kassalikviditeten på {value} är låg, vilket kan tyda på likviditetsrisk.",
    },
}

# target_upside finns bara som "insight"-mått (bara positiva/negativa
# punkter, ingen vikt/idealvärde-form) i alla inbyggda profiler - läggs
# till här för hand så den ändå går att använda som ett viktat nyckeltal i
# en egen skala. ideal/floor motsvarar dess good_threshold/bad_threshold.
_EXTRA_METRICS = [
    {
        "key": "target_upside",
        "label": "Analytikernas riktkurs vs pris",
        "source": "computed:target_upside",
        "type": "higher_better",
        "ideal": 0.10,
        "floor": -0.05,
        "weight": 0.10,
        "format": "{:.1%}",
        "positive_text": "Analytikernas riktkurs ligger {value} över dagens pris.",
        "negative_text": "Analytikernas riktkurs ligger {value} under dagens pris.",
    },
    # Beta - hur mycket aktien svänger jämfört med marknaden. Ett lågt värde
    # tyder på en förutsägbar verksamhet, ett högt på en cyklisk/spekulativ.
    {
        "key": "beta",
        "label": "Beta (kurssvängningar mot marknaden)",
        "source": "beta",
        "type": "lower_better",
        "ideal": 1.0,
        "ceiling": 1.8,
        "weight": 0.10,
        "format": "{:.2f}",
        "positive_text": "Betavärdet på {value} tyder på en stabil, förutsägbar aktie.",
        "negative_text": "Betavärdet på {value} betyder att aktien svänger kraftigt, ofta ett tecken på en cyklisk eller svårförutsägbar verksamhet.",
    },
    # Samma omsättningstillväxt som ovan, men som "target": både krympande
    # och explosiv tillväxt ger lägre poäng. För investerare som vill ha
    # jämn, förutsägbar tillväxt snarare än en tillfällig boom.
    {
        "key": "steady_growth",
        "label": "Jämn omsättningstillväxt",
        "source": "revenueGrowth",
        "type": "target",
        "ideal": 0.08,
        "scale": 0.20,
        "weight": 0.10,
        "format": "{:.1%}",
        "positive_text": "Omsättningen växer jämnt med {value}, ett tecken på en förutsägbar verksamhet.",
        "negative_text": "Omsättningstillväxten på {value} är långt från jämn och förutsägbar - antingen krymper bolaget eller så växer det i en takt som sällan håller i längden.",
    },
]


def _derive_tolerance(metric):
    if metric["type"] == "target":
        return metric["scale"]
    if metric["type"] == "higher_better":
        return metric["ideal"] - metric["floor"]
    return metric["ceiling"] - metric["ideal"]


def _derive_unit(format_str):
    if "%" in format_str:
        return "%"
    if format_str.endswith("x"):
        return "x"
    return ""


def _build_entry(metric):
    entry = {
        "key": metric["key"],
        "label": metric["label"],
        "source": metric["source"],
        "type": metric["type"],
        "format": metric["format"],
        "unit": _derive_unit(metric["format"]),
        "positive_text": metric["positive_text"],
        "negative_text": metric["negative_text"],
        "default_ideal": metric["ideal"],
        "default_tolerance": _derive_tolerance(metric),
        "default_weight": metric["weight"],
    }
    for flag in ("fallback_source", "treat_missing_as_zero", "loss_scores_zero"):
        if metric.get(flag):
            entry[flag] = metric[flag]
    overrides = _CATALOG_OVERRIDES.get(metric["key"])
    if overrides:
        entry.update(overrides)
    return entry


def _build_catalog():
    catalog = {}
    profile_order = ["default"] + [k for k in PROFILES if k != "default"]
    for profile_key in profile_order:
        for metric in PROFILES[profile_key]["scoring"]:
            if metric["key"] not in catalog:
                catalog[metric["key"]] = _build_entry(metric)
    for metric in _EXTRA_METRICS:
        catalog.setdefault(metric["key"], _build_entry(metric))
    return catalog


METRIC_CATALOG = _build_catalog()


def _build_builtin_profile_rows():
    rows = {}
    for profile_key, profile in PROFILES.items():
        # Branschspecifika undantag (t.ex. Telekom inom Kommunikation) är
        # inte egna flikar i skalredigeraren - där finns bara sektorerna.
        if profile_key.startswith("industry:"):
            continue
        rows[profile_key] = {
            "label": profile["label"],
            "metrics": [
                {
                    "key": m["key"],
                    "weight_pct": round(m["weight"] * 100, 1),
                    "ideal": m["ideal"],
                    "tolerance": _derive_tolerance(m),
                }
                for m in profile["scoring"]
            ],
        }
    return rows


# Byggkälla för "kopiera nyckeltal från..."-knappen i skalredigeraren, och
# för sektor-flikarnas etiketter (samma 11 branscher + "default" som redan
# finns i PROFILES - ingen egen hårdkodad lista).
BUILTIN_PROFILE_ROWS = _build_builtin_profile_rows()
