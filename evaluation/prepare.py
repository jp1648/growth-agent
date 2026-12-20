"""Prepare local research archives. No raw posts or identifiers in aggregate reports."""

import argparse
import json
import re
import subprocess
import sys
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from pathlib import Path

import pyarrow.parquet as pq


def digest(s: str) -> str:
    return sha256(s.encode()).hexdigest()


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def counts(likes: int = 0, replies: int = 0, reposts: int = 0) -> dict[str, int]:
    return {"likes": likes, "replies": replies, "reposts": reposts}


TWITTER_EPOCH_MS = 1288834974657
MAX_CLOCK_SKEW_MS = 2000
GROUP_SIZE = 10


def planner_terms() -> list[str]:
    # Derive the phrase prefilter from the planner so it cannot drift.
    root = Path(__file__).resolve().parents[1]
    queries = json.loads(
        subprocess.check_output(
            [
                "node",
                "--input-type=module",
                "-e",
                'import {queries} from "./planner.mjs";console.log(JSON.stringify(queries))',
            ],
            cwd=root,
        )
    )
    return re.findall(r'"([^"]+)"', " ".join(queries))


def text_candidate(
    row: dict, terms: list[str], seen: set[str]
) -> tuple[str, dict] | None:
    text = (row["Tweet"] or "").strip()
    if not text or len(text) > 1500 or text.startswith(("@", "RT ")):
        return None
    cleaned = " " + re.sub("[^a-z0-9]+", " ", text.lower()) + " "
    if not any(" " + term + " " in cleaned for term in terms):
        return None
    match = re.fullmatch(r"https://twitter.com/[^/]+/status/([0-9]+)", row["Url"] or "")
    if not match or not row["User"] or match[1] in seen:
        return None
    try:
        created = datetime.strptime(row["Date"], "%Y-%m-%d %H:%M:%S%z").astimezone(UTC)
        likes, reposts = int(row["Likes"]), int(row["Retweets"])
    except (ValueError, TypeError):
        return None
    # Reject inconsistent timestamps before assigning a historical window.
    snowflake_ms = (int(match[1]) >> 22) + TWITTER_EPOCH_MS
    if (
        min(likes, reposts) < 0
        or abs(snowflake_ms - created.timestamp() * 1000) > MAX_CLOCK_SKEW_MS
    ):
        return None
    seen.add(match[1])
    end = (
        created.replace(hour=(created.hour // 6) * 6, minute=0, second=0)
        + timedelta(hours=6)
        - timedelta(seconds=1)
    )
    return iso(end), {
        "id": digest(match[1]),
        "createdAt": iso(created),
        "observedAt": iso(created),
        "counts": counts(),
        "content": {
            "text": text,
            "author": digest(row["User"].lower()),
            "language": "en",
            "kind": "original",
            "sensitive": False,
        },
        "outcome": {"at": None, "counts": counts(likes, 0, reposts)},
    }


def chatgpt(path: Path) -> list[dict]:
    terms = planner_terms()
    windows = defaultdict(list)
    seen = set()
    n = 0
    for batch in pq.ParquetFile(path).iter_batches(
        columns=["Date", "Url", "User", "Tweet", "Likes", "Retweets"]
    ):
        for row in batch.to_pylist():
            n += 1
            result = text_candidate(row, terms, seen)
            if result:
                end, post = result
                windows[end].append(post)
    print(
        "Archive rows",
        n,
        "phrase candidates",
        len(seen),
        "window range",
        min(windows),
        max(windows),
        file=sys.stderr,
    )
    return [{"now": k, "items": v} for k, v in sorted(windows.items())]


def trajectory(path: Path, fixed: int | None = None) -> list[dict]:
    # Study dates are masked. Assign relative ages independently of activity.
    now = datetime(2000, 1, 1, 6, tzinfo=UTC)
    pool = []
    for line in path.read_text().splitlines():
        key, obs = json.loads(line)
        age = fixed or 1 + int(digest("age:" + key), 16) % 5
        if str(age) not in obs or str(age + 24) not in obs:
            continue
        pool.append(
            {
                "id": key,
                "createdAt": iso(now - timedelta(hours=age)),
                "observedAt": iso(now),
                "counts": counts(*obs[str(age)]),
                "outcome": {
                    "at": iso(now + timedelta(hours=24)),
                    "counts": counts(*obs[str(age + 24)]),
                },
            }
        )
        prev = obs.get(str(age - 0.25))
        if prev is not None:
            pool[-1]["previous"] = dict(
                at=iso(now - timedelta(minutes=15)), **counts(*prev)
            )
    pool.sort(key=lambda x: digest("group:" + x["id"]))
    print(
        "Available pairs",
        len(pool),
        "discarded remainder",
        len(pool) % GROUP_SIZE,
        file=sys.stderr,
    )
    return [
        {"now": iso(now), "items": pool[i : i + GROUP_SIZE]}
        for i in range(0, len(pool) - GROUP_SIZE + 1, GROUP_SIZE)
    ]


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["text", "trajectory"])
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fixed", type=int, choices=range(1, 6))
    args = parser.parse_args()
    windows = (
        chatgpt(args.input)
        if args.kind == "text"
        else trajectory(args.input, args.fixed)
    )
    args.output.write_text(
        json.dumps({"version": 1, "kind": args.kind, "windows": windows})
    )
