const express = require("express");
const { createHmac, timingSafeEqual } = require("node:crypto");
const { isValidObjectId } = require("mongoose");
const { z } = require("zod");
const { authenticate } = require("../routes/authRoutes");
const { Workspace, Repository, Document, Edge, Job, Report, Cache } = require("./models");
const { github, pages, repositoryInstallation, repoPath } = require("./github");
const { enqueue, rebuildGraph } = require("./worker");
const { limits, enforceLimit, withPlan } = require("./planLimits");

const router = express.Router();
const name = z.string().trim().min(1).max(80);
const fullName = z.string().regex(/^[\w.-]+\/[\w.-]+$/).max(200);
const handle = action => (req, res, next) => Promise.resolve(action(req, res, next)).catch(next);
router.get("/plans", (req, res) => res.json(limits));
router.use(authenticate);

router.get("/me", (req, res) => res.json({
  username: req.user.username, githubConnected: Boolean(req.user.accessToken),
  appUrl: process.env.GITHUB_APP_SLUG ? `https://github.com/apps/${encodeURIComponent(process.env.GITHUB_APP_SLUG)}/installations/new` : "",
}));
router.get("/repositories", handle(async (req, res) => {
  if (!req.user.accessToken) return res.json([]);
  const repositories = await pages(req.user.accessToken, "/user/repos?sort=updated");
  res.json(repositories.map(repo => ({
    id: repo.id, name: repo.full_name, branch: repo.default_branch, private: repo.private,
  })));
}));
router.get("/repositories/branches", handle(async (req, res) => {
  const repository = fullName.parse(req.query.repository);
  if (!req.user.accessToken) return res.status(400).json({ error: "Connect GitHub first" });
  const branches = await pages(req.user.accessToken, repoPath(repository) + "/branches", Infinity);
  res.json(branches.map(branch => branch.name));
}));
router.get("/workspaces", handle(async (req, res) => {
  res.json(await Workspace.find({ owner: req.user._id }).sort("name").lean());
}));
router.post("/workspaces", handle(async (req, res) => {
  const details = { owner: req.user._id, name: name.parse(req.body.name) };
  const workspace = await withPlan(req.user._id, async (plan, limits, session) => {
    if (limits.workspaces !== null) {
      const count = await Workspace.countDocuments({ owner: req.user._id }).session(session);
      enforceLimit(plan, count, limits.workspaces, "workspaces");
    }
    const [created] = await Workspace.create([details], { session });
    return created;
  });
  res.status(201).json(workspace);
}));
router.use("/workspaces/:id", handle(async (req, res, next) => {
  if (isValidObjectId(req.params.id)) {
    req.workspace = await Workspace.findOne({ _id: req.params.id, owner: req.user._id });
  }
  if (!req.workspace) return res.status(404).json({ error: "Workspace not found" });
  next();
}));

