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
  spentCents,
  error,
}) {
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
  button(
    controls,
    running ? "Run cycle" : "Start & scan",
    action(running ? "tick" : "start"),
    true,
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
    ? last.action.toUpperCase()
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
  if (last?.preview) queue.push({ draft: last.preview, status: "preview" });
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
document.querySelector("form").onsubmit = (event) => {
  event.preventDefault();
  key = byId("key").value.trim();
  byId("key").value = "";
  request();
};
byId("logout").onclick = () => location.reload();
