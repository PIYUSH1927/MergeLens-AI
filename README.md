# MergeLens AI

**AI-Powered Cross-Repository Impact Analysis Platform**

*Know what breaks before you merge.*

MergeLens AI helps you find which repositories may be affected when a pull request changes a REST API. Connect a producer and its consumers in the same workspace, index their source, then run a PR analysis to see affected files and the evidence behind each finding.

## What you can do

- Sign in with GitHub or email and organize repositories into workspaces.
- Choose a branch for each repository and track indexing progress.
- Explore a directional dependency graph and add relationships manually.
- Analyze pull requests in either direction. Producer changes can flag indexed consumers, and new or changed consumer calls are checked against indexed provider routes and methods. Unverified calls appear with provider coverage and source evidence.
- Enable AI explanations to get plain-language summaries and suggested fixes. This is enabled by default and can be turned off in Workspace Settings. The analysis service receives selected API contract metadata, such as field names and HTTP methods.
- Manage your profile and plan. Enterprise accounts can open the direct support form from Profile.

## Plans and billing

| Plan | Price | Workspaces per account | Repositories per workspace | PR analyses per calendar month | Direct support |
| --- | ---: | ---: | ---: | ---: | --- |
| Free | ₹0 | 2 | 3 | 10 | — |
| Pro | ₹499 one-time | 10 | 15 | 100 | — |
| Enterprise | ₹1,499 one-time | Unlimited | Unlimited | Unlimited | Included |

PR analysis usage is shared across an account and resets on the first day of each month in UTC. A newly queued manual or webhook analysis counts once. Worker retries use the same job. Existing workspaces and repositories remain accessible after a downgrade. New additions are blocked while usage is at or above the plan limit. Analysis file limits and provider budgets apply across all plans.

Open **Pricing** after signing in. Razorpay checkout is a one-time payment. Paid access does not expire or renew automatically. Use test keys to test checkout. The backend reads `RAZORPAY_KEY_ID` and `RAZORPAY_SECRET` and serves the limits shown on Pricing.

## Run the frontend locally

Use Node.js 22. From the project root in PowerShell:

```powershell
cd client/task
npm.cmd ci --legacy-peer-deps
npm.cmd start
```

Open `http://localhost:3000`. Both the development and production frontend builds use the deployed API at `https://sooru-ai.onrender.com`.

## Run the backend locally

Use this when developing or testing backend changes independently. Configure `server/.env` using [server/.env.example](server/.env.example). Git ignores `server/.env`. Use a separate development database if the same MongoDB deployment serves production.

```powershell
cd server
npm.cmd ci
npm.cmd run dev
```

The local API defaults to port 5000. Its health endpoint is `/api/ping`. Workspace endpoints use `/api/mergelens`; the legacy path is available for deployed clients. The server reuses the existing MongoDB collections.

## Deploy

1. On Render, use `server` as the backend root, `npm ci` as the build command, and `npm start` as the start command.
2. Set backend environment variables in **Render → service → Environment**. Use the checked-in example for variable names. Keep API keys and passwords server-side.
3. Deploy the backend first so the frontend can load the current plan catalog and use the new API routes.
4. Build the frontend with `npm.cmd run build` in `client/task` and deploy the `build` directory. Configure your frontend host to serve the app for routes such as `/home` and `/pricing`.

### GitHub sign-in

Keep the registered GitHub OAuth callback at `https://sooru-ai.onrender.com/api/auth/github/callback`. The backend redirects the browser to `FRONTEND_URL` plus `/home` after sign-in. Set `FRONTEND_URL` on Render to the hosted frontend's HTTPS origin, or use `http://localhost:3000` for a local demo. Use the exact frontend origin with no path. This also allows browser API calls from that origin through CORS. The redirect setting applies to all GitHub sign-ins through that Render service.

### Signup and password-reset emails

