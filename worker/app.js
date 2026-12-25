const byId = (id) => document.getElementById(id);
let key = "";
function button(parent, text, onClick, primary = false) {
  const node = document.createElement("button");
  node.textContent = text;
  node.onclick = onClick;
  if (primary) node.className = "primary";
  parent.append(node);
}
function line(parent, tag, text, style = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = style;
  parent.append(element);
  return element;
}
function render({
  paidDiscovery = true,
  pool,
  reviewOnly,
  kind,
  management,
  sprint,
  account,
  running,
  now,
  last,
  queue,
  terms,
  rates,
  spentCents,
  ops,
  error,
}) {
  const c = management?.campaign;
  renderPool(pool, management, paidDiscovery);
  renderCampaign(c, terms, ops?.halted || !paidDiscovery);
  renderAccount(management, ops?.halted, sprint, reviewOnly);
  renderSprint(sprint, management, spentCents, ops?.halted, paidDiscovery);
  renderOverview(management, ops);
  renderBudget(kind === "simulation" ? null : ops);
  renderResearch(management, ops?.halted, paidDiscovery);
  renderExperiments(c?.experiments);
  const scanCost = c?.scanCents ?? 5;
  byId("scanPrice").textContent =
    "Each scan reserves up to " +
    scanCost +
    "¢. Scanning never publishes." +
    (c ? "" : " Pause before changing topics.");
  if (!paidDiscovery)
    byId("scanPrice").textContent = "Paid discovery disabled.";
  const editorial = kind === "shadow";
  byId("deskTitle").textContent = c
    ? c.name + " campaign"
    : editorial
      ? "Discovery desk"
      : "Post review";
  byId("editorial").hidden = byId("outcomes").hidden = !editorial;
  byId("outcomes").hidden = !editorial || !!c;
  byId("subjects").hidden = !!c;
  if (editorial) {
    byId("terms").value = terms.join(", ");
    byId("terms").disabled = byId("saveTopics").disabled = running;
    const summary = byId("rates");
    summary.replaceChildren();
    for (const row of rates) {
      line(
        summary,
        "strong",
        row.format +
          " · " +
          row.posts +
          " posts · " +
          row.impressions.toLocaleString() +
          " impressions",
      );
      line(
        summary,
        "p",
        row.repostsPerThousand +
          " reposts / 1k · " +
          (row.followsPerThousand == null
            ? "Follows unknown"
            : row.followsPerThousand +
              " follows / 1k (" +
              row.measuredFollows +
              " measured posts)"),
      );
    }
  }
  const simulated = kind === "simulation";
  byId("login").hidden = true;
  byId("desk").hidden = byId("logout").hidden = false;
  byId("mode").textContent = management
    ? "MANAGED · APPROVAL REQUIRED"
    : {
        simulation: "SIMULATION · NO X TRAFFIC",
        shadow: "READ ONLY · PAID X READS",
        x: "LIVE · PUBLIC POSTING",
      }[kind];
  byId("detail").textContent = [
    ops?.halted
      ? "Global stop active"
      : sprint
        ? sprint.running
          ? "Sprint active"
          : "Sprint inactive"
        : running
          ? "Discovery running"
          : "Schedule paused",
    now,
    management ? "@" + management.handle : "Account " + account,
    simulated
      ? "All figures are synthetic"
      : "Estimated spend $" + (spentCents / 100).toFixed(2),
  ].join("  ·  ");
  byId("notice").textContent = error ?? "";
  renderNavigation(ops);
  const controls = byId("actions");
  controls.replaceChildren();
  const action = (name) => () => request({ action: name });
  if (paidDiscovery && editorial && !running && !ops?.halted)
    button(controls, "Scan once · ≤" + scanCost + "¢", action("scan"), true);
  if (!sprint && !ops?.halted)
    button(
      controls,
      running ? "Run cycle" : editorial ? "Start every 15 min" : "Start & scan",
      action(running ? "tick" : "start"),
      !editorial,
    );
  button(controls, "Refresh", () => request());
  if (running) button(controls, "Pause", action("pause"));
  if (simulated && running)
    button(controls, "Skip 15 minutes", action("advance"));
  if (simulated && !running)
    button(controls, "Reset simulation", () => {
      if (confirm("Clear the simulated queue and receipts?"))
        request({ action: "reset" });
    });
  byId("result").textContent = last
    ? last.action === "explore"
      ? (last.picks[0]?.topic ?? "No qualifying topics")
      : last.action.toUpperCase()
    : "Ready to start";
  byId("stats").textContent = last
    ? [
        last.now,
        last.scanned == null ? "" : last.scanned + " signals",
        last.top ? "Top score " + last.top : "",
        ...(last.warnings ?? []),
      ]
        .filter(Boolean)
        .join(" · ")
    : "Start a scan to find a draft. You choose what gets approved.";
  const container = byId("queue");
  container.replaceChildren();
  if (editorial && last?.preview) {
    line(container, "small", "PREVIOUS CAMPAIGN PREVIEW");
    line(container, "p", last.preview.text, "copy");
  }
  if (editorial && last?.action === "explore") {
    for (const pick of c?.intelligence ? [] : last.picks) {
      if (sprint) {
        line(
          container,
          "p",
          pick.topic +
            " · score " +
            pick.score +
            " · " +
            pick.likes +
            " likes · " +
            pick.reposts +
            " reposts" +
            (pick.gain == null
              ? ""
              : " · +" + pick.gain + " recent interactions"),
        );
        continue;
      }
      const link = document.createElement("a");
      link.href = "https://x.com/i/web/status/" + pick.signalId;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent =
        pick.topic +
        " · " +
        pick.ageMinutes +
        " min old · " +
        pick.reposts +
        " reposts ↗";
      container.append(link);
      if (c && pick.reply) {
        line(
          container,
          "p",
          pick.evidence.join(" + ") +
            " · " +
            pick.likes +
            " likes · " +
            pick.replies +
            " replies · score " +
            pick.score +
            " including " +
            pick.bonus +
            " from campaign results",
        );
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Reply and quote ideas · manual only";
        details.append(summary);
        line(
          details,
          "p",
          "Read the source before engaging. Use these only if relevant and welcome.",
        );
        line(details, "p", pick.context);
        line(details, "strong", "Reply");
        line(details, "p", pick.reply);
        line(details, "strong", "Quote");
        line(details, "p", pick.quote);
        container.append(details);
      }
    }
    for (const idea of last.ideas) {
      const card = document.createElement("article");
      container.append(card);
      line(
        card,
        "small",
        idea.format === "series"
          ? "SERIES · RESEARCH NEEDED"
          : idea.format.toUpperCase() + " · DRAFT",
      );
      if (idea.audience) line(card, "strong", " · " + idea.audience);
      line(card, "p", idea.text, "copy");
      if (!ops?.halted && management?.connected && !management.draft)
        button(card, "Edit & review", () => compose(idea));
    }
  }

  for (const { draft, status, metrics, postId } of queue.reverse()) {
    const card = document.createElement("article");
    container.append(card);
    line(
      card,
      "small",
      status.toUpperCase() + "  /  " + draft.topic.toUpperCase(),
    );
    line(card, "p", draft.text, "copy");
    line(
      card,
      "p",
      postId
        ? "Receipt " + postId
        : "Due " + draft.due + " · Expires " + draft.expires,
    );
    if (metrics)
      line(
        card,
        "p",
        Object.entries(metrics)
          .map(([name, count]) => count + " " + name)
          .join(" · "),
      );
    if (status === "pending" && running && !ops?.halted) {
      button(
        card,
        simulated ? "Approve simulation" : "Approve public post",
        () => {
          if (
            simulated ||
            confirm(
              "Publish this exact post to X account " + account + " when due?",
            )
          )
            request({ action: "approve", id: draft.id });
        },
        true,
      );
      button(card, "Reject", () => request({ action: "reject", id: draft.id }));
    }
    if (status === "reserved" && kind === "x")
      button(card, "Verify existing post", () => {
        const postId = prompt(
          "Enter the X post ID. This checks the author and content without sending again.",
        );
        if (postId) request({ action: "reconcile", id: draft.id, postId });
      });
  }
}
let latestRequest = 0;
async function request(command, path = "/command") {
  const requestNumber = ++latestRequest;
  try {
    const result = await fetch(command ? path : "/status", {
      method: command ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const data = await result.json();
    if (!result.ok)
      throw Error(
        path === "/pool" && command?.action === "review"
          ? "Draft unavailable. Check the source age, author and safety. If no cue matched, write a distinct personal reply."
          : data.error,
      );
    if (requestNumber !== latestRequest) return;
    if (path === "/oauth/start") return location.assign(data.url);
    render(data);
    byId("notice").classList.toggle(
      "success",
      command?.action === "relationship" && !data.error,
    );
    if (command?.action === "relationship" && !data.error) {
      byId("notice").textContent =
        "Relationship record updated. No message was sent.";
    }
  } catch (error) {
    if (["publish", "schedule", "halt", "resume"].includes(command?.action))
      await request();
    byId("notice").classList.remove("success");
    byId("notice").textContent = error.message;
    byId("notice").scrollIntoView({ block: "center" });
  }
}
document.querySelector("#login form").onsubmit = (event) => {
  event.preventDefault();
  key = byId("key").value.trim();
  byId("key").value = "";
  request();
};
byId("logout").onclick = () => location.reload();

byId("subjects").onsubmit = (event) => {
  event.preventDefault();
  const terms = byId("terms")
    .value.toLowerCase()
    .split(",")
    .map((term) => term.trim());
  if (
    terms.length > 10 ||
    new Set(terms).size !== terms.length ||
    terms.some(
      (term) =>
        term.length < 2 ||
        term.length > 40 ||
        !/^[a-z0-9]+(?: [a-z0-9]+)*$/.test(term),
    )
  ) {
    byId("notice").textContent =
      "Use up to ten distinct phrases of 2–40 characters. Letters, numbers and single spaces only.";
    return;
  }
  request({ action: "topics", terms });
};
byId("measure").onsubmit = (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  request({
    action: "outcome",
    result: {
      postId: form.get("postId"),
      format: form.get("format"),
      impressions: Number(form.get("impressions")),
      reposts: Number(form.get("reposts")),
      follows: form.get("follows") === "" ? null : Number(form.get("follows")),
    },
  });
};

const accountAction = (action, fields = {}) =>
  request({ action, ...fields }, "/account");
if (location.hash === "#connection-failed" || location.hash === "#connected") {
  byId("notice").textContent =
    location.hash === "#connected"
      ? "Account verified. Unlock to continue."
      : "Connection failed. Check your X account and app settings, then reconnect.";
  history.replaceState(null, "", "/");
}
function compose({ format, text, audience, series }) {
  const editor = byId("composer");
  if (
    editor.value &&
    editor.value !== text &&
    !confirm("Replace your unsaved text?")
  )
    return;
  if (audience) byId("audience").value = audience;
  if (byId("slot")) {
    byId("slot").value = series ?? "";
    byId("slot").onchange();
  }
  editor.value = text;
  byId("format").value = format;
  editor.focus();
}
function renderAccount(m, halted, sprint, reviewOnly) {
  const panel = byId("management");
  const c = m?.campaign;
  const prevSlot = byId("slot")?.value;
  const prevAudience = byId("audience")?.value;
  const previous = byId("composer")?.value;
  const previousFormat = byId("format")?.value;
  panel.replaceChildren();
  panel.hidden = !m;
  if (!m) return;
  const handle = "@" + m.handle;
  line(panel, "small", m.connected ? "CONNECTED · X" : "X ACCOUNT");
  line(panel, "h2", handle);
  if (!m.connected && m.ideas.length) {
    let index = 0;
    const preview = document.createElement("p");
    preview.className = "copy";
    preview.setAttribute("aria-live", "polite");
    panel.append(preview);
    button(panel, "Preview a suggestion · free", () => {
      preview.textContent = m.ideas[index++ % m.ideas.length].text;
    });
  }
  if (!m.ready) {
    line(
      panel,
      "p",
      "Add X_CLIENT_ID and X_CLIENT_SECRET to the service and deploy. Set the X app callback to " +
        m.callback,
      "copy",
    );
    return;
  }
  if (!m.connected) {
    line(
      panel,
      "p",
      "Authorize read, write and offline access on X. Account verification reserves 1¢. Unlock this desk again when you return.",
    );
    if (!halted)
      button(
        panel,
        "Connect " + handle,
        () => request({}, "/oauth/start"),
        true,
      );
    return;
  }
  line(
    panel,
    "p",
    "Only your approval sends a post. Allow six hours between posts, up to two per 24 hours.",
  );
  if (reviewOnly) line(panel, "p", "Review only · public actions disabled");
  const d = m.draft;
  if (!d && halted) {
    line(panel, "p", "Release the global stop to compose a post.");
  } else if (!d) {
    const editor = document.createElement("textarea");
    editor.id = "composer";
    editor.rows = 4;
    editor.maxLength = c?.maxLength ?? 280;
    if (c) {
      line(panel, "small", "AUDIENCE");
      const audience = document.createElement("select");
      audience.id = "audience";
      audience.setAttribute("aria-label", "Audience");
      for (const row of c.strategy)
        audience.add(new Option(row.topic, row.topic));
      if (prevAudience) audience.value = prevAudience;
      panel.append(audience);
      const slot = document.createElement("select");
      slot.id = "slot";
      slot.setAttribute("aria-label", "Post series");
      slot.add(new Option("Campaign link", ""));
      for (const s of c.distribution?.series ?? [])
        slot.add(new Option(s.name + " · " + s.placement, s.name));
      if (c.distribution) panel.append(slot);
      const detail = document.createElement("p");
      panel.append(detail);
      slot.onchange = () => {
        const s = c.distribution?.series.find((s) => s.name === slot.value);
        editor.maxLength = s?.placement === "standalone" ? 240 : c.maxLength;
        audience.disabled = !!s;
        if (s) audience.value = s.audience;
        detail.textContent =
          s?.placement === "standalone"
            ? "Link-free post · " + s.direction
            : "Up to " +
              c.maxLength +
              " characters. Review adds “" +
              c.disclosure +
              "” and a unique link to " +
              c.site;
      };
      slot.value = prevSlot ?? "";
      slot.onchange();
    }
    editor.placeholder = "Choose an idea below or write a post…";
    editor.setAttribute("aria-label", "Post text");
    const format = document.createElement("select");
    format.id = "format";
    format.setAttribute("aria-label", "Post format");
    for (const name of c && !c.event
      ? ["observation", "question"]
      : ["observation", "question", "series"])
      format.add(new Option(name, name));
    if (previous) {
      editor.value = previous;
      format.value = previousFormat;
    }
    panel.append(editor, format);
    if (c) {
      const event = m.ideas.find((idea) => idea.format === "series");
      if (event)
        button(panel, "Preview event invitation", () => compose(event));
      if (c.model)
        button(panel, "Generate with AI · provider rates", () =>
          accountAction("generate", {
            audience: byId("audience").value,
            ...(byId("slot")?.value ? { series: byId("slot").value } : {}),
          }),
        );
      else line(panel, "p", "Using campaign templates. No model connected.");
      if (m.generated) {
        line(panel, "p", m.generated.text, "copy");
        button(panel, "Use generated draft", () => compose(m.generated));
      }
    }
    let next = 0;
    if (m.ideas.length)
      button(panel, "Suggest a post · free", () => {
        const pool = c
          ? m.ideas.filter((i) => i.audience === byId("audience").value)
          : m.ideas;
        if (pool.length) compose(pool[next++ % pool.length]);
        else line(panel, "p", "No unused templates for this audience.");
      });
    button(
      panel,
      "Review draft",
      () => {
        if (
          c &&
          format.value === "series" &&
          !m.ideas.some(
            (i) => i.format === "series" && i.text === editor.value.trim(),
          )
        )
          return line(
            panel,
            "p",
            "Use the exact event template or select another format.",
          );
        if (editor.value.trim())
          accountAction("draft", {
            format: format.value,
            text: editor.value,
            ...(c ? { audience: byId("audience").value } : {}),
            ...(byId("slot")?.value ? { series: byId("slot").value } : {}),
          });
      },
      true,
    );
  } else {
    const valid = (d.campaign ?? null) === (c?.key ?? null);
    if (!valid)
      line(
        panel,
        "p",
        "This review belongs to another campaign. Discard it to start here.",
      );
    if (d.audience) line(panel, "small", d.audience);
    line(panel, "p", d.text, "copy");
    const id = d.id;
    if (d.attempted) {
      line(
        panel,
        "p",
        "Send attempted. Check X before continuing. This approval cannot be reused.",
      );
      button(panel, "Verify receipt · 1¢", () => {
        const postId = prompt("Existing X post ID");
        if (postId) accountAction("verify", { id, postId });
      });
      button(panel, "Close unresolved attempt", () => {
        if (
          confirm(
            "Checked X? Archive this attempt without retrying? The posting cooldown still applies.",
          )
        )
          accountAction("archive", { id });
      });
    } else {
      line(
        panel,
        "p",
        "Review expires " + new Date(d.expires).toLocaleString(),
      );
      if (d.scheduledAt)
        line(
          panel,
          "strong",
          (Date.now() >= d.expires
            ? "Expired without sending"
            : d.dispatchStarted
              ? "Dispatch started · check receipt"
              : "Scheduled once") +
            " · " +
            new Date(d.scheduledAt).toLocaleString(),
        );
      if (
        !reviewOnly &&
        !halted &&
        !d.scheduledAt &&
        valid &&
        (!c || c.tracked) &&
        Date.now() < d.expires
      )
        button(
          panel,
          "Approve & publish now · 21¢ reserved",
          () => {
            if (
              confirm(
                "Publish publicly as " +
                  handle +
                  " now? Reserve 21¢ from the X budget.\n\n" +
                  d.text,
              )
            )
              accountAction("publish", { id });
          },
          true,
        );
      if (
        !d.scheduledAt &&
        !reviewOnly &&
        !halted &&
        d.standalone &&
        valid &&
        sprint?.running &&
        Date.now() < d.expires &&
        c?.distribution?.windows?.length
      ) {
        const when = c.distribution.windows[0].at;
        if (when > Date.now() && when + 300000 < sprint.end)
          button(panel, "Schedule once · " + dateLabel(when), () => {
            if (
              confirm(
                "Publish this exact post once as " +
                  handle +
                  " at " +
                  dateLabel(when) +
                  "? Allow up to 21¢ for delivery.\n\n" +
                  d.text,
              )
            )
              accountAction("schedule", {
                id,
                at: new Date(when).toISOString(),
              });
          });
      }
      button(panel, d.scheduledAt ? "Cancel schedule" : "Discard", () => {
        if (!d.scheduledAt || confirm("Cancel this scheduled post?"))
          accountAction("discard", { id });
      });
    }
  }
  button(panel, "Disconnect", () => {
    if (
      confirm(
        "Remove the saved connection? Also revoke the app in X settings to cancel its grant.",
      )
    )
      accountAction("disconnect");
  });
  if (m.posts.length) line(panel, "h3", "Post history");
  for (const post of m.posts) {
    if (post.postId) {
      const next = c?.distribution?.latest.find(
        (item) => item.postId === post.postId,
      )?.next;
      line(
        panel,
        "small",
        [
          post.lifecycle ?? "Published",
          dateLabel(post.attempted),
          post.series ?? post.audience,
        ]
          .filter(Boolean)
          .join(" · "),
      );
      if (next) line(panel, "p", next);
      if (post.samples?.length)
        grid(
          fold(panel, "Measurement history"),
          ["Measured", "Impressions", "Actions"],
          post.samples.map((x) => [
            dateLabel(x.at),
            num(x.impressions),
            num(x.actions),
          ]),
        );
    }
    line(panel, "p", post.text, "copy");
    if (!post.postId) {
      line(panel, "small", "Unconfirmed send · archived");
      continue;
    }
    const link = document.createElement("a");
    link.href = "https://x.com/i/web/status/" + post.postId;
    link.textContent = "Open on X ↗ ";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    panel.append(link);
    if (!halted)
      button(panel, "Refresh metrics · 1¢", () =>
        accountAction("measure", { postId: post.postId }),
      );
    if (
      !reviewOnly &&
      !halted &&
      c?.distribution?.siteFeature &&
      !post.standalone
    ) {
      for (const action of ["feature", "unfeature"])
        button(
          panel,
          action === "feature" ? "Feature on site · 1¢" : "Remove from site",
          () => {
            if (confirm(action + " this post on " + c.site + "?"))
              accountAction(action, { postId: post.postId });
          },
        );
    }
    if (c && post.funnel) {
      const f = post.funnel;
      line(
        panel,
        "strong",
        [f.clicks, f.joins, f.matches]
          .map((n, i) => n + " " + c.labels[i])
          .join(" → "),
      );
      line(
        panel,
        "p",
        post.audience +
          " · updated " +
          new Date(post.measured).toLocaleString(),
      );
      if (f.matches)
        line(
          panel,
          "p",
          "Estimated X publishing and measurement cost per conversion $" +
            ((21 + (post.reads ?? 1)) / 100 / f.matches).toFixed(3) +
            " · excludes discovery and model costs",
        );
    }
    const stats = post.metrics;
    if (stats)
      line(
        panel,
        "p",
        stats.impression_count +
          " impressions · " +
          stats.retweet_count +
          " reposts · " +
          stats.like_count +
          " likes · " +
          stats.reply_count +
          " replies",
      );
  }
}

function renderCampaign(c, terms, halted) {
  const panel = byId("campaign");
  panel.replaceChildren();
  panel.hidden = !c;
  if (!c) return;
  const d = c.distribution;
  if (d) {
    line(panel, "small", "ACCOUNT GROWTH");
    line(panel, "p", d.voice);
    line(panel, "h3", "Series performance");
    for (const s of d.series)
      line(
        panel,
        "p",
        s.name +
          " · " +
          s.posts +
          " posts · " +
          s.impressions +
          " impressions · " +
          s.actions +
          (s.placement === "campaign"
            ? " conversions"
            : " replies and reposts"),
      );

    if (!halted)
      for (const r of c.strategy)
        button(
          panel,
          "Research " + r.topic + " · " + (c.scanCents ?? 5) + "¢",
          () => request({ action: "scan", audience: r.topic }),
        );
    for (const r of c.intelligence ? [] : d.signals) {
      const a = document.createElement("a");
      a.href = "https://x.com/i/web/status/" + r.signalId;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent =
        r.topic +
        " · " +
        r.replies +
        " replies · " +
        r.reposts +
        " reposts · research only ↗";
      panel.append(a, document.createElement("br"));
    }
  }
  line(panel, "small", "CAMPAIGN BRIEF");
  line(panel, "p", c.brief);
  line(panel, "strong", c.labels[2] + " per 1,000 impressions");
  line(
    panel,
    "p",
    c.labels.join(" → ") +
      " · " +
      (c.tracked
        ? "Measured posts update rankings."
        : "Attribution key missing. Publishing disabled."),
  );
  for (const r of c.strategy) {
    const row = document.createElement("div");
    row.className = "strategy";
    line(row, "strong", r.topic);
    line(
      row,
      "span",
      r.rate === null
        ? "No measured posts"
        : r.rate +
            " / 1k · " +
            r.conversions +
            " from " +
            r.impressions +
            " impressions",
    );
    line(row, "span", "+" + r.bonus);
    panel.append(row);
  }
  line(panel, "p", "Search terms include " + terms.join(", ") + ".");
  if (c.event) line(panel, "p", "Event · " + c.event);
}

function renderSprint(s, m, spent, halted, paidDiscovery) {
  const panel = byId("sprint");
  panel.replaceChildren();
  panel.hidden = !s;
  if (!s) return;
  const p = s.progress;
  line(panel, "small", "14-DAY CAMPAIGN · ORIGINAL POSTS ONLY");
  line(
    panel,
    "h2",
    (p ? p.joins.toLocaleString() : "—") +
      " / " +
      s.goal.toLocaleString() +
      " " +
      (m.campaign?.labels?.[1] ?? "queue entrants"),
  );
  const progress = document.createElement("progress");
  progress.max = s.goal;
  if (p) progress.value = p.joins;
  progress.setAttribute("aria-label", "Distinct participating browsers");
  panel.append(progress);
  line(
    panel,
    "p",
    p
      ? p.matches.toLocaleString() +
          " " +
          (m.campaign?.labels?.[2] ?? "matched") +
          " · distinct consenting browsers from campaign links · " +
          new Date(p.at).toLocaleString()
      : "Awaiting site totals",
  );
  line(
    panel,
    "strong",
    "$" +
      (spent / 100).toFixed(2) +
      " of $" +
      (s.limit / 100).toFixed(2) +
      " X estimate",
  );
  line(
    panel,
    "p",
    (paidDiscovery ? "Scheduled discovery, " : "Paid discovery off · ") +
      "daily drafts and automatic insights. Ends " +
      new Date(s.end).toLocaleString() +
      ". Only approved originals can be scheduled. Replies stay in review.",
  );
  if (s.issues.length)
    line(panel, "p", "Check these tasks · " + s.issues.join(", "));
  if (!halted && Date.now() < s.end)
    button(panel, s.paused ? "Resume sprint" : "Pause sprint", () =>
      request({ action: s.paused ? "start" : "pause" }),
    );
  button(panel, "Refresh report", () => request());
  for (const idea of s.ideas) {
    line(
      panel,
      "small",
      idea.audience + " · " + idea.angle + " · " + idea.reasons.join(", "),
    );
    line(panel, "p", idea.text, "copy");
    if (!halted && m.connected && !m.draft)
      button(panel, "Edit for review", () => compose(idea));
  }
}

const num = (n) =>
  Number.isFinite(n)
    ? n.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : "—";
const money = (cents) =>
  Number.isFinite(cents) ? "$" + (cents / 100).toFixed(2) : "—";
const dateLabel = (at) =>
  at == null
    ? "—"
    : new Date(at).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
function panelFor(id, data) {
  const panel = byId(id);
  panel.replaceChildren();
  panel.hidden = !data;
  return panel;
}
function fold(parent, title) {
  const details = line(parent, "details", "");
  line(details, "summary", title);
  return details;
}
function grid(parent, headers, rows) {
  const wrap = line(parent, "div", "", "grid-wrap");
  wrap.tabIndex = 0;
  const table = line(wrap, "table", "");
  const head = table.createTHead().insertRow();
  for (const h of headers) line(head, "th", h).scope = "col";
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const cell of row) line(tr, "td", cell);
  }
}
function metrics(parent, pairs) {
  const list = line(parent, "dl", "", "metrics");
  for (const [label, value] of pairs) {
    const metric = line(list, "div", "");
    line(metric, "dt", label);
    line(metric, "dd", value);
  }
}
function renderNavigation(ops) {
  const nav = panelFor("jump", ops);
  if (!ops) return;
  const links = line(nav, "div", "", "links");
  for (const [id, title] of Object.entries({
    overview: "Overview",
    sprint: "Sprint",
    pool: "Saved accounts",
    opportunities: "Conversations",
    creators: "Creators",
    experiments: "Experiments",
    budget: "Budget",
    campaign: "Audience",
    management: "Posts",
    editorial: "Discovery",
  })) {
    if (!byId(id).hidden) line(links, "a", title).href = "#" + id;
  }
  button(nav, ops.halted ? "Release stop" : "Stop all", () => {
    if (
      !ops.halted ||
      confirm(
        "Release the global stop? Approved posts within their dispatch window may publish.",
      )
    )
      request({ action: ops.halted ? "resume" : "halt" });
  });
  nav.lastElementChild.className = ops.halted ? "primary" : "stop";
}
function renderOverview(m, ops) {
  const c = m?.campaign,
    e = c?.experiments?.summary,
    d = c?.distribution,
    f = d?.followers;
  const panel = panelFor("overview", c);
  if (!c) return;
  line(panel, "small", "ACCOUNT OVERVIEW");
  line(
    panel,
    "h2",
    ops?.halted ? "Global stop active" : "Campaign totals for @" + m.handle,
  );
  if (ops?.halted)
    line(
      panel,
      "p",
      "New work is stopped. Check scheduled posts before resuming.",
      "warning",
    );
  const ratio = e?.impressions
    ? num((100 * e.actions) / e.impressions) + "%"
    : "—";
  metrics(panel, [
    ["Followers", num(f?.count)],
    ["Net change", f?.change > 0 ? "+" + num(f.change) : num(f?.change)],
    ["Impressions", e?.measured ? num(e.impressions) : "—"],
    ["Median per post", e?.measured ? num(e.medianImpressions) : "—"],
    ["Replies + reposts", e?.measured ? num(e.actions) : "—"],
    ["Actions / impressions", ratio],
  ]);
  if (f)
    line(
      panel,
      "p",
      "Follower change since " +
        dateLabel(f.since) +
        " · sampled " +
        dateLabel(f.at) +
        ". Changes are account-wide.",
    );
  if (d?.history?.length)
    grid(
      fold(panel, "Follower history"),
      ["Sampled", "Followers"],
      d.history
        .slice()
        .reverse()
        .map((s) => [dateLabel(s.at), num(s.count)]),
    );
  if (e) {
    line(
      panel,
      "p",
      num(e.measured) +
        " measured posts · " +
        num(e.tracked) +
        " with site data. A dash indicates unavailable data.",
    );
    if (e.tracked) {
      line(
        panel,
        "strong",
        [e.visits, e.joins, e.matches]
          .map((v, i) => num(v) + " " + c.labels[i])
          .join(" → "),
      );
      line(
        panel,
        "p",
        num(e.visitRate) +
          " visits per 1,000 linked impressions · " +
          num(e.conversionRate) +
          " final outcomes per 1,000 visits.",
      );
    }
  }
  const intel = c.intelligence;
  if (intel) {
    const active = intel.opportunities.filter((o) => o.expiresAt > Date.now());
    const next = active.find(
      (o) =>
        (o.authorization === "REVIEW_REQUIRED" &&
          o.recommendedAction === "DRAFT_REPLY") ||
        o.recommendedAction === "WEB_REVIEW",
    );
    line(panel, "h3", "Conversation review");
    line(
      panel,
      "p",
      next
        ? next.topic +
            " ranks highest among current reviews. " +
            next.evidence.join(" · ")
        : "No conversations currently qualify for a reply suggestion.",
    );
    line(
      panel,
      "a",
      "See " + num(active.length) + " current opportunities ↓",
    ).href = "#opportunities";
  }
  const dft = m.draft;
  if (dft?.scheduledAt) {
    const status =
      dft.attempted || dft.dispatchStarted
        ? "Check delivery"
        : Date.now() >= dft.expires
          ? "Expired"
          : "Scheduled";
    const task = line(panel, "div", "", "task");
    line(task, "strong", status + " · " + dateLabel(dft.scheduledAt));
    line(task, "p", dft.text);
    const series = d?.series?.find((s) => s.name === dft.series);
    if (series)
      line(
        task,
        "p",
        series.audience + " · " + series.name + " · " + series.placement,
      );
    line(task, "a", "View in posts ↓").href = "#management";
  }
  if (d?.series?.length && !dft?.scheduledAt && !ops?.halted) {
    const top = d.series[0],
      window = d.windows[0];
    line(panel, "h3", "Next experiment");
    line(
      panel,
      "strong",
      top.name + " · " + top.audience + " · " + dateLabel(window.at),
    );
    line(panel, "p", top.direction);
    line(
      panel,
      "p",
      "Series priority " +
        num(top.priority) +
        " · relative weight " +
        top.weight +
        " · " +
        top.posts +
        " posts · recent topic score " +
        num(top.buzz) +
        ". Suggested time has " +
        window.posts +
        " measured posts. This is a recommendation only.",
    );
  }
  button(panel, "Refresh dashboard", () => request());
}
function renderBudget(ops) {
  const panel = panelFor("budget", ops);
  if (!ops) return;
  line(panel, "small", "OPERATIONS");
  line(panel, "h2", "Budget and activity");
  metrics(panel, [
    ["X estimate", money(ops.spentCents)],
    ["X limit", money(ops.limitCents)],
    ["Today (UTC)", money(ops.todayCents)],
    ["Daily target", money(ops.dailyTargetCents)],
    ["Model calls", num(ops.modelCalls)],
    ["Model tokens", num(ops.modelTokens)],
  ]);
  line(
    panel,
    "p",
    "The X estimate includes reservations. Model usage covers " +
      num(ops.modelReported) +
      " calls with reported tokens since usage tracking began. " +
      (ops.modelCostUsd == null
        ? "Model cost unavailable."
        : "Estimated model cost $" + ops.modelCostUsd.toFixed(4) + "."),
  );
  if (ops.events?.length)
    grid(
      fold(panel, "Recent operations"),
      ["Time", "Operation", "X estimate"],
      ops.events
        .slice()
        .sort((a, b) => b.at - a.at)
        .map((e) => [dateLabel(e.at), e.kind, money(e.cents)]),
    );
}
function renderExperiments(e) {
  const panel = panelFor("experiments", e);
  if (!e) return;
  line(panel, "small", "EXPERIMENTS");
  line(panel, "h2", "Which approaches earn responses?");
  line(panel, "p", e.recommendation, "task");
  if (!e.rows.length)
    return line(
      panel,
      "p",
      "Measured posts appear once they are at least an hour old.",
    );
  line(
    panel,
    "p",
    "Only posts at least an hour old qualify. Rates count replies and reposts per 1,000 impressions. The approximate 95% interval reflects sampling uncertainty. Small experiments can look better or worse by chance.",
  );
  grid(
    panel,
    [
      "Dimension",
      "Group",
      "Posts",
      "Impressions",
      "Actions",
      "Rate",
      "95% interval",
    ],
    e.rows.map((r) => [
      r.dimension,
      r.label,
      num(r.posts),
      num(r.impressions),
      num(r.actions),
      num(r.rate),
      r.lower == null || r.upper == null
        ? "—"
        : num(r.lower) + " – " + num(r.upper),
    ]),
  );
}

