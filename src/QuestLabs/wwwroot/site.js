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

function readReferenceRange(text) {
    const normalized = text.trim().replace(/([<>])\s*(?:or\s*)?=/gi, '$1=')
        .replaceAll('≤', '<=').replaceAll('≥', '>=').replaceAll('−', '-');
    const interval = /^(-?\d+(?:\.\d+)?)\s*[-–—]\s*(-?\d+(?:\.\d+)?)$/.exec(normalized);
    if (interval) {
        const min = Number(interval[1]);
        const max = Number(interval[2]);
        return Number.isFinite(min) && Number.isFinite(max) && min < max ? { min, max } : null;
    }
    const limit = /^(<=?|>=?)\s*(-?\d+(?:\.\d+)?)$/.exec(normalized);
    if (!limit || !Number.isFinite(Number(limit[2]))) return null;
    const [ , op, value ] = limit;
    return op.startsWith('>') ? { min: Number(value), minExclusive: op === '>' }
        : { max: Number(value), maxExclusive: op === '<' };
}

function buildSeries() {
    const series = new Map();
    for (const report of reports) {
        for (const result of report.results) {
            const key = testKey(result);
            if (!series.has(key)) {
                series.set(key, { name: result.name, unit: result.unit, points: [] });
            }
            series.get(key).points.push({
                date: report.collected, result, report, range: readReferenceRange(result.reference)
            });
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

const deltaFormatter = new Intl.NumberFormat(undefined, {
    signDisplay: 'exceptZero', maximumSignificantDigits: 8
});

function pointDetails(point, previous) {
    const { report, result } = point;
    const details = element('dl');
    const add = (label, value) => details.append(element('dt', label), element('dd', value));
    add('Quest reference range', result.reference || 'Not listed');
    add('Quest flag', result.flag ? flagLabels[result.flag] || result.flag : 'No flag');
    if (report.fasting !== 'Unspecified') add('Fasting', report.fasting);
    if (previous) {
        const delta = result.number - previous.result.number;
        add('Previous result', resultText(previous.result) + ' · ' + formatDate(previous.date));
        add('Change', deltaFormatter.format(delta) + (result.unit ? ' ' + result.unit : ''));
    }

    const related = report.results.filter(other => other.panel === result.panel && other.name !== result.name)
        .sort((a, b) => Number(Boolean(b.flag)) - Number(Boolean(a.flag)))
        .slice(0, 4);
    const content = [element('strong', resultText(result), 'point-value'),
        element('p', formatDate(point.date) + ' · ' + result.panel, 'point-meta'), details];
    if (related.length) {
        const list = element('ul', undefined, 'related-results');
        for (const other of related) {
            const item = element('li');
            const flag = other.flag ? ' · ' + (flagLabels[other.flag] || other.flag) : '';
            item.append(element('span', other.name), element('span', resultText(other) + flag));
            list.append(item);
        }
        content.push(element('p', 'Other results in this panel', 'related-heading'), list);
    }
    return content;
}

function createTrendTooltip() {
    const tip = element('div', undefined, 'trend-tooltip panel');
    tip.id = 'trend-point-tooltip';
    tip.setAttribute('popover', 'manual');
    tip.setAttribute('role', 'tooltip');
    document.body.append(tip);
    let active;
    let pinned = false;
    let dismissal;

    function cancelDismissal() {
        clearTimeout(dismissal);
    }

    function hide() {
        cancelDismissal();
        if (!active) return;
        active.removeAttribute('aria-describedby');
        active = undefined;
        pinned = false;
        tip.hidePopover();
    }

    function position() {
        if (!active) return;
        const point = active.getBoundingClientRect();
        const plot = active.closest('.trend-plot').getBoundingClientRect();
        if (point.bottom < 0 || point.top > innerHeight || point.right < plot.left || point.left > plot.right) {
            hide();
            return;
        }
        const { width, height } = tip.getBoundingClientRect();
        const left = Math.min(innerWidth - width - 8, Math.max(8, point.x + point.width / 2 - width / 2));
        const idealTop = point.bottom + height + 6 <= innerHeight - 8 ? point.bottom + 6 : point.top - height - 6;
        tip.style.left = left + 'px';
        tip.style.top = Math.max(8, idealTop) + 'px';
    }

    function show(button, getContent, pin = false) {
        cancelDismissal();
        if (active !== button) {
            active?.removeAttribute('aria-describedby');
            active = button;
            pinned = false;
            tip.replaceChildren(...getContent());
            button.setAttribute('aria-describedby', tip.id);
            if (!tip.matches(':popover-open')) tip.showPopover();
        }
        if (pin) pinned = true;
        position();
    }

    function dismiss(button) {
        cancelDismissal();
        if (button && active === button && !pinned && !button.matches(':focus-visible'))
            dismissal = setTimeout(hide, 160);
    }

    tip.addEventListener('pointerenter', cancelDismissal);
    tip.addEventListener('pointerleave', () => dismiss(active));
    document.addEventListener('pointerdown', event => {
        if (active && !active.contains(event.target) && !tip.contains(event.target)) hide();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && active) {
            hide();
            event.preventDefault();
        }
    });
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);

    return (button, getContent) => {
        button.addEventListener('pointerenter', event => {
            if (event.pointerType !== 'touch') show(button, getContent);
        });
        button.addEventListener('pointerleave', () => dismiss(button));
        button.addEventListener('focus', () => {
            if (button.matches(':focus-visible')) show(button, getContent);
        });
        button.addEventListener('blur', () => {
            if (active === button) hide();
        });
        button.addEventListener('click', () => {
            if (active === button && pinned) hide();
            else show(button, getContent, true);
        });
    };
}

function addChartPoints(surface, canvas, points, bindTooltip) {
    const buttons = [];
    let previousExact;
    let priorDate;
    let comparison;
    for (const [index, point] of points.entries()) {
        if (point.date !== priorDate) {
            priorDate = point.date;
            comparison = previousExact;
        }
        const exact = point.result.number !== null && !point.result.comparator;
        const previous = exact ? comparison : undefined;
        if (exact) previousExact = point;
        const button = element('button', undefined, 'trend-point');
        button.type = 'button';
        button.tabIndex = index === points.length - 1 ? 0 : -1;
        button.setAttribute('aria-label', describePoint(point));
        button.addEventListener('focus', () => {
            for (const candidate of buttons) candidate.tabIndex = candidate === button ? 0 : -1;
        });
        button.addEventListener('keydown', event => {
            const directions = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: points.length - 1 };
            if (!Object.hasOwn(directions, event.key)) return;
            event.preventDefault();
            buttons[Math.max(0, Math.min(points.length - 1, directions[event.key]))].focus();
        });
        bindTooltip(button, () => pointDetails(point, previous));
        buttons.push(button);
        surface.append(button);
    }
    return () => {
        for (const [index, marker] of drawChart(canvas, points).entries()) {
            buttons[index].style.left = marker.x + 'px';
            buttons[index].style.top = marker.y + 'px';
        }
    };
}

