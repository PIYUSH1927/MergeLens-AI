const jwt = require("jsonwebtoken");

const origin = "https://api.github.com";
async function github(token, path, options = {}) {
  const response = await fetch(origin + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(25000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    const error = new Error(`GitHub request failed (${response.status})`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get("retry-after")) ||
      Math.max(0, Number(response.headers.get("x-ratelimit-reset")) - Date.now() / 1000);
    throw error;
  }
  return response.json();
}

async function pages(token, path, limit = 20) {
  const rows = [];
  for (let page = 1; page <= limit; page++) {
    const response = await github(token, `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const batch = response.repositories || response;
    rows.push(...batch);
    if (batch.length < 100) break;
  }
  return rows;
}

function appJwt() {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ iat: now - 60, exp: now + 540, iss: process.env.GITHUB_APP_ID },
    process.env.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, "\n"), { algorithm: "RS256" });
}

function repositoryInstallation(fullName) {
  return github(appJwt(), repoPath(fullName) + "/installation");
}

async function installationToken(installationId, githubId) {
  const installation = await github(appJwt(), `/app/installations/${installationId}/access_tokens`, {
    method: "POST", body: JSON.stringify({ repository_ids: [githubId] }),
  });
  return installation.token;
}

const repoPath = fullName => "/repos/" + fullName.split("/").map(encodeURIComponent).join("/");
module.exports = { github, pages, repositoryInstallation, installationToken, repoPath };
