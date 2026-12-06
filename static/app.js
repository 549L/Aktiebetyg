// ---------------------------------------------------------------------------
// Aktiebetyg - all klientlogik i en fil (ingen byggkedja). Sidan öppnas
// direkt i verktyget utan inloggning; ett konto behövs bara för att spara
// egna betygsskalor, välja egen accentfärg och skicka feedback.
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

// Huvudvyn och helsidesvyerna (skalredigeraren, kontot, tidslinjen, metoden)
// visas en i taget.
const VIEWS = ["main-view", "scale-editor", "account-view", "triggers-timeline", "method-view"];

function showView(id) {
    VIEWS.forEach((viewId) => $(viewId).classList.toggle("hidden", viewId !== id));
    window.scrollTo(0, 0);
}

function readStorage(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
        return fallback;
    }
}

function writeStorage(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
        // Privat läge/full lagring - inställningen sparas bara inte.
    }
}

function formatAccountDate(timestamp) {
    if (!timestamp) return "okänt datum";
    return new Date(timestamp * 1000).toLocaleDateString("sv-SE", { year: "numeric", month: "long", day: "numeric" });
}

function scoreClass(score) {
    if (score >= 70) return "good";
    if (score >= 40) return "medium";
    return "bad";
}

function scoreVerdict(score) {
    if (score >= 70) return "Starkt";
    if (score >= 40) return "Medel";
    return "Svagt";
}

const RATING_LABELS = {
    "extreme fear": "Extrem rädsla",
    "fear": "Rädsla",
    "neutral": "Neutral",
    "greed": "Girighet",
    "extreme greed": "Extrem girighet",
};

// Rädsla i marknaden är ett köpläge i Fear & Greed-logiken, girighet en
// varningssignal - därav "good" för rädsla.
function ratingClass(rating) {
    if (rating === "extreme fear" || rating === "fear") return "good";
    if (rating === "greed" || rating === "extreme greed") return "bad";
    return "neutral";
}

// ---------------------------------------------------------------------------
// Sökfält med förslag
// ---------------------------------------------------------------------------

// Vanliga bolag som visas som förslag DIREKT medan du skriver, innan
// svaret från servern hunnit komma - så listan aldrig känns seg.
const POPULAR_TICKERS = [
    ["AAPL", "Apple Inc.", "NASDAQ"], ["MSFT", "Microsoft Corporation", "NASDAQ"],
    ["NVDA", "NVIDIA Corporation", "NASDAQ"], ["AMZN", "Amazon.com, Inc.", "NASDAQ"],
    ["GOOGL", "Alphabet Inc. (Google)", "NASDAQ"], ["META", "Meta Platforms, Inc.", "NASDAQ"],
    ["TSLA", "Tesla, Inc.", "NASDAQ"], ["NFLX", "Netflix, Inc.", "NASDAQ"],
    ["AMD", "Advanced Micro Devices", "NASDAQ"], ["INTC", "Intel Corporation", "NASDAQ"],
    ["BRK-B", "Berkshire Hathaway", "NYSE"], ["KO", "Coca-Cola Company", "NYSE"],
    ["JPM", "JPMorgan Chase", "NYSE"], ["V", "Visa Inc.", "NYSE"],
    ["NVO", "Novo Nordisk", "NYSE"], ["SPOT", "Spotify Technology", "NYSE"],
    ["VOLV-B.ST", "Volvo, AB ser. B", "Stockholm"], ["ERIC-B.ST", "Ericsson ser. B", "Stockholm"],
    ["INVE-B.ST", "Investor ser. B", "Stockholm"], ["ATCO-A.ST", "Atlas Copco ser. A", "Stockholm"],
    ["HM-B.ST", "H&M ser. B", "Stockholm"], ["SEB-A.ST", "SEB ser. A", "Stockholm"],
    ["SHB-A.ST", "Handelsbanken ser. A", "Stockholm"], ["SWED-A.ST", "Swedbank ser. A", "Stockholm"],
    ["ABB.ST", "ABB Ltd", "Stockholm"], ["AZN.ST", "AstraZeneca", "Stockholm"],
    ["SAND.ST", "Sandvik", "Stockholm"], ["ESSITY-B.ST", "Essity ser. B", "Stockholm"],
    ["EVO.ST", "Evolution", "Stockholm"], ["SAAB-B.ST", "Saab ser. B", "Stockholm"],
    ["TELIA.ST", "Telia Company", "Stockholm"], ["ALFA.ST", "Alfa Laval", "Stockholm"],
    ["HEXA-B.ST", "Hexagon ser. B", "Stockholm"], ["ASSA-B.ST", "Assa Abloy ser. B", "Stockholm"],
    ["SKF-B.ST", "SKF ser. B", "Stockholm"], ["BOL.ST", "Boliden", "Stockholm"],
    ["NIBE-B.ST", "NIBE Industrier ser. B", "Stockholm"], ["SINCH.ST", "Sinch", "Stockholm"],
].map(([symbol, name, exchange]) => ({ symbol, name, exchange }));

function localSuggestions(query) {
    const q = query.toLowerCase();
    return POPULAR_TICKERS.filter((t) =>
        t.symbol.toLowerCase().startsWith(q) ||
        t.name.toLowerCase().split(/[\s,.()&-]+/).some((word) => word.startsWith(q)) ||
        t.name.toLowerCase().startsWith(q));
}

function createTickerAutocomplete(inputEl, listEl, onSelect) {
    let abortController = null;
    let debounceTimer = null;
    let activeIndex = -1;
    let suggestions = [];
    const cache = new Map(); // sökord -> serverns träffar, för omedelbara svar

    function cancelPending() {
        clearTimeout(debounceTimer);
        if (abortController) abortController.abort();
        abortController = null;
    }

    function hide() {
        // Avbryt även en väntande sökning - annars kunde förslagslistan
        // dyka upp igen EFTER att man tryckt Analysera och skjuta undan
        // resultatet.
        cancelPending();
        listEl.classList.add("hidden");
        listEl.innerHTML = "";
        suggestions = [];
        activeIndex = -1;
    }

    function updateActive() {
        [...listEl.children].forEach((li, i) => li.classList.toggle("active", i === activeIndex));
    }

    function pick(match) {
        inputEl.value = match.symbol;
        hide();
        onSelect(match);
    }

    // Visar listan utan att avbryta en väntande serversökning.
    function render(matches, loading) {
        suggestions = matches;
        activeIndex = -1;
        listEl.innerHTML = "";
        if (matches.length === 0 && !loading) {
            listEl.classList.add("hidden");
            return;
        }
        matches.forEach((match) => {
            const li = el("li");
            li.setAttribute("role", "option");
            li.appendChild(el("span", "suggestion-name", match.name));
            li.appendChild(el("span", "suggestion-symbol", match.exchange ? `${match.symbol} · ${match.exchange}` : match.symbol));
            li.addEventListener("mousedown", (e) => {
                // mousedown (före blur) så klicket hinner registreras innan listan döljs
                e.preventDefault();
                pick(match);
            });
            listEl.appendChild(li);
        });
        if (loading) listEl.appendChild(el("li", "suggestion-loading", "Söker…"));
        listEl.classList.remove("hidden");
    }

    function merge(primary, extra) {
        const seen = new Set(primary.map((m) => m.symbol));
        return primary.concat(extra.filter((m) => !seen.has(m.symbol))).slice(0, 8);
    }

    inputEl.addEventListener("input", () => {
        const query = inputEl.value.trim();
        cancelPending();
        if (query.length < 1) {
            hide();
            return;
        }

        const key = query.toLowerCase();
        const local = localSuggestions(query);
        if (cache.has(key)) {
            render(merge(local, cache.get(key)), false);
            return;
        }
        // Direkt: lokala träffar + "Söker…" medan servern svarar.
        render(local, query.length >= 2);
        if (query.length < 2) return;

        debounceTimer = setTimeout(async () => {
            const controller = new AbortController();
            abortController = controller;
            try {
                const res = await fetch(`/api/search/${encodeURIComponent(query)}`, { signal: controller.signal });
                const matches = await res.json();
                cache.set(key, matches);
                if (inputEl.value.trim().toLowerCase() === key) render(merge(local, matches), false);
            } catch (err) {
                if (err.name !== "AbortError") render(local, false);
            }
        }, 120);
    });

    inputEl.addEventListener("keydown", (e) => {
        if (listEl.classList.contains("hidden") || suggestions.length === 0) return;
        if (e.key === "ArrowDown") {
            e.preventDefault();
            activeIndex = Math.min(activeIndex + 1, suggestions.length - 1);
            updateActive();
        } else if (e.key === "ArrowUp") {
            e.preventDefault();
            activeIndex = Math.max(activeIndex - 1, 0);
            updateActive();
        } else if (e.key === "Enter" && activeIndex >= 0) {
            e.preventDefault();
            pick(suggestions[activeIndex]);
        } else if (e.key === "Escape") {
            hide();
        }
    });

    document.addEventListener("click", (e) => {
        if (!listEl.contains(e.target) && e.target !== inputEl) hide();
    });

    return { hide };
}

// ---------------------------------------------------------------------------
// Analys
// ---------------------------------------------------------------------------

const form = $("search-form");
const input = $("ticker-input");
if (window.matchMedia("(max-width: 600px)").matches) input.placeholder = "Sök bolag eller ticker";
const statusEl = $("status");
const resultEl = $("result");
const analyzeBtn = form.querySelector('button[type="submit"]');

const tickerAutocomplete = createTickerAutocomplete(input, $("suggestions"), (match) => runAnalysis(match.symbol));

let lastResult = null;

form.addEventListener("submit", (e) => {
    e.preventDefault();
    runAnalysis(input.value);
});

document.querySelectorAll(".hint-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
        input.value = chip.dataset.ticker;
        runAnalysis(chip.dataset.ticker);
    });
});

function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = kind ? `status status-${kind}` : "status";
}

async function runAnalysis(rawTicker) {
    const ticker = (rawTicker || "").trim();
    if (!ticker) return;

    input.blur(); // stänger mobilens tangentbord, som annars rubbar scrollningen

    tickerAutocomplete.hide();
    setStatus("");
    showSkeleton(ticker);
    resultEl.classList.add("hidden");
    analyzeBtn.disabled = true;
    currentTicker = ticker;

    try {
        const url = new URL(`/api/analyze/${encodeURIComponent(ticker)}`, window.location.origin);
        url.searchParams.set("scale", currentScaleId);
        const res = await fetch(url);
        const data = await res.json();

        if (!res.ok || data.error) {
            hideSkeleton();
            setStatus(data.error || "Kunde inte hämta data för bolaget.", "error");
            return;
        }

        setStatus("");
        hideSkeleton();
        renderResult(data);
        rememberRecent(data);
        updateShareUrl(data.ticker, data.name);
    } catch (err) {
        hideSkeleton();
        setStatus("Kunde inte nå servern. Försök igen om en stund.", "error");
    } finally {
        analyzeBtn.disabled = false;
    }
}

