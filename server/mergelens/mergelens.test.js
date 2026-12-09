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
    const vercelOrigin = "https://mergelensai-piyush-padias-projects-f61fb797.vercel.app";
    const preflight = site => fetch(origin + "/api/auth/login", {
      method: "OPTIONS",
      headers: { Origin: site, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" },
    });
    assert.equal((await preflight(vercelOrigin)).headers.get("access-control-allow-origin"), vercelOrigin);
    assert.equal((await preflight("https://unrelated-site.vercel.app")).headers.get("access-control-allow-origin"), null);
    const plans = await fetch(origin + "/api/mergelens/plans");
    assert.equal(plans.status, 200);
    assert.equal((await plans.json()).Free.analysesPerMonth, 10);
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
  const providerKeys = ["OTP_EMAIL_PROVIDER", "BREVO_API_KEY", "GMAIL_OAUTH_REFRESH_TOKEN"];
  const previousProvider = Object.fromEntries(providerKeys.map(key => [key, process.env[key]]));
  for (const key of providerKeys) delete process.env[key];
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

    process.env.EMAIL_USER = "sender@gmail.com";
    process.env.EMAIL_PASS = "abcd efgh ijkl mnop";
    const mailer = require("nodemailer");
    const sendMail = t.mock.fn(async () => ({ accepted: ["new-user@example.net"] }));
    const smtp = t.mock.method(mailer, "createTransport", () => ({ sendMail }));
    const previousRender = process.env.RENDER;
    try {
      delete process.env.RENDER;
      assert.equal((await sendOtp()).status, 200);
      assert.deepEqual(smtp.mock.calls[0].arguments[0].auth, {
        user: "sender@gmail.com", pass: "abcdefghijklmnop",
      });
      assert.equal(sendMail.mock.calls[0].arguments[0].to, "new-user@example.net");

      process.env.RENDER = "true";
      assert.equal((await sendOtp()).status, 200);
      assert.equal(smtp.mock.callCount(), 1);
      assert.equal(send.mock.callCount(), 3);
    } finally {
      if (previousRender === undefined) delete process.env.RENDER;
      else process.env.RENDER = previousRender;
    }
  } finally {
    for (const [key, value] of Object.entries(previousProvider)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (oldGmailUser === undefined) delete process.env.EMAIL_USER;
    else process.env.EMAIL_USER = oldGmailUser;
    if (oldGmailPass === undefined) delete process.env.EMAIL_PASS;
    else process.env.EMAIL_PASS = oldGmailPass;
    if (oldSender === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = oldSender;
    await new Promise(resolve => server.close(resolve));
  }
});

test("Gmail API sends a MIME message over HTTPS using a refreshed access token", async t => {
  const { sendGmailVerification } = require("../config/gmailApi");
  const http = t.mock.method(global, "fetch", async url => new Response(JSON.stringify(
    url === "https://oauth2.googleapis.com/token" ? { access_token: "test-access" } : { id: "test-message" }
  )));

  await sendGmailVerification({
    from: "sender@gmail.com", to: "recipient@example.net",
    subject: "Verification code", text: "Your code is 1234.",
    clientId: "test-client", clientSecret: "test-secret", refreshToken: "test-refresh",
  });

  const [[tokenUrl, tokenRequest], [mailUrl, mailRequest]] = http.mock.calls.map(call => call.arguments);
  assert.equal(tokenUrl, "https://oauth2.googleapis.com/token");
  assert.equal(tokenRequest.body.get("grant_type"), "refresh_token");
  assert.equal(tokenRequest.body.get("refresh_token"), "test-refresh");
  assert.equal(mailUrl, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
  assert.equal(mailRequest.headers.Authorization, "Bearer test-access");
  const mime = Buffer.from(JSON.parse(mailRequest.body).raw, "base64url").toString("utf8");
  assert.match(mime, /From: MergeLens AI <sender@gmail\.com>/);
  assert.match(mime, /To: recipient@example\.net/);
  assert.match(mime, /Your code is 1234\./);
});

test("Brevo can send an OTP over HTTPS using the configured Gmail address", async t => {
  const app = require("../app");
  const server = app.listen(0, "127.0.0.1");
  const settings = {
    OTP_EMAIL_PROVIDER: "brevo", BREVO_API_KEY: "test-key",
    BREVO_SENDER_EMAIL: "sender@gmail.com",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const fetchLocal = global.fetch;
  const apiRequests = [];
  t.mock.method(global, "fetch", async (url, options) => {
    if (url !== "https://api.brevo.com/v3/smtp/email") return fetchLocal(url, options);
    apiRequests.push(options);
    return new Response(JSON.stringify({ messageId: "test-message-id" }), { status: 201 });
  });
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/auth/sendotp", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "new-user@example.net" }),
    });
    assert.equal(response.status, 200);
    assert.equal(apiRequests[0].headers["api-key"], "test-key");
    const message = JSON.parse(apiRequests[0].body);
    assert.deepEqual(message.sender, { name: "MergeLens AI", email: "sender@gmail.com" });
    assert.deepEqual(message.to, [{ email: "new-user@example.net" }]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise(resolve => server.close(resolve));
  }
});

