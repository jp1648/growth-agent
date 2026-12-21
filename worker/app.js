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
}
function render({
  kind,
  account,
  running,
  now,
  last,
  queue,
  terms,
  rates,
  spentCents,
  error,
}) {
  const editorial = kind === "shadow";
  byId("deskTitle").textContent = editorial ? "Discovery desk" : "Post review";
  byId("editorial").hidden = byId("outcomes").hidden = !editorial;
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
  byId("mode").textContent = {
    simulation: "SIMULATION · NO X TRAFFIC",
    shadow: "READ ONLY · PAID X READS",
    x: "LIVE · PUBLIC POSTING",
  }[kind];
  byId("detail").textContent = [
    running ? "Running" : "Paused",
    now,
    "Account " + account,
    simulated
      ? "All figures are synthetic"
      : "Estimated spend $" + (spentCents / 100).toFixed(2),
  ].join("  ·  ");
  byId("notice").textContent = error ?? "";
  const controls = byId("actions");
  controls.replaceChildren();
  const action = (name) => () => request({ action: name });
  if (editorial && !running)
    button(controls, "Scan once · ≤5¢", action("scan"), true);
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
    for (const pick of last.picks) {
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
      line(card, "p", idea.text, "copy");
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
    if (status === "pending" && running) {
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
async function request(command) {
  try {
    const result = await fetch(command ? "/command" : "/status", {
      method: command ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const data = await result.json();
    if (!result.ok) throw Error(data.error);
    render(data);
  } catch (error) {
    byId("notice").textContent = error.message;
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
