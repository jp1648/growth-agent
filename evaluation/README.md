# Historical ranking benchmarks

Open [the offline report](report.html) to compare the results. The checked-in JSON files contain aggregates only. The new ranking changes which opportunities are preferred. The 35-point eligibility gate, approval rules, cooldown and mock-only clients remain in place.

## Question

Given a pool of candidate posts, which one will gain the most interactions? Each method picks one post from the same pool before outcomes are joined. Eligibility uses the agent's normal filters when text exists. The tests isolate ranking from scheduling, template availability and approval. The conversion bonus stays constant because neither archive contains attributed campaign conversions.

## Results and pass criteria

The revised agent wins on all three point estimates for seven historical samples, and on all three in the seven validation subsets. Each comparison requires a strictly higher value than the best alternative, including the prior agent and the uncapped experiment. Ties fail. The runner verifies the candidate counts, exclusions and three original metric values for each method against the frozen [baseline reports](baseline/). The mixed-age sample and each of the five age-specific samples share posts. Subsets are contained in the full samples. The 42 checks are not independent studies.

| Mixed-age strategy | Share of best | Winner rate | Mean gain |
| --- | ---: | ---: | ---: |
| Revised agent | 89.34% | 72.27% | 52,325 |
| Uncapped trial | 83.66% | 64.12% | 49,628 |
| Raw velocity | 83.50% | 63.78% | 49,619 |
| Current likes | 82.79% | 62.05% | 50,397 |
| Original agent | 32.87% | 16.12% | 14,753 |
| Random | 23.71% | 10.00% | 10,253 |

The revised agent uses one more snapshot where available. The original 40-point velocity cap tied 4,373 of 5,770 candidates on that component. With one observation only, the revised rules capture 85.22% in the mixed sample. Adding a snapshot 15 minutes earlier for 5,365 candidates raises that to 89.34%. The [audit](results/audit.json) records this single-snapshot diagnostic for each age as well. The fallback alone does not beat every baseline at every age.

The mixed-age gap over the uncapped rule was 5.68 percentage points (paired 95% interval 3.68 to 7.76). On the full text archive the agent scored 57.15% versus 45.23% for keywords. February's mean archived engagement barely exceeded the keyword rule (25.94 vs 25.82 across 78 windows). One large post can reverse this result. Uncertainty intervals sometimes include zero. Passing the suite demonstrates a historical point-estimate advantage, not statistical significance on every comparison.

## Refinement protocol

The original campaign score remains the threshold check. The new priority adds keyword relevance and the performance bonus to a logarithmic pace term. Replies and reposts each count 0.25 through hour two, increasing linearly to 1 at hour three. Likes count 1. Combine 70% recent hourly growth with 30% lifetime pace, multiply by age in hours raised to 0.4, then apply 12 × log(1 + adjusted pace). Lifetime age has a 15-minute floor. Prior observations must be earlier than the decision and no earlier than publication. Only intervals from 5 to 30 minutes contribute, with negative growth floored to zero. Otherwise use lifetime pace alone.

Without activity, break close rankings with the presence of a link and a pictograph (one point each). A digit outside URLs and handles adds 0.2 with a pictograph and subtracts 0.2 without one. These are empirical proxies, not recommendations to manipulate copy. We explored URL, emoji, numeric, tutorial, hashtag, author and other content features. Standalone engagement prediction from a separate set of historical posts did not consistently improve the development results.

Development used the pre-February text windows and trajectory groups whose post grouping hashes all begin with 0 through b. Validation uses February 2023 and groups entirely in the remaining hash quarter (c through f). No trajectory ID crosses partitions across the age tests. Boundary groups stay in the full run. The original aggregate reports were already visible. We also inspected validation results during iteration, especially the text mean. These are validation scores, not untouched test estimates. Freeze the rules before measuring a fresh prospective period. Do not use this benchmark to authorize autonomous publishing.

## Two complementary datasets