test("AI explanations default to on and preserve an explicit off setting", () => {
  const { Workspace } = require("./models");
  assert.equal(new Workspace({ name: "New workspace" }).shareWithGemini, true);
  assert.equal(Workspace.hydrate({ name: "Existing workspace", shareWithGemini: false }).shareWithGemini, false);
});

test("plan enforcement keeps paid access active and applies usage caps", () => {
  const { limits, planFor, enforceLimit } = require("./planLimits");
  assert.equal(planFor({ currentPlan: "Pro Plan" }), "Pro");
  assert.equal(planFor({ currentPlan: "Enterprise Plan", planExpiry: "2026-12-08" }), "Enterprise");
  assert.equal(planFor({ currentPlan: "Free Plan" }), "Free");
  assert.doesNotThrow(() => enforceLimit("Free", 9, limits.Free.analysesPerMonth, "PR analyses"));
  assert.throws(() => enforceLimit("Free", 10, limits.Free.analysesPerMonth, "PR analyses"),
    { status: 429, code: "PLAN_LIMIT" });
  assert.doesNotThrow(() => enforceLimit("Enterprise", 10000, limits.Enterprise.analysesPerMonth, "PR analyses"));
});

test("PR quota uses the account and UTC calendar month and blocks overflow before writing", async t => {
  const { Usage } = require("./models");
  const { reserveAnalysis } = require("./planLimits");
  const session = {};
  const date = new Date("2026-12-01T00:30:00+01:00");
  let count = 9;
  const read = t.mock.method(Usage, "findOne", () => ({ session: async () => ({ count }) }));
  const write = t.mock.method(Usage, "updateOne", async () => ({ modifiedCount: 1 }));
  await reserveAnalysis("account-a", "Free", 10, session, date);
  assert.deepEqual(read.mock.calls[0].arguments[0], { key: "pr-analysis:account-a:2026-11" });
  assert.deepEqual(write.mock.calls[0].arguments[1], { $inc: { count: 1 } });
  count = 10;
  await assert.rejects(reserveAnalysis("account-a", "Free", 10, session, date), { code: "PLAN_LIMIT" });
  assert.equal(write.mock.callCount(), 1);
});

