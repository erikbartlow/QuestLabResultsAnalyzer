'use strict';

const find = (id) => document.getElementById(id);
const dateFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
});
const flagLabels = { H: 'High', L: 'Low', HH: 'Quest HH', LL: 'Quest LL', A: 'Abnormal' };
let reports = [];
let series = new Map();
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
    series = new Map();
    for (const report of reports) {
        for (const result of report.results) {
            const key = testKey(result);
            if (!series.has(key)) {
                series.set(key, { name: result.name, unit: result.unit, points: [] });
            }
            series.get(key).points.push({ date: report.collected, result });
        }
    }
    const sorted = [...series.entries()].sort(([, a], [, b]) =>
        a.name.localeCompare(b.name) || a.unit.localeCompare(b.unit));
    const select = find('trend-select');
    const prior = select.value;
    select.replaceChildren(...sorted.map(([key, record]) => {
        const option = element('option', seriesLabel(record));
        option.value = key;
        return option;
    }));
    if (series.has(prior)) {
        select.value = prior;
    } else {
        const preferred = sorted.find(([, record]) =>
            record.points.filter(point => point.result.number !== null && !point.result.comparator).length > 1);
        if (preferred) select.value = preferred[0];
    }
}

function seriesLabel(record) {
    return record.unit ? record.name + ' · ' + record.unit : record.name;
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
        const link = element('button', result.name, 'test-link');
        link.type = 'button';
        link.addEventListener('click', () => {
            find('trend-select').value = testKey(result);
            renderTrend();
            find('trends').scrollIntoView();
            find('trend-select').focus({ preventScroll: true });
        });
        name.append(link, element('small', result.panel));
        row.append(name, element('td', resultText(result)),
            element('td', result.reference || '—'), flagCell(result.flag), element('td', result.page));
        body.append(row);
    }
}

function renderTrend() {
    const selection = series.get(find('trend-select').value);
    if (!selection) return;
    const body = find('trend-body');
    body.replaceChildren(...selection.points.map(point => {
        const row = element('tr');
        row.append(element('td', formatDate(point.date)), element('td', resultText(point.result)),
            element('td', point.result.reference || '—'), flagCell(point.result.flag));
        return row;
    }));
    const points = selection.points.filter(point => point.result.number !== null && !point.result.comparator);
    find('trend-summary').textContent = selection.points.length === 1
        ? '1 measurement'
        : selection.points.length + ' measurements';
    const canvas = find('trend-chart');
    canvas.hidden = !points.length;
    const omitted = selection.points.length - points.length;
    find('chart-note').textContent = !points.length
        ? 'This test has text or threshold results. See the values in the table.'
        : omitted ? 'The chart shows exact numeric results. The table includes text and threshold results.' : '';
    if (points.length) drawChart(canvas, points);
}

function drawChart(canvas, descendingPoints) {
    const points = [...descendingPoints].reverse();
    const ctx = canvas.getContext('2d');
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 100) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.scale(dpr, dpr);
    ctx.font = '12px Arial';
    const values = points.map(point => point.result.number);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const padding = Math.max((high - low) * .15, Math.abs(high || 1) * .035);
    const min = low - padding;
    const max = high + padding;
    const y = (value) => 14 + (max - value) / (max - min) * (height - 47);
    const numberFormat = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });
    const gridValues = [min, min + (max - min) / 3, max - (max - min) / 3, max];
    const startX = Math.max(...gridValues.map(value => ctx.measureText(numberFormat.format(value)).width)) + 13;
    const endX = width - 20;
    const startDate = Date.parse(points[0].date);
    const endDate = Date.parse(points.at(-1).date);
    const x = (date) => endDate === startDate ? (startX + endX) / 2
        : startX + (Date.parse(date) - startDate) / (endDate - startDate) * (endX - startX);
    ctx.strokeStyle = '#354448';
    ctx.fillStyle = '#a4b1b0';
    for (const value of gridValues) {
        const lineY = y(value);
        ctx.beginPath();
        ctx.moveTo(startX, lineY);
        ctx.lineTo(endX, lineY);
        ctx.stroke();
        ctx.fillText(numberFormat.format(value), 0, lineY + 4);
    }
    ctx.strokeStyle = '#20cee2';
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((point, index) => {
        const pointX = x(point.date);
        const pointY = y(point.result.number);
        if (index === 0) ctx.moveTo(pointX, pointY);
        else ctx.lineTo(pointX, pointY);
    });
    ctx.stroke();
    for (const point of points) {
        ctx.beginPath();
        ctx.fillStyle = point.result.flag ? '#ffd341' : '#20cee2';
        ctx.arc(x(point.date), y(point.result.number), 4, 0, 2 * Math.PI);
        ctx.fill();
    }
    ctx.fillStyle = '#a4b1b0';
    ctx.textAlign = 'center';
    const labels = endDate === startDate ? [points[0].date] : [points[0].date, points.at(-1).date];
    for (const date of labels) {
        const text = formatDate(date);
        const halfWidth = ctx.measureText(text).width / 2;
        ctx.fillText(text, Math.min(width - halfWidth, Math.max(halfWidth, x(date))), height - 10);
    }
}

async function loadReports(selectedId) {
    const response = await fetch('/api/reports');
    if (response.status === 401) {
        location.assign('/Login');
        return;
    }
    if (!response.ok) throw new Error('The lab workspace could not load its reports.');
    reports = await response.json();
    const latest = reports[0];
    find('report-count').textContent = reports.length;
    find('latest-date').textContent = latest ? formatDate(latest.collected) : '—';
    find('latest-flags').textContent = latest ? latest.results.filter(result => result.flag).length : '—';
    find('reports-state').hidden = !!latest;
    find('reports-content').hidden = !latest;
    find('trend-state').hidden = !!latest;
    find('trend-content').hidden = !latest;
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
    buildSeries();
    renderTrend();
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
find('trend-select').addEventListener('change', renderTrend);
window.addEventListener('resize', renderTrend);
loadReports().catch(error => { find('reports-state').textContent = error.message; });