const workspacePath = "/workspaces/:id";
router.get(workspacePath, handle(async (req, res) => {
  const workspace = req.workspace._id;
  const [repositories, edges, jobs, reports] = await Promise.all([
    Repository.find({ workspace }).sort("fullName").lean(),
    Edge.find({ workspace }).limit(5000).lean(),
    Job.find({ workspace }).select("-key -lease").sort("-createdAt").limit(30).lean(),
    Report.find({ workspace }).sort("-updatedAt").limit(30).lean(),
  ]);
  res.json({ workspace: req.workspace, repositories, edges, jobs, reports });
}));
router.put(workspacePath, handle(async (req, res) => {
  const settings = z.object({
    name: name.optional(), publishChecks: z.boolean().optional(), shareWithGemini: z.boolean().optional(),
    links: z.array(z.object({ producer: fullName, consumer: fullName })).max(50).optional(),
  }).parse(req.body);
  if (settings.links) {
    const repos = await Repository.distinct("fullName", { workspace: req.workspace._id });
    if (settings.links.some(link => link.producer === link.consumer ||
      !repos.includes(link.producer) || !repos.includes(link.consumer))) {
      return res.status(400).json({ error: "Relationships must connect two repositories in this workspace" });
    }
  }
  req.workspace.set(settings);
  await req.workspace.save();
  if (settings.shareWithGemini === false) await Cache.deleteMany({ workspace: req.workspace._id });
  res.json(req.workspace);
}));
router.delete(workspacePath, handle(async (req, res) => {
  const workspace = req.workspace._id;
  await req.workspace.deleteOne();
  await Promise.all([Repository, Edge, Job, Report, Cache, Document].map(model => model.deleteMany({ workspace })));
  res.sendStatus(204);
}));
router.post(workspacePath + "/repositories", handle(async (req, res) => {
  const body = z.object({
    name: fullName, branch: z.string().trim().min(1).max(200).optional(),
    installationId: z.number().int().positive().optional(),
  }).parse(req.body);
  const token = req.user.accessToken;
  if (!token) return res.status(400).json({ error: "Connect GitHub first" });
  const metadata = await github(token, repoPath(body.name));
  const branch = body.branch || metadata.default_branch;
  await github(token, `${repoPath(metadata.full_name)}/branches/${encodeURIComponent(branch)}`);
  if (body.installationId) {
    if (!metadata.permissions?.admin) {
      return res.status(403).json({ error: "Repository admin permission is required to enable automatic monitoring" });
    }
    const installation = await repositoryInstallation(metadata.full_name);
    if (installation.id !== body.installationId || installation.suspended_at) {
      return res.status(403).json({ error: "This GitHub App installation does not cover the repository" });
    }
  }
  const repo = await withPlan(req.user._id, async (plan, limits, session) => {
    const workspace = await Workspace.findOne({ _id: req.workspace._id, owner: req.user._id }).session(session);
    if (!workspace) {
      const error = new Error("Workspace not found");
      error.status = 404;
      throw error;
    }
    const filter = { workspace: workspace._id, githubId: metadata.id };
    if (limits.repositoriesPerWorkspace !== null && !await Repository.exists(filter).session(session)) {
      const count = await Repository.countDocuments({ workspace: workspace._id }).session(session);
      enforceLimit(plan, count, limits.repositoriesPerWorkspace, "repositories per workspace");
    }
    const connected = await Repository.findOneAndUpdate(filter, {
      $set: { fullName: metadata.full_name, branch, installationId: body.installationId || null, status: "queued",
        language: metadata.language, visibility: metadata.visibility, defaultBranch: metadata.default_branch,
        url: "https://github.com/" + metadata.full_name },
    }, { upsert: true, new: true, session });
    await enqueue(connected, "index", undefined, undefined, session);
    return connected;
  });
  res.status(202).json(repo);
}));
router.use(workspacePath + "/repositories/:repo", handle(async (req, res, next) => {
  if (isValidObjectId(req.params.repo)) {
    req.repository = await Repository.findOne({ _id: req.params.repo, workspace: req.workspace._id });
  }
  if (!req.repository) return res.status(404).json({ error: "Repository not found" });
  next();
}));
const repositoryPath = workspacePath + "/repositories/:repo";
router.delete(repositoryPath, handle(async (req, res) => {
  const repository = req.repository._id;
  await req.repository.deleteOne();
  await Promise.all([Document, Report, Job].map(model => model.deleteMany({ repository })));
  await Workspace.updateOne({ _id: req.workspace._id }, {
    $pull: { links: { $or: [{ producer: req.repository.fullName }, { consumer: req.repository.fullName }] } },
  });
  await rebuildGraph(req.workspace._id);
  res.sendStatus(204);
}));
router.post(repositoryPath + "/index", handle(async (req, res) => {
  await enqueue(req.repository, "index");
  res.sendStatus(202);
}));
router.get(repositoryPath + "/pull-requests", handle(async (req, res) => {
  if (!req.user.accessToken) return res.status(400).json({ error: "Connect GitHub first" });
  if (req.repository.status === "revoked") return res.status(403).json({ error: "Repository access was revoked" });
  const path = repoPath(req.repository.fullName) + "/pulls?state=all&sort=updated&direction=desc";
  const pulls = await pages(req.user.accessToken, path, Infinity);
  res.json(pulls.map(pull => ({
    number: pull.number, title: pull.title, author: pull.user?.login,
    status: pull.merged_at ? "Merged" : pull.state === "closed" ? "Closed" : pull.draft ? "Draft" : "Open",
    source: pull.head?.ref, target: pull.base?.ref,
  })));
}));
router.post(repositoryPath + "/analyze", handle(async (req, res) => {
  const pr = z.number().int().positive().parse(req.body.pr);
  await enqueue(req.repository, "analysis", pr);
  res.sendStatus(202);
}));

async function webhook(req, res) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return res.sendStatus(503);
  const signature = req.get("X-Hub-Signature-256") || "";
  const expected = "sha256=" + createHmac("sha256", secret).update(req.body).digest("hex");
  const provided = Buffer.from(signature);
  if (provided.length !== expected.length || !timingSafeEqual(provided, Buffer.from(expected))) return res.sendStatus(401);
  const data = JSON.parse(req.body.toString("utf8"));
  const installationId = data.installation?.id;
  if (!installationId) return res.sendStatus(202);
  const event = req.get("X-GitHub-Event");
  if ((event === "installation" && ["deleted", "suspend"].includes(data.action)) ||
      (event === "installation_repositories" && data.action === "removed")) {
    const filter = { installationId };
    if (event === "installation_repositories") filter.githubId = { $in: data.repositories_removed.map(repo => repo.id) };
    const revoked = await Repository.find(filter).lean();
    await Repository.updateMany(filter, { status: "revoked", $unset: { indexedSha: 1, indexedFiles: 1 } });
    await Promise.all([Document, Report, Job].map(model => model.deleteMany({ repository: { $in: revoked.map(repo => repo._id) } })));
    for (const workspace of new Set(revoked.map(repo => String(repo.workspace)))) {
      await Cache.deleteMany({ workspace });
      await rebuildGraph(workspace);
    }
    return res.sendStatus(202);
  }
  const delivery = req.get("X-GitHub-Delivery");
  if (!delivery || !data.repository?.id) return res.sendStatus(202);
  const repositories = await Repository.find({ installationId, githubId: data.repository.id, status: { $ne: "revoked" } });
  for (const repo of repositories) {
    if (event === "push" && !data.deleted && data.ref === "refs/heads/" + repo.branch) {
      await enqueue(repo, "index", undefined, delivery + ":" + repo.id);
    } else if (event === "pull_request" && ["opened", "reopened", "synchronize", "ready_for_review"].includes(data.action) &&
               data.pull_request.base.ref === repo.branch) {
      try {
        await enqueue(repo, "analysis", data.number, delivery + ":" + repo.id);
      } catch (error) {
        if (error.code !== "PLAN_LIMIT") throw error;
      }
    }
  }
  res.sendStatus(202);
}

module.exports = { router, webhook: handle(webhook) };