// Ett skelett i resultatets form med skimmer medan analysen pågår, och
// en text som visar vad som händer - känns snabbare än en snurra.
const skeletonEl = $("result-skeleton");
const SKELETON_STEPS = ["Hämtar kurs och nyckeltal", "Väljer skala för branschen", "Räknar ut delbetyg", "Sammanställer analysen"];
let skeletonTimer = null;

function showSkeleton(ticker) {
    let step = 0;
    const stepEl = $("skeleton-step");
    $("skeleton-ticker").textContent = ticker.toUpperCase();
    stepEl.textContent = `${SKELETON_STEPS[0]}…`;
    skeletonEl.classList.remove("hidden");
    clearInterval(skeletonTimer);
    skeletonTimer = setInterval(() => {
        step = Math.min(step + 1, SKELETON_STEPS.length - 1);
        stepEl.textContent = `${SKELETON_STEPS[step]}…`;
    }, 900);
    const header = document.querySelector(".site-header");
    const top = skeletonEl.getBoundingClientRect().top + window.scrollY - (header ? header.offsetHeight : 0) - 12;
    if (window.scrollY < top - 200 || window.scrollY > top) window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
}

function hideSkeleton() {
    clearInterval(skeletonTimer);
    skeletonEl.classList.add("hidden");
}

// Hoppar till resultatets överkant (under det fasta sidhuvudet). Görs
// en kort stund efter renderingen så layouten hunnit sätta sig, och som en vanlig
// fönsterscroll istället för scrollIntoView, som kunde avbrytas halvvägs.
function scrollToResult() {
    setTimeout(() => {
        const header = document.querySelector(".site-header");
        const offset = (header ? header.offsetHeight : 0) + 12;
        const top = resultEl.getBoundingClientRect().top + window.scrollY - offset;
        window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }, 60);
}

// Delbar länk: ?aktie=TICKER öppnar analysen direkt (se init längst ned).
function updateShareUrl(ticker, name) {
    const url = new URL(window.location.href);
    url.searchParams.set("aktie", ticker);
    window.history.replaceState(null, "", url);
    document.title = `${name} – Aktiebetyg`;
}

function renderResult(data) {
    lastResult = data;

    $("company-name").textContent = data.name;
    $("result-ticker").textContent = data.ticker;
    $("ticker-price").textContent = data.price ? `${data.price} ${data.currency || ""}`.trim() : "";
    $("ticker-industry").textContent = data.industry || data.sector || "";
    renderResultScale(data);

    renderScoreGauge(data.score);
    renderYearChange(data.chart);
    renderFearGreed(data.fear_greed);
    $("next-report-value").textContent = data.next_report_date ? formatAccountDate(data.next_report_date) : "Okänt";
    renderDescription(data.description || "");

    renderSignalList($("positives-list"), data.positives, "Inga tydliga styrkor i tillgänglig data.");
    renderSignalList($("negatives-list"), data.negatives, "Inga tydliga svagheter i tillgänglig data.");
    renderUpcomingEvents(data.upcoming_events || []);
    renderMetricsTable(data.metrics || []);

    resultEl.classList.remove("hidden");
    scrollToResult();

    currentTicker = data.ticker;
    if (currentChartPeriod === "1y" && data.chart) {
        // /api/analyze skickar redan med ett års kursdata - slipper ett
        // extra nätverksanrop för startgrafen.
        drawChart(data.chart, "1y");
    } else {
        loadChart(currentTicker, currentChartPeriod);
    }
}

// Skalans namn i resultatet - visningsnamnet (t.ex. "Warren Buffett"),
// inte det lagrade namnet. Körs om när skallistan laddats klart, ifall en
// analys via delad länk hann renderas innan dess.
function renderResultScale(data) {
    const entry = currentScaleEntry();
    $("result-scale-name").textContent = entry ? entry.name : "Egen skala";

    const avatarEl = $("result-scale-avatar");
    avatarEl.classList.toggle("hidden", !(entry && entry.avatar));
    if (entry && entry.avatar) {
        const img = avatarEl.querySelector("img");
        img.src = entry.avatar;
        img.alt = entry.name;
    }

    let label = data.scale || "";
    if (entry && entry.storedName && entry.storedName !== entry.name) {
        label = label.replace(entry.storedName, entry.name);
    }
    $("scale-label").textContent = label ? `· ${label}` : "";

    // Graham-talet visas bara med Grahams skala och Buffett-värdet bara med
    // Buffetts - annars syns ingen värderingsruta alls.
    renderValuation(data.valuation || {}, data.currency || "", entry ? entry.valuation : null);
}

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let gaugeAnimation = null;

