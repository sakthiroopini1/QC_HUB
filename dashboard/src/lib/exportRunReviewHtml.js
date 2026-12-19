import { TRIAGE_GROUPS } from './runReviewBuilder.js';

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function badgeClass(group) {
  switch (group) {
    case 'Check First (High Impact)':
      return 'b0';
    case 'Needs Developer Fix':
      return 'b1';
    case 'Test Needs Update':
      return 'b2';
    case 'Confirm Expected Rule':
      return 'b3';
    default:
      return 'b4';
  }
}

/**
 * Generates a 100% self-contained, CSP-hardened offline HTML Quality Summary
 * styled in QC Hub's default palette (#FAF9F0, #FFFFFF, #F5C400, #111827).
 */
export function generateStandaloneRunReviewHtml(model) {
  if (!model) return '';

  const m = model.metrics;
  const t = model.totals;
  const hasAudit = Boolean(model.screenAudit && model.screenAudit.screens.length > 0);

  const priorityCardsHtml =
    model.priorities.length > 0
      ? `<div class="cols">${model.priorities
          .map(
            (p) =>
              `<article><div class="kicker">${escapeHtml(p.kicker)}</div><h3>${escapeHtml(
                p.title
              )}</h3><p>${escapeHtml(p.body)}</p><p><strong>What to do:</strong> ${escapeHtml(
                p.action
              )}</p></article>`
          )
          .join('')}</div>`
      : `<p class="mute">No high-priority issues in this run.</p>`;

  const alertHtml =
    model.alertTitle || model.alertBody
      ? `<div class="alert"><strong>${escapeHtml(
          model.alertTitle || 'Important Notice'
        )}</strong>${escapeHtml(model.alertBody)}</div>`
      : '';

  const distRowsHtml = model.moduleBreakdown
    .map(
      (row) =>
        `<tr><th>${escapeHtml(row.module)}</th><td>${row.total.toLocaleString()}</td><td class="${
          row.failed > 0 ? 'bar' : ''
        }">${
          row.failed > 0
            ? `<span style="--pct:${row.failPct.toFixed(4)}"></span><b>${row.failed}</b>`
            : '0'
        }</td><td>${row.failedWithAnn}</td><td>${row.failedWithoutAnn}</td><td>${
          row.extraAnn
        }</td></tr>`
    )
    .join('');

  const caseRowsHtml = model.cases
    .map(
      (c) =>
        `<tr data-group="${escapeHtml(c.group)}" data-module="${escapeHtml(
          c.moduleName
        )}" data-kind="${escapeHtml(c.kind)}"><td><b>${escapeHtml(
          c.moduleName
        )}</b><small>${escapeHtml(c.testCode)} · ${escapeHtml(c.testType || 'Functional')} · ${escapeHtml(
          c.priority || 'Medium'
        )}</small></td><td><b>${escapeHtml(
          c.scenario || c.title
        )}</b><small><strong>Preconditions:</strong> ${escapeHtml(
          c.preconditions || '—'
        )}</small><small style="white-space:pre-line"><strong>Steps:</strong> ${escapeHtml(
          c.testSteps || '—'
        )}</small><small><strong>Expected Result:</strong> ${escapeHtml(
          c.expectedResult
        )}</small></td><td><span class="badge ${badgeClass(
          c.group
        )}">${escapeHtml(c.group)}</span><div><strong>Actual Result:</strong> ${escapeHtml(
          c.actualResult || c.whatHappened
        )}</div><div style="margin-top:6px"><strong>What to do:</strong> ${escapeHtml(
          c.whatToDo
        )}</div></td></tr>`
    )
    .join('');

  const auditSectionHtml = hasAudit
    ? `<section id="speed">
  <div class="kicker">04 &nbsp; / &nbsp; Page Speed &amp; Screen Health (${escapeHtml(
    model.screenAudit.auditDate
  )})</div>
  <h2>${model.screenAudit.slowCount} of ${model.screenAudit.totalScreens} screens loaded slower than 3 seconds</h2>
  <p>Typical screen load time was <strong>${escapeHtml(
    model.screenAudit.medianLoadSec
  )} s</strong> (slowest 5% took <strong>${escapeHtml(model.screenAudit.p95LoadSec)} s</strong>).${
        model.screenAudit.slowestScreen
          ? ` ${escapeHtml(model.screenAudit.slowestScreen.screenName)} was slowest at <strong>${model.screenAudit.slowestScreen.loadSec.toFixed(
              2
            )} s</strong>.`
          : ''
      }</p>
  <div class="cols">
    <article><h3>${model.screenAudit.failedReqScreensCount} screens had broken image/data loads</h3><p>Fixing missing image or background requests on these screens will speed up loading and prevent errors.</p></article>
    <article><h3>Average Visual &amp; Usability Score: ${escapeHtml(
      model.screenAudit.avgUxScore
    )}%</h3><p>Overall layout, alignment, spacing, text clarity, and accessibility score across ${
        model.screenAudit.totalScreens
      } screens.</p></article>
    <article><h3>${model.screenAudit.totalUiFindings} visual &amp; usability notes</h3><p>${
        model.screenAudit.criticalUiFindings
      } critical and ${
        model.screenAudit.highUiFindings
      } high-priority layout or usability improvements were spotted.</p></article>
  </div>
  <div class="tools">
    <input type="search" id="screen" aria-label="Find screen" placeholder="Search screen, area, or category">
    <select id="speedfilter" aria-label="Filter screens">
      <option value="">All screens</option>
      <option value="slow">Slower than 3 seconds</option>
      <option value="critical">High-priority visual issues</option>
    </select>
    <button type="button" id="clearperf">Reset</button>
  </div>
  <div class="result" id="screencount" aria-live="polite">${
    model.screenAudit.totalScreens
  } screens</div>
  <div class="grid scroll" tabindex="0" aria-label="Screen health">
    <table>
      <colgroup><col style="width:28%"><col style="width:14%"><col style="width:12%"><col style="width:14%"><col style="width:32%"></colgroup>
      <thead><tr><th>Screen</th><th>Page Load Speed</th><th>First Display</th><th>Speed Alerts</th><th>Visual &amp; Usability Checks</th></tr></thead>
      <tbody>${model.screenAudit.screens
        .map(
          (s) =>
            `<tr data-slow="${s.isSlow ? '1' : '0'}" data-critical="${
              s.hasCriticalUi ? '1' : '0'
            }"><td><b>${escapeHtml(s.screenName)}</b><small>${escapeHtml(
              s.moduleName
            )}</small></td><td class="${
              s.isSlow ? 'hot' : ''
            }">${s.loadSec.toFixed(2)} s</td><td>${s.fcpSec.toFixed(2)} s</td><td>${
              s.perfFlags
            }</td><td><b>${s.findingsCount} notes</b> · ${
              s.highOrCritCount
            } high priority<small>${escapeHtml(s.catSummary)}</small></td></tr>`
        )
        .join('')}</tbody>
    </table>
  </div>
</section>`
    : '';

  const checklistHtml = model.checklist
    .map(
      (item) =>
        `<li><strong>${escapeHtml(item.title)}</strong> ${escapeHtml(item.body)}</li>`
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(model.footerMeta.project)} | Quality Summary</title>
<style>
*{box-sizing:border-box}
html{scroll-behavior:smooth;scroll-padding-top:72px}
body{margin:0;background:#FAF9F0;color:#111827;font:15px/1.55 "Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
h1,h2,h3{font-family:"Plus Jakarta Sans","Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0 0 12px;color:#111827}
p{margin:0 0 12px}
h1{font-size:clamp(28px,3.6vw,40px);line-height:1.15;letter-spacing:-.03em}
h2{font-size:24px;line-height:1.25;letter-spacing:-.02em}
h3{font-size:16px;line-height:1.35}
strong{font-weight:600}
main,.inner{max-width:1160px;margin:auto;padding:0 28px}
header{background:#FFFFFF;border-bottom:1px solid #EAECEF;border-top:4px solid #F5C400}
header .inner{padding-block:32px 28px}
header p{color:#4B5563;max-width:820px;font-size:15px}
.kicker{font-size:11px;text-transform:uppercase;letter-spacing:.12em;font-weight:700;color:#B45309;margin-bottom:8px}
nav{background:#FFFFFF;position:sticky;top:0;z-index:4;border-bottom:1px solid #EAECEF;box-shadow:0 2px 4px rgba(17,24,39,0.03)}
nav .inner{display:flex;gap:24px;overflow:auto;white-space:nowrap}
nav a{padding:14px 0;color:#4B5563;font-size:13px;text-decoration:none;font-weight:600;border-bottom:2px solid transparent}
nav a:hover,nav a:focus{color:#111827;border-bottom-color:#F5C400}
section{margin:28px 0 32px;scroll-margin-top:68px}
.box,article{background:#FFFFFF;border:1px solid #EAECEF;border-radius:14px;padding:22px;box-shadow:0 1px 3px rgba(17,24,39,0.03)}
.metrics{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-top:22px;font-variant-numeric:tabular-nums}
.metrics div{border-top:2px solid #EAECEF;padding:12px 0 0;color:#6B7280;font-size:12px}
.metrics b{display:block;font-family:"Plus Jakarta Sans",sans-serif;font-size:30px;color:#111827;line-height:1.25;letter-spacing:-.02em}
.metrics .pass{color:#15803D}
.metrics .fail{color:#DC2626}
.cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin:14px 0 22px}
.cols article p:last-child,section>p:last-child{margin-bottom:0}
article p{font-size:14px;color:#4B5563}
.alert{border-left:4px solid #DC2626;background:#FEF2F2;padding:16px 20px;border-radius:0 10px 10px 0;color:#7F1D1D;margin-bottom:24px}
.alert strong{display:block;font-size:15px;margin-bottom:4px;color:#991B1B}
.mute,small,footer{color:#6B7280}
.mute{font-size:13px}
small{display:block;font-size:12px;margin-top:4px;overflow-wrap:anywhere}
.grid{overflow:auto;border:1px solid #EAECEF;border-radius:12px;background:#FFFFFF;margin:14px 0}
table{border-collapse:separate;border-spacing:0;width:100%;font-variant-numeric:tabular-nums;min-width:720px;text-align:left;font-size:14px}
th,td{border-bottom:1px solid #EAECEF;vertical-align:top;padding:12px 15px}
thead th{overflow-wrap:anywhere;position:sticky;top:0;background:#FEFCE8;z-index:2;color:#111827;font-size:11px;text-transform:uppercase;letter-spacing:.05em;border-bottom:1px solid #E5E7EB;vertical-align:middle}
tbody tr:last-child>*{border:0}
tbody tr:hover{background:#FAF9F0}
tfoot td{font-weight:700;background:#F3F4F6}
#dist td,#dist th{vertical-align:middle;text-align:right;padding:10px 16px}
#dist th:first-child,#dist td:first-child{text-align:left}
#dist .bar{position:relative;width:18%}
.bar span{position:absolute;height:7px;top:calc(50% - 3px);background:#DC2626;left:16px;width:calc((100% - 62px) * var(--pct));border-radius:3px}
.bar b{color:#DC2626}
.tools{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:16px}
input,select,button{font:inherit;font-size:13px;color:#111827;background:#FFFFFF;border:1px solid #D1D5DB;border-radius:8px;padding:9px 12px;max-width:100%;min-height:38px}
input{flex:1;min-width:180px}
button{cursor:pointer;background:#F5C400;color:#111827;border-color:#EAB308;font-weight:600}
button:hover{background:#EAB308}
.badge{font-size:11px;font-weight:700;display:inline-block;border-radius:9999px;margin-bottom:6px;padding:2px 9px}
.b0{background:#FEF2F2;color:#DC2626;border:1px solid #FECACA}
.b1{background:#FEFCE8;color:#92400E;border:1px solid #FDE68A}
.b2{background:#EFF6FF;color:#1D4ED8;border:1px solid #BFDBFE}
.b3{background:#FFFBEB;color:#B45309;border:1px solid #FCD34D}
.b4{background:#F3F4F6;color:#4B5563;border:1px solid #E5E7EB}
.scroll{max-height:72vh}
.scroll table{table-layout:fixed}
.hot{color:#DC2626;font-weight:700}
.result{font-size:13px;font-weight:600;color:#111827;margin:12px 0 -4px}
.steps{padding-left:20px}
.steps li{margin:10px 0;color:#4B5563}
.steps li strong{color:#111827}
.steps li::marker{font-weight:700;color:#B45309}
footer{border-top:1px solid #EAECEF;padding:20px 0 40px;font-size:12px}
summary{font-weight:600;cursor:pointer;color:#111827}
details[open] summary{margin-bottom:10px}
details{margin:16px 0}
@media(max-width:760px){.inner,main{padding-inline:16px}.metrics{grid-template-columns:repeat(2,1fr)}.cols{grid-template-columns:1fr}table{min-width:0}}
@media print{nav,.tools,button{display:none!important}body{background:#FFF;font-size:11px}main,.inner{padding:0}.scroll,.grid{max-height:none;overflow:visible}tr,article{break-inside:avoid}thead th{position:static}#cases,#speed{break-before:page}}
</style>
</head>
<body>
<header>
  <div class="inner">
    <div class="kicker">${escapeHtml(model.kicker)}</div>
    <h1>${escapeHtml(model.headline)}</h1>
    <p>${escapeHtml(model.summary)}</p>
    <div class="metrics">
      <div><b>${m.total.toLocaleString()}</b>Total checks</div>
      <div><b class="pass">${m.passed.toLocaleString()}</b>Passed</div>
      <div><b class="fail">${m.failed.toLocaleString()}</b>Needs attention</div>
      <div><b>${m.skipped + m.blocked}</b>Not run</div>
      <div><b>${escapeHtml(m.passRatePct)}%</b>Pass rate (${m.executed.toLocaleString()} run)</div>
    </div>
  </div>
</header>
<nav>
  <div class="inner">
    <a href="#review">Top Priorities</a>
    <a href="#results">Summary by Area</a>
    <a href="#cases">Issue Details</a>
    ${hasAudit ? '<a href="#speed">Screen Speed</a>' : ''}
    <a href="#checks">Action Plan</a>
  </div>
</nav>
<main>
<section id="review">
  ${alertHtml}
  <div class="kicker">01 &nbsp; / &nbsp; Top Priorities</div>
  <h2>Start with these top issues</h2>
  ${priorityCardsHtml}
</section>
<section id="results">
  <div class="kicker">02 &nbsp; / &nbsp; Summary by Area</div>
  <h2>Results across all modules</h2>
  <p><strong>${t.failedWithoutAnn}</strong> new items to review, <strong>${
    t.failedWithAnn
  }</strong> already-noted issues, and <strong>${
    t.extraAnn
  }</strong> passing checks with a tracking note.</p>
  <div class="grid">
    <table id="dist">
      <thead><tr><th>Area / Module</th><th>Total checks</th><th>Failed</th><th>Already noted</th><th>New to review</th><th>Passed with note</th></tr></thead>
      <tbody>${distRowsHtml}</tbody>
      <tfoot><tr><td>Total</td><td>${m.total.toLocaleString()}</td><td>${
    m.failed
  }</td><td>${t.failedWithAnn}</td><td>${t.failedWithoutAnn}</td><td>${
    t.extraAnn
  }</td></tr></tfoot>
    </table>
  </div>
  <details class="box">
    <summary>How these results are grouped</summary>
    <p>${escapeHtml(model.reconciliationNote)}</p>
  </details>
</section>
<section id="cases">
  <div class="kicker">03 &nbsp; / &nbsp; Issue-by-Issue Review</div>
  <h2>What happened &amp; what to do next</h2>
  <p>Showing <strong>${t.totalEntries}</strong> items: <strong>${
    model.groupCounts['Check First (High Impact)'] || 0
  }</strong> high-impact, ${model.groupCounts['Needs Developer Fix'] || 0} for developers to fix, ${
    model.groupCounts['Test Needs Update'] || 0
  } test updates for QC, and ${
    model.groupCounts['Confirm Expected Rule'] || 0
  } product rules to confirm.</p>
  <div class="tools">
    <input id="query" type="search" aria-label="Search issues" placeholder="Search screen, module, or description">
    <select id="mod" aria-label="Filter area"><option value="">All areas</option></select>
    <select id="action" aria-label="Filter next step">
      <option value="">All categories</option>
      ${TRIAGE_GROUPS.map((g) => `<option>${escapeHtml(g)}</option>`).join('')}
    </select>
    <select id="match" aria-label="Filter status">
      <option value="">All ${t.totalEntries} items</option>
      <option value="failed">All ${m.failed} failed checks</option>
      <option value="triage">${t.failedWithoutAnn} new to review</option>
      <option value="both">${t.failedWithAnn} already noted</option>
      <option value="extra">${t.extraAnn} passed with note</option>
    </select>
    <button type="button" id="clear">Reset</button>
  </div>
  <div class="result" id="casecount" aria-live="polite">${t.totalEntries} items</div>
  <div class="grid scroll" tabindex="0" aria-label="Issue details">
    <table>
      <colgroup><col style="width:18%"><col style="width:32%"><col style="width:50%"></colgroup>
      <thead><tr><th>Area &amp; ID</th><th>Screen &amp; Expected Behavior</th><th>What Happened &amp; Next Step</th></tr></thead>
      <tbody>${caseRowsHtml}</tbody>
    </table>
  </div>
</section>
${auditSectionHtml}
<section id="checks" class="box">
  <div class="kicker">05 &nbsp; / &nbsp; Recommended Next Steps</div>
  <h2>Action plan before the next release</h2>
  <ol class="steps">${checklistHtml}</ol>
</section>
<footer>
  <p><strong>Run Details</strong> &nbsp; Product: ${escapeHtml(
    model.footerMeta.project
  )} · Environment: ${escapeHtml(model.footerMeta.environment)} · Version: ${escapeHtml(
    model.footerMeta.buildVersion
  )} · Date: ${escapeHtml(model.footerMeta.executedAt)}</p>
</footer>
</main>
<script>
const $=s=>document.getElementById(s);
const cases=[...document.querySelectorAll('#cases tbody tr')];
const screens=[...document.querySelectorAll('#speed tbody tr')];
for(const m of [...new Set(cases.map(r=>r.dataset.module))].sort())$('mod').add(new Option(m,m));
function refresh(){
  const q=$('query').value.trim().toLowerCase(),m=$('mod').value,a=$('action').value,k=$('match').value;
  let shown=0;
  for(const r of cases){
    const d=r.dataset;
    r.hidden=!((!m||m===d.module)&&(!a||a===d.group)&&(!k||(k==='failed'?d.kind!=='extra':d.kind===k))&&r.textContent.toLowerCase().includes(q));
    if(!r.hidden)shown++;
  }
  $('casecount').textContent=shown?shown+' of '+cases.length+' items':'No matching items. Reset filters to see all.';
}
function bench(){
  if(!$('screen'))return;
  const q=$('screen').value.trim().toLowerCase(),f=$('speedfilter').value;
  let c=0;
  for(const r of screens){
    r.hidden=!(r.textContent.toLowerCase().includes(q)&&(!f||r.dataset[f]==='1'));
    if(!r.hidden)c++;
  }
  $('screencount').textContent=c?c+' of '+screens.length+' screens':'No matching screens. Reset filters to see all.';
}
['query','mod','action','match'].forEach(k=>{if($(k))$(k).oninput=refresh;});
if($('clear'))$('clear').onclick=()=>{['query','mod','action','match'].forEach(k=>{$(k).value='';});refresh();};
if($('screen'))$('screen').oninput=bench;
if($('speedfilter'))$('speedfilter').oninput=bench;
if($('clearperf'))$('clearperf').onclick=()=>{$('screen').value='';$('speedfilter').value='';bench();};
refresh();bench();
</script>
</body>
</html>`;
}
