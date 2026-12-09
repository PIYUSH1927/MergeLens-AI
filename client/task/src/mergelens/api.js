export const authBase = "https://sooru-ai.onrender.com";

export const apiBase = authBase;

export const githubLogin = authBase + "/api/auth/github";

export async function request(path, method = "GET", body) {
  const options = {
    method,
    headers: { Authorization: `Bearer ${localStorage.getItem("token")}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  let response = await fetch(apiBase + "/api/mergelens" + path, options);
  // Existing Render deployments return an HTML 404 until the newer route is deployed.
  if (response.status === 404 && response.headers?.get("content-type")?.includes("text/html")) {
    response = await fetch(apiBase + "/api/ripple" + path, options);
  }
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(details.error || `Request failed (${response.status})`);
  }
  if (response.status !== 204 && response.status !== 202) return response.json();
}

export async function listGitHubRepositories() {
  const response = await fetch(authBase + "/api/github/repos", {
    headers: { Authorization: "Bearer " + localStorage.getItem("token") },
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    throw new Error(details.error || "Could not load repositories from GitHub");
  }
  const repositories = await response.json();
  return repositories.map(repo => ({ id: repo.id, name: repo.full_name, branch: repo.default_branch }));
}

export async function listGitHubBranches(repository) {
  try {
    return await request("/repositories/branches?repository=" + encodeURIComponent(repository));
  } catch (backendError) {
    // Public repositories can list branches directly while Render is being updated.
    const path = repository.split("/").map(encodeURIComponent).join("/");
    const branches = [];
    for (let page = 1; ; page++) {
      const response = await fetch(`https://api.github.com/repos/${path}/branches?per_page=100&page=${page}`, {
        credentials: "omit",
      });
      if (!response.ok) throw backendError;
      const batch = await response.json();
      branches.push(...batch.map(branch => branch.name));
      if (batch.length < 100) return branches;
    }
  }
}
