import { readFileSync, writeFileSync } from "node:fs";
import { summary } from "./evaluate.mjs";
const local = (name) => new URL(name, import.meta.url);
const reports = Object.fromEntries(
  ["mixed", "1", "2", "3", "4", "5", "text"].map((k) => [
    k,
    summary.parse(
      JSON.parse(readFileSync(local("results/" + k + ".json"), "utf8")),
    ),
  ]),
);
const audit = JSON.parse(readFileSync(local("results/audit.json"), "utf8"));
for (const row of Object.values(audit)) summary.parse(row.validation);
// HTML parsers recognize closing script tags even inside JSON strings.
const inlineJSON = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Growth Agent · Historical benchmarks</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:960px;padding:40px 5%;background:#f8f7f2;color:#162e34;font:16px/1.5 system-ui}header{font:600 12px monospace;letter-spacing:2px;border-bottom:1px solid;padding-bottom:16px}h1{font-size:clamp(32px,5vw,52px);letter-spacing:-.05em;line-height:1.06;margin:30px 0 12px}p{margin:12px 0 20px}section{border:1px solid #c9d2cd;border-radius:18px;background:white;padding:24px}label,small{font-size:14px}select{padding:9px;border:1px solid #b1bcb9;border-radius:8px;font:inherit;background:#fff;color:inherit;margin:0 8px 8px 0}label{display:inline-grid;gap:4px}#chart{margin:18px 0}.row{display:grid;grid-template-columns:150px 1fr 78px;gap:12px;align-items:center;padding:9px 0;font-size:15px}.row strong{text-align:right;font-variant-numeric:tabular-nums}.track{background:#eff2f1;border-radius:5px}.fill{background:#267770;height:19px;border-radius:5px}.agent{background:#c3532f}.uncapped{background:#7561c2}aside{border-left:4px solid #c3532f;padding-left:16px;margin:24px 0}a{color:#12665c}summary{cursor:pointer;font-weight:650}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:8px 2px;border-bottom:1px solid #ccc}footer{font-size:14px;margin:22px 0} @media(max-width:560px){.row{grid-template-columns:100px 1fr 58px;font-size:13px;gap:5px}section{padding:14px}body{padding:24px 4%}select{max-width:100%}}
</style>
<header>GROWTH AGENT &nbsp; / &nbsp; HISTORICAL BENCHMARKS</header>
<h1>Which post grows next?</h1>
<p>Each rule chooses one post from the same group. We then reveal the outcomes. These tests measure attention to existing posts, not the conversions a new campaign would earn.</p>
<section>
<label>Sample<select id="sample"><option value="mixed">X · Ages 1–5 hours</option>${[1, 2, 3, 4, 5].map((h) => '<option value="' + h + '">X · Age ' + h + "h</option>").join("")}<option value="text">ChatGPT · Text only</option></select></label>
<label>Scope<select id="scopeSelect"><option value="all">Full archive</option><option value="validation">Validation subset</option></select></label>
<label>Ranking metric<select id="metric"><option value="bestSharePct">Share of best engagement</option><option value="winnerPct">Picked the winner</option><option value="avgGain">Mean engagement</option></select></label>
<p id="scope"></p><strong id="record"></strong><div id="chart" aria-live="polite"></div><small id="definition"></small>
<aside id="finding"></aside>
<details><summary>Paired comparisons and uncertainty</summary>
<p>Revised agent minus each rule in percentage points of the best engagement captured. Intervals use 2,000 paired resamples of groups. They omit dataset bias and dependence between groups.</p>
<table><thead><tr><th>Comparison</th><th>Gap</th><th>95% interval</th></tr></thead><tbody id="gaps"></tbody></table></details></section>
<footer><strong>What’s missing</strong><p id="limits"></p>
Sources &nbsp; <a href="https://doi.org/10.7910/DVN/K0RQTM">Slaughter et al. · Harvard Dataverse</a> &nbsp; · &nbsp; <a href="https://huggingface.co/datasets/deberain/ChatGPT-Tweets">ChatGPT-Tweets</a> &nbsp; · &nbsp; <a href="README.md">Method and reproduction</a></footer>
<script>
const data=${inlineJSON(reports)}
const audit=${inlineJSON(audit)}
const $=id=>document.getElementById(id)
const labels={agent:'Revised agent',original:'Original agent',uncapped:'Uncapped trial',velocity:'Raw velocity',likes:'Current likes',keywords:'Keywords',random:'Random'}
function render(){
 const key=$('sample').value,subset=$('scopeSelect').value==='validation',a=audit[key]
 const d=subset?a.validation:data[key],text=d.kind==='text',k=$('metric').value
 const scores=Object.values(audit).flatMap(r=>subset?r.validationChecks:r.allChecks)
 $('record').textContent=scores.filter(x=>x.passed).length+' / '+scores.length+' point-estimate wins across seven samples'
 const rows=Object.entries(d.methods)
 const max=k==='avgGain'?Math.max(...rows.map(([,v])=>v[k])):100
 $('scope').textContent=text?d.eligible+' eligible tweets. Compared '+d.compared+' six-hour windows with at least two candidates.':d.posts.toLocaleString('en-US')+' posts in '+d.compared+' groups of ten. Target: additional likes, replies and reposts over the next 24 hours.'
 $('chart').innerHTML=rows.map(([key,v])=>'<div class="row"><span>'+labels[key]+'</span><div class="track"><div class="fill '+key+'" style="width:'+100*v[k]/max+'%"></div></div><strong>'+(k==='avgGain'?v[k].toLocaleString('en-US',{maximumFractionDigits:1}):v[k].toFixed(1)+'%')+'</strong></div>').join('')
 $('definition').textContent=({bestSharePct:'Average of each pick’s engagement divided by the group winner’s engagement.',winnerPct:'Fraction of groups where the pick earned the most engagement. Tied winners count.',avgGain:'Mean number of interactions for each pick. A few large posts can dominate.'})[k]+(text&&k!=='avgGain'?' '+d.zero+' all-zero windows excluded.':'')+' Random uses the exact expected result.'
 $('finding').textContent=(text?'With no early metrics, ranking uses text cues. In '+d.belowThreshold+' windows the top eligibility score fell below the posting threshold. We force a pick to evaluate ranking.':(100*d.saturated/d.eligible).toFixed(1)+'% hit the original velocity ceiling. The revised agent blends recent and lifetime activity.'+(!subset?' With only one snapshot it captured '+a.single.bestSharePct.toFixed(1)+'% of the best growth.':''))+(subset?' This subset was inspected during refinement. It is not an independent final test.':'')
 $('limits').textContent=text?'One archived reading of likes and reposts per tweet, with unknown observation times. All early counts are withheld. This measures topic and freshness ranking against archived totals, with no fixed forecast horizon.':'This Community Notes sample overrepresents disputed content. An earlier snapshot is available for most posts. The researchers masked dates and omitted text. Groups are reproducible simulations using real post trajectories with equal relevance and conversion history. Interpolated counts can smooth short-term changes.'
 $('gaps').innerHTML=rows.slice(1).map(([key,v])=>'<tr><td>'+labels[key]+'</td><td>'+v.agentMinusMethodPP.toFixed(1)+'</td><td>'+v.paired95PP.map(x=>x.toFixed(1)).join(' to ')+'</td></tr>').join('')
}
$('scopeSelect').onchange=$('sample').onchange=$('metric').onchange=render;render()
</script></html>`;
writeFileSync(local("report.html"), page);
