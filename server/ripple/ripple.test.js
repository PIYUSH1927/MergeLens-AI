const assert = require("node:assert/strict");
const { test } = require("node:test");
const { changes, matches, parse, sourcePath, ignored } = require("./parser");

test("finds a removed REST response field and matches a cross-repo consumer", () => {
  const before = parse("routes.ts", 'app.get("/users/:id", (req, res) => res.json({ userId: 123, name: "Jo" }));');
  const after = parse("routes.ts", 'app.get("/users/:id", (req, res) => res.json({ customerId: 123, name: "Jo" }));');
  const consumer = parse("Profile.tsx", 'const screen = () => <div />; fetch("https://api.example.com/users/42");');
  const [change] = changes(before, after);
  assert.deepEqual(change.fields, ["userId"]);
  assert.equal(change.line, 1);
  assert.equal(matches(change, consumer.consumers[0]), true);
  assert.equal(consumer.syntaxIncomplete, false);
});

test("preserves HTTP method and distinguishes unrelated consumers", () => {
  const provider = parse("routes.js", 'app.post("/users", (req, res) => res.json({ id: 1 }));');
  const user = parse("client.js", 'fetch("/users"); fetch("/users", { method: "POST" });');
  assert.equal(matches(provider.endpoints[0], user.consumers[0]), false);
  assert.equal(matches(provider.endpoints[0], user.consumers[1]), true);
  assert.equal(changes(provider, parse("routes.js", ""))[0].type, "endpoint removed");
});

test("excludes sensitive and generated file paths", () => {
  for (const file of [".env", "ssl/key.pem", "src/.env.js", "node_modules/x/index.js", "src/main.min.js"]) {
    assert.ok(!sourcePath.test(file) || ignored.test(file), file);
  }
});

test("HTTP entrypoints deny anonymous access and invalid webhook signatures", async () => {
  process.env.GITHUB_CLIENT_ID ||= "test-client";
  process.env.GITHUB_CLIENT_SECRET ||= "test-secret";
  process.env.GITHUB_WEBHOOK_SECRET = "test-webhook-secret";
  process.env.JWT_SECRET ||= "test-session-secret";
  process.env.RESEND_API_KEY ||= "test-mail";
  const app = require("../app");
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    assert.equal((await fetch(origin + "/api/ping")).status, 200);
    assert.equal((await fetch(origin + "/api/ripple/workspaces")).status, 401);
    assert.equal((await fetch(origin + "/api/webhooks/github", {
      method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "bad" },
    })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
