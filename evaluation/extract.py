"""Stream the split Harvard Dataverse archive into compact relative-hour counts."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import tarfile
import math
import pyarrow as pa
import pyarrow.parquet as pq
import pyarrow.compute as pc

def sample(raw):
    f=pq.ParquetFile(io.BytesIO(raw))
    cols=['time_since_publication','likes','replies','retweets','present_in_metrics']
    t=f.read(columns=cols,use_threads=False)
    hours=t.column(0).cast(pa.int64())
    mask=pc.is_in(hours,value_set=pa.array([int(h*3600000000000) for h in [0.75,1,1.75,2,2.75,3,3.75,4,4.75,5,25,26,27,28,29]]))
    obs={}
    for row in t.filter(mask).to_pylist():
        nums=[row[k] for k in cols[1:4]]
        if row['present_in_metrics'] and all(n is not None and math.isfinite(n) and n>=0 for n in nums):
            obs[format(row["time_since_publication"].total_seconds()/3600,"g")]=[round(n) for n in nums]
    return obs

class Parts:
    def __init__(self,paths):
        self.paths=iter(paths)
        self.handle=None
    def read(self,n):
        if self.handle is None:
            f=next(self.paths,None)
            if not f:return b''
            self.handle=f.open('rb')
        chunk=self.handle.read(n)
        if len(chunk)==n:return chunk
        self.handle.close()
        self.handle=None
        return chunk+self.read(n-len(chunk))

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('parts',nargs=3,type=Path)
    p.add_argument('output',type=Path)
    args=p.parse_args()
    hashes=['6e21eca4b399480f4b8b5bb99468691f','c5252e7657728f6078275f3010a9c053','05d375f78315057cfc1a488cc6bdcb6e']
    for path,checksum in zip(args.parts,hashes):
        with path.open('rb') as f:
            if hashlib.file_digest(f,'md5').hexdigest()!=checksum:raise ValueError('Unexpected Dataverse file')
    with tarfile.open(fileobj=Parts(args.parts),mode='r|gz',bufsize=1024*1024) as tar,args.output.open('x') as out:
        n=0
        for member in tar:
            if '/b_merged/' not in member.name or not member.name.endswith('.parquet'):continue
            key=hashlib.sha256(Path(member.name).stem.encode()).hexdigest()
            print(json.dumps([key,sample(tar.extractfile(member).read())]),file=out)
            n+=1
            if n%5000==0: print(n,flush=True)
        print('Posts processed',n)