1. [Slaughter et al. replication data](https://doi.org/10.7910/DVN/K0RQTM) for [Community notes reduce engagement with and diffusion of false information online](https://doi.org/10.1073/pnas.2503413122). The extraction verifies all three publisher checksums and scans 40,286 anonymized post histories from b_merged. Integer-hour metrics use the study's interpolated values rounded to whole counts. Source interpolation may use observations on either side of a time point. This is a retrospective approximation. Calendar dates and text are unavailable. We hold keyword and conversion points equal, assign ages 1–5 hours by a hash of anonymized ID, and require complete likes, replies and reposts at that age and 24 hours later. Of 5,775 available pairs, five were left over after grouping by an independent hash in sets of ten. The constant calendar date represents relative time only. These posts did not necessarily coexist. Coverage depends on early measurement and continued observation. Disputed and high-engagement posts are overrepresented. Fixed-age runs repeat the process at each hour. Samples overlap and must not be pooled.
2. [deberain/ChatGPT-Tweets](https://huggingface.co/datasets/deberain/ChatGPT-Tweets) revision `4999ff88157eb574b61c9fc70d7c5cf8fc31d86e`, train Parquet, SHA-256 `415a8636ceda23f018ae5c7e0d3f21c289fab7f28837b1b601114698f9a5eaab`. We screened 305,432 rows using the production phrases. We excluded obvious replies and reposts by prefix, checked ID timestamps and counts, and deduplicated IDs. Language, post type and sensitivity flags are unavailable, so English phrase matches are treated as English originals pending the planner's own filters. Of 999 candidates, 996 passed. We used six-hour UTC windows ending one second before each boundary from December 2022 through February 2023. Counts are withheld during ranking. Outcomes are archived likes plus retweets at unknown ages. This cold-start diagnostic cannot measure 24-hour growth. Of 297 windows, 228 had competition. In 126 the leading score was below 35. The original agent's gap versus random was −1.2 points, interval −6.5 to +4.0. No clear advantage.

## Measurement

- **Share of best** averages the chosen post's gain divided by the largest gain within each group, giving each group equal weight. **Picked the winner** counts any tied best as a hit. Both omit groups where no post gained. **Mean engagement** includes these groups. Negative net growth is floored at zero and counted separately.
- Raw velocity is (likes + 3 × replies + 4 × reposts) per hour with a minimum age of 15 minutes. The original agent divides this rate by ten, rounds down, caps at 40 and adds freshness. The uncapped diagnostic retains rounding and freshness. The keyword baseline counts up to two matching phrases in the best topic. Deterministic ties use ascending hashed IDs. Random is the exact mean across all eligible choices.
- The 95% intervals resample whole paired groups 2,000 times using a fixed seed. They describe variation within these constructed groups. Repeated authors, shared events, selection and missing data limit generalization.
- This cannot estimate incremental reach, signups, matches or conversions caused by publishing. Validate prospective signals and clean 24-hour snapshots in a read-only shadow run before testing actual posting.

## Reproduce

Use Node 24+, Python 3.11+ and PyArrow 26.0.1. Set DATA to an ignored data directory with the three Dataverse parts named by file IDs 12126210, 12126216 and 12126217 in that order, and the pinned Hugging Face shard named tweets.parquet. Keep raw data outside version control. The extractor writes a new file exclusively. Reuse it for subsequent runs.

```sh
npm ci
npm test
python3 evaluation/extract.py "$DATA/12126210" "$DATA/12126216" "$DATA/12126217" "$DATA/quarter.jsonl"
python3 evaluation/prepare.py trajectory "$DATA/quarter.jsonl" "$DATA/mixed.json"
python3 evaluation/prepare.py text "$DATA/tweets.parquet" "$DATA/text.json"
for h in 1 2 3 4 5; do
  python3 evaluation/prepare.py trajectory "$DATA/quarter.jsonl" "$DATA/$h.json" --fixed "$h"
done
npm run benchmarks -- "$DATA"
node evaluation/report.mjs
```

The benchmark command defaults to the ignored `.history-data` directory. It fails on baseline drift, stale reports or any point-estimate loss. After intentional model changes use `npm run benchmarks -- "$DATA" --write` to update the aggregate results, then rebuild the HTML. The original baseline stays frozen.

For new archives run `npm run --silent backtest -- "$DATA/input.json"`. The strict input and output contracts are exported as `archive` and `summary` in [evaluate.mjs](evaluate.mjs). Use `full` for actual text and early counts. Each unique post must be younger than six hours with an observation at decision time and an outcome exactly 24 hours later. An optional `previous` object carries an earlier `at` timestamp and counts for likes, replies and reposts. Use `trajectory` to omit content and `text` for zero early counts and an unknown outcome time. See [the fixture tests](evaluate.test.mjs) for complete examples. Each report is aggregate only.

## Distribution and conversation suitability

The [distribution report](distribution.md) compares eight strategies on the same historical archives. It includes a separate follower-count diagnostic, an activity and crowding sensitivity analysis, and a chronological cold-start subset. Use the verified data files from the reproduction steps above. Keep the original Dataverse part named `12126210` beside `mixed.json` and `text.json`. The report invokes Python 3 with PyArrow to read `data/tweet_metadata.parquet` directly from this first part. Only hashed post keys and follower counts cross the subprocess pipe. No extracted files or account identifiers are written. Follower counts have unknown observation times and are only used in the separate descriptive comparison.

From the repository root, with DATA set to that directory, reproduce the checked-in aggregates and run the paired offline sprints.

```sh
node evaluation/distribution.mjs "$DATA" | diff -u evaluation/distribution.md -
node --test evaluation/distribution.test.mjs growth-simulation.test.mjs
```

The two simulations replay the same fourteen days of a hypothetical gardening newsletter. Each uses in-memory storage, an injected clock and intercepted HTTP for OAuth, X, model and website traffic. The test submits an explicit mock approval per day, restarts the manager after scheduling standalone originals, checks safety exclusions and verifies attribution and budget outcomes. Random test credentials and nonces never affect the comparison. Cost figures in that test are simulated reservations. Its synthetic followers and conversions provide no evidence of production growth.
