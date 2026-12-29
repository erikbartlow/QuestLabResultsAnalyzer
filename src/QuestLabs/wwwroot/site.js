'use strict';

const find = (id) => document.getElementById(id);
const dateFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
});
const flagLabels = { H: 'High', L: 'Low', HH: 'Quest HH', LL: 'Quest LL', A: 'Abnormal' };
let reports = [];
let file = null;
let importing = false;

function formatDate(value) {
    return dateFormatter.format(new Date(value + 'T00:00:00Z'));
}

function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    if (className) node.className = className;
    return node;
}

function resultText(result) {
    return [result.value, result.unit].filter(Boolean).join(' ');
}

function flagCell(flag) {
    const cell = element('td');
    cell.append(element('span', flag ? flagLabels[flag] || flag : '—', flag ? 'flag-label' : 'unflagged'));
    return cell;
}

function testKey(result) {
    const name = result.name.trim().toUpperCase();
    let unit = result.unit.trim().replace(/\s*\(calc\)$/i, '').toLowerCase()
        .replaceAll('µ', 'u').replaceAll('μ', 'u');
    if (name === 'HEMOGLOBIN A1C' && unit === '% of total hgb') unit = '%';
    return JSON.stringify([name, unit]);
}

function buildSeries() {
    const series = new Map();
    for (const report of reports) {
        for (const result of report.results) {
            const key = testKey(result);
            if (!series.has(key)) {
                series.set(key, { name: result.name, unit: result.unit, points: [] });
            }
            series.get(key).points.push({ date: report.collected, result });
        }
    }
    return [...series.entries()].sort(([, a], [, b]) =>
        a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit));
}

function chartId(key) {
    const bytes = new TextEncoder().encode(key);
    return 'test-' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function renderResults() {
    const report = reports.find(current => current.id === Number(find('report-select').value));
    if (!report) return;
    const query = find('result-search').value.trim().toLowerCase();
    const flaggedOnly = find('flagged-only').checked;
    const rows = report.results.filter(result =>
        (!flaggedOnly || result.flag) && (result.name + ' ' + result.panel).toLowerCase().includes(query));
    const meta = [report.reported ? 'Reported ' + formatDate(report.reported) : '', 'Fasting · ' + report.fasting];
    find('report-meta').textContent = meta.filter(Boolean).join('  /  ');
    find('filter-count').textContent = rows.length === report.results.length
        ? rows.length + ' results'
        : rows.length + ' of ' + report.results.length + ' results';
    const body = find('results-body');
    body.replaceChildren();
    if (!rows.length) {
        const row = element('tr');
        const cell = element('td', 'No results match these filters.');
        cell.colSpan = 5;
        row.append(cell);
        body.append(row);
    }
    for (const result of rows) {
        const row = element('tr');
        const name = element('td');
        const link = element('a', result.name, 'test-link');
        link.href = '/Trends#' + encodeURIComponent(chartId(testKey(result)));
        name.append(link, element('small', result.panel));
        row.append(name, element('td', resultText(result)),
            element('td', result.reference || '—'), flagCell(result.flag), element('td', result.page));
        body.append(row);
    }
}

function describePoint(point) {
    const { date, result } = point;
    return formatDate(date) + ' · ' + resultText(result) +
        (result.flag ? ' · ' + (flagLabels[result.flag] || result.flag) : '');
}

async function loadTrends() {
    if (!await fetchReports()) return;
    const state = find('trend-state');
    const entries = buildSeries();
    if (!entries.length) {
        state.textContent = 'Trends appear after you import a report.';
        return;
    }
    const charts = find('trend-charts');
    const redraw = new Map();
    const observer = new ResizeObserver(items => items.forEach(item => redraw.get(item.target)()));
    for (const [key, record] of entries) {
        const card = element('section', undefined, 'panel trend-card');
        card.id = chartId(key);
        card.tabIndex = -1;
        const title = element('h2', record.name);
        if (record.unit) title.append(element('span', ' ' + record.unit));
        const canvas = element('canvas');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', record.name + ' with collection dates on the horizontal axis. ' +
            record.points.map(describePoint).join('; '));
        const reading = element('p', describePoint(record.points[0]), 'trend-reading');
        reading.setAttribute('aria-hidden', 'true');
        const plot = element('div', undefined, 'trend-plot');
        plot.append(canvas);
        card.append(title, plot, reading);
        charts.append(card);

        const points = [...record.points].reverse();
        canvas.style.minWidth = (100 + 25 * points.length) + 'px';
        let positions = [];
        redraw.set(canvas, () => { positions = drawChart(canvas, points); });
        observer.observe(canvas);
        canvas.addEventListener('pointermove', event => {
            const { offsetX, offsetY } = event;
            const nearest = positions.reduce((best, marker) => {
                const distance = Math.hypot(marker.x - offsetX, marker.y - offsetY);
                return distance < best.distance ? { marker, distance } : best;
            }, { distance: Infinity });
            if (nearest.marker) reading.textContent = describePoint(nearest.marker.point);
        });
        canvas.addEventListener('pointerleave', () => { reading.textContent = describePoint(record.points[0]); });
    }
    state.hidden = true;
    const revealChart = () => {
        charts.querySelector('[data-selected]')?.removeAttribute('data-selected');
        const target = document.getElementById(location.hash.slice(1));
        if (!target || target.parentElement !== charts) return;
        target.dataset.selected = '';
        target.scrollIntoView();
        target.focus({ preventScroll: true });
    };
    window.addEventListener('hashchange', revealChart);
    revealChart();
}