// Betyget "räknas upp" medan ringen fylls - en kort, mjuk avslöjning
// istället för att siffran bara dyker upp.
function renderScoreGauge(score) {
    const gauge = $("score-gauge");
    const valueEl = $("gauge-value");
    const numberEl = $("score-value");
    const hasScore = score !== null && score !== undefined;
    gauge.classList.remove("good", "medium", "bad", "empty", "revealed");
    gauge.classList.add(hasScore ? scoreClass(score) : "empty");
    $("score-verdict").textContent = hasScore ? scoreVerdict(score) : "Otillräcklig data";

    clearInterval(gaugeAnimation);
    if (!hasScore || prefersReducedMotion) {
        valueEl.setAttribute("stroke-dasharray", `${hasScore ? score : 0} 100`);
        numberEl.textContent = hasScore ? score : "–";
        gauge.classList.add("revealed");
        return;
    }

    const duration = 1100;
    const start = performance.now();
    valueEl.setAttribute("stroke-dasharray", "0 100");
    numberEl.textContent = "0";
    // setInterval istället för requestAnimationFrame så animationen alltid
    // når sitt slutvärde, även om fliken ligger i bakgrunden.
    gaugeAnimation = setInterval(() => {
        const t = Math.min(1, (performance.now() - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const current = score * eased;
        valueEl.setAttribute("stroke-dasharray", `${current.toFixed(2)} 100`);
        numberEl.textContent = String(Math.round(current));
        if (t >= 1) {
            clearInterval(gaugeAnimation);
            gauge.classList.add("revealed");
        }
    }, 16);
}

function renderYearChange(chart) {
    const stat = $("stat-year-change");
    const points = (chart && chart.points) || [];
    if (points.length < 2 || !points[0].close) {
        stat.classList.add("hidden");
        return;
    }
    const first = points[0].close;
    const last = points[points.length - 1].close;
    const pct = ((last - first) / first) * 100;
    const valueEl = $("year-change-value");
    valueEl.textContent = `${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)} %`;
    valueEl.className = `stat-value ${pct >= 0 ? "up" : "down"}`;
    stat.classList.remove("hidden");
}

function renderFearGreed(fearGreed) {
    const stat = $("stat-fear-greed");
    if (!fearGreed || fearGreed.score === undefined) {
        stat.classList.add("hidden");
        return;
    }
    $("fear-greed-value").textContent = `${fearGreed.score}/100`;
    const ratingEl = $("fear-greed-rating");
    ratingEl.textContent = RATING_LABELS[fearGreed.rating] || fearGreed.rating;
    ratingEl.className = `fear-greed-rating ${ratingClass(fearGreed.rating)}`;
    stat.classList.remove("hidden");
}

const descriptionEl = $("company-description");
const descriptionToggle = $("description-toggle");

function renderDescription(text) {
    descriptionEl.textContent = text;
    descriptionEl.classList.add("clamped");
    descriptionToggle.textContent = "Visa mer";
    // Mäts efter att texten satts - knappen behövs bara om texten faktiskt kapas.
    requestAnimationFrame(() => {
        descriptionToggle.classList.toggle("hidden", descriptionEl.scrollHeight <= descriptionEl.clientHeight + 2);
    });
}

descriptionToggle.addEventListener("click", () => {
    const expanded = descriptionEl.classList.toggle("clamped") === false;
    descriptionToggle.textContent = expanded ? "Visa mindre" : "Visa mer";
});

function renderSignalList(listEl, items, emptyText) {
    listEl.innerHTML = "";
    if (!items || items.length === 0) {
        listEl.appendChild(el("li", "signal-empty", emptyText));
        return;
    }
    items.forEach((text) => listEl.appendChild(el("li", null, formatNumberSv(text))));
}

function renderUpcomingEvents(events) {
    const listEl = $("upcoming-events-list");
    listEl.innerHTML = "";
    if (events.length === 0) {
        listEl.appendChild(el("li", "muted", "Inga kända kommande händelser."));
        return;
    }
    events.forEach((event) => {
        const li = el("li");
        li.appendChild(el("span", "upcoming-event-label", event.label));
        li.appendChild(el("span", "upcoming-event-date", formatAccountDate(event.date)));
        listEl.appendChild(li);
    });
}

function renderMetricsTable(metrics) {
    const tbody = document.querySelector("#metrics-table tbody");
    tbody.innerHTML = "";
    metrics.forEach((m, index) => {
        const cls = scoreClass(m.score);
        const tr = el("tr");
        tr.appendChild(el("td", "metric-label", m.label));
        tr.appendChild(el("td", `metric-value ${cls}`, formatNumberSv(m.value)));
        tr.appendChild(el("td", "metric-ideal", m.ideal ? formatNumberSv(m.ideal) : "–"));

        // Delbetyget som stapel + siffra, så man direkt ser vad som drar
        // upp eller ner totalbetyget.
        const scoreTd = el("td", "metric-score");
        const wrap = el("div", `score-bar ${cls}`);
        const track = el("span", "score-bar-track");
        const fill = el("span", "score-bar-fill");
        fill.style.width = "0%";
        fill.style.transitionDelay = `${0.25 + index * 0.07}s`;
        setTimeout(() => { fill.style.width = `${Math.max(0, Math.min(100, m.score))}%`; }, 30);
        track.appendChild(fill);
        wrap.appendChild(track);
        wrap.appendChild(el("span", "score-bar-num", String(m.score)));
        scoreTd.appendChild(wrap);
        tr.appendChild(scoreTd);

        tr.appendChild(el("td", "metric-weight", `${Math.round(m.weight * 100)} %`));
        tbody.appendChild(tr);
    });
}

// Servern formaterar nyckeltal på engelskt vis ("12.0", "20.5%") - visas
// med decimalkomma och mellanslag före procenttecknet som på svenska.
function formatNumberSv(text) {
    return String(text)
        .replace(/(\d)\.(\d)/g, "$1,$2")
        .replace(/(\d)%/g, "$1 %");
}

const priceFormatter = new Intl.NumberFormat("sv-SE", { maximumFractionDigits: 2, minimumFractionDigits: 2 });

function renderValuation(valuation, currency, only) {
    $("valuation-section").classList.toggle("hidden", !only);
    [["graham", "valuation-graham"], ["buffett", "valuation-buffett"]].forEach(([key, id]) => {
        const card = $(id);
        card.classList.toggle("hidden", key !== only);
        const item = valuation[key] || {};
        const valueEl = card.querySelector(".valuation-value");
        const diffEl = card.querySelector(".valuation-diff");
        const noteEl = card.querySelector(".valuation-note");
        const hasValue = typeof item.value === "number";

        card.classList.toggle("empty", !hasValue);
        valueEl.textContent = hasValue ? `${priceFormatter.format(item.value)} ${currency}`.trim() : "Ej tillämpligt";
        diffEl.className = "valuation-diff";
        if (hasValue) {
            const pct = Math.round(item.upside * 100);
            diffEl.textContent = pct >= 0
                ? `Kursen ligger ${pct} % under värdet`
                : `Kursen ligger ${Math.abs(pct)} % över värdet`;
            diffEl.classList.add(pct >= 0 ? "up" : "down");
        } else {
            diffEl.textContent = "";
        }
        noteEl.textContent = item.note || "";
    });
}

// ---------------------------------------------------------------------------
// Kursgraf och MACD
// ---------------------------------------------------------------------------

let currentTicker = null;
let currentChartPeriod = "1y";

const chartSvg = document.getElementById("chart-svg");
const chartRangeButtons = document.querySelectorAll("#chart-ranges button");

chartRangeButtons.forEach((button) => {
    button.addEventListener("click", () => {
        currentChartPeriod = button.dataset.period;
        chartRangeButtons.forEach((b) => b.classList.toggle("active", b === button));
        if (currentTicker) loadChart(currentTicker, currentChartPeriod);
    });
});

const macdSvg = document.getElementById("macd-svg");
const macdToggle = document.getElementById("macd-toggle");
let macdEnabled = false;

macdToggle.addEventListener("click", () => {
    macdEnabled = !macdEnabled;
    macdToggle.setAttribute("aria-pressed", String(macdEnabled));
    renderMACD();
});

// Grafens koordinatsystem (mått i SVG-enheter, matchar viewBox i index.html).
// Sparas globalt tillsammans med skalfunktionerna för sista ritade grafen,
// så att framtida indikatorer (glidande medelvärden, RSI-band m.m. -
// t.ex. inklistrade från TradingView) enkelt kan rita på exakt samma
// koordinater som prislinjen, istället för att räkna ut sin egen skala.
const CHART_LAYOUT = { width: 640, height: 220, marginLeft: 56, marginRight: 14, marginTop: 12, marginBottom: 28 };
let currentChart = null; // { points, xScale(i), yScale(price), plot: {left, right, top, bottom} }

function svgEl(tag, attrs) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
}

function formatAxisPrice(value, max) {
    const decimals = max >= 100 ? 0 : max >= 10 ? 1 : 2;
    return value.toFixed(decimals);
}

function formatAxisDate(date, period) {
    if (period === "1d") return date.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
    if (period === "1w") return date.toLocaleDateString("sv-SE", { day: "numeric", month: "numeric" });
    if (period === "1y") return date.toLocaleDateString("sv-SE", { month: "short", year: "2-digit" });
    return date.toLocaleDateString("sv-SE", { year: "numeric" });
}

// MACD (12, 26, close, 9) - standardformeln: MACD-linjen är skillnaden
// mellan ett 12- och ett 26-perioders exponentiellt glidande medelvärde
// (EMA) av stängningskursen, signallinjen är ett 9-perioders EMA av
// MACD-linjen, och histogrammet är skillnaden mellan de två.

function ema(values, period) {
    // Returnerar en lika lång array som `values`, med `null` för index där
    // det inte finns tillräckligt med data för att räkna ut ett EMA-värde
    // än (standard: seedas med ett enkelt medelvärde (SMA) av de första
    // `period` värdena).
    const result = new Array(values.length).fill(null);
    if (values.length < period) return result;

    const k = 2 / (period + 1);
    let prev = values.slice(0, period).reduce((sum, v) => sum + v, 0) / period;
    result[period - 1] = prev;
    for (let i = period; i < values.length; i++) {
        prev = values[i] * k + prev * (1 - k);
        result[i] = prev;
    }
    return result;
}

function computeMACD(closes, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
    const emaFast = ema(closes, fastPeriod);
    const emaSlow = ema(closes, slowPeriod);
    const macdLine = closes.map((_, i) => (emaFast[i] !== null && emaSlow[i] !== null) ? emaFast[i] - emaSlow[i] : null);

    const validStart = macdLine.findIndex((v) => v !== null);
    const signalLine = new Array(closes.length).fill(null);
    if (validStart !== -1) {
        const signalOfValid = ema(macdLine.slice(validStart), signalPeriod);
        signalOfValid.forEach((v, i) => { signalLine[validStart + i] = v; });
    }

    const histogram = closes.map((_, i) => (macdLine[i] !== null && signalLine[i] !== null) ? macdLine[i] - signalLine[i] : null);
    return { macdLine, signalLine, histogram };
}

function renderMACD() {
    macdSvg.innerHTML = "";

    if (!macdEnabled || !currentChart) {
        macdSvg.classList.add("hidden");
        return;
    }

    const closes = currentChart.points.map((p) => p.close);
    const { macdLine, signalLine, histogram } = computeMACD(closes);
    const allValues = [...macdLine, ...signalLine, ...histogram].filter((v) => v !== null);
    if (allValues.length === 0) {
        macdSvg.classList.add("hidden");
        return;
    }
    macdSvg.classList.remove("hidden");

    const maxAbs = Math.max(...allValues.map(Math.abs)) || 1;
    const width = 640, height = 110, marginTop = 10, marginBottom = 20;
    const { left, right } = currentChart.plot; // samma vänster-/högermarginal som prisgrafen, för perfekt x-justering
    const plotTop = marginTop, plotBottom = height - marginBottom;
    const plotHeight = plotBottom - plotTop;

    const xScale = currentChart.xScale; // återanvänder EXAKT samma x-skala som prislinjen
    const yScale = (v) => plotTop + (1 - (v + maxAbs) / (2 * maxAbs)) * plotHeight;

    // Nollinje.
    macdSvg.appendChild(svgEl("line", {
        class: "macd-zero-line", x1: left, x2: right, y1: yScale(0).toFixed(1), y2: yScale(0).toFixed(1),
    }));

    // Histogram.
    const barWidth = Math.max(1, ((right - left) / closes.length) * 0.6);
    histogram.forEach((v, i) => {
        if (v === null) return;
        const x = xScale(i) - barWidth / 2;
        const y0 = yScale(0);
        const y1 = yScale(v);
        macdSvg.appendChild(svgEl("rect", {
            class: `macd-hist-bar ${v >= 0 ? "up" : "down"}`,
            x: x.toFixed(1), width: barWidth.toFixed(1),
            y: Math.min(y0, y1).toFixed(1), height: Math.max(1, Math.abs(y1 - y0)).toFixed(1),
        }));
    });

    // MACD- och signallinjen (hoppar över de inledande punkterna utan värde).
    const macdCoords = macdLine.map((v, i) => (v === null ? null : `${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`)).filter(Boolean);
    const signalCoords = signalLine.map((v, i) => (v === null ? null : `${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`)).filter(Boolean);

    macdSvg.appendChild(svgEl("polyline", {
        points: macdCoords.join(" "), fill: "none", stroke: "#5b8cff", "stroke-width": "1.5",
        "vector-effect": "non-scaling-stroke",
    }));
    macdSvg.appendChild(svgEl("polyline", {
        points: signalCoords.join(" "), fill: "none", stroke: "var(--yellow)", "stroke-width": "1.5",
        "vector-effect": "non-scaling-stroke",
    }));

    // Y-axel: bara toppen och nollan, så panelen inte blir för rörig.
    macdSvg.appendChild(svgEl("text", {
        class: "chart-axis-label y", x: left - 6, y: plotTop + 4,
    })).textContent = maxAbs.toFixed(2);
    macdSvg.appendChild(svgEl("text", {
        class: "chart-axis-label y", x: left - 6, y: yScale(0).toFixed(1),
    })).textContent = "0";
}

async function loadChart(ticker, period) {
    try {
        const res = await fetch(`/api/chart/${encodeURIComponent(ticker)}?period=${period}`);
        const data = await res.json();
        drawChart(data, period);
    } catch (err) {
        chartSvg.innerHTML = "";
        currentChart = null;
        renderMACD();
    }
}

function drawChart(data, period) {
    chartSvg.innerHTML = "";
    currentChart = null;

    try {
        const points = data.points || [];
        if (points.length < 2) return;

        const closes = points.map((p) => p.close);
        const min = Math.min(...closes);
        const max = Math.max(...closes);
        const range = max - min || 1;

        const { width, height, marginLeft, marginRight, marginTop, marginBottom } = CHART_LAYOUT;
        const plot = { left: marginLeft, right: width - marginRight, top: marginTop, bottom: height - marginBottom };
        const plotWidth = plot.right - plot.left;
        const plotHeight = plot.bottom - plot.top;

        const xScale = (i) => plot.left + (points.length === 1 ? 0 : (i / (points.length - 1)) * plotWidth);
        const yScale = (price) => plot.top + (1 - (price - min) / range) * plotHeight;

        currentChart = { points, xScale, yScale, plot, currency: data.currency || "" };

        // Y-axel: prisnivåer + horisontella hjälplinjer.
        const yTickCount = 4;
        for (let t = 0; t <= yTickCount; t++) {
            const price = min + (range * t) / yTickCount;
            const y = yScale(price);
            chartSvg.appendChild(svgEl("line", {
                class: "chart-gridline", x1: plot.left, x2: plot.right, y1: y.toFixed(1), y2: y.toFixed(1),
            }));
            chartSvg.appendChild(svgEl("text", {
                class: "chart-axis-label y", x: plot.left - 6, y: y.toFixed(1),
            })).textContent = formatAxisPrice(price, max);
        }

        // X-axel: tidpunkter under grafen.
        const xTickCount = Math.min(5, points.length);
        for (let t = 0; t < xTickCount; t++) {
            const i = xTickCount === 1 ? 0 : Math.round((t / (xTickCount - 1)) * (points.length - 1));
            const x = xScale(i);
            chartSvg.appendChild(svgEl("text", {
                class: "chart-axis-label x", x: x.toFixed(1), y: plot.bottom + 16,
            })).textContent = formatAxisDate(new Date(points[i].t * 1000), period);
        }

        // Axellinjer.
        chartSvg.appendChild(svgEl("line", {
            class: "chart-axis-line", x1: plot.left, x2: plot.left, y1: plot.top, y2: plot.bottom,
        }));
        chartSvg.appendChild(svgEl("line", {
            class: "chart-axis-line", x1: plot.left, x2: plot.right, y1: plot.bottom, y2: plot.bottom,
        }));

        // Prislinjen.
        const rising = closes[closes.length - 1] >= closes[0];
        const color = rising ? "var(--green)" : "var(--red)";
        const coords = points.map((p, i) => `${xScale(i).toFixed(1)},${yScale(p.close).toFixed(1)}`);
        chartSvg.appendChild(svgEl("polyline", {
            points: coords.join(" "), fill: "none", stroke: color, "stroke-width": "2",
            "vector-effect": "non-scaling-stroke",
        }));
    } catch (err) {
        // Grafen är en extra funktion - misslyckas hämtningen lämnas den bara tom.
    } finally {
        renderMACD();
    }
}

// ---------------------------------------------------------------------------
// Betygsskalor: tre grundskalor (viktar om appens branschprofiler, se
// ?scale= i app.py), sajtens kuraterade investerarprofiler (skapade av
// 549L) och användarens egna. currentScaleId skickas som ?scale= till
// /api/analyze och sparas lokalt så valet finns kvar vid nästa besök.
// ---------------------------------------------------------------------------

const BUILTIN_SCALES = [
    { id: "default", name: "Standard", description: "Branschanpassade nyckeltal med neutral viktning." },
    { id: "growth", name: "Tillväxt", description: "Väger upp omsättningstillväxt – passar bolag som växer snabbt." },
    { id: "stability", name: "Stabila bolag", description: "Väger upp lönsamhet, låg skuld, kassaflöde och utdelning." },
];

const PUBLIC_SCALE_OWNER = "549L";

// Visningsnamn för sajtens investerarprofiler, nycklade på skalans lagrade namn.
const EXPERT_SCALES = {
    "Warren Buffets Scale": {
        name: "Warren Buffett",
        description: "Förutsägbara kvalitetsbolag – hög avkastning på kapitalet, starka marginaler, låg skuld och jämn tillväxt till rimligt pris.",
        avatar: "/static/images/warren_buffett.jpg",
        valuation: "buffett",
    },
    "Benjamin Grahams Scale": {
        name: "Benjamin Graham",
        description: "Värdeinvestering med säkerhetsmarginal – lågt P/E och P/B, stark balansräkning.",
        avatar: "/static/images/benjamin_graham.jpg",
        valuation: "graham",
    },
};

const SCALE_STORAGE_KEY = "aktiebetyg:scale";
let currentScaleId = readStorage(SCALE_STORAGE_KEY, "default");
let customScales = [];

const scalesListEl = $("scales-list");
const createScaleBtn = $("create-scale-btn");

function scaleEntries() {
    const builtin = BUILTIN_SCALES.map((s) => ({
        scaleId: s.id,
        rawId: s.id,
        name: s.name,
        storedName: s.name,
        description: s.description,
        group: "builtin",
    }));

    const custom = customScales.map((s) => {
        const isPublic = s.created_by === PUBLIC_SCALE_OWNER;
        const expert = isPublic ? EXPERT_SCALES[s.name] : null;
        return {
            scaleId: `custom:${s.id}`,
            rawId: s.id,
            storedName: s.name,
            name: expert ? expert.name : s.name,
            description: expert ? expert.description : isPublic ? "Kuraterad betygsskala." : "Din egen betygsskala.",
            avatar: expert ? expert.avatar : null,
            valuation: expert ? expert.valuation : null,
            group: isPublic ? "expert" : "own",
            canEdit: Boolean(currentUser) && s.created_by === currentUser.username,
        };
    });

    return [...builtin, ...custom];
}

function currentScaleEntry() {
    return scaleEntries().find((e) => e.scaleId === currentScaleId) || null;
}

async function loadScales() {
    try {
        const res = await fetch("/api/scales");
        customScales = await res.json();
    } catch (err) {
        customScales = [];
    }
    // En sparad egen skala som inte längre finns (borttagen, eller tillhör
    // ett konto man loggat ut från) - fall tillbaka på standard.
    if (!currentScaleEntry()) {
        currentScaleId = "default";
        writeStorage(SCALE_STORAGE_KEY, currentScaleId);
    }
    renderScales();
    if (lastResult) renderResultScale(lastResult);
}

function renderScales() {
    scalesListEl.innerHTML = "";
    const entries = scaleEntries();
    const groups = [
        ["builtin", "Grundskalor"],
        ["expert", "Investerarprofiler"],
        ["own", "Mina skalor"],
    ];

    groups.forEach(([key, label]) => {
        const items = entries.filter((e) => e.group === key);
        if (items.length === 0) return;
        scalesListEl.appendChild(el("li", "option-group-label", label));
        items.forEach((entry) => scalesListEl.appendChild(buildScaleOption(entry)));
    });

    const current = currentScaleEntry();
    $("scales-summary").textContent = current ? current.name : "Standard";
}

function buildScaleOption(entry) {
    const isActive = entry.scaleId === currentScaleId;
    const li = el("li", isActive ? "option active" : "option");

    const btn = el("button", "option-main");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(isActive));
    if (entry.avatar) {
        const avatar = el("span", "avatar avatar-sm");
        const img = document.createElement("img");
        img.src = entry.avatar;
        img.alt = "";
        img.loading = "lazy";
        avatar.appendChild(img);
        btn.appendChild(avatar);
    }
    const text = el("span", "option-text");
    text.appendChild(el("span", "option-name", entry.name));
    text.appendChild(el("span", "option-desc", entry.description));
    btn.appendChild(text);
    btn.appendChild(el("span", "option-check"));
    btn.addEventListener("click", () => selectScale(entry.scaleId));
    li.appendChild(btn);

    if (entry.canEdit) {
        const actions = el("div", "option-actions");

        const editBtn = el("button", "link-btn", "Redigera");
        editBtn.type = "button";
        editBtn.addEventListener("click", () => openScaleEditor(entry.rawId));
        actions.appendChild(editBtn);

        const deleteBtn = el("button", "link-btn link-danger", "Ta bort");
        deleteBtn.type = "button";
        deleteBtn.addEventListener("click", async () => {
            if (!confirm(`Ta bort betygsskalan "${entry.name}"?`)) return;
            await fetch(`/api/scales/${entry.rawId}`, { method: "DELETE" });
            if (currentScaleId === entry.scaleId) selectScale("default");
            loadScales();
        });
        actions.appendChild(deleteBtn);

        li.appendChild(actions);
    }

    return li;
}

