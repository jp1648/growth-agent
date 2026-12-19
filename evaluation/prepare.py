"""Prepare local research archives. No raw posts or identifiers in aggregate reports."""
import argparse
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys

import pyarrow.parquet as pq

def digest(s):
    return sha256(s.encode()).hexdigest()

def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")

def counts(likes=0, replies=0, reposts=0):
    return dict(likes=likes, replies=replies, reposts=reposts)

def chatgpt(path):
    # Derive the phrase prefilter from the planner so it cannot drift.
    root = Path(__file__).resolve().parents[1]
    queries = json.loads(subprocess.check_output(
        ['node','--input-type=module','-e','import {queries} from "./planner.mjs";console.log(JSON.stringify(queries))'],cwd=root))
    terms = re.findall(r'"([^"]+)"', ' '.join(queries))
    windows = defaultdict(list)
    seen = set()
    n = 0
    for batch in pq.ParquetFile(path).iter_batches(columns=['Date','Url','User','Tweet','Likes','Retweets']):
        for r in batch.to_pylist():
            n += 1
            text = (r['Tweet'] or '').strip()
            if not text or len(text)>1500 or text.startswith(('@','RT ')):
                continue
            cleaned = ' '+re.sub('[^a-z0-9]+',' ',text.lower())+' '
            if not any(' '+term+' ' in cleaned for term in terms):
                continue
            m = re.fullmatch(r'https://twitter.com/[^/]+/status/([0-9]+)',r['Url'] or '')
            if not m or not r['User'] or m[1] in seen:
                continue
            try:
                created = datetime.strptime(r['Date'],'%Y-%m-%d %H:%M:%S%z').astimezone(timezone.utc)
                likes, reposts = int(r['Likes']), int(r['Retweets'])
            except (ValueError,TypeError):
                continue
            if min(likes,reposts)<0 or abs((int(m[1])>>22)+1288834974657-created.timestamp()*1000)>2000:
                continue
            seen.add(m[1])
            end = created.replace(hour=(created.hour//6)*6,minute=0,second=0)+timedelta(hours=6)-timedelta(seconds=1)
            windows[iso(end)].append(dict(id=digest(m[1]),createdAt=iso(created),observedAt=iso(created),counts=counts(),
                content=dict(text=text,author=digest(r['User'].lower()),language='en',kind='original',sensitive=False),
                outcome=dict(at=None,counts=counts(likes,0,reposts))))
    print('Archive rows',n,'phrase candidates',len(seen),'window range',min(windows),max(windows),file=sys.stderr)
    return [dict(now=k,items=v) for k,v in sorted(windows.items())]

def trajectory(path,fixed=None):
    # Study dates are masked. Assign relative ages independently of activity.
    now=datetime(2000,1,1,6,tzinfo=timezone.utc)
    pool=[]
    for line in path.read_text().splitlines():
        key,obs=json.loads(line)
        age=fixed or 1+int(digest('age:'+key),16)%5
        if str(age) not in obs or str(age+24) not in obs:
            continue
        pool.append(dict(id=key,createdAt=iso(now-timedelta(hours=age)),observedAt=iso(now),
            counts=counts(*obs[str(age)]),
            outcome=dict(at=iso(now+timedelta(hours=24)),counts=counts(*obs[str(age+24)]))))
        prev=obs.get(str(age-.25))
        if prev is not None:
            pool[-1]['previous']=dict(at=iso(now-timedelta(minutes=15)),**counts(*prev))
    pool.sort(key=lambda x:digest('group:'+x['id']))
    print('Available pairs',len(pool),'discarded remainder',len(pool)%10,file=sys.stderr)
    return [dict(now=iso(now),items=pool[i:i+10]) for i in range(0,len(pool)-9,10)]

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('kind',choices=['text','trajectory'])
    parser.add_argument('input',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--fixed',type=int,choices=range(1,6))
    args=parser.parse_args()
    windows=chatgpt(args.input) if args.kind=='text' else trajectory(args.input,args.fixed)
    args.output.write_text(json.dumps(dict(version=1,kind=args.kind,windows=windows)))
