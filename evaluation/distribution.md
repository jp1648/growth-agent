# Opportunity ranking on archived X posts

This replay measures how much activity the selected source post received. It cannot estimate who would see our reply, whether a creator would respond or how many new followers or conversions we would earn.

The distribution score prioritizes conversations with room to contribute. The earlier agent optimizes engagement growth. Compare both against the same planner-eligible candidates before review thresholds, creator history and safety review. A lower distribution score on this proxy is evidence against replacing the reach ranking on that objective.

## Mixed ages, 24-hour net interaction gains

5770 candidates · 0 windows without competition · 0 zero-gain contests excluded.

| Method | Windows | Precision@1 | nDCG@3 | Share of best | Age in minutes | Paired 95% gap (pp) |
|---|---:|---:|---:|---:|---:|---:|
| random | 577 | 10% | 33.212% | 23.705% | 211.477 | -13.5371 to -10.2971 |
| newest | 577 | 14.905% | 41.542% | 30.675% | 89.428 | -22.0532 to -15.9689 |
| followers | 575 | 27.13% | 54.226% | 43.819% | 196.591 | -35.6887 to -28.4545 |
| engagement | 577 | 62.565% | 87.989% | 82.628% | 226.17 | -73.6918 to -67.7831 |
| velocity | 577 | 63.778% | 89.133% | 83.499% | 188.215 | -74.5992 to -68.6914 |
| keywords | — | — | — | — | — | — |
| agent | 577 | 72.27% | 92.818% | 89.342% | 206.308 | -80.0704 to -74.9652 |
| distribution | 577 | 2.253% | 18.066% | 11.767% | 147.452 | 0 to 0 |

The follower row is a separate retrospective diagnostic. Dataverse metadata has no verified observation time for followers. Only complete windows are shown. The live scoring functions receive no follower metadata here. The archive lacks text, so keyword ranking is unavailable. Content features are held constant across candidates.

Removing the earlier snapshot changes distribution share from 11.767% to 10.107% and agent share from 89.342% to 85.223%.

## Sensitivity to the activity and crowding gates

2220 candidates · 23 windows without competition · 0 zero-gain contests excluded.

| Method | Windows | Precision@1 | nDCG@3 | Share of best | Age in minutes | Paired 95% gap (pp) |
|---|---:|---:|---:|---:|---:|---:|
| random | 548 | 28.801% | 68.259% | 46.121% | 206.743 | 10.9848 to 17.0124 |
| newest | 548 | 40.511% | 75.733% | 59.215% | 129.964 | -2.6652 to 4.4308 |
| followers | — | — | — | — | — | — |
| engagement | 548 | 67.153% | 91.707% | 83.581% | 208.248 | -27.6369 to -19.4291 |
| velocity | 548 | 66.606% | 92.164% | 83.671% | 171.788 | -27.269 to -19.8846 |
| keywords | — | — | — | — | — | — |
| agent | 548 | 74.635% | 94.982% | 89.16% | 190.73 | -32.8348 to -25.3523 |
| distribution | 548 | 42.153% | 79.045% | 60.055% | 154.599 | 0 to 0 |

This subset permits fewer than 100 replies and at least four weighted interactions at decision time. Zero-candidate windows drop out. It checks sensitivity to crowding, without claiming to reproduce review eligibility in the absence of actual text.

## Cold start, archived likes and reposts

999 candidates · 69 windows without competition · 7 zero-gain contests excluded.

| Method | Windows | Precision@1 | nDCG@3 | Share of best | Age in minutes | Paired 95% gap (pp) |
|---|---:|---:|---:|---:|---:|---:|
| random | 221 | 31.944% | 65.584% | 40.892% | 177.936 | -2.4809 to 8.2871 |
| newest | 221 | 30.317% | 63.393% | 38.943% | 83.35 | 0.2283 to 9.7115 |
| followers | — | — | — | — | — | — |
| engagement | — | — | — | — | — | — |
| velocity | — | — | — | — | — | — |
| keywords | 221 | 37.557% | 66.516% | 45.233% | 163.442 | -9.0629 to 6.3194 |
| agent | 221 | 48.869% | 74.479% | 57.152% | 176.783 | -20.9618 to -5.4963 |
| distribution | 221 | 34.389% | 66.722% | 43.812% | 102.683 | 0 to 0 |

## Later cold-start subset, February 2023

307 candidates · 10 windows without competition · 2 zero-gain contests excluded.

| Method | Windows | Precision@1 | nDCG@3 | Share of best | Age in minutes | Paired 95% gap (pp) |
|---|---:|---:|---:|---:|---:|---:|
| random | 76 | 34.344% | 67.463% | 42.197% | 172.421 | -1.1803 to 18.5478 |
| newest | 76 | 36.842% | 67.932% | 45.881% | 75.956 | -2.6374 to 12.7337 |
| followers | — | — | — | — | — | — |
| engagement | — | — | — | — | — | — |
| velocity | — | — | — | — | — | — |
| keywords | 76 | 32.895% | 64.027% | 41.678% | 155.289 | -3.4511 to 21.5291 |
| agent | 76 | 50% | 78.056% | 58.728% | 168.287 | -19.6987 to 4.8206 |
| distribution | 76 | 42.105% | 71.467% | 50.872% | 86.568 | 0 to 0 |

The cold-start archive has text but no decision-time engagement, hence the missing velocity and engagement rows. This chronological subset overlaps the full sample. Both were previously explored, so neither is an independent prospective test.

## Interpretation

Precision@1 counts tied winners. nDCG@3 uses linear, nonnegative gains with logarithmic position discounts. Share of best is selected gain over maximum gain, averaged across informative windows. Age is the average time since publication at selection, a proxy for discovery latency. Gaps subtract each comparator’s share from the distribution share with 2,000 fixed-seed paired window bootstrap samples. Random uses exact expectations. Other ties use ascending hashed IDs.

Trajectory windows are synthetic groups of real posts with study-interpolated measurements. Cold-start labels have unknown observation ages. See [methods and source data](README.md) for preprocessing and limitations. There are no labeled safety outcomes, contact costs or attributable growth outcomes in these sources.