test("standard-price orders activate their persisted plans after capture", async t => {
  const { createHmac } = require("node:crypto");
  const mongoose = require("mongoose");
  const Razorpay = require("razorpay");
  const User = require("../models/User");
  const jwt = require("jsonwebtoken");
  const app = require("../app");
  const Order = mongoose.model("Order");
  const Payment = mongoose.model("Payment");
  const orders = new Map();
  const user = { _id: new mongoose.Types.ObjectId(), email: "tester@example.net" };
  const settings = {
    RAZORPAY_KEY_ID: "test-key", RAZORPAY_SECRET: "test-secret",
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);

  t.mock.method(User, "findById", async () => user);
  const updateUser = t.mock.method(User, "updateOne", async () => ({ modifiedCount: 1 }));
  t.mock.method(Order, "create", async order => { orders.set(order.orderId, order); });
  t.mock.method(Order, "findOne", async ({ orderId }) => orders.get(orderId));
  t.mock.method(Order, "updateOne", async () => ({ modifiedCount: 1 }));
  t.mock.method(Payment, "create", async () => []);
  t.mock.method(mongoose.connection, "transaction", async callback => callback({}));
  t.mock.method(Razorpay.prototype, "addResources", function () {
    this.orders = { create: async ({ amount }) => {
      assert.equal(amount, orders.size === 0 ? 49900 : 149900);
      return { id: "order_" + (orders.size + 1) };
    } };
    this.payments = { fetch: async id => ({
      status: "captured", amount: orders.get("order_" + id.slice(4)).amount * 100, currency: "INR", order_id: "order_" + id.slice(4),
    }) };
  });

  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const token = jwt.sign({ id: user._id.toString() }, process.env.JWT_SECRET);
    const call = (path, body) => fetch(origin + path, {
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });

    const quote = await call("/billing/prices");
    assert.deepEqual(await quote.json(), { testing: false, prices: { Pro: 499, Enterprise: 1499 } });

    for (const plan of ["Pro", "Enterprise"]) {
      const response = await call("/create-order", { plan });
      assert.equal(response.status, 200);
      const { orderId, amount } = await response.json();
      assert.equal(amount, plan === "Pro" ? 49900 : 149900);
      assert.equal(orders.get(orderId).plan, plan);
      const paymentId = "pay_" + orderId.slice(6);
      const signature = createHmac("sha256", settings.RAZORPAY_SECRET).update(orderId + "|" + paymentId).digest("hex");
      const verified = await call("/verify-payment", {
        razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature,
        plan: plan === "Pro" ? "Enterprise" : "Pro",
      });
      assert.equal(verified.status, 200);
      assert.equal((await verified.json()).currentPlan, plan + " Plan");
    }
    user.currentPlan = "Enterprise Plan";
    const downgrade = await call("/create-order", { plan: "Pro" });
    assert.equal(downgrade.status, 409);
    assert.match((await downgrade.json()).message, /included with Enterprise/);
    assert.equal(orders.size, 2);
    assert.deepEqual(updateUser.mock.calls.map(call => call.arguments[1]), [
      { currentPlan: "Pro Plan", planExpiry: null },
      { currentPlan: "Enterprise Plan", planExpiry: null },
    ]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise(resolve => server.close(resolve));
  }
});

test("indexes Python and detects FastAPI and Flask response-contract changes", () => {
  const python = [
    'router = APIRouter(prefix="/api")',
    '@router.get("/users/{user_id}")',
    'async def user(user_id: int):',
    '    return {"id": user_id, "name": "Jo"}',
    '@app.route("/users/<int:user_id>", methods=["POST", "PATCH"])',
    'def update(user_id):',
    '    return jsonify(id=user_id, name="Jo")',
  ].join("\n");
  assert.equal(sourcePath.test("src/api.py"), true);
  const before = parse("src/api.py", python);
  assert.deepEqual(before.endpoints.map(item => [item.route, item.method, item.fields]), [
    ["/api/users/{user_id}", "get", ["id", "name"]],
    ["/users/<int:user_id>", "post", ["id", "name"]],
    ["/users/<int:user_id>", "patch", ["id", "name"]],
  ]);
  const after = parse("src/api.py", python.replace(', "name": "Jo"', ""));
  const [change] = changes(before, after);
  assert.deepEqual(change.fields, ["name"]);
  assert.ok(matches(change, parse("screen.tsx", 'fetch("/api/users/42")').consumers[0]));
});

test("finds a Spring route used by Retrofit, Flutter, and Python clients", () => {
  const java = '@RequestMapping("/api")\nclass Users {\n @GetMapping("/{id}")\n User find() {}\n}';
  const [endpoint] = parse("Users.java", java).endpoints;
  assert.equal(endpoint.route, "/api/{id}");
  for (const [file, source] of [
    ["Api.kt", 'import retrofit2.http.GET\n@GET("api/42")\nfun user()'],
    ["screen.dart", "final result = http.get(Uri.parse('https://example.test/api/42'));"],
    ["client.py", 'result = requests.get("https://example.test/api/42")'],
  ]) {
    assert.ok(matches(endpoint, parse(file, source).consumers[0]), file);
  }
  assert.equal(sourcePath.test("main.rs"), true);
  assert.equal(parse("main.rs", "fn main() {}").syntaxIncomplete, false);
});

