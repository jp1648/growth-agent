"""Pipe anonymized follower counts into the descriptive-only comparison."""
import io
import json
import math
import sys
import tarfile
from hashlib import sha256
from pathlib import Path

import pyarrow.parquet as pq


def counts(directory: Path):
    # Metadata is the first parquet in the already verified Dataverse parts.
    # Never extract members to disk or expose an actual author identifier.
    with tarfile.open(directory / "12126210", "r|gz") as tar:
        for member in tar:
            if member.name != "data/tweet_metadata.parquet":
                continue
            file = pq.ParquetFile(io.BytesIO(tar.extractfile(member).read()))
            result = {}
            for row in file.read(columns=["tweet_id", "author_n_followers"]).to_pylist():
                n = row["author_n_followers"]
                if n is not None and math.isfinite(n) and int(n) == n and n >= 0:
                    result[sha256(str(row["tweet_id"]).encode()).hexdigest()] = int(n)
            return result
    raise ValueError("No tweet metadata")


if __name__ == "__main__":
    print(json.dumps(counts(Path(sys.argv[1]))))