function selectScale(scaleId) {
    currentScaleId = scaleId;
    writeStorage(SCALE_STORAGE_KEY, scaleId);
    renderScales();
    if (currentTicker && !resultEl.classList.contains("hidden")) runAnalysis(currentTicker);
}

// ---------------------------------------------------------------------------
// Senast analyserade - sparas på kontot för inloggade (se history_store.py),
// annars lokalt i webbläsaren.
// ---------------------------------------------------------------------------

const RECENT_STORAGE_KEY = "aktiebetyg:recent";
const MAX_RECENT = 5;
const recentListEl = $("recent-list");

async function loadRecent() {
    if (!currentUser) {
        renderRecent(readStorage(RECENT_STORAGE_KEY, []));
        return;
    }
    try {
        const res = await fetch("/api/recent");
        renderRecent(await res.json());
    } catch (err) {
        renderRecent([]);
    }
}

function rememberRecent(data) {
    if (currentUser) {
        // Servern har redan sparat analysen på kontot.
        loadRecent();
        return;
    }
    if (data.score === null || data.score === undefined) return;
    const entry = {
        ticker: data.ticker,
        name: data.name,
        score: data.score,
        industry: data.industry || data.sector || "",
    };
    const list = readStorage(RECENT_STORAGE_KEY, []).filter((e) => e.ticker !== entry.ticker);
    list.unshift(entry);
    const trimmed = list.slice(0, MAX_RECENT);
    writeStorage(RECENT_STORAGE_KEY, trimmed);
    renderRecent(trimmed);
}

function renderRecent(entries) {
    recentListEl.innerHTML = "";
    $("recent-empty").classList.toggle("hidden", entries.length > 0);
    $("recent-summary").textContent = entries.length > 0 ? entries.map((e) => e.ticker).slice(0, 3).join(", ") : "Inga än";

    entries.forEach((entry) => {
        const li = el("li");
        const btn = el("button", "recent-item");
        btn.type = "button";
        const text = el("span", "recent-text");
        text.appendChild(el("span", "recent-name", entry.name));
        text.appendChild(el("span", "recent-meta", entry.industry ? `${entry.ticker} · ${entry.industry}` : entry.ticker));
        btn.appendChild(text);
        btn.appendChild(el("span", `score-pill ${scoreClass(entry.score)}`, String(entry.score)));
        btn.addEventListener("click", () => {
            input.value = entry.ticker;
            runAnalysis(entry.ticker);
        });
        li.appendChild(btn);
        recentListEl.appendChild(li);
    });
}

// ---------------------------------------------------------------------------
// Skalredigeraren - skapa/redigera en egen betygsskala. Öppnas som en egen
// helsidesvy (#scale-editor, se showView) tills man går tillbaka, istället för en trång modal - det behövs plats
// för branschflikar + en hel nyckeltalslista.
// ---------------------------------------------------------------------------

let metricCatalog = [];
let metricCatalogByKey = {};
let builtinProfileRows = {};

let editorScaleId = null; // null = skapar ny skala, annars id på skalan som redigeras
let editorSlots = {};     // { "default": [rader...], "sector:X": [rader...] }
let editorActiveSlot = "default";

const scaleEditorTitle = document.getElementById("scale-editor-title");
const scaleEditorBack = document.getElementById("scale-editor-back");
const scaleNameInput = document.getElementById("scale-name-input");
const scaleSectorTabsEl = document.getElementById("scale-sector-tabs");
const copyBuiltinSelect = document.getElementById("copy-builtin-select");
const copyBuiltinBtn = document.getElementById("copy-builtin-btn");
const weightIndicatorEl = document.getElementById("scale-weight-indicator");
const metricRowsEl = document.getElementById("scale-metric-rows");
const addMetricBtn = document.getElementById("add-metric-btn");
const metricPickerEl = document.getElementById("metric-picker");
const metricPickerSearch = document.getElementById("metric-picker-search");
const metricPickerList = document.getElementById("metric-picker-list");
const scaleSaveBtn = document.getElementById("scale-save-btn");
const scaleEditorError = document.getElementById("scale-editor-error");

const SECTOR_TAB_LABELS = { "default": "Standard (alla branscher)" };

async function loadEditorData() {
    if (metricCatalog.length > 0) return; // ladda katalogen/profilerna bara en gång
    try {
        const [catalogRes, profilesRes] = await Promise.all([
            fetch("/api/metric-catalog"),
            fetch("/api/builtin-profiles"),
        ]);
        metricCatalog = await catalogRes.json();
        metricCatalogByKey = Object.fromEntries(metricCatalog.map((m) => [m.key, m]));
        builtinProfileRows = await profilesRes.json();
    } catch (err) {
        metricCatalog = [];
        metricCatalogByKey = {};
        builtinProfileRows = {};
    }
}

async function openScaleEditor(existingId) {
    await loadEditorData();
    scaleEditorError.classList.add("hidden");

    if (existingId) {
        editorScaleId = existingId;
        scaleEditorTitle.textContent = "Redigera betygsskala";
        editorSlots = { default: [] };
        try {
            const res = await fetch(`/api/scales/${existingId}`);
            const record = await res.json();
            scaleNameInput.value = record.name;
            editorSlots = {};
            Object.entries(record.profiles).forEach(([key, slot]) => {
                editorSlots[key] = slot.metrics.map((m) => ({ ...m }));
            });
        } catch (err) {
            scaleNameInput.value = "";
        }
    } else {
        editorScaleId = null;
        scaleEditorTitle.textContent = "Skapa egen betygsskala";
        scaleNameInput.value = "";
        editorSlots = { default: [] };
    }

    editorActiveSlot = "default";
    renderSectorTabs();
    renderCopyBuiltinOptions();
    renderMetricRows();
    metricPickerEl.classList.add("hidden");

    showView("scale-editor");
}

