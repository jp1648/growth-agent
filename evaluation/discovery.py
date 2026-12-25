"""Rank an offline sample of public post metrics. No X writes or network access."""
import argparse
import csv
from collections import Counter, defaultdict
from datetime import datetime, timezone
from html import escape
import json
from math import log2
from pathlib import Path
import re


def rank(lines, limit=500):
    posts = {}
    by_author = defaultdict(list)
    for line in lines:
        topic, rows = json.loads(line)
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9 +.-]{0,55}', topic):
            raise ValueError('Invalid topic')
        for row in rows:
            author, post, thread, likes, replies, reposts, views, at, length, reply = row
            if not all(re.fullmatch(r'[1-9][0-9]{0,19}', x) for x in row[:3]):
                raise ValueError('Invalid ID')
            if type(reply) != bool or any(type(x) != int or x < 0 for x in row[3:9]):
                raise ValueError('Invalid metrics')
            if post not in posts:
                posts[post] = row
                by_author[author].append((topic, row))
    latest = max(r[7] for r in posts.values())
    result = []
    for author, items in by_author.items():
        topics = {topic for topic, row in items}
        signals = []
        for topic, row in items:
            _, post, thread, likes, replies, reposts, views, at, length, reply = row
            root = posts.get(thread)
            if reply and (not root or root[0] == author or root[4] < 10):
                continue
            actions = likes + replies * 3 + reposts * 2
            score = (20 if reply else 30) + min(10, 5*(len(topics)-1))
            score += min(40, 6*log2(1+actions)) + max(0, 20-(latest-at)/30240000)
            signals.append((round(score, 2), post, topic, row))
        if not signals:
            continue
        score, post, topic, row = max(signals)
        _, _, thread, likes, replies, reposts, views, at, _, reply = row
        url = 'https://x.com/i/status/'
        result.append(dict(score=score, topic=topic, source='Reply' if reply else 'Original',
                           profile='https://x.com/i/user/'+author, evidence=url+post,
                           thread=url+thread if reply else '', likes=likes, replies=replies,
                           reposts=reposts, views=views,
                           date=datetime.fromtimestamp(at/1000, timezone.utc).strftime('%Y-%m-%d')))
    return sorted(result, key=lambda r: (-r['score'], r['profile']))[:limit]


def report(rows):
    options = ''.join(f'<option>{escape(t)}</option>' for t in sorted({r['topic'] for r in rows}))
    body = []
    for n, r in enumerate(rows, 1):
        cells = [str(n)]
        for k, v in r.items():
            label = dict(profile='Profile ↗', evidence='Post ↗', thread='Thread ↗').get(k)
            cells.append(f'<a target="_blank" rel="noreferrer" href="{v}">{label}</a>' if label and v else escape(str(v)))
        body.append('<tr><td>'+'</td><td>'.join(cells)+'</td></tr>')
    return """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tech discovery • Review queue</title><style>
body{font:15px system-ui;background:#f4f7f6;color:#142b32;margin:4%}h1{letter-spacing:-1px}p{max-width:76ch;line-height:1.55}
select{padding:9px;border-radius:7px;margin:4px;background:white}table{background:white;border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
td,th{padding:12px 8px;text-align:left;border-bottom:1px solid #dde8e7;white-space:nowrap}th{background:#193b43;color:white;position:sticky;top:0}
a{color:#006c63}a:visited{color:#86579d}tr:hover{background:#e7f6ee}</style>
<h1>Tech discovery</h1><p>Review the source and profile before engaging. Topic reflects the search or parent conversation. The score rewards direct topic matches, multiple topics, recency and reactions to the author’s own contribution. Replies weigh three times as much as likes and reposts twice as much. Scores are for comparison only. No identity or authenticity checks are implied.</p>
<label>Topic <select id="topic"><option value="">All topics</option>"""+options+"""</select></label>
<label>Source <select id="kind"><option value="">All sources</option><option>Reply</option><option>Original</option></select></label>
<label><input type="checkbox" id="active"> With engagement</label> · <strong id="total"></strong>
<table><thead><tr><th>#<th>Score<th>Topic<th>Source<th>Account<th>Evidence<th>Parent<th>Likes<th>Replies<th>Reposts<th>Views<th>Date UTC</tr></thead>
<tbody>"""+''.join(body)+"""</tbody></table>
<script>function filterRows(){let n=0;for(const r of document.querySelectorAll('tbody tr')){
let c=r.cells;r.hidden=!!((topic.value&&topic.value!==c[2].textContent)||(kind.value&&kind.value!==c[3].textContent)||(active.checked&&![7,8,9].some(i=>Number(c[i].textContent)>0)));if(!r.hidden)n++}
document.getElementById('total').textContent=n+' accounts'}
document.addEventListener('change',filterRows);filterRows()</script></html>"""


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pages', type=Path)
    args = parser.parse_args()
    rows = rank(args.pages.read_text().splitlines())
    print(len(rows), Counter(r['source'] for r in rows), Counter(r['topic'] for r in rows))
    with args.pages.with_suffix('.csv').open('w', newline='') as out:
        writer = csv.DictWriter(out, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    args.pages.with_suffix('.html').write_text(report(rows))
