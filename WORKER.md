# Run a trial

Use one instance with a persistent writable volume. The ordinary CLI remains offline. The Dockerfile starts the dashboard and worker together on PORT (8080 by default). Use HTTPS at the public edge. Keep keys in the service's secret variables and restrict access to the volume. A fresh database starts paused.

For a local simulation, use Node 24+, install dependencies with `npm ci`, and run the following on a trusted machine. The listener binds all interfaces. Restrict network access before starting.

```sh
umask 077
mkdir -p .growth
test -f .growth/trial-key || openssl rand -hex 32 > .growth/trial-key
ADMIN_KEY="$(cat .growth/trial-key)" STATE_DIR=.growth AGENT_MODE=simulation node worker/server.mjs
```

For Railway, deploy the Dockerfile to a dedicated service with a volume. The worker reads RAILWAY_VOLUME_MOUNT_PATH. Configure ADMIN_KEY with at least 32 random characters and AGENT_MODE as simulation. Use a clean build directory containing only the Dockerfile, railway.toml, package manifests, contracts, planner, store, engine, worker directory and examples/feed.json. Never upload local state, history archives or secrets.

## Test on the dashboard

1. Check that /health reports simulation. Unlock with ADMIN_KEY. The browser keeps the key in memory until reload or Lock.
2. If repeating a trial, pause then reset the simulation. This discards only the simulated queue and receipts.
3. Start & scan. Four fixture posts should produce a pending memory draft scoring 92. Review the entire text, including the reserved example link.
4. Choose Approve simulation. The queue should show approved. Skip 15 minutes to exercise dispatch, or wait for the scheduled cycle.
5. Run cycle again. Expect one receipt, a cooldown and synthetic totals of 2,400 impressions, 120 clicks, 64 joins and 42 matches.
6. Pause and refresh. Check the receipt after a restart. A paused worker does not poll. Pause cannot retract a request already sent.

The worker checks every 30 seconds and runs a cycle after 15 minutes since the last one. Manual cycles restart that interval. A draft's due time is the earliest dispatch time. Reject expires a pending proposal. No edits, autonomous posting, replies or DMs are available here.

## Multi-topic discovery

In read-only shadow mode, the dashboard searches a mix of English phrases. While paused you can replace the ten starters with one to ten unique phrases (2–40 characters each, letters, digits and single spaces). Saving topics clears the prior preview and observation cache, preserves the budget and sends no requests. Use Scan once to perform one paid search and stay paused, or start a 15-minute schedule explicitly.

The worker requests ten recent posts across the entire list. It retains up to three qualifying topics with links to the source posts. The top topic gets draft suggestions from a small starter library or generic prompts. A series outline needs research before use. No fetched text is included in drafts. The planner ranks activity on other posts. It cannot predict how many followers a new draft will earn.

After posting manually, record each post’s ID, format, impressions, reposts and optional attributable follows at a consistent age such as 24 hours. Re-entering the same ID replaces its totals. The dashboard divides total reposts by total impressions and reports the rate per 1,000. The follow rate includes only posts with known follow counts. No results are fetched or inferred automatically. Review these rates before choosing what to try again. Keep measurements to one account per worker database.

The mock and single-post publishing paths remain specific to the chat demo. Discovery ideas cannot enter their approval queues.

## Before any real API use