**Brevo on free Render.** Verify a sender email in Brevo. Then set `OTP_EMAIL_PROVIDER=brevo`, `BREVO_API_KEY`, and `BREVO_SENDER_EMAIL` on Render. If API IP blocking is active in Brevo, add the ranges from **Render → service → Connect → Outbound** under **Brevo → Security → Authorized IPs**. [Brevo sender setup](https://help.brevo.com/hc/en-us/articles/208836149-Create-a-new-sender-From-name-and-From-email) · [Render outbound IPs](https://render.com/docs/outbound-ip-addresses)

Other supported configurations include Gmail API over HTTPS, Gmail SMTP on hosts that allow it, and Resend with a verified sending domain. See the environment example for their settings. For Gmail API setup, authorize the `https://www.googleapis.com/auth/gmail.send` scope with your own OAuth client and use its refresh token. Google OAuth apps in Testing can issue tokens that expire after seven days. [Google OAuth Playground](https://developers.google.com/oauthplayground/)

### Optional repository automation

Manual PR analysis works with regular GitHub sign-in. Automatic analysis and indexing from GitHub events require a separate GitHub App.

1. Create a GitHub App. Point its webhook at `https://YOUR_BACKEND/api/webhooks/github` and configure a webhook secret.
2. Grant read access to repository metadata, contents, and pull requests. Subscribe to pull request and push events. Grant Checks write access only if you configure check publishing through the API.
3. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_WEBHOOK_SECRET`, and `GITHUB_APP_PRIVATE_KEY`. Escaped newlines are accepted in the private key.
4. Install the app on the selected repos. A repository admin can supply the installation ID through the repository connection API.
5. Push to the monitored branch or update a PR targeting that branch. Check GitHub webhook deliveries and the workspace job list.

The backend starts one indexing loop and one analysis loop by default. For a separate worker, set `RUN_WORKER=false` on the API and run `npm.cmd run worker` from `server`. Use one worker process for the MVP. Jobs persist in MongoDB and use leases to recover abandoned runs.

### Optional AI and vector search

See [server/.env.example](server/.env.example) for the server-side AI configuration. The application can produce static findings even when AI is disabled or unavailable.

For semantic retrieval, create an Atlas Vector Search index named `ripple_vectors` on the existing `rippleembeddings` collection. The collection appears after the first embedding. Use this index definition:

```json
{
  "fields": [
    { "type": "vector", "path": "vector", "numDimensions": 768, "similarity": "cosine" },
    { "type": "filter", "path": "workspace" },
    { "type": "filter", "path": "model" }
  ]
}
```

## Architecture

- **React and React Flow** render workspace management, job status, the dependency graph, and PR reports.
- **Express** serves authenticated workspace and billing routes and verifies signed GitHub webhooks.
- **MongoDB** stores workspaces, PR reports, indexing jobs, dependency records, plan usage, and cached vectors.
- **The worker** reads commit-pinned source snapshots from GitHub and reuses results for unchanged Git blobs. JavaScript, TypeScript, and React Native use the existing Tree-sitter and TypeScript Compiler API analysis. Python supports literal FastAPI and Flask routes and simple JSON responses. Django REST Framework support resolves common Django path/include declarations, simple and default routers, API views, standard viewset actions, and explicit serializer fields across files. Django PR analysis compares changed metadata against a commit-pinned Python snapshot within the file limits. Java, Kotlin, and Groovy support common Spring mapping annotations, while C# supports literal ASP.NET route attributes. HTTP client detection includes Retrofit, Flutter HTTP/Dio, Python requests/httpx, Faraday, and Laravel Http calls with literal URLs. Other source files, including Go, Rust, Swift, and C/C++, can be indexed for file coverage. Dynamic URLs and framework-generated contracts can require additional rules.

## Try it with two repos

1. Connect a producer repo with an Express endpoint such as `GET /api/users/:id` that returns `{ userId: 123 }`.
2. Connect a consumer that calls the endpoint, such as `fetch("/api/users/123")`. Wait for both repos to finish indexing and open **Dependencies**.
3. Open a PR in the producer that renames `userId` to `customerId`. In MergeLens AI, choose **Pull requests**, select **Analyze PR**, and select the PR from the searchable list.
4. Open **View report** to review the changed field and matching consumer call sites. With AI explanations enabled, suggestions appear in the report when findings are available.

## Verification

| Check | Directory | Command |
| --- | --- | --- |
| Backend tests | `server` | `npm.cmd test` |
| Frontend tests | `client/task` | `npm.cmd test -- --watchAll=false --runInBand` |
| Frontend production build | `client/task` | `npm.cmd run build` |

## Known limitations

- The analysis covers literal REST calls and inline Express responses. Router mount prefixes, dynamic URLs, indirect handlers, and imported response schemas can reduce coverage. A matching call is evidence of possible impact.
- Indexing defaults to 500 files per repository snapshot, with a 150 KB limit per file. PR analysis reads up to 60 eligible files. Partial coverage appears in the report or repository status.
- Sessions and OTPs are stored in the running process. Render may warn about the default session store. A shared, persistent store is needed for session continuity across restarts or multiple instances.
- Live GitHub App check publishing and Atlas vector retrieval require the corresponding deployment configuration and credentials.

## Copyright

Copyright © 2026 Piyush Padia. All rights reserved.