function closeScaleEditor() {
    showView("main-view");
}

createScaleBtn.addEventListener("click", () => {
    if (!requireLogin("skapa en egen betygsskala")) return;
    openScaleEditor(null);
});
scaleEditorBack.addEventListener("click", closeScaleEditor);

function currentSlotRows() {
    if (!editorSlots[editorActiveSlot]) editorSlots[editorActiveSlot] = [];
    return editorSlots[editorActiveSlot];
}

function renderSectorTabs() {
    scaleSectorTabsEl.innerHTML = "";
    Object.keys(builtinProfileRows).forEach((key) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "scale-sector-tab" + (key === editorActiveSlot ? " active" : "");
        const hasOverride = key !== "default" && editorSlots[key] && editorSlots[key].length > 0;
        const label = SECTOR_TAB_LABELS[key] || builtinProfileRows[key].label;
        btn.textContent = hasOverride ? `${label} ●` : label;
        btn.addEventListener("click", () => {
            editorActiveSlot = key;
            renderSectorTabs();
            renderCopyBuiltinOptions();
            renderMetricRows();
        });
        scaleSectorTabsEl.appendChild(btn);
    });
}

function renderCopyBuiltinOptions() {
    copyBuiltinSelect.innerHTML = "";
    Object.entries(builtinProfileRows).forEach(([key, profile]) => {
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = profile.label;
        copyBuiltinSelect.appendChild(opt);
    });
    copyBuiltinSelect.value = editorActiveSlot in builtinProfileRows ? editorActiveSlot : "default";
}

copyBuiltinBtn.addEventListener("click", () => {
    const source = builtinProfileRows[copyBuiltinSelect.value];
    if (!source) return;
    editorSlots[editorActiveSlot] = source.metrics.map((m) => ({ ...m }));
    renderSectorTabs();
    renderMetricRows();
});

function formatRowValue(value, unit) {
    const shown = unit === "%" ? value * 100 : value;
    return Math.round(shown * 100) / 100;
}

function formatCurveNumber(value, unit) {
    const n = Math.round(value * 100) / 100;
    return unit === "%" ? `${(n * 100).toFixed(1)}%` : unit === "x" ? `${n}x` : `${n}`;
}

// Ritar exakt samma klockformade avklingningskurva som scoring.py faktiskt
// räknar ut betyget med (_gaussian_falloff, sigma = tolerans/2.5) - så
// bilden visar verkligheten, inte bara en illustration. Strecket vid
// "idealvärde ± tolerans" är där betyget faller till ~13 poäng, precis som
// i den riktiga uträkningen.
function buildToleranceCurveSvg(type, ideal, tolerance, unit) {
    const width = 260, height = 74, padX = 12, padY = 10;
    const plotW = width - padX * 2, plotH = height - padY * 2;
    const sigma = Math.max(tolerance, 1e-9) / 2.5;
    const span = tolerance * 1.6;
    const xMin = ideal - span;
    const xMax = ideal + span;

    const scoreAt = (v) => {
        if (type === "higher_better") return v >= ideal ? 100 : 100 * Math.exp(-0.5 * ((ideal - v) / sigma) ** 2);
        if (type === "lower_better") return v <= ideal ? 100 : 100 * Math.exp(-0.5 * ((v - ideal) / sigma) ** 2);
        return 100 * Math.exp(-0.5 * ((v - ideal) / sigma) ** 2);
    };
    const xScale = (v) => padX + ((v - xMin) / (xMax - xMin)) * plotW;
    const yScale = (score) => padY + (1 - score / 100) * plotH;

    const steps = 48;
    let path = "";
    for (let i = 0; i <= steps; i++) {
        const v = xMin + (i / steps) * (xMax - xMin);
        path += (i === 0 ? "M" : "L") + xScale(v).toFixed(1) + "," + yScale(scoreAt(v)).toFixed(1) + " ";
    }

    const idealX = xScale(ideal).toFixed(1);
    const edgeXs = type === "target"
        ? [xScale(ideal - tolerance).toFixed(1), xScale(ideal + tolerance).toFixed(1)]
        : type === "higher_better"
            ? [xScale(ideal - tolerance).toFixed(1)]
            : [xScale(ideal + tolerance).toFixed(1)];

    const edgeLines = edgeXs.map((x) => `<line x1="${x}" y1="${padY}" x2="${x}" y2="${height - padY}" class="tolerance-edge-line"/>`).join("");

    return `
        <svg viewBox="0 0 ${width} ${height}" class="tolerance-curve" aria-hidden="true">
            <line x1="${padX}" y1="${height - padY}" x2="${width - padX}" y2="${height - padY}" class="tolerance-axis"/>
            <path d="${path}" class="tolerance-path"/>
            ${edgeLines}
            <line x1="${idealX}" y1="${padY}" x2="${idealX}" y2="${height - padY}" class="tolerance-ideal-line"/>
            <circle cx="${idealX}" cy="${yScale(100).toFixed(1)}" r="3" class="tolerance-ideal-dot"/>
        </svg>
        <div class="tolerance-visual-caption">
            <span><span class="tolerance-dot-legend"></span> Idealvärde: <strong>${formatCurveNumber(ideal, unit)}</strong></span>
            <span><span class="tolerance-edge-legend"></span> Blir dåligt betyg vid: <strong>${edgeXs.length === 2
                ? `${formatCurveNumber(ideal - tolerance, unit)} / ${formatCurveNumber(ideal + tolerance, unit)}`
                : formatCurveNumber(type === "higher_better" ? ideal - tolerance : ideal + tolerance, unit)}</strong></span>
        </div>
    `;
}

function renderMetricRows() {
    const rows = currentSlotRows();
    metricRowsEl.innerHTML = "";

    if (rows.length === 0) {
        const li = document.createElement("li");
        li.className = "muted scale-metric-empty";
        li.textContent = editorActiveSlot === "default"
            ? "Inga nyckeltal ännu - lägg till minst ett med knappen nedan."
            : "Inget branschöverlägg - den här branschen använder skalans standarduppsättning tills du lägger till nyckeltal här.";
        metricRowsEl.appendChild(li);
        updateWeightIndicator();
        return;
    }

    rows.forEach((row, index) => {
        const catalogEntry = metricCatalogByKey[row.key];
        if (!catalogEntry) return;
        const unit = catalogEntry.unit;
        const unitSuffix = unit === "%" ? " (%)" : unit === "x" ? " (x)" : "";
        const weightPct = formatRowValue(row.weight_pct, "");

        const li = document.createElement("li");
        li.className = "scale-metric-row";
        li.innerHTML = `
            <div class="scale-metric-row-header">
                <span class="scale-metric-label">${catalogEntry.label}</span>
                <button type="button" class="scale-metric-remove" aria-label="Ta bort ${catalogEntry.label}">✕</button>
            </div>
            <div class="scale-metric-row-body">
                <div class="weight-slider-wrap">
                    <span class="weight-slider-value">${weightPct}%</span>
                    <div class="weight-slider-track">
                        <input type="range" min="1" max="100" step="1" class="row-weight weight-slider" value="${weightPct}">
                    </div>
                    <span class="weight-slider-caption">Vikt - dra för att höja/sänka</span>
                </div>
                <div class="tolerance-panel">
                    <div class="tolerance-visual"></div>
                    <div class="tolerance-inputs">
                        <label class="scale-metric-input">Idealvärde${unitSuffix}
                            <input type="number" step="any" class="row-ideal" value="${formatRowValue(row.ideal, unit)}">
                        </label>
                        <label class="scale-metric-input">Tolerans${unitSuffix}
                            <input type="number" step="any" min="0" class="row-tolerance" value="${formatRowValue(row.tolerance, unit)}">
                        </label>
                    </div>
                </div>
            </div>
        `;

        const visualEl = li.querySelector(".tolerance-visual");
        const refreshCurve = () => {
            visualEl.innerHTML = buildToleranceCurveSvg(catalogEntry.type, row.ideal, row.tolerance || 1e-9, unit);
        };
        refreshCurve();

        const weightSlider = li.querySelector(".row-weight");
        const weightValueEl = li.querySelector(".weight-slider-value");
        weightSlider.addEventListener("input", (e) => {
            row.weight_pct = parseFloat(e.target.value) || 0;
            weightValueEl.textContent = `${row.weight_pct}%`;
            updateWeightSliderCaps();
            updateWeightIndicator();
        });
        li.querySelector(".row-ideal").addEventListener("input", (e) => {
            const raw = parseFloat(e.target.value) || 0;
            row.ideal = unit === "%" ? raw / 100 : raw;
            refreshCurve();
        });
        li.querySelector(".row-tolerance").addEventListener("input", (e) => {
            const raw = parseFloat(e.target.value) || 0;
            row.tolerance = unit === "%" ? raw / 100 : raw;
            refreshCurve();
        });
        li.querySelector(".scale-metric-remove").addEventListener("click", () => {
            rows.splice(index, 1);
            renderSectorTabs();
            renderMetricRows();
        });

        metricRowsEl.appendChild(li);
    });

    updateWeightSliderCaps();
    updateWeightIndicator();
}

// Håller varje viktslider inom det utrymme som faktiskt finns kvar (100%
// minus vad de ANDRA nyckeltalen i samma bransch/standard-uppsättning redan
// väger) - man kan alltså inte dra upp en vikt så att summan går över 100%,
// utan måste sänka en annan vikt först för att få utrymme.
function updateWeightSliderCaps() {
    const rows = currentSlotRows();

    // Städa eventuellt överskott (t.ex. efter "kopiera nyckeltal" eller en
    // inläst skala vars vikter råkar summera till över 100%) genom att gå
    // igenom raderna i ordning och dra ner EN i taget mot en löpande total -
    // annars skulle varje överskriden rad klippas mot samma (för höga)
    // starttotal och tillsammans sänka summan långt under 100%.
    let total = rows.reduce((sum, r) => sum + (r.weight_pct || 0), 0);
    rows.forEach((row) => {
        const othersSum = total - row.weight_pct;
        const max = Math.max(1, Math.floor(100 - othersSum));
        if (row.weight_pct > max) {
            total -= row.weight_pct - max;
            row.weight_pct = max;
        }
    });

    metricRowsEl.querySelectorAll(".row-weight").forEach((slider, i) => {
        const row = rows[i];
        if (!row) return;
        const othersSum = total - row.weight_pct;
        slider.max = Math.max(1, Math.floor(100 - othersSum));
        if (parseFloat(slider.value) !== row.weight_pct) {
            slider.value = row.weight_pct;
            const valueEl = slider.closest(".weight-slider-wrap").querySelector(".weight-slider-value");
            if (valueEl) valueEl.textContent = `${row.weight_pct}%`;
        }
    });
}

