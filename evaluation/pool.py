"""Prepare an authenticated /pool import body in memory from a ranked CSV."""
import csv
import json
import re
import sys


def prepare(file, campaign, rules):
    def ident(link, route):
        match = re.fullmatch(r'https://x\.com/i/' + route + r'/([1-9][0-9]{0,19})', link)
        if not match:
            raise ValueError('Invalid X link')
        return match[1]

    rows = []
    for item in csv.DictReader(file):
        if item['source'] not in ('Original', 'Reply'):
            raise ValueError('Unknown source')
        rows.append(dict(creatorId=ident(item['profile'], 'user'),
                         postId=ident(item['evidence'], 'status'),
                         score=float(item['score']), topic=item['topic'],
                         reply=item['source'] == 'Reply',
                         engaged=any(int(item[k]) > 0 for k in ('likes', 'replies', 'reposts'))))
    if not 1 <= len(rows) <= 500 or any(len({r[k] for r in rows}) != len(rows)
                                        for k in ('creatorId', 'postId')):
        raise ValueError('Expected 1 to 500 unique accounts and sources')
    return dict(action='import', rows=rows, campaign=campaign, rules=rules)


if __name__ == '__main__':
    if len(sys.argv) != 4 or sys.stdout.isatty():
        sys.exit('Usage: pool.py CSV CAMPAIGN_KEY RULES_JSON | authenticated uploader')
    with open(sys.argv[1], newline='') as stream, open(sys.argv[3]) as rules:
        json.dump(prepare(stream, sys.argv[2], json.load(rules)), sys.stdout, allow_nan=False)
