import { apiBase, githubLogin, listGitHubBranches, listGitHubRepositories, request } from "./mergelens/api";

test("sends workspace requests to Render with the current session token", async () => {
  expect(apiBase).toBe("https://sooru-ai.onrender.com");
  localStorage.setItem("token", "session");
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });
  await expect(request("/workspaces")).resolves.toEqual([]);
  expect(global.fetch).toHaveBeenCalledWith(apiBase + "/api/mergelens/workspaces",
    expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer session" }) }));
});

test("shows the server error when an action fails", async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false, status: 403, json: async () => ({ error: "Repository access denied" }),
  });
  await expect(request("/workspaces/123/repositories", "POST", { name: "org/private" }))
    .rejects.toThrow("Repository access denied");
});

test("keeps GitHub sign-in and repository discovery on the original deployed API", async () => {
  expect(githubLogin).toBe("https://sooru-ai.onrender.com/api/auth/github");
  localStorage.setItem("token", "session");
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => [{ id: 7, full_name: "owner/project", default_branch: "main" }],
  });
  await expect(listGitHubRepositories()).resolves.toEqual([{ id: 7, name: "owner/project", branch: "main" }]);
  expect(global.fetch).toHaveBeenCalledWith("https://sooru-ai.onrender.com/api/github/repos", {
    headers: { Authorization: "Bearer session" },
  });
});

test("loads public branches without forwarding the session token when Render lacks the branch route", async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: true, json: async () => [{ name: "master" }] });
  await expect(listGitHubBranches("owner/project")).resolves.toEqual(["master"]);
  expect(global.fetch).toHaveBeenLastCalledWith(
    "https://api.github.com/repos/owner/project/branches?per_page=100&page=1",
    { credentials: "omit" }
  );
});

test("falls back to the old workspace path if Render has not deployed the renamed route", async () => {
  global.fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 404, headers: { get: () => "text/html; charset=utf-8" } })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] });
  await expect(request("/workspaces")).resolves.toEqual([]);
  expect(global.fetch.mock.calls.map(([url]) => url)).toEqual([
    apiBase + "/api/mergelens/workspaces",
    apiBase + "/api/ripple/workspaces",
  ]);
});