Obtain separate approval for paid reads and public posting. Review [X automation rules](https://help.x.com/en/rules-and-policies/x-automation) and [API pricing](https://docs.x.com/x-api/getting-started/pricing). Check app permissions and set an external developer-console spend limit. The worker estimates debits conservatively per mode database using 5 cents per ten-result search plus 10 cents when expanding public creator profiles, 1 cent per lookup and 20 cents per linked post. Costs can change. No refunds or automatic budget resets. Changing modes or replacing a volume creates a separate ledger.

- For shadow, set AGENT_MODE to shadow, X_BEARER_TOKEN to an app-only token, optionally X_ACCOUNT_ID to the numeric owner ID for self-filtering, CAMPAIGN_ORIGIN to the real HTTPS site root and X_BUDGET_CENTS to 0 for setup. No search can leave the worker at zero. After explicit spend approval, use an approved integer from 1 to 5000. Shadow accepts only app credentials and the recent search route. Start only when ready to incur charges. Shadow previews never queue or send.
- For the single real post, first deploy the companion campaign routes and configure a shared random ATTRIBUTION_KEY of at least 32 characters on both services. Confirm analytics disclosure, consent requirements and data retention for the audience. Set X_ACCOUNT_ID and X_USER_TOKEN using a user-context OAuth 2 grant with tweet.read, users.read and tweet.write. Set a positive approved budget, set AGENT_MODE to x and set ALLOW_ONE_POST to the same numeric account ID. Rotate ADMIN_KEY when moving from simulation. Use a fresh review of the exact public draft, account and link. A different account or destination cannot reuse an existing database.
- The live trial checks the account with users/me and registers the campaign before sending. It stops proposing after the first published receipt and measures for up to seven days. Attribution measures cookie-bearing visits and successful queue and match events. Real impressions are X's reported counts, which can lag or be missing. The worker pauses on unavailable metrics. Review the totals manually before relying on them.
- If a send is uncertain, leave it paused. Inspect the account for the exact post. Verify existing post checks the supplied post ID against the author and expanded text through a paid lookup. A mismatch leaves the reservation locked. If there is no verifiable post, investigate manually without resetting or retrying. The dashboard has no live reset.

## Verification

`npm test` exercises offline and simulated flows, including intercepted HTTP requests from the live client. It does not validate an actual X account, token, rates, permissions or public distribution. The health endpoint confirms service and database availability. Use authenticated status for campaign errors and Railway logs for worker failures.

## Managed account

Set AGENT_MODE to managed on the single HTTPS worker with the shadow configuration. Keep the same app bearer, origin, volume and budget. This shares the shadow discovery schedule, SQLite ledger and editorial results. Pause discovery before switching modes. Scheduled cycles can only search. An explicit publish action is independent of that schedule. Protect ADMIN_KEY like a publishing credential. Anyone with the key can approve posts.

Set X_TARGET_HANDLE without the @ sign. Generate X_VAULT_KEY once as 32 random bytes encoded in base64 and keep it in service secrets, separate from the database. Configure an X OAuth 2.0 confidential Web App with read and write access. Set the website to the HTTPS service root and register the exact /oauth/callback URL shown after unlocking. Set X_CLIENT_ID and X_CLIENT_SECRET on the service and deploy. RAILWAY_PUBLIC_DOMAIN must be the public hostname used to open the desk.

Connect in the same browser and authorize the intended X account within ten minutes. The service checks the handle, pins the numeric user ID and encrypts the renewable grant. Disconnect removes the local grant. Revoke access in X settings as well. The account pin and post history remain.

Preview template suggestions for free or scan the configured topics. After connecting, edit a suggestion or compose your own original text, then review the exact wording. Each review expires after three hours. Confirming sends immediately after another identity check. The worker reserves 1 cent per lookup and 20 cents per send from the shared estimate. Failed requests still consume reservations. Check actual charges with X.

The worker allows two attempts per rolling day, six hours apart. No automatic retries. If a receipt is missing, refresh the desk, check X, and verify the existing post ID or explicitly archive the attempt. Archived text stays blocked. Refresh metrics manually for recent receipts. Use manual outcomes for attributed follows. There are no automatic replies, likes, follows or direct messages.

## Reusable managed campaigns

The managed worker loads one campaign profile at a time. Leave CAMPAIGN_PROFILE unset for general editorial use. Set it to `club` for the [fictional hobby club](worker/campaigns/club.json). The deployment must include the entire worker directory. Keep the destination and all secrets outside the JSON.

For private profiles, set CAMPAIGN_PROFILE to a stable slug and pass the JSON contents through CAMPAIGN_PROFILE_JSON at runtime. The same schema validates both sources. Inline JSON takes precedence and invalid JSON stops startup. Keep private files outside the public repository and never put secrets into campaign copy.

1. Create a new JSON file using a lower-case slug, with the product facts, a required disclosure, three stage labels, and audiences. Give each audience a unique name, search phrases, and four examples. Use at most ten distinct short English search phrases across all audiences. Keep originals short enough for the disclosure and full link. The optional event uses a {time} placeholder.
2. Set CAMPAIGN_PROFILE to that slug and CAMPAIGN_ORIGIN to the destination's HTTPS root. Use a dedicated high-entropy ATTRIBUTION_KEY shared only with that destination. Replace it when changing destinations. The worker sends that secret only to the configured site. Changing profiles pauses discovery and clears the last scan. Reviews from another profile cannot publish. Account, spend and cooldowns persist. Results are grouped separately by slug and origin.
3. Implement the measurement contract below. Until a valid key is configured, reviews can be prepared but campaign sends are blocked. Configure CAMPAIGN_EVENT_UTC only for a confirmed event in UTC. The invitation becomes available during the preceding week and expires at the event.
4. Choose a free template or scan once. Discovery rejects the connected account, sensitive or stale posts, and posts without traction. A post needs at least five likes, two replies or one repost. Review the source yourself. Replies and quotes are private writing suggestions with no automated dispatch. Only an original can enter the approval workflow.
5. After a post, refresh its metrics before the seven-day measurement window ends. Compare posts at similar ages. The dashboard shows final-stage conversions per 1,000 impressions and a separate estimate for publishing and successful measurement reads. It excludes discovery, failed attempts and model charges. Cookie blocking, consent choices, browser changes and link forwarding affect attribution. A matched visitor does not prove a conversation took place.

### Measurement contract

The review includes a random 16-character lowercase hexadecimal utm_campaign identifier. Before sending, the worker makes an authenticated PUT to /campaign/{id}. A GET on the same path returns the current totals. Both endpoints accept Bearer authentication and return exactly three nonnegative integer fields named clicks, joins and matches in descending order. These are stable wire names for visits, intermediate actions and the final goal. A newsletter can map them to visits, trials and subscriptions. Register idempotently, deduplicate events and never return visitor records. A failed registration blocks publishing.

The scorer pools impressions and final conversions by audience, adding a prior of one conversion in 1,000 impressions. Each refresh recomputes the next ranking bonus as round(3000 × (conversions + 1) / (impressions + 1000)), capped at 12. Unmeasured audiences start at 3. A refresh replaces the previous result for that post. This heuristic guides experiments. It does not estimate causal lift.

### Optional writing model

Set COPY_ENDPOINT to a trusted HTTPS chat completions endpoint, COPY_MODEL to its model identifier and COPY_API_KEY in service secrets. The endpoint must support JSON object responses, temperature zero and max_tokens. Only an explicit Generate action calls it. The model receives the product brief and configured audience terms. Outputs must contain only format (question or observation) and text. All drafts need human review. COPY_DAILY_LIMIT defaults to three requests per UTC day, including failed attempts. Provider charges are separate from the X ledger. Without model settings, the free templates work offline.

### Reproduce the integration test

Run `npm test` and `npm run benchmarks`. For the full two-project test, install dependencies in both checkouts, prepare the companion chat model, install redis-server and set CAMPAIGN_APP_DIR to the companion app checkout. Then run `node --test campaign.test.mjs`. Without CAMPAIGN_APP_DIR only the cross-project case is skipped. The test uses an isolated Redis process, the real destination server, two WebSocket clients and an in-memory worker. It intercepts X and model requests with synthetic responses. No production configuration or credentials are needed.

### Two-week managed sprint

Set SPRINT_START_UTC on the worker and participating site to the same ISO UTC instant. The site must support an authenticated GET on /campaign/progress returning integer start (epoch milliseconds), joins and matches, deduplicated across the campaign. Leave this variable unset for destinations without that capability. Set the campaign goal to the desired number of distinct consenting entrants (default 10,000). This counts browser IDs, not verified people.

Only scheduled discovery, draft suggestions and measurement run automatically. Campaigns with distribution profiles have three rotating discovery windows per day and at most one momentum recheck per rolling day, ten minutes after a qualifying scan. A daily model call proposes three angles. The reviewer filters rude, targeted and near-duplicate drafts and rewards specificity and brevity. Distribution profiles use weighted series rotation. The fallback creative planner starts with audience rotation and later favors measured conversions with periodic exploration. Discovery and creative jobs cannot publish, mention or reply. The dashboard still requires a separate decision for each exact original.

Insight refreshes are due at 15 minutes and 1, 3, 6, 24, 72, 144 and 166 hours after each sprint post while the sprint is active. The final refresh precedes link expiry. With 43 cents or less remaining only the 1, 6, 24, 72 and 144 hour checks run. Counts are snapshots. Discovery preserves a reserve for one post, and all X operations share the configured cumulative limit. The dashboard pause control stops new scheduled work. In-flight operations may finish. At 14 days the scheduled worker stops. Review remaining receipts manually before their seven-day attribution windows close.

### Distribution and follower growth

Add an optional `distribution` object to a campaign profile. Define a voice, distinct UTC hours in `windowsUtc`, and a list of series. Each series has a unique name, an existing audience, a positive relative weight, a creative direction and a placement. Use `standalone` for independent conversation starters or `campaign` for a disclosed tracked link. Keep product rules and subject matter in the profile. Without a distribution profile, the existing campaign flow still works.

The authenticated desk supports audience-specific discovery with `{"action":"scan","audience":"Growers"}` at /command. Each scan requests up to ten recent posts. The scheduler rotates audiences every eight hours and checks momentum after a qualifying result. Research is read-only. Treat signals as ideas for originals, never endorsements of the authors. Raw search text stays out of model prompts. Daily account samples measure net follower change across the account. They cannot attribute a follow to a particular post.

The planner prioritizes underrepresented series with bounded adjustments for fresh activity and observed actions. Standalone actions are replies and reposts. Linked actions are final conversions. The planner tries hours with fewer than two measured posts first, then ranks by mean impressions. These comparisons are descriptive, with no guarantee of lift. Suggested times respect account cooldowns. Sending always requires review.

For optional owned-site distribution set `siteFeature` to true only after implementing authenticated PUT and DELETE at /campaign/{tracking}/feature/{postId}. Both return 204. PUT is limited to a registered campaign for its remaining lifetime. DELETE must only remove the matching post. The desk rechecks X ownership on PUT. Render a plain X permalink using the numeric ID, without third-party embeds or visitor information. The dashboard actions use the existing attribution key and never send X credentials to the site.

### Single scheduled original

During an active sprint, submit an exact reviewed standalone draft ID to /account with action `schedule` and `at` as an ISO UTC timestamp within seven days. The scheduled receipt binds the text, account and time. Use the updated ID to cancel with `discard`. The worker checks every 30 seconds and permits one dispatch within five minutes of the selected time. It checks the sprint, budget, cooldown and owner again. A paused sprint cannot dispatch. Failed preflights and uncertain sends require manual inspection and never retry automatically.

### Creator research and operations

Start with the [gardening example](worker/campaigns/garden.json) or [hobby club profile](worker/campaigns/club.json). Campaigns are selected at boot. A distribution profile enables author expansion. The default engagement mix gives relevance 25%, velocity 20%, contribution 15% and freshness, creator, historical response and brand suitability 10% each. Override all seven weights together under `engagement.weights` with a sum of 100. The independent saturation penalty reduces the score by up to 40 points. The minimum score defaults to 60. Risk, consent and activity checks cannot be waived with weights. Search samples do not represent a creator's full posting history or guarantee a safe interaction.

The existing planner estimates source attention. The second ranking estimates room to contribute and selects context-appropriate suggestions from trusted profile content. The [historical comparison](evaluation/distribution.md) supports keeping those decisions separate. The agent does not send third-party copy to a model. It does not send a reply, quote, mention, like, follow or direct message. Open the source, verify current context and eligibility, then decide whether to participate manually. No prior authorization for an AI reply bot is assumed. See the [X automation rules](https://help.x.com/en/rules-and-policies/x-automation).

The authenticated desk records external interactions using /account with action `relationship` and a nested entry. For `contact` and `response` supply creatorId and the original source postId. This records actual events only. For `block` or `optout` supply only the creatorId and action. These are permanent local exclusions across campaigns on the worker, independent of X account settings. A contact imposes a 72-hour default cooldown. Unsafe contexts impose a six-hour hold. Opportunities expire after six hours. The worker keeps at most 250 active creators per campaign, 30 observations and 32 recorded interactions per creator. Inactive creators age out after 30 days. Avoid exporting the private dashboard.

Use Stop all or POST /command with action `halt` for a persistent emergency stop. `resume` releases it. In-flight network calls can finish. Cancel a pending schedule if it should never run after resumption. Stopping does not reset spend. The dashboard distinguishes a sprint pause from the global stop.

The budget ledger records upper-bound reservations in cents before requests, including unsuccessful ones. Enriched queries reserve up to 15 cents. Identical searches are cached for one minute. Scheduled research uses a UTC daily target based on remaining days and preserves 21 cents for an original. Manual work is still subject to the cumulative limit. Only the cumulative counter includes activity before this upgrade. The audit view shows the latest 40 of 512 events. Model requests are limited separately by COPY_DAILY_LIMIT. Set COPY_INPUT_USD_PER_MILLION and COPY_OUTPUT_USD_PER_MILLION to the provider's applicable rates for a simple token cost estimate. Missing usage or rates produce an unknown cost.

The pooled-v1 comparison counts replies and reposts per thousand impressions with approximate 95% Poisson intervals. It excludes posts under an hour old from comparisons and requires three measured posts and 300 impressions per arm before recommending a retest. These descriptive intervals cannot correct selection effects or repeated viewers. Website totals count only consenting visits. Profile views, retained users and follows caused by specific interactions remain unknown without supporting data.

### Mode boundaries and validation

- AGENT_MODE=simulation uses fixtures. Run the two paired offline managed sprints with `node --test growth-simulation.test.mjs`. Inject all three service clients with `offline` or strictly ordered responses with `replay` in worker/clients.mjs. Missing routes fail closed. Never store live credentials in a fixture.
- Historical replay is an offline CLI workflow described in [evaluation](evaluation/README.md). The ranking archive is never part of the image.
- AGENT_MODE=shadow permits read-only recent search. AGENT_MODE=review adds the managed desk, account reads, website measurements and draft preparation while disabling all public dispatch and placements. Both can incur approved read costs.
- AGENT_MODE=managed runs the live reviewed workflow. A scheduled post must already carry an individual approval bound to its content, account and instant. The legacy x trial remains separately gated. Managed, review and shadow share the shadow database on the same persistent volume. Use one replica.

The manual **Check public mentions** control searches the same six-hour window for standalone posts naming the pinned account. It ignores threaded replies, reposts, unverified quotes and unrelated subjects. Other handles and unsafe context disqualify candidates. It neither requests access to private messages nor treats a public mention as consent to an automatic response. It shares the search cost model and one-minute cache.

### API eligibility before drafting

For managed campaigns, the recent search asks for full post text, note_tweet, mention entities, references and reply settings. The worker prefers the long post and checks its own entities. It evaluates the actual text in memory, without forwarding it to a model. Campaign-specific `contexts` can map plain-language cues to distinct review suggestions. A topic alone cannot trigger a reply. In particular, a personality test is not by itself an experiment.

Under the [X self-serve reply rules](https://docs.x.com/x-api/posts/manage-tweets/introduction), the author must explicitly mention the connected account or quote a post by that account. An open reply setting alone is insufficient. The worker requires a matching mention entity or a quote of a verified owned receipt and compatible reply settings. It withholds drafts for unknown permissions, missing evidence, unverified ownership and old unchecked records. Results describe eligibility at observation time. They do not establish consent, guarantee delivery or enable an automatic send. The agent has no browser fallback.

### Optional browser review

In Conversations, turn on Browser reply drafts to include public posts that allow everyone to reply but did not summon the account. This setting is off by default and scoped to one campaign. The next fresh search applies the existing content, cooldown, expiry and safety gates. Restricted posts, unknown reply settings, incomplete text and disconnected accounts cannot qualify. Open conversations get the distinct WEB_REVIEW action and MANUAL_ONLY authorization. They never become API-eligible.

Read the source before choosing Review in X. The link opens a composer in the current browser with the source ID and draft text. Verify the account, recipient, current context and text before deciding whether to publish. Opening the link does not send anything or record a contact. After confirming a successful reply, record the contact in the dashboard to activate the cooldown. The worker never controls Chrome. Turning off browser review hides those drafts immediately on refresh.

## Saved accounts

For managed sprints set PAID_DISCOVERY=off to stop scheduled and manual X searches, momentum scans and mention scans. Unset or on preserves discovery. Receipt measurement, follower insights, approved original publishing and daily copy have separate budgets and continue during a running sprint.

Use evaluation/pool.py with a private ranked CSV from evaluation/discovery.py, the exact campaign key from authenticated status and a private JSON array of cue and draft pairs (or an empty array). Pipe its output directly to the authenticated POST /pool endpoint as application/json. Never commit the inputs or payload. Import is one-time per campaign, with up to 500 distinct account and source IDs. It does not request X data.

The saved accounts panel prioritizes recent sources and engaged commenters and rotates older profiles daily. Read a current public thread, confirm the same author and that engagement is welcome. Use a post under 48 hours old. Enter the full text and a specific reply or let a campaign cue suggest one. The worker discards the source text. Identity, source text and reply permissions require human verification. Proposals expire after at most 12 hours. Review in X opens a composer without submitting. Log only real sent URLs and actual response URLs. These are operator reports, not independently verified receipts. A recorded contact suppresses repeat outreach and starts a shared 72-hour cooldown. Exclusions apply across campaigns. The review queue is separate from paid intelligence and does not call the model or the X API.
