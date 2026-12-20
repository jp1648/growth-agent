"""Stream the split Harvard Dataverse archive into compact relative-hour counts."""

import argparse
import hashlib
import io
import json
import math
import tarfile
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

OBSERVATION_HOURS = [age + offset for age in range(1, 6) for offset in (-0.25, 0, 24)]
NS_PER_HOUR = 3_600_000_000_000
OBSERVATION_TIMES = pa.array([int(hour * NS_PER_HOUR) for hour in OBSERVATION_HOURS])


def sample(raw: bytes) -> dict[str, list[int]]:
    parquet = pq.ParquetFile(io.BytesIO(raw))
    metrics = ["likes", "replies", "retweets"]
    table = parquet.read(
        columns=["time_since_publication", *metrics, "present_in_metrics"],
        use_threads=False,
    )
    times = table.column("time_since_publication").cast(pa.int64())
    mask = pc.is_in(times, value_set=OBSERVATION_TIMES)
    observations = {}
    for row in table.filter(mask).to_pylist():
        values = [row[key] for key in metrics]
        if row["present_in_metrics"] and all(
            value is not None and math.isfinite(value) and value >= 0
            for value in values
        ):
            hour = row["time_since_publication"].total_seconds() / 3600
            observations[format(hour, "g")] = [round(value) for value in values]
    return observations


class Parts:
    def __init__(self, paths: list[Path]) -> None:
        self.paths = iter(paths)
        self.handle = None

    def read(self, n: int) -> bytes:
        if self.handle is None:
            f = next(self.paths, None)
            if not f:
                return b""
            self.handle = f.open("rb")
        chunk = self.handle.read(n)
        if len(chunk) == n:
            return chunk
        self.handle.close()
        self.handle = None
        return chunk + self.read(n - len(chunk))


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("parts", nargs=3, type=Path)
    p.add_argument("output", type=Path)
    args = p.parse_args()
    hashes = [
        "6e21eca4b399480f4b8b5bb99468691f",
        "c5252e7657728f6078275f3010a9c053",
        "05d375f78315057cfc1a488cc6bdcb6e",
    ]
    for path, checksum in zip(args.parts, hashes):
        with path.open("rb") as f:
            if hashlib.file_digest(f, "md5").hexdigest() != checksum:
                raise ValueError("Unexpected Dataverse file")
    with (
        tarfile.open(
            fileobj=Parts(args.parts), mode="r|gz", bufsize=1024 * 1024
        ) as tar,
        args.output.open("x") as out,
    ):
        n = 0
        for member in tar:
            if (
                not member.isfile()
                or "/b_merged/" not in member.name
                or not member.name.endswith(".parquet")
            ):
                continue
            key = hashlib.sha256(Path(member.name).stem.encode()).hexdigest()
            print(json.dumps([key, sample(tar.extractfile(member).read())]), file=out)
            n += 1
            if n % 5000 == 0:
                print(n, flush=True)
        print("Posts processed", n)


if __name__ == "__main__":
    main()
