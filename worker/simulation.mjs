import { readFileSync } from "node:fs";
const feed = JSON.parse(
  readFileSync(new URL("../examples/feed.json", import.meta.url)),
);
export function simulator(db, clock) {
  const account = "90001";
  return {
    account,
    destination: "https://oddpair.example/",
    async request(path, body) {
      if (path.startsWith("tweets/search/recent?")) {
        const now = db.get("epoch") ?? clock();
        db.set("epoch", now);
        const data = feed.signals.map((post, index) => ({
          id: post.id,
          author_id: String(index + 1),
          text: post.text,
          lang: post.language,
          created_at: new Date(now - (index + 1) * 600000).toISOString(),
          possibly_sensitive: post.sensitive,
          public_metrics: {
            like_count: post.likes,
            reply_count: post.replies,
            retweet_count: post.reposts,
          },
        }));
        return { data, meta: { result_count: data.length } };
      }
      if (path === "users/me") return { data: { id: account } };
      if (path === "tweets" && body?.text) {
        const sent = db.get("simulatedPosts") ?? [];
        const id = String(100000 + sent.length);
        sent.push({ id, text: body.text });
        db.set("simulatedPosts", sent);
        return { data: { id, text: body.text } };
      }
      const post = db
        .get("simulatedPosts")
        ?.find(
          (row) => path === "tweets/" + row.id + "?tweet.fields=public_metrics",
        );
      if (!post) throw Error("unknown simulated route");
      return {
        data: { id: post.id, public_metrics: { impression_count: 2400 } },
      };
    },
    async attribution(campaign, method = "GET") {
      if (method === "PUT") return { clicks: 0, joins: 0, matches: 0 };
      if (
        !db
          .get("simulatedPosts")
          ?.some((row) => row.text.endsWith("utm_campaign=" + campaign))
      )
        throw Error("unknown campaign");
      return { clicks: 120, joins: 64, matches: 42 };
    },
  };
}
