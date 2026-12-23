// X self-serve eligibility is narrower than the website's reply settings.
// This is a read-only preflight, never permission to send.
export const explanations = {
  MENTION: "The original explicitly mentions the connected account.",
  QUOTE: "The original quotes a verified post by the connected account.",
  UNSUMMONED:
    "The author did not mention this account or quote one of its posts.",
  RESTRICTED: "The author's reply settings do not establish permission.",
  INCOMPLETE: "The complete post or its reply metadata could not be verified.",
  DISCONNECTED: "No connected account is available to verify.",
  UNCHECKED: "Rescan this conversation to check API eligibility.",
};
export function readSource(tweet, db) {
  const owner = db.get("owner");
  const source = tweet.note_tweet ?? tweet;
  const metadata = source.entities;
  let text = source.text.trim();
  const original = text;
  const quote = tweet.referenced_tweets?.find((r) => r.type === "quoted");
  if (
    quote &&
    (!quote.id ||
      !owner ||
      !db
        .get("posts")
        ?.some(
          (p) => p.postId === quote.id && p.account === owner.id && p.attempted,
        ))
  )
    return null;
  if (quote) {
    const link = metadata?.urls?.find(
      (u) =>
        u.expanded_url &&
        new RegExp(
          "^https://(?:www\\.)?(?:x|twitter)\\.com/(?:[a-zA-Z0-9_]+|i/web)/status/" +
            quote.id +
            "(?:[/?#]|$)",
        ).test(u.expanded_url),
    );
    if (link?.url && text.endsWith(link.url))
      text = text.slice(0, -link.url.length).trim();
  }
  const name = owner?.username;
  const self =
    name && /^[a-zA-Z0-9_]{1,15}$/.test(name)
      ? new RegExp("(?<![a-zA-Z0-9_])@" + name + "(?![a-zA-Z0-9_])", "i")
      : null;
  const addressed = !!self?.test(text);
  const mention =
    addressed &&
    metadata?.mentions?.some(
      (m) =>
        m.username.toLowerCase() === name.toLowerCase() &&
        (!m.id || m.id === owner.id),
    );
  if (addressed) text = text.replace(self, " ").trim();
  if (!text || text.length > 25000) return null;
  let apiReply = "UNSUMMONED";
  if (!owner || !db.get("grant")) apiReply = "DISCONNECTED";
  else if (
    !tweet.reply_settings ||
    (!tweet.note_tweet && /(…|\.\.\.)\s*(https?:\/\/\S+)?$/.test(original)) ||
    (addressed && !mention)
  )
    apiReply = "INCOMPLETE";
  else if (
    tweet.reply_settings !== "everyone" &&
    !(tweet.reply_settings === "mentioned_users" && mention)
  )
    apiReply = "RESTRICTED";
  else if (mention) apiReply = "MENTION";
  else if (quote) apiReply = "QUOTE";
  return { text, apiReply, addressed, fullNote: !!tweet.note_tweet };
}
export const passes = (code) => code === "MENTION" || code === "QUOTE";