function addPanelInfo(heading, record) {
    const button = element('button', 'ⓘ', 'trend-info');
    button.type = 'button';
    button.setAttribute('aria-label', 'Panel information for ' + record.name);
    button.setAttribute('aria-haspopup', 'dialog');
    const panels = new Map(record.points.map(({ result }) => [
        result.panel.toUpperCase(), result.panel
    ]));
    button.addEventListener('click', () => {
        const dialog = find('panel-info');
        find('panel-info-heading').textContent = record.name;
        const details = find('panel-info-details');
        details.replaceChildren();
        for (const [key, label] of panels) {
            const known = Object.hasOwn(questPanels, key) ? questPanels[key] : null;
            const [name, description, source] = known ?? [
                label,
                'Use the Quest Test Directory to look up the description for this report label.',
                'https://testdirectory.questdiagnostics.com/test-detail'
            ];
            const section = element('section');
            const link = element('a', 'View on Quest Diagnostics');
            link.href = source;
            link.target = '_blank';
            link.rel = 'noopener';
            section.append(element('h3', name), element('p', description), link);
            details.append(section);
        }
        dialog.showModal();
    });
    heading.append(button);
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
    find('range-legend').hidden = !entries.some(([, record]) => record.points.some(point => point.range));
    const bindTooltip = createTrendTooltip();
    const redraw = new Map();
    const observer = new ResizeObserver(items => items.forEach(item => redraw.get(item.target)()));
    for (const [key, record] of entries) {
        const card = element('section', undefined, 'panel trend-card');
        card.id = chartId(key);
        card.tabIndex = -1;
        const title = element('h2', record.name);
        if (record.unit) title.append(element('span', ' ' + record.unit));
        const heading = element('div', undefined, 'trend-heading');
        heading.append(title);
        addPanelInfo(heading, record);
        const canvas = element('canvas');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', record.name + ' with collection dates on the horizontal axis. ' +
            record.points.map(point => describePoint(point) +
                (point.range ? ' · Reference range ' + point.result.reference : '')).join('; '));
        const reading = element('p', describePoint(record.points[0]), 'trend-reading');
        reading.setAttribute('aria-hidden', 'true');
        const plot = element('div', undefined, 'trend-plot');
        const surface = element('div', undefined, 'trend-surface');
        surface.append(canvas);
        plot.append(surface);
        card.append(heading, plot, reading);
        charts.append(card);

        const points = [...record.points].reverse();
        surface.style.minWidth = (100 + 25 * points.length) + 'px';
        redraw.set(canvas, addChartPoints(surface, canvas, points, bindTooltip));
        observer.observe(canvas);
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

    const values = points.flatMap(({ result, range }) =>
        [result.number, range?.min, range?.max].filter(Number.isFinite));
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

    for (const [index, marker] of positions.entries()) {
        const range = marker.point.range;
        if (!range) continue;
        const left = index === 0 ? startX : (positions[index - 1].x + marker.x) / 2;
        const right = index === positions.length - 1 ? endX : (marker.x + positions[index + 1].x) / 2;
        const top = numericY(range.max ?? max);
        const bottom = numericY(range.min ?? min);
        ctx.fillStyle = 'rgba(135, 210, 163, .23)';
        ctx.fillRect(left, top, right - left, bottom - top);
        ctx.save();
        ctx.strokeStyle = '#79ad8a';
        for (const [limit, y, exclusive] of [[range.max, top, range.maxExclusive], [range.min, bottom, range.minExclusive]]) {
            if (limit === undefined) continue;
            ctx.setLineDash(exclusive ? [3, 3] : []);
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.stroke();
        }
        ctx.restore();
    }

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