test("resolves Django URL includes, DRF routers, API views and serializer field changes across files", () => {
  const { djangoEndpoints } = require("./django");
  const files = {
    "project/urls.py": 'urlpatterns = [path("api/", include("accounts.urls"))]',
    "accounts/urls.py": [
      "from .views import (\n    UserViewSet, # users\n    health,\n    Profile,\n)",
      "router = DefaultRouter()",
      'router.register("users", UserViewSet)',
      'urlpatterns = [path("", include(router.urls)), path("health/", health), path("profile/", Profile.as_view())]',
    ].join("\n"),
    "accounts/views.py": [
      "from .serializers import UserSerializer",
      "class UserViewSet(viewsets.ReadOnlyModelViewSet):",
      "    serializer_class = UserSerializer",
      '@api_view(["GET", "POST"])',
      "def health(request):",
      "    pass",
      "class Profile(APIView):",
      "    def get(self, request):",
      "        pass",
    ].join("\n"),
    "accounts/serializers.py": [
      "class UserSerializer(serializers.ModelSerializer):",
      "    password = serializers.CharField(write_only=True)",
      "    class Meta:",
      '        fields = ["id", "name", "password"]',
    ].join("\n"),
  };
  const build = sources => djangoEndpoints(Object.entries(sources).map(([path, source]) => parse(path, source).django));
  const before = build(files);
  assert.deepEqual(before.map(({ route, method }) => [route, method]), [
    ["/api/users", "get"], ["/api/users/{id}", "get"], ["/api/health", "get"],
    ["/api/health", "post"], ["/api/profile", "get"],
  ]);
  assert.deepEqual(before[0].fields, ["id", "name"]);
  const withoutProfile = build({ ...files, "accounts/urls.py": files["accounts/urls.py"].replace(', path("profile/", Profile.as_view())', "") });
  assert.ok(changes({ endpoints: before }, { endpoints: withoutProfile }).some(item => item.type === "endpoint removed" && item.route === "/api/profile"));
  const after = build({ ...files, "accounts/serializers.py": files["accounts/serializers.py"].replace('"name", ', "") });
  const [change] = changes({ endpoints: before }, { endpoints: after });
  assert.deepEqual(change.fields, ["name"]);
  assert.equal(matches(change, parse("screen.dart", 'await dio.get("/api/users/5");').consumers[0]), false);
  assert.ok(matches(before[1], parse("screen.dart", 'await dio.get("/api/users/5");').consumers[0]));
});

test("matches Spring Boot RequestMapping with aliased Flutter HTTP and named Dio clients", () => {
  const spring = '@RequestMapping("/api")\nclass Users {\n @RequestMapping(method = RequestMethod.POST, path = "/users")\n User create() {}\n}';
  const [endpoint] = parse("Users.java", spring).endpoints;
  assert.equal(endpoint.route, "/api/users");
  assert.equal(endpoint.method, "post");
  const dart = 'import "package:http/http.dart" as net;\nfinal client = Dio();\nnet.post(Uri.parse("https://example.test/api/users"));\nclient.post("/api/users");';
  const calls = parse("screen.dart", dart).consumers;
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => matches(endpoint, call)));
});

test("consumer PR checks a changed call against connected providers", () => {
  const { changedCalls, consumerFindings } = require("./consumerImpact");
  const before = parse("screen.ts", 'fetch("/api/users"); fetch("/api/keep");');
  const after = parse("screen.ts", '\nfetch("/api/customers", { method: "POST" }); fetch("/api/keep");');
  const calls = changedCalls(before.consumers, after.consumers);
  assert.deepEqual(calls.map(({ method, route, line }) => [method, route, line]), [["post", "/api/customers", 2]]);
  const provider = { name: "team/backend", complete: true, endpoints: [
    { route: "/api/customers", method: "get" },
  ] };
  const unrelated = { name: "team/other", complete: true, endpoints: [
    { route: "/api/customers", method: "post" },
  ] };
  const [finding] = consumerFindings(calls, [provider, unrelated], new Set([provider.name]));
  assert.equal(finding.direction, "consumer");
  assert.equal(finding.type, "API method not found");
  assert.deepEqual(finding.providerChecks, [{ name: provider.name, complete: true, methods: ["get"] }]);
  assert.deepEqual(consumerFindings(calls, [provider, unrelated], new Set()), []);
  assert.equal(consumerFindings(calls, [{ ...provider, complete: false }], new Set())[0].verification, "provider coverage incomplete");
  assert.equal(consumerFindings(calls, [], new Set())[0].verification, "no providers connected");
  assert.deepEqual(changedCalls(after.consumers, before.consumers).map(call => call.route), ["/api/users"]);
  assert.deepEqual(changedCalls(after.consumers, [after.consumers[1]]), []);
});

