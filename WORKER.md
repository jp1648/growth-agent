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

The mock and single-post publishing paths remain specific to Oddpair. Discovery ideas cannot enter their approval queues.

## Before any real API use

Obtain separate approval for paid reads and public posting. Review [X automation rules](https://help.x.com/en/rules-and-policies/x-automation) and [API pricing](https://docs.x.com/x-api/getting-started/pricing). Check app permissions and set an external developer-console spend limit. The worker estimates debits conservatively per mode database using 5 cents per ten-result search, 1 cent per lookup and 20 cents per linked post. Costs can change. No refunds or automatic budget resets. Changing modes or replacing a volume creates a separate ledger.

- For shadow, set AGENT_MODE to shadow, X_BEARER_TOKEN to an app-only token, optionally X_ACCOUNT_ID to the numeric owner ID for self-filtering, CAMPAIGN_ORIGIN to the real HTTPS site root and X_BUDGET_CENTS to 0 for setup. No search can leave the worker at zero. After explicit spend approval, use an approved integer from 1 to 5000. Shadow accepts only app credentials and the recent search route. Start only when ready to incur charges. Shadow previews never queue or send.
- For the single real post, first deploy the companion Oddpair campaign routes and configure a shared random ATTRIBUTION_KEY of at least 32 characters on both services. Confirm analytics disclosure, consent requirements and data retention for the audience. Set X_ACCOUNT_ID and X_USER_TOKEN using a user-context OAuth 2 grant with tweet.read, users.read and tweet.write. Set a positive approved budget, set AGENT_MODE to x and set ALLOW_ONE_POST to the same numeric account ID. Rotate ADMIN_KEY when moving from simulation. Use a fresh review of the exact public draft, account and link. A different account or destination cannot reuse an existing database.
- The live trial checks the account with users/me and registers the campaign before sending. It stops proposing after the first published receipt and measures for up to seven days. Attribution measures cookie-bearing visits and successful queue and match events. Real impressions are X's reported counts, which can lag or be missing. The worker pauses on unavailable metrics. Review the totals manually before relying on them.
- If a send is uncertain, leave it paused. Inspect the account for the exact post. Verify existing post checks the supplied post ID against the author and expanded text through a paid lookup. A mismatch leaves the reservation locked. If there is no verifiable post, investigate manually without resetting or retrying. The dashboard has no live reset.

## Verification

`npm test` exercises offline and simulated flows, including intercepted HTTP requests from the live client. It does not validate an actual X account, token, rates, permissions or public distribution. The health endpoint confirms service and database availability. Use authenticated status for campaign errors and Railway logs for worker failures.