function drawChart(canvas, points) {
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 100) return [];
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);
    ctx.font = '12px Arial';

    const values = points.flatMap(({ result }) => result.number === null ? [] : [result.number]);
    const categories = [...new Set(points.flatMap(({ result }) => result.number === null ? [result.value] : []))].sort();
    const low = Math.min(...values);
    const high = Math.max(...values);
    const padding = Math.max((high - low) * .15, Math.abs(high || 1) * .035);
    const min = low - padding;
    const max = high + padding;
    const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });
    const ticks = values.length ? [min, min + (max - min) / 3, max - (max - min) / 3, max] : [];
    const dateLabels = points.map(point => formatDate(point.date));
    const dateWidth = Math.max(...dateLabels.map(label => ctx.measureText(label).width));
    const labelWidth = Math.min(width * .36, Math.max(...[
        ...ticks.map(value => numberFormat.format(value)), ...categories
    ].map(label => ctx.measureText(label).width)));
    const startX = Math.max(labelWidth + 13, dateWidth / 2 + 3);
    const endX = width - dateWidth / 2 - 5;
    const spacing = (endX - startX) / Math.max(1, points.length - 1);
    const angled = points.length > 1 && spacing < dateWidth + 10;
    const chartBottom = height - (angled ? Math.ceil(dateWidth * .92) + 22 : 35);
    const numericBottom = categories.length ? Math.round(chartBottom * .67) : chartBottom;
    const numericY = value => 14 + (max - value) / (max - min) * (numericBottom - 14);
    const categoryStart = values.length ? numericBottom + 15 : 14;
    const categoryY = value => categories.length === 1
        ? (categoryStart + chartBottom) / 2
        : categoryStart + categories.indexOf(value) / (categories.length - 1) * (chartBottom - categoryStart);
    const grid = [
        ...ticks.map(value => ({ y: numericY(value), label: numberFormat.format(value) })),
        ...categories.map(value => ({ y: categoryY(value), label: value }))
    ];
    const positions = points.map((point, index) => ({
        point,
        x: points.length === 1 ? (startX + endX) / 2 : startX + index * spacing,
        y: point.result.number === null ? categoryY(point.result.value) : numericY(point.result.number)
    }));

    ctx.strokeStyle = '#354448';
    ctx.fillStyle = '#a4b1b0';
    for (const { y, label } of grid) {
        ctx.beginPath();
        ctx.moveTo(startX, y);
        ctx.lineTo(endX, y);
        ctx.stroke();
        ctx.fillText(label, 0, y + 4, labelWidth);
    }

    for (const [index, marker] of positions.entries()) {
        ctx.beginPath();
        ctx.moveTo(marker.x, chartBottom);
        ctx.lineTo(marker.x, chartBottom + 4);
        ctx.stroke();
        ctx.save();
        if (angled) {
            ctx.translate(marker.x, chartBottom + 11);
            ctx.rotate(Math.PI * .36);
            ctx.textBaseline = 'middle';
            ctx.fillText(dateLabels[index], 0, 0);
        } else {
            ctx.textAlign = 'center';
            ctx.fillText(dateLabels[index], marker.x, chartBottom + 20);
        }
        ctx.restore();
    }

    ctx.strokeStyle = '#20cee2';
    ctx.lineWidth = 2;
    ctx.beginPath();
    let previousExact = false;
    for (const marker of positions) {
        const { result } = marker.point;
        const exact = result.number !== null && !result.comparator;
        if (exact && previousExact) ctx.lineTo(marker.x, marker.y);
        else ctx.moveTo(marker.x, marker.y);
        previousExact = exact;
    }
    ctx.stroke();
    ctx.textAlign = 'center';
    for (const { point, x, y } of positions) {
        ctx.beginPath();
        ctx.fillStyle = point.result.flag ? '#ffd341' : '#20cee2';
        if (point.result.comparator) {
            ctx.font = 'bold 15px Arial';
            ctx.fillText(point.result.comparator, x, y + 5);
        } else {
            ctx.arc(x, y, 4, 0, 2 * Math.PI);
            ctx.fill();
        }
    }
    return positions;
}