test("matches an API call with a configured base URL and literal path", () => {
  const parsed = parse("auth.ts", 'axios.post(`${API_BASE_URL}/api/auth/login`, credentials);');
  assert.ok(matches({ method: "post", route: "/api/auth/login" }, parsed.consumers[0]));
});

test("resolves an imported API base plus an auth prefix and a dynamic project ID", () => {
  const source = [
    'import { API_URL } from "../config";',
    'const backendURL = `${API_URL}/auth`;',
    'fetch(`${backendURL}/login/`, { method: "POST" });',
    'fetch(`${API_URL}/projects/${projectId}/`);',
  ].join("\n");
  const [login, project] = parse("frontend/LoginPage.tsx", source).consumers;
  assert.equal(login.route, "/auth/login/");
  assert.equal(login.unresolvedBase, true);
  assert.ok(matches({ method: "post", route: "/api/auth/login" }, login));
  assert.ok(matches({ method: "get", route: "/api/projects/<int:id>" }, project));
  assert.equal(matches({ method: "get", route: "/api/projects/123" }, project), false);
});

test("AI sends exact report-wide counts and accepts a detailed explanation", async t => {
  const { Usage, Cache } = require("./models");
  const { explain } = require("./gemini");
  const oldKey = process.env.GEMINI_API_KEY;
  const oldCap = process.env.GEMINI_DAILY_GENERATION_LIMIT;
  process.env.GEMINI_API_KEY = "fixture-key";
  process.env.GEMINI_DAILY_GENERATION_LIMIT = "30";
  t.after(() => {
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
    if (oldCap === undefined) delete process.env.GEMINI_DAILY_GENERATION_LIMIT;
    else process.env.GEMINI_DAILY_GENERATION_LIMIT = oldCap;
  });
  t.mock.method(Usage, "updateOne", async () => ({ modifiedCount: 1 }));
  t.mock.method(Cache, "findOne", () => ({ lean: async () => ({ vector: [] }) }));
  t.mock.method(Cache, "aggregate", async () => []);
  let evidence;
  const summary = "Compatibility impact. ".repeat(110).trim();
  t.mock.method(global, "fetch", async (_url, options) => {
    evidence = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [
      { text: JSON.stringify({ summary, suggestions: ["Keep old routes until client migration."] }) },
    ] } }] }) };
  });
  const findings = Array.from({ length: 68 }, () => ({
    type: "endpoint removed", fields: [], method: "post", severity: "high", affected: [], manual: ["private/frontend"],
  }));
  const result = await explain({ _id: "fixture", shareWithGemini: true }, findings);
  assert.equal(result.status, "complete");
  assert.equal(result.version, 3);
  assert.equal(result.summary, summary);
  assert.equal(evidence.counts.totalFindings, 68);
  assert.equal(evidence.counts.byType["endpoint removed"], 68);
  assert.equal(evidence.counts.findingsWithLinkedConsumers, 68);
  assert.ok(!JSON.stringify(evidence).includes("private/frontend"));
});

test("AI can suggest only an indexed helper with a matching path and compatible method", async () => {
  const { assist } = require("./assistedMatching");
  const ast = parse("src/client.ts", 'import { postJson } from "./http"; postJson("/api/login"); postJson("/other"); postJson("/api/login", { method: "GET" });');
  const finding = { type: "endpoint removed", route: "/api/login", method: "post", affected: [] };
  const status = await assist([finding], [{ name: "private/client", candidates: ast.callCandidates }], async evidence => {
    assert.deepEqual(evidence, [{ id: 0, expectedMethod: "post", explicitMethod: null, helper: "postJson" }]);
    return [0, 0, 99];
  });
  assert.equal(status, "reviewed");
  assert.equal(finding.suggestedCalls.length, 1);
  assert.equal(finding.suggestedCalls[0].path, "src/client.ts");
  assert.equal(finding.affected.length, 0);
});