function updateWeightIndicator() {
    const total = currentSlotRows().reduce((sum, r) => sum + (r.weight_pct || 0), 0);
    weightIndicatorEl.textContent = `Vikt: ${Math.round(total)}% av 100%`;
    weightIndicatorEl.classList.remove("weight-ok", "weight-off");
    weightIndicatorEl.classList.add(Math.abs(total - 100) <= 2 ? "weight-ok" : "weight-off");
}

addMetricBtn.addEventListener("click", () => {
    metricPickerSearch.value = "";
    renderMetricPicker("");
    metricPickerEl.classList.remove("hidden");
    metricPickerSearch.focus();
});

metricPickerSearch.addEventListener("input", () => renderMetricPicker(metricPickerSearch.value));

function renderMetricPicker(query) {
    const usedKeys = new Set(currentSlotRows().map((r) => r.key));
    const q = query.trim().toLowerCase();

    metricPickerList.innerHTML = "";
    metricCatalog
        .filter((m) => !usedKeys.has(m.key))
        .filter((m) => !q || m.label.toLowerCase().includes(q))
        .forEach((m) => {
            const li = document.createElement("li");
            li.textContent = m.label;
            li.addEventListener("mousedown", (e) => {
                e.preventDefault();
                const rows = currentSlotRows();
                // Ett nytt nyckeltal ska bara ta det utrymme som faktiskt
                // finns kvar - inte tvinga ner de vikter du redan satt.
                const usedWeight = rows.reduce((sum, r) => sum + (r.weight_pct || 0), 0);
                const headroom = Math.max(1, Math.floor(100 - usedWeight));
                rows.push({
                    key: m.key,
                    weight_pct: Math.min(Math.round(m.default_weight * 100), headroom),
                    ideal: m.default_ideal,
                    tolerance: m.default_tolerance,
                });
                metricPickerEl.classList.add("hidden");
                renderSectorTabs();
                renderMetricRows();
            });
            metricPickerList.appendChild(li);
        });

    if (metricPickerList.children.length === 0) {
        const li = document.createElement("li");
        li.className = "muted";
        li.textContent = "Inga fler nyckeltal att lägga till.";
        metricPickerList.appendChild(li);
    }
}

document.addEventListener("click", (e) => {
    if (!metricPickerEl.classList.contains("hidden") && !metricPickerEl.contains(e.target) && e.target !== addMetricBtn) {
        metricPickerEl.classList.add("hidden");
    }
});

scaleSaveBtn.addEventListener("click", async () => {
    if (!requireLogin("spara en betygsskala")) return;
    const name = scaleNameInput.value.trim();
    scaleEditorError.classList.add("hidden");

    const profiles = {};
    Object.entries(editorSlots).forEach(([key, rows]) => {
        if (rows.length === 0) return;
        profiles[key] = {
            metrics: rows.map((r) => ({ key: r.key, weight_pct: r.weight_pct, ideal: r.ideal, tolerance: r.tolerance })),
        };
    });

    const url = editorScaleId ? `/api/scales/${editorScaleId}` : "/api/scales";
    const method = editorScaleId ? "PUT" : "POST";

    try {
        const res = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, profiles }),
        });
        const data = await res.json();
        if (!res.ok) {
            scaleEditorError.textContent = data.error || "Kunde inte spara betygsskalan.";
            scaleEditorError.classList.remove("hidden");
            return;
        }
        closeScaleEditor();
        await loadScales();
        selectScale(`custom:${data.id}`);
    } catch (err) {
        scaleEditorError.textContent = "Nätverksfel: kunde inte nå servern.";
        scaleEditorError.classList.remove("hidden");
    }
});

// ---------------------------------------------------------------------------
// Konto - frivilligt. Inloggning sker i en dialog; requireLogin() öppnar
// den med en förklaring när man försöker göra något som kräver ett konto.
// ---------------------------------------------------------------------------

let currentUser = null; // { username, is_admin, accent_color, created_at? }

const loginDialog = $("login-dialog");
const loginForm = $("login-form");
const loginTitle = $("login-dialog-title");
const loginNotice = $("login-notice");
const loginError = $("login-error");
const loginSubmitBtn = $("login-submit-btn");
const loginToggleBtn = $("login-toggle-btn");
const authUsernameInput = $("auth-username");
const authPasswordInput = $("auth-password");
const loginOpenBtn = $("login-open-btn");
const accountMenuEl = $("account-menu");
const accountBtn = $("account-btn");
const logoutBtn = $("logout-btn");

let authMode = "login"; // "login" | "register"

document.querySelectorAll("dialog [data-close]").forEach((btn) => {
    btn.addEventListener("click", () => btn.closest("dialog").close());
});

// Klick på den mörka bakgrunden utanför en dialog stänger den.
document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (e) => {
        if (e.target === dialog) dialog.close();
    });
});

function updateAuthModeUi() {
    const isLogin = authMode === "login";
    loginTitle.textContent = isLogin ? "Logga in" : "Skapa konto";
    loginSubmitBtn.textContent = isLogin ? "Logga in" : "Skapa konto";
    loginToggleBtn.textContent = isLogin ? "Inget konto? Skapa ett" : "Har du redan ett konto? Logga in";
    authPasswordInput.autocomplete = isLogin ? "current-password" : "new-password";
    loginError.classList.add("hidden");
}

function openLoginDialog(notice) {
    authMode = "login";
    updateAuthModeUi();
    loginNotice.textContent = notice || "";
    loginNotice.classList.toggle("hidden", !notice);
    loginDialog.showModal();
    authUsernameInput.focus();
}

// Returnerar true om man är inloggad, annars öppnas inloggningen.
function requireLogin(actionText) {
    if (currentUser) return true;
    openLoginDialog(`Logga in eller skapa ett konto för att ${actionText}.`);
    return false;
}

loginOpenBtn.addEventListener("click", () => openLoginDialog());

loginToggleBtn.addEventListener("click", () => {
    authMode = authMode === "login" ? "register" : "login";
    updateAuthModeUi();
});

loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginError.classList.add("hidden");
    loginSubmitBtn.disabled = true;

    try {
        const res = await fetch(authMode === "login" ? "/api/login" : "/api/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: authUsernameInput.value.trim(), password: authPasswordInput.value }),
        });
        const data = await res.json();
        if (!res.ok) {
            loginError.textContent = data.error || "Något gick fel.";
            loginError.classList.remove("hidden");
            return;
        }
        authPasswordInput.value = "";
        loginDialog.close();
        setUser(data);
    } catch (err) {
        loginError.textContent = "Kunde inte nå servern.";
        loginError.classList.remove("hidden");
    } finally {
        loginSubmitBtn.disabled = false;
    }
});

logoutBtn.addEventListener("click", async () => {
    try {
        await fetch("/api/logout", { method: "POST" });
    } catch (err) {
        // Sessionen nollställs ändå lokalt nedan.
    }
    setUser(null);
    showView("main-view");
});

function setUser(account) {
    currentUser = account && account.username ? account : null;
    applyAccentColor(currentUser ? currentUser.accent_color : null);

    loginOpenBtn.classList.toggle("hidden", Boolean(currentUser));
    accountMenuEl.classList.toggle("hidden", !currentUser);
    accountBtn.textContent = currentUser ? currentUser.username : "";

    loadScales();
    loadRecent();
}

// ---------------------------------------------------------------------------
// Accentfärg - ersätter --accent (se style.css). Textfärgen på knappar i
// accentfärgen väljs efter ljusheten så den alltid går att läsa.
// ---------------------------------------------------------------------------

function applyAccentColor(color) {
    const root = document.documentElement.style;
    if (!color) {
        root.removeProperty("--accent");
        root.removeProperty("--accent-contrast");
        return;
    }
    const r = parseInt(color.slice(1, 3), 16);
    const g = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    root.setProperty("--accent", color);
    root.setProperty("--accent-contrast", luminance > 0.55 ? "#0b0d12" : "#ffffff");
}

// ---------------------------------------------------------------------------
// Kontovyn
// ---------------------------------------------------------------------------

const accountColorControlsEl = $("account-color-controls");
const feedbackChartWrapEl = $("feedback-chart-wrap");
const feedbackChartEl = $("feedback-chart");
const feedbackChartLegendEl = $("feedback-chart-legend");

accountBtn.addEventListener("click", openAccountView);
$("account-back").addEventListener("click", () => showView("main-view"));

// "Så räknas betyget" - öppnas från sidfoten, nyckeltalstabellen och
// värderingsrutan (den sista hoppar direkt till värderingsavsnittet).
document.querySelectorAll("[data-open-method]").forEach((btn) => {
    btn.addEventListener("click", () => {
        showView("method-view");
        if (btn.dataset.openMethod === "valuation") {
            $("method-valuation").scrollIntoView({ block: "start" });
        }
    });
});
$("method-back").addEventListener("click", () => {
    showView("main-view");
    if (lastResult) resultEl.scrollIntoView({ block: "start" });
});

async function openAccountView() {
    if (!currentUser) {
        openLoginDialog();
        return;
    }
    showView("account-view");
    $("account-title").textContent = currentUser.username;
    $("account-meta").textContent = "";
    renderColorControls(currentUser.accent_color || null);
    renderFeedbackInbox(currentUser.username === PUBLIC_SCALE_OWNER);

    try {
        const me = await (await fetch("/api/me")).json();
        if (me.created_at) $("account-meta").textContent = `Medlem sedan ${formatAccountDate(me.created_at)}`;
    } catch (err) {
        // Datumet är bara information - vyn fungerar utan det.
    }
}

async function saveAccentColor(color, errorEl) {
    errorEl.classList.add("hidden");
    try {
        const res = await fetch("/api/me/color", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ color }),
        });
        const data = await res.json();
        if (!res.ok) {
            errorEl.textContent = data.error || "Kunde inte spara färgen.";
            errorEl.classList.remove("hidden");
            return;
        }
        currentUser.accent_color = data.accent_color;
        applyAccentColor(data.accent_color);
        renderColorControls(data.accent_color);
    } catch (err) {
        errorEl.textContent = "Kunde inte nå servern.";
        errorEl.classList.remove("hidden");
    }
}

function renderColorControls(color) {
    accountColorControlsEl.innerHTML = "";

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = color || "#f5c518";
    colorInput.setAttribute("aria-label", "Välj accentfärg");

    const errorEl = el("span", "editor-error hidden");

    const saveBtn = el("button", "btn-primary", "Spara färg");
    saveBtn.type = "button";
    saveBtn.addEventListener("click", () => saveAccentColor(colorInput.value, errorEl));

    accountColorControlsEl.append(colorInput, saveBtn);

    if (color) {
        const resetBtn = el("button", "link-btn", "Återställ standard");
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => saveAccentColor(null, errorEl));
        accountColorControlsEl.appendChild(resetBtn);
    }
    accountColorControlsEl.appendChild(errorEl);
}