async function fetchReports() {
    const response = await fetch('/api/reports');
    if (response.status === 401) {
        location.assign('/Login');
        return false;
    }
    if (!response.ok) throw new Error('The lab workspace could not load its reports.');
    reports = await response.json();
    return true;
}

async function loadReports(selectedId) {
    if (!await fetchReports()) return;
    const latest = reports[0];
    find('report-count').textContent = reports.length;
    find('latest-date').textContent = latest ? formatDate(latest.collected) : '—';
    find('latest-flags').textContent = latest ? latest.results.filter(result => result.flag).length : '—';
    find('reports-state').hidden = !!latest;
    find('reports-content').hidden = !latest;
    if (!latest) {
        find('reports-state').textContent = 'No reports yet. Import a Quest PDF to review your results.';
        return;
    }
    const select = find('report-select');
    const prior = selectedId ?? Number(select.value);
    select.replaceChildren(...reports.map(report => {
        const duplicateDate = reports.filter(other => other.collected === report.collected).length > 1;
        const label = formatDate(report.collected) + (duplicateDate ? ' · Report ' + report.id : '');
        const option = element('option', label);
        option.value = report.id;
        return option;
    }));
    select.value = reports.some(report => report.id === prior) ? prior : latest.id;
    renderResults();
}

function setStatus(message, error = false) {
    const status = find('upload-status');
    status.textContent = message;
    status.dataset.error = String(error);
}

function setFile(chosen) {
    file = chosen;
    find('file-name').textContent = chosen ? chosen.name : 'Choose PDF or drop it here';
    setStatus('');
}

function initializeReports() {
    const input = find('upload-file');
    const zone = find('drop-zone');
    input.addEventListener('change', () => setFile(input.files[0] || null));
    zone.addEventListener('dragover', event => {
        event.preventDefault();
        zone.classList.add('drag');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('drag'));
    zone.addEventListener('drop', event => {
        event.preventDefault();
        zone.classList.remove('drag');
        if (!importing && event.dataTransfer.files.length === 1) {
            input.files = event.dataTransfer.files;
            setFile(input.files[0]);
        } else if (!importing) {
            setStatus('Choose one PDF at a time.', true);
        }
    });

    find('upload-form').addEventListener('submit', async event => {
        event.preventDefault();
        if (importing || !file) return;
        if (!file.name.toLowerCase().endsWith('.pdf') || file.size > 10 * 1024 * 1024) {
            setStatus('Choose a PDF that is 10 MB or smaller.', true);
            return;
        }
        importing = true;
        find('upload-button').disabled = true;
        input.disabled = true;
        setStatus('Reading report…');
        try {
            const csrf = find('upload-form').querySelector('[name="__RequestVerificationToken"]').value;
            const response = await fetch('/api/reports', {
                method: 'POST',
                headers: { 'Content-Type': 'application/pdf', 'X-Quest-CSRF': csrf },
                body: file
            });
            if (response.status === 401) {
                location.assign('/Login');
                return;
            }
            if (response.status === 429) throw new Error('An import is already running. Try again in a moment.');
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || 'The report could not be imported.');
            input.value = '';
            setFile(null);
            find('result-search').value = '';
            find('flagged-only').checked = false;
            setStatus(result.duplicate ? 'This PDF was already imported.' : 'Imported ' + result.resultCount + ' results.');
            try {
                await loadReports(result.id);
            } catch {
                setStatus('The report is saved. Refresh to view it.', true);
            }
        } catch (error) {
            setStatus(error.message, true);
        } finally {
            importing = false;
            find('upload-button').disabled = false;
            input.disabled = false;
        }
    });

    find('report-select').addEventListener('change', renderResults);
    find('result-search').addEventListener('input', renderResults);
    find('flagged-only').addEventListener('change', renderResults);
    loadReports().catch(error => { find('reports-state').textContent = error.message; });
}

if (find('trend-charts')) {
    loadTrends().catch(error => { find('trend-state').textContent = error.message; });
} else {
    initializeReports();
}
