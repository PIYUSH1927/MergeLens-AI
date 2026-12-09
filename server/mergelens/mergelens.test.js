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
    assert.equal((await fetch(origin + "/api/mergelens/workspaces")).status, 401);
    assert.equal((await fetch(origin + "/api/ripple/workspaces")).status, 401);
    assert.equal((await fetch(origin + "/api/user/123")).status, 401);
    assert.equal((await fetch(origin + "/create-order", { method: "POST" })).status, 401);
    const login = await fetch(origin + "/api/auth/github", { redirect: "manual" });
    assert.equal(login.status, 302);
    assert.equal(new URL(login.headers.get("location")).searchParams.get("redirect_uri"),
      "https://sooru-ai.onrender.com/api/auth/github/callback");
    assert.equal((await fetch(origin + "/api/webhooks/github", {
      method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "bad" },
    })).status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test("accepts an explicitly configured frontend origin and rejects redirect paths", () => {
  const { frontendOrigin } = require("../config/frontend");
  assert.equal(frontendOrigin(""), "http://localhost:3000");
  assert.equal(frontendOrigin("https://mergelens.example/"), "https://mergelens.example");
  assert.equal(frontendOrigin("http://localhost:3000"), "http://localhost:3000");
  assert.throws(() => frontendOrigin("https://mergelens.example/redirect"));
  assert.throws(() => frontendOrigin("http://mergelens.example"));
});

test("indexes a source file close to the snapshot size limit", () => {
  const comment = "// " + "x".repeat(145000);
  const source = comment + '\napp.get("/api/health", (req, res) => res.json({ status: "ok" }));';
  assert.ok(Buffer.byteLength(source, "utf8") < 150000);
  const ast = parse("routes.ts", source);
  assert.equal(ast.syntaxIncomplete, false);
  assert.equal(ast.endpoints[0].route, "/api/health");
  assert.equal(ast.endpoints[0].line, 2);
});

test("branch discovery reads multiple pages using the supplied GitHub token", async t => {
  const { pages } = require("./github");
  const request = t.mock.method(global, "fetch", async url => {
    const second = new URL(url).searchParams.get("page") === "2";
    const branches = second ? [{ name: "release/next" }] :
      Array.from({ length: 100 }, (_, index) => ({ name: "branch-" + index }));
    return new Response(JSON.stringify(branches));
  });
  const branches = await pages("test-github-token", "/repos/org/project/branches", Infinity);
  assert.equal(branches.length, 101);
  assert.equal(branches.at(-1).name, "release/next");
  assert.equal(request.mock.callCount(), 2);
  assert.equal(request.mock.calls[0].arguments[1].headers.Authorization, "Bearer test-github-token");
});

test("rebranded models use the existing MongoDB collections", () => {
  const { Workspace, Repository, Document, Edge, Job, Report, Cache, Usage } = require("./models");
  assert.deepEqual(
    [Workspace, Repository, Document, Edge, Job, Report, Cache, Usage].map(model => model.collection.name),
    ["rippleworkspaces", "ripplerepositories", "rippledocuments", "rippleedges", "ripplejobs",
      "ripplereports", "rippleembeddings", "rippleusages"],
  );
});

test("OTP sending reports provider rejection and uses the configured sender", async t => {
  const { Resend } = require("resend");
  const provider = Object.getPrototypeOf(new Resend("test-key").emails);
  const send = t.mock.method(provider, "send", async () => ({
    data: null, error: { statusCode: 403, name: "validation_error", message: "Sending domain not verified" },
  }));
  const oldSender = process.env.RESEND_FROM_EMAIL;
  const oldGmailUser = process.env.EMAIL_USER;
  const oldGmailPass = process.env.EMAIL_PASS;
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  process.env.RESEND_FROM_EMAIL = "verification@example.com";
  const app = require("../app");
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const sendOtp = () => fetch(origin + "/api/auth/sendotp", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: " new-user@example.net " }),
    });
    const rejected = await sendOtp();
    assert.equal(rejected.status, 502);
    assert.match((await rejected.json()).message, /verified sending domain/);
    assert.equal(send.mock.calls[0].arguments[0].from, "MergeLens AI <verification@example.com>");
    assert.equal(send.mock.calls[0].arguments[0].to, "new-user@example.net");
    send.mock.mockImplementation(async () => ({ data: { id: "message-id" }, error: null }));
    const accepted = await sendOtp();
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).message, "OTP sent successfully");

    const originalFetch = global.fetch;
    const previousKey = process.env.BREVO_API_KEY;
    const previousSender = process.env.BREVO_SENDER_EMAIL;
    process.env.BREVO_API_KEY = "test-brevo-key";
    process.env.BREVO_SENDER_EMAIL = "sender@example.com";
    const requests = [];
    t.mock.method(global, "fetch", (url, options) => {
      if (url !== "https://api.brevo.com/v3/smtp/email") return originalFetch(url, options);
      requests.push(JSON.parse(options.body));
      return Promise.resolve(new Response(JSON.stringify({ messageId: "brevo-message-id" }), { status: 201 }));
    });
    try {
      assert.equal((await sendOtp()).status, 200);
      assert.deepEqual(requests[0].sender, { email: "sender@example.com", name: "MergeLens AI" });
      assert.deepEqual(requests[0].to, [{ email: "new-user@example.net" }]);
      assert.equal(send.mock.callCount(), 2);

      process.env.EMAIL_USER = "sender@gmail.com";
      process.env.EMAIL_PASS = "abcd efgh ijkl mnop";
      const mailer = require("nodemailer");
      const sendMail = t.mock.fn(async () => ({ accepted: ["new-user@example.net"] }));
      const smtp = t.mock.method(mailer, "createTransport", () => ({ sendMail }));
      assert.equal((await sendOtp()).status, 200);
      assert.deepEqual(smtp.mock.calls[0].arguments[0].auth, {
        user: "sender@gmail.com", pass: "abcdefghijklmnop",
      });
      assert.equal(sendMail.mock.calls[0].arguments[0].to, "new-user@example.net");
      assert.equal(requests.length, 1);
    } finally {
      if (previousKey === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = previousKey;
      if (previousSender === undefined) delete process.env.BREVO_SENDER_EMAIL;
      else process.env.BREVO_SENDER_EMAIL = previousSender;
    }
  } finally {
    if (oldGmailUser === undefined) delete process.env.EMAIL_USER;
    else process.env.EMAIL_USER = oldGmailUser;
    if (oldGmailPass === undefined) delete process.env.EMAIL_PASS;
    else process.env.EMAIL_PASS = oldGmailPass;
    if (oldSender === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = oldSender;
    await new Promise(resolve => server.close(resolve));
  }
});