// Feedbacklådan syns bara för sajtens ägare (servern nekar ändå alla andra).
async function renderFeedbackInbox(show) {
    $("account-feedback-section").classList.toggle("hidden", !show);
    if (!show) return;

    const listEl = $("account-feedback-list");
    listEl.innerHTML = "";
    feedbackChartWrapEl.classList.add("hidden");
    try {
        const res = await fetch("/api/feedback");
        if (!res.ok) return;
        const entries = await res.json();

        renderFeedbackChart(entries);
        $("account-feedback-empty").classList.toggle("hidden", entries.length > 0);

        entries.forEach((entry) => {
            const li = el("li");
            li.appendChild(el("span", "feedback-list-text", entry.text));
            li.appendChild(el("span", "feedback-list-meta", `${entry.username} · ${formatAccountDate(entry.created_at)}`));
            listEl.appendChild(li);
        });
    } catch (err) {
        // Listan visas bara inte om hämtningen misslyckas.
    }
}

// ---------------------------------------------------------------------------
// Feedback - öppnas från sidfoten. Man väljer först ämne och måste sedan
// beskriva det med egna ord innan något skickas.
// ---------------------------------------------------------------------------

const FEEDBACK_QUICK_OPTIONS = [
    "Jag hittade en bugg.",
    "Jag har förslag på en ny funktion.",
    "Sidan kändes långsam.",
];

// En färg per ämne - används av cirkeldiagrammet i kontovyn.
const FEEDBACK_CATEGORY_COLORS = {
    "Jag hittade en bugg.": "var(--red)",
    "Jag har förslag på en ny funktion.": "var(--green)",
    "Sidan kändes långsam.": "var(--yellow)",
};

const feedbackDialog = $("feedback-dialog");
const feedbackQuickOptionsEl = $("feedback-quick-options");
const feedbackExplainEl = $("feedback-explain");
const feedbackTextEl = $("feedback-text");
const feedbackStatusEl = $("feedback-status");
let selectedFeedbackCategory = null;

FEEDBACK_QUICK_OPTIONS.forEach((category) => {
    const btn = el("button", "feedback-quick-btn", category);
    btn.type = "button";
    btn.addEventListener("click", () => {
        selectedFeedbackCategory = category;
        feedbackQuickOptionsEl.querySelectorAll(".feedback-quick-btn").forEach((b) => b.classList.toggle("active", b === btn));
        $("feedback-explain-label").textContent = "Berätta mer";
        feedbackExplainEl.classList.remove("hidden");
        feedbackStatusEl.classList.add("hidden");
        feedbackTextEl.focus();
    });
    feedbackQuickOptionsEl.appendChild(btn);
});

$("feedback-open-btn").addEventListener("click", () => {
    feedbackStatusEl.classList.add("hidden");
    feedbackDialog.showModal();
});

$("feedback-send-btn").addEventListener("click", async () => {
    const explanation = feedbackTextEl.value.trim();
    if (!explanation) {
        showFeedbackStatus("Beskriv gärna lite mer innan du skickar.", false);
        return;
    }
    if (!currentUser) {
        // Texten ligger kvar i rutan tills man loggat in och skickar igen.
        feedbackDialog.close();
        requireLogin("skicka feedback");
        return;
    }

    try {
        const res = await fetch("/api/feedback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: `${selectedFeedbackCategory} ${explanation}`, category: selectedFeedbackCategory }),
        });
        const data = await res.json();
        if (!res.ok) {
            showFeedbackStatus(data.error || "Kunde inte skicka feedbacken.", false);
            return;
        }
        feedbackTextEl.value = "";
        selectedFeedbackCategory = null;
        feedbackQuickOptionsEl.querySelectorAll(".feedback-quick-btn").forEach((b) => b.classList.remove("active"));
        feedbackExplainEl.classList.add("hidden");
        showFeedbackStatus("Tack! Din feedback har skickats.", true);
    } catch (err) {
        showFeedbackStatus("Kunde inte nå servern.", false);
    }
});

function showFeedbackStatus(text, success) {
    feedbackStatusEl.textContent = text;
    feedbackStatusEl.classList.toggle("success", success);
    feedbackStatusEl.classList.remove("hidden");
}

// Cirkeldiagram över hur många gånger varje ämnesknapp faktiskt skickats
// in (inte bara klickats i - se selectFeedbackCategory ovan, en klickad
// men aldrig skickad kategori räknas inte) - bara synligt i 549L:s egen
// kontovy (renderFeedbackInbox), tänkt att visa vad som är värt att
// lägga utvecklingstid på. Handritad SVG, ingen extern chart-bibliotek -
// samma mönster som prislinjediagrammet ovan i filen.
function renderFeedbackChart(entries) {
    const counts = FEEDBACK_QUICK_OPTIONS.map((category) => ({
        category,
        count: entries.filter((e) => e.category === category).length,
    }));
    const total = counts.reduce((sum, c) => sum + c.count, 0);

    feedbackChartWrapEl.classList.toggle("hidden", total === 0);
    if (total === 0) return;

    feedbackChartEl.innerHTML = "";
    feedbackChartEl.appendChild(buildFeedbackPieSvg(counts, total));

    feedbackChartLegendEl.innerHTML = "";
    counts.forEach(({ category, count }) => {
        const li = document.createElement("li");

        const swatch = document.createElement("span");
        swatch.className = "feedback-chart-swatch";
        swatch.style.background = FEEDBACK_CATEGORY_COLORS[category];
        li.appendChild(swatch);

        const label = document.createElement("span");
        label.textContent = `${category} (${count})`;
        li.appendChild(label);

        feedbackChartLegendEl.appendChild(li);
    });
}

function buildFeedbackPieSvg(counts, total) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 200 200");
    svg.setAttribute("width", "160");
    svg.setAttribute("height", "160");

    const cx = 100;
    const cy = 100;
    const r = 90;
    let angle = -Math.PI / 2;

    counts.forEach(({ category, count }) => {
        if (count === 0) return;
        const fraction = count / total;
        const nextAngle = angle + fraction * Math.PI * 2;

        const path = document.createElementNS(svgNS, "path");
        if (fraction >= 0.999) {
            // En enda kategori har alla röster - en vanlig "M ... A ... Z"-båge
            // blir degenererad vid exakt 360 grader, rita två halvcirklar istället.
            path.setAttribute("d", `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`);
        } else {
            const x1 = cx + r * Math.cos(angle);
            const y1 = cy + r * Math.sin(angle);
            const x2 = cx + r * Math.cos(nextAngle);
            const y2 = cy + r * Math.sin(nextAngle);
            const largeArc = fraction > 0.5 ? 1 : 0;
            path.setAttribute("d", `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`);
        }
        path.style.fill = FEEDBACK_CATEGORY_COLORS[category];
        svg.appendChild(path);

        angle = nextAngle;
    });

    return svg;
}

// ---------------------------------------------------------------------------
// Kommande kurshändelser - helsidesvy med en översiktsremsa (60 dagar) och
// en lista grupperad per vecka. Varje händelse fälls ut på plats med
// möjliga utfall, och kan analyseras eller läggas i kalendern direkt.
// Datan kommer från /api/triggers (se triggers_data.py).
// ---------------------------------------------------------------------------

const DAY = 86400;
const TL_WINDOW_DAYS = 60;

let triggersData = [];
let triggersLoaded = null; // Promise - delas av rutan och helsidesvyn
let tlSort = "date";
let tlQuery = "";

function fetchTriggers() {
    if (!triggersLoaded) {
        triggersLoaded = fetch("/api/triggers")
            .then((res) => res.json())
            .then((data) => {
                triggersData = (data.triggers || []).slice().sort((a, b) => a.date - b.date);
                triggersDisclaimerEl.textContent = data.disclaimer || "";
            })
            .catch(() => {
                triggersData = [];
                triggersLoaded = null; // försök igen nästa gång
            });
    }
    return triggersLoaded;
}

function triggerId(event) {
    return `tl-${event.ticker.replace(/[^A-Za-z0-9]/g, "")}-${Math.round(event.date)}`;
}

function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime() / 1000;
}

function daysUntil(ts) {
    const d = new Date(ts * 1000);
    d.setHours(0, 0, 0, 0);
    return Math.round((d.getTime() / 1000 - startOfToday()) / DAY);
}

function relativeDay(ts) {
    const n = daysUntil(ts);
    if (n <= 0) return "Idag";
    if (n === 1) return "Imorgon";
    return `Om ${n} dagar`;
}