function creatorName(c) {
  return c.username ? "@" + c.username : "Creator " + c.creatorId;
}
function logButton(parent, c, action, title, postId) {
  button(parent, title, async () => {
    const name = creatorName(c);
    const warning = {
      contact:
        "Record that you already contacted " +
        name +
        " on post " +
        postId +
        "?",
      response: "Record a response from " + name + " on post " + postId + "?",
      block: "Permanently exclude " + name + " from all campaigns?",
      optout:
        "Record an opt-out and permanently exclude " +
        name +
        " from all campaigns?",
    }[action];
    if (!confirm(warning + " This changes local records only.")) return;
    const entry = {
      action,
      creatorId: c.creatorId,
      ...(postId ? { postId } : {}),
    };
    await accountAction("relationship", { entry });
  });
}
function exclusions(parent, c) {
  logButton(parent, c, "optout", "Record opt-out");
  logButton(parent, c, "block", "Exclude permanently");
}
function renderResearch(m, halted, paidDiscovery) {
  const intel = m?.campaign?.intelligence;
  const panel = panelFor("opportunities", intel);
  const roster = panelFor("creators", intel);
  if (!intel) return;
  const list = intel.creators;
  const lookup = new Map(list.map((c) => [c.creatorId, c]));
  const visible = intel.opportunities.filter(
    (o) =>
      o.expiresAt > Date.now() &&
      lookup.has(o.creatorId) &&
      !lookup.get(o.creatorId).suppressed,
  );
  line(panel, "small", "CONVERSATIONS · REVIEW ONLY");
  line(panel, "h2", "Where could we contribute?");
  line(
    panel,
    "p",
    intel.updatedAt
      ? num(intel.scanned) + " signals scanned · " + dateLabel(intel.updatedAt)
      : "Waiting for the first scan.",
  );
  if (paidDiscovery && m.connected && !halted)
    button(
      panel,
      "Check public mentions · ≤" + m.campaign.scanCents + "¢",
      () => request({ action: "mentions" }),
    );
  if (m.campaign.mentionCheck)
    line(
      panel,
      "p",
      "Last check · " +
        dateLabel(m.campaign.mentionCheck.at) +
        " · " +
        m.campaign.mentionCheck.count +
        " standalone mentions checked. Conversation and safety filters still apply.",
    );
  const manual = m.campaign.webReview === true;
  if (m.connected && !halted) {
    line(panel, "h3", "Browser reply drafts");
    line(
      panel,
      "p",
      !paidDiscovery
        ? manual
          ? "On · Review saved accounts above. Replies require an individual decision in X."
          : "Off · Enable to review saved accounts."
        : manual
          ? "On · Future scans may suggest replies to open conversations without a mention. Read the original, check you’re signed in as @" +
            m.handle +
            " and send only if welcome. X makes the final permission check."
          : "Off · Only API-eligible posts can get drafts. Turn on to include open conversations for manual review on the next scan.",
    );
    button(
      panel,
      manual ? "Turn off browser drafts" : "Turn on browser drafts",
      () => accountAction("webReview", { enabled: !manual }),
    );
  }
  const reasons = Object.entries(intel.rejections);
  if (reasons.length)
    grid(
      fold(panel, "Why signals were excluded"),
      ["Reason", "Count"],
      reasons.map(([reason, count]) => [reason, num(count)]),
    );
  if (!visible.length)
    line(
      panel,
      "p",
      paidDiscovery
        ? "No current opportunities. The agent will wait for stronger evidence."
        : "No active search results. Review the saved accounts queue instead.",
    );
  else
    line(
      panel,
      "p",
      "Read the full conversation and verify that a contribution would be welcome. Suggestions cannot be sent from here.",
    );
  for (const o of visible) {
    const c = lookup.get(o.creatorId);
    const web =
      manual &&
      !halted &&
      m.connected &&
      o.apiReply === "UNSUMMONED" &&
      o.authorization === "MANUAL_ONLY" &&
      o.recommendedAction === "WEB_REVIEW";
    const review =
      (web ||
        (o.authorization === "REVIEW_REQUIRED" &&
          o.recommendedAction === "DRAFT_REPLY")) &&
      o.candidates.length > 0;
    const card = line(panel, "div", "", "opportunity");
    line(
      card,
      "small",
      (web ? "MANUAL ON X" : review ? "REVIEW" : "OBSERVE ONLY") +
        " · SCORE " +
        num(o.score),
    );
    line(card, "h3", o.topic + " · " + creatorName(c));
    line(
      card,
      "strong",
      {
        MENTION: "API preflight passed · direct mention",
        QUOTE: "API preflight passed · verified quote",
        UNSUMMONED: "API unavailable · no invitation",
        RESTRICTED: "API unavailable · restricted replies",
        INCOMPLETE: "API unknown · missing context",
        DISCONNECTED: "API unavailable · disconnected",
      }[o.apiReply] ?? "API unknown · rescan required",
    );
    line(card, "p", o.evidence.join(" · "));
    if (o.scores) {
      const notes = fold(card, "How this was scored");
      line(
        notes,
        "p",
        "Factors are scored out of 100. The agent weights these scores and subtracts a penalty for saturation.",
      );
      grid(
        notes,
        ["Factor", "Score"],
        Object.entries(o.scores).map(([k, v]) => [k, num(v)]),
      );
    }
    line(
      card,
      "p",
      "Found " +
        dateLabel(o.discoveredAt) +
        " · expires " +
        dateLabel(o.expiresAt),
    );
    if (
      review &&
      !(c.cooldownUntil > Date.now()) &&
      /^[1-9][0-9]{0,19}$/.test(o.sourcePostId)
    ) {
      const source = line(card, "a", "Read original on X ↗");
      source.href = "https://x.com/i/web/status/" + o.sourcePostId;
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      const ideas = fold(card, "Compare suggested replies");
      ideas.ontoggle = () => {
        if (ideas.open && Date.now() >= o.expiresAt) {
          ideas.replaceChildren();
          line(ideas, "summary", "Expired · refresh the dashboard");
        }
      };
      for (const candidate of o.candidates) {
        line(ideas, "small", candidate.style + " · " + num(candidate.score));
        line(ideas, "p", candidate.text, "copy");
        if (web) {
          const compose = line(ideas, "a", "Review in X ↗");
          const url = new URL("https://twitter.com/intent/tweet");
          url.searchParams.set("in_reply_to", o.sourcePostId);
          url.searchParams.set("text", candidate.text);
          compose.href = url.href;
          compose.target = "_blank";
          compose.rel = "noopener noreferrer";
          compose.onclick = (event) => {
            if (Date.now() >= o.expiresAt) {
              event.preventDefault();
              compose.removeAttribute("href");
              compose.textContent = "Expired · refresh dashboard";
            }
          };
        }
      }
      if (m.connected)
        logButton(
          card,
          c,
          "contact",
          web ? "I sent a reply · record contact" : "Log previous contact",
          o.sourcePostId,
        );
    }
    if (m.connected) exclusions(card, c);
  }
  line(roster, "small", "CREATORS");
  line(roster, "h2", "Relationship history");
  if (!list.length) return line(roster, "p", "No creators recorded yet.");
  line(
    roster,
    "p",
    "Averages use observed posts only. Logging a contact or response updates private records. Exclusions apply across campaigns.",
  );
  const filter = line(roster, "input", "");
  filter.type = "search";
  filter.placeholder = "Filter by handle, audience or tier";
  filter.setAttribute("aria-label", filter.placeholder);
  const entries = line(roster, "div", "");
  const display = () => {
    entries.replaceChildren();
    const q = filter.value.trim().toLowerCase();
    const matching = list.filter((c) =>
      [creatorName(c), c.tier, ...c.topics, c.suppressed ? "excluded" : ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
    line(
      entries,
      "small",
      matching.length + " of " + list.length + " creators",
    );
    for (const c of matching) {
      const row = fold(
        entries,
        [
          creatorName(c),
          c.tier,
          c.suppressed ? "Excluded" : c.topics.join(", "),
        ].join(" · "),
      );
      line(
        row,
        "p",
        num(c.followers) +
          " followers · " +
          num(c.posts) +
          " observed posts · last seen " +
          dateLabel(c.lastSeen),
      );
      line(
        row,
        "p",
        "Per observed post · interactions " +
          num(c.averageEngagement) +
          " · replies " +
          num(c.averageReplies),
      );
      line(
        row,
        "p",
        num(c.contacts) +
          " contacts · " +
          num(c.responses) +
          " responses · last contact " +
          dateLabel(c.lastContact),
      );
      if (c.observedPostsPerDay != null)
        line(row, "p", num(c.observedPostsPerDay) + " observed posts per day");
      if (c.cooldownUntil)
        line(
          row,
          "strong",
          "Contact cooldown until " + dateLabel(c.cooldownUntil),
        );
      if (c.suppressed || !m.connected) continue;
      for (const postId of c.openPostIds ?? [])
        logButton(row, c, "response", "Log response · post " + postId, postId);
      exclusions(row, c);
    }
  };
  filter.oninput = display;
  display();
}

function renderPool(pool, m, paid) {
  const panel = panelFor("pool", pool?.total);
  if (!pool?.total) return;
  const send = (action, creatorId, extra = {}) =>
    request({ action, creatorId, ...extra }, "/pool");
  function link(parent, label, url) {
    const a = line(parent, "a", label + " ↗");
    a.href = url;
    a.target = "_blank";
    a.rel = "noreferrer";
    return a;
  }
  const status = (id) => "https://x.com/i/status/" + id;
  function receipt(parent, label, action, r) {
    button(parent, label, () => {
      const answer = prompt(
        "Paste the actual X post URL. This logs a manual report only.",
      );
      if (!answer) return;
      const match = answer
        .trim()
        .match(
          /^https:\/\/(?:www\.)?(?:twitter|x)\.com\/(\w+)\/status\/(\d{1,20})(?:\?.*)?$/,
        );
      if (
        !match ||
        (action === "contact" &&
          match[1].toLowerCase() !== m.handle.toLowerCase())
      )
        return alert("Check the post link and account.");
      send(action, r.creatorId, {
        receipt: match[2],
        ...(action === "contact" ? { postId: r.postId } : {}),
      });
    });
  }
  line(
    panel,
    "small",
    paid ? "SAVED ACCOUNTS" : "SAVED ACCOUNTS · PAID DISCOVERY OFF",
  );
  line(panel, "h2", "Conversations to review");
  metrics(panel, [
    ["Saved", pool.total],
    ["Drafts", pool.drafts.length],
    ["Reported sends", pool.contacts],
    ["Responses", pool.responses],
  ]);
  line(
    panel,
    "p",
    "Read the thread and check the author first. Skip unsafe or unwelcome conversations. Only record a send after posting from @" +
      m.handle +
      ".",
  );
  if (!pool.active)
    line(
      panel,
      "p",
      "Review requires an active sprint, a connected account and browser drafts enabled.",
    );
  for (const r of [...pool.drafts, ...pool.picks]) {
    const card = line(panel, "div", "", "opportunity");
    line(
      card,
      "strong",
      r.topic +
        " · " +
        (r.draft ? "Manual review" : r.reply ? "Commenter" : "Author"),
    );
    const links = line(card, "div", "", "links");
    link(links, "Profile", "https://x.com/i/user/" + r.creatorId);
    link(links, "Read source", status(r.postId));
    if (!pool.active) continue;
    if (r.draft) {
      line(card, "p", r.draft, "copy");
      line(card, "small", "Expires " + dateLabel(r.expires));
      const intent = new URL("https://twitter.com/intent/tweet");
      intent.searchParams.set("in_reply_to", r.postId);
      intent.searchParams.set("text", r.draft);
      const a = link(card, "Review in X", intent.href);
      a.onclick = (event) => {
        if (Date.now() >= r.expires) {
          event.preventDefault();
          request();
        }
      };
      receipt(card, "Log sent reply", "contact", r);
    } else {
      const details = fold(card, "Review a recent post");
      line(
        details,
        "p",
        "Use a post from the same account within 48 hours. Confirm replies are welcome. Source text is checked locally on the worker and discarded.",
      );
      const post = line(details, "input", "");
      post.value = status(r.postId);
      post.setAttribute("aria-label", "Post URL");
      const source = line(details, "textarea", "");
      source.placeholder = "Full public post text";
      const draft = line(details, "textarea", "");
      draft.placeholder =
        "Personal reply, or leave blank to try a campaign suggestion";
      button(details, "I checked this thread · prepare draft", () => {
        const match = post.value
          .trim()
          .match(
            /^https:\/\/(?:www\.)?(?:twitter|x)\.com\/(?:\w+|i\/web)\/status\/(\d{1,20})(?:\?.*)?$/,
          );
        if (!match || !source.value.trim())
          return alert("Enter a post link and full text.");
        send("review", r.creatorId, {
          postId: match[1],
          source: source.value.trim(),
          checked: true,
          ...(draft.value.trim() ? { draft: draft.value.trim() } : {}),
        });
      });
    }
    button(card, "Skip", () => send("skip", r.creatorId));
    button(card, "Exclude", () => {
      if (confirm("Exclude this creator from all campaigns?"))
        send("block", r.creatorId);
    });
  }
  if (pool.receipts.length) {
    const records = fold(panel, "Manually logged conversations");
    for (const r of pool.receipts) {
      const group = line(records, "div", "", "links");
      link(group, "Sent reply", status(r.receipt));
      if (r.response) link(group, "Response", status(r.response));
      else if (pool.active) receipt(group, "Log response", "response", r);
    }
  }
}