// ISO-veckonummer, som i svenska kalendrar.
function isoWeek(ts) {
    const d = new Date(ts * 1000);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
    const week1 = new Date(d.getFullYear(), 0, 4);
    return 1 + Math.round(((d - week1) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7);
}

function weekRangeLabel(ts) {
    const d = new Date(ts * 1000);
    const monday = new Date(d);
    monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    const fmt = (x) => x.toLocaleDateString("sv-SE", { day: "numeric", month: "short" });
    return `${fmt(monday)} – ${fmt(sunday)}`;
}

function filteredTriggers() {
    const q = tlQuery.trim().toLowerCase();
    let events = triggersData.filter((e) =>
        !q || e.company.toLowerCase().includes(q) || e.ticker.toLowerCase().includes(q));
    if (tlSort === "impact") {
        events = events.slice().sort((a, b) =>
            Math.max(b.impact_up, b.impact_down) - Math.max(a.impact_up, a.impact_down) || a.date - b.date);
    }
    return events;
}

function maxImpact() {
    return Math.max(10, ...triggersData.map((e) => Math.max(e.impact_up, e.impact_down)));
}

// Liggande stapel: rött åt vänster (möjlig nedgång), grönt åt höger
// (möjlig uppgång), skalad mot den största rörelsen i hela listan så
// händelser går att jämföra med en blick.
function impactRange(event) {
    const max = maxImpact();
    const wrap = el("div", "tl-impact");
    const bar = el("div", "tl-range");
    const down = el("span", "tl-range-down");
    down.style.width = `${(event.impact_down / max) * 50}%`;
    const up = el("span", "tl-range-up");
    up.style.width = `${(event.impact_up / max) * 50}%`;
    bar.append(down, el("span", "tl-range-mid"), up);
    const labels = el("div", "tl-range-labels");
    labels.append(el("span", "impact-down", `−${event.impact_down} %`), el("span", "impact-up", `+${event.impact_up} %`));
    wrap.append(bar, labels);
    wrap.title = `Möjlig rörelse: −${event.impact_down} % till +${event.impact_up} %`;
    return wrap;
}

function renderTriggerItem(event) {
    const item = el("details", "tl-item");
    item.id = triggerId(event);
    const d = new Date(event.date * 1000);

    const summary = el("summary");
    const date = el("div", "tl-date");
    date.append(
        el("span", "tl-date-wd", d.toLocaleDateString("sv-SE", { weekday: "short" })),
        el("span", "tl-date-day", String(d.getDate())),
        el("span", "tl-date-mon", d.toLocaleDateString("sv-SE", { month: "short" })),
    );

    const main = el("div", "tl-main");
    const title = el("div", "tl-title");
    title.append(el("span", "tl-company", event.company), el("span", "ticker-chip", event.ticker));
    const when = el("span", "tl-when", relativeDay(event.date));
    if (daysUntil(event.date) <= 7) when.classList.add("soon");
    main.append(title, el("p", "tl-desc", event.description), when);

    summary.append(date, main, impactRange(event), el("span", "chevron"));
    item.appendChild(summary);

    const body = el("div", "tl-body");
    const outcomes = el("div", "tl-outcomes");
    [["up", "Positivt utfall", `+${event.impact_up} %`, event.outcome_up],
     ["down", "Negativt utfall", `−${event.impact_down} %`, event.outcome_down]].forEach(([cls, head, pct, text]) => {
        const box = el("div", `tl-outcome ${cls}`);
        const h = el("div", "tl-outcome-head");
        h.append(el("span", null, head), el("span", "tl-outcome-pct", pct));
        box.append(h, el("p", null, text));
        outcomes.appendChild(box);
    });

    const actions = el("div", "tl-actions");
    const analyze = el("button", "btn-primary", `Analysera ${event.ticker}`);
    analyze.type = "button";
    analyze.addEventListener("click", () => {
        showView("main-view");
        input.value = event.ticker;
        runAnalysis(event.ticker);
    });
    const ics = el("button", null, "Lägg till i kalendern");
    ics.type = "button";
    ics.addEventListener("click", () => downloadIcs(event));
    actions.append(analyze, ics);

    body.append(outcomes, actions);
    item.appendChild(body);
    return item;
}

function renderTriggerList() {
    const list = $("tl-list");
    list.innerHTML = "";
    const events = filteredTriggers();

    if (events.length === 0) {
        list.appendChild(el("p", "tl-empty", triggersData.length
            ? `Inga händelser matchar "${tlQuery.trim()}".`
            : "Inga kommande händelser just nu."));
        return;
    }

    if (tlSort === "impact") {
        events.forEach((e) => list.appendChild(renderTriggerItem(e)));
        return;
    }

    let currentWeek = null;
    let group = null;
    events.forEach((e) => {
        const week = weekRangeLabel(e.date); // unik per vecka, även över årsskiftet
        if (week !== currentWeek) {
            currentWeek = week;
            group = el("section", "tl-week");
            const head = el("div", "tl-week-head");
            head.append(el("span", "tl-week-num", `Vecka ${isoWeek(e.date)}`), el("span", "tl-week-range", weekRangeLabel(e.date)));
            group.appendChild(head);
            list.appendChild(group);
        }
        group.appendChild(renderTriggerItem(e));
    });
}

// Översiktsremsa: hela 60-dagarsfönstret får plats i bredd (ingen
// sidscroll). Varje händelse är en prick - större ju större möjlig
// rörelse - och ett klick hoppar till och fäller ut händelsen i listan.
function renderTriggerOverview() {
    const wrap = $("tl-overview");
    wrap.innerHTML = "";
    const start = startOfToday();
    const span = TL_WINDOW_DAYS * DAY;
    const pos = (ts) => Math.min(100, Math.max(0, ((ts - start) / span) * 100));

    wrap.appendChild(el("div", "tl-ov-line"));

    // Veckomarkeringar (måndagar)
    const cursor = new Date(start * 1000);
    cursor.setDate(cursor.getDate() + ((8 - cursor.getDay()) % 7 || 7));
    for (; cursor.getTime() / 1000 < start + span; cursor.setDate(cursor.getDate() + 7)) {
        const ts = cursor.getTime() / 1000;
        const tick = el("div", "tl-ov-tick");
        tick.style.left = `${pos(ts)}%`;
        tick.appendChild(el("span", null, `v${isoWeek(ts)}`));
        wrap.appendChild(tick);
    }

    const today = el("div", "tl-ov-today");
    today.appendChild(el("span", null, "Idag"));
    wrap.appendChild(today);

    const max = maxImpact();
    const lanes = [];
    // Minsta avstånd mellan prickar på samma rad, i procent av bredden -
    // räknat i pixlar så att prickarna inte överlappar på smala skärmar.
    const minGap = (20 / Math.max(200, wrap.clientWidth)) * 100;
    const matching = new Set(filteredTriggers());
    triggersData.forEach((event) => {
        const x = pos(event.date);
        let lane = 0;
        while (lanes[lane] !== undefined && x - lanes[lane] < minGap) lane++;
        lanes[lane] = x;

        const size = 8 + (Math.max(event.impact_up, event.impact_down) / max) * 10;
        const dot = el("button", "tl-ov-dot");
        dot.type = "button";
        dot.style.left = `${x}%`;
        dot.style.bottom = `${30 + lane * 15}px`;
        dot.style.width = dot.style.height = `${size}px`;
        if (!matching.has(event)) dot.classList.add("dim");
        dot.title = `${event.company} · ${new Date(event.date * 1000).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })} · −${event.impact_down} % / +${event.impact_up} %`;
        dot.setAttribute("aria-label", dot.title);
        dot.addEventListener("click", () => focusTrigger(event));
        wrap.appendChild(dot);
    });
    wrap.style.height = `${Math.max(64, 52 + lanes.length * 15)}px`;
}

function focusTrigger(event) {
    if (!filteredTriggers().includes(event)) {
        tlQuery = "";
        $("tl-search").value = "";
        renderTriggerList();
        renderTriggerOverview();
    }
    const item = document.getElementById(triggerId(event));
    if (!item) return;
    item.open = true;
    item.scrollIntoView({ behavior: "smooth", block: "center" });
    item.classList.remove("flash");
    void item.offsetWidth;
    item.classList.add("flash");
}

function renderTriggerStats() {
    const now = startOfToday();
    $("tl-stat-count").textContent = triggersData.length;
    $("tl-stat-week").textContent = triggersData.filter((e) => e.date < now + 8 * DAY).length;
    const next = triggersData[0];
    if (next) {
        const n = Math.max(0, daysUntil(next.date));
        $("tl-stat-next").textContent = n === 0 ? "Idag" : `${n} d`;
        $("tl-stat-next-label").textContent = `till nästa · ${next.company}`;
    }
}

function renderTriggersView() {
    renderTriggerStats();
    renderTriggerOverview();
    renderTriggerList();
}

// Kalenderfil (.ics) som heldagshändelse - fungerar i Google, Apple och
// Outlook. Skapas helt i webbläsaren.
function downloadIcs(event) {
    const d = new Date(event.date * 1000);
    const ymd = (x) => `${x.getFullYear()}${String(x.getMonth() + 1).padStart(2, "0")}${String(x.getDate()).padStart(2, "0")}`;
    const next = new Date(d);
    next.setDate(d.getDate() + 1);
    const esc = (t) => String(t).replace(/[\\,;]/g, (m) => `\\${m}`).replace(/\n/g, "\\n");
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Aktiebetyg//SV", "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        `UID:${triggerId(event)}@aktiebetyg`,
        `DTSTAMP:${stamp}`,
        `DTSTART;VALUE=DATE:${ymd(d)}`,
        `DTEND;VALUE=DATE:${ymd(next)}`,
        `SUMMARY:${esc(`${event.company} (${event.ticker}) – kurshändelse`)}`,
        `DESCRIPTION:${esc(`${event.description}\n\nPositivt utfall (+${event.impact_up} %): ${event.outcome_up}\nNegativt utfall (−${event.impact_down} %): ${event.outcome_down}\n\nDatumet är en uppskattning.`)}`,
        `URL:${location.origin}/?aktie=${encodeURIComponent(event.ticker)}`,
        "END:VEVENT", "END:VCALENDAR",
    ];
    const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${event.ticker}-${ymd(d)}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function openTriggersTimeline(focusEvent) {
    showView("triggers-timeline");
    if (!triggersData.length) $("tl-list").replaceChildren(el("p", "tl-empty", "Laddar…"));
    await fetchTriggers();
    renderTriggersView();
    if (focusEvent) focusTrigger(focusEvent);
}

$("triggers-launcher").addEventListener("click", () => openTriggersTimeline());
$("triggers-back").addEventListener("click", () => showView("main-view"));

$("tl-search").addEventListener("input", (e) => {
    tlQuery = e.target.value;
    renderTriggerList();
    renderTriggerOverview();
});

document.querySelectorAll(".tl-toolbar [data-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
        document.querySelectorAll(".tl-toolbar [data-sort]").forEach((b) => b.classList.toggle("active", b === btn));
        tlSort = btn.dataset.sort;
        renderTriggerList();
    });
});

// Liten tabell i rutan på startsidan - de närmaste händelserna. Ett klick
// på en rad öppnar helsidesvyn med just den händelsen utfälld.
async function loadTriggersMiniPreview() {
    await fetchTriggers();
    renderTriggersMiniPreview();
    updateTriggersSummary();
}

function renderTriggersMiniPreview() {
    const body = $("triggers-mini-table-body");
    body.innerHTML = "";
    if (!triggersData.length) {
        const tr = el("tr");
        tr.appendChild(el("td", "muted small", "Inga kommande händelser just nu."));
        body.appendChild(tr);
        return;
    }
    triggersData.slice(0, 6).forEach((event) => {
        const tr = el("tr", "triggers-mini-row");
        tr.tabIndex = 0;

        const companyTd = el("td", "triggers-mini-table-company", `${event.company} `);
        companyTd.appendChild(el("span", "triggers-mini-table-ticker", event.ticker));
        tr.appendChild(companyTd);

        tr.appendChild(el("td", "triggers-mini-table-date",
            new Date(event.date * 1000).toLocaleDateString("sv-SE", { day: "numeric", month: "short" })));

        const impactTd = el("td", "triggers-mini-table-impact");
        impactTd.append(el("span", "impact-down", `−${event.impact_down} %`), el("span", "impact-up", `+${event.impact_up} %`));
        tr.appendChild(impactTd);

        const open = () => openTriggersTimeline(event);
        tr.addEventListener("click", open);
        tr.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open();
            }
        });
        body.appendChild(tr);
    });
}

// ---------------------------------------------------------------------------
// Kommande kurshändelser - hämtas först när rutan öppnas, så startsidan
// bara gör de anrop som behövs för att visa sig.
// ---------------------------------------------------------------------------

const triggersPanel = $("triggers-panel");
const triggersDisclaimerEl = $("triggers-disclaimer");
let triggersPreviewLoaded = false;

triggersPanel.addEventListener("toggle", () => {
    if (triggersPanel.open && !triggersPreviewLoaded) {
        triggersPreviewLoaded = true;
        loadTriggersMiniPreview();
    }
});

function updateTriggersSummary() {
    $("triggers-summary").textContent = triggersData.length > 0
        ? `${triggersData.length} händelser · nästa 60 dagarna`
        : "Inga just nu";
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

(async function init() {
    renderScales();
    renderRecent(readStorage(RECENT_STORAGE_KEY, []));

    const sharedTicker = new URLSearchParams(window.location.search).get("aktie");
    if (sharedTicker) {
        input.value = sharedTicker;
        runAnalysis(sharedTicker);
    }

    try {
        const res = await fetch("/api/me");
        setUser(await res.json());
    } catch (err) {
        setUser(null);
    }
})();
