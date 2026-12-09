const { github, pages, installationToken, repoPath } = require("./github");
const { Workspace, Repository, Document, Edge, Job, Report } = require("./models");
const { sourcePath, contractPath, ignored, parse, matches, changes } = require("./parser");
const { embed, explain, reviewCallCandidates } = require("./gemini");
const { djangoEndpoints } = require("./django");
const { assist } = require("./assistedMatching");
const { changedCalls, consumerFindings } = require("./consumerImpact");
const User = require("../models/User");
const { withPlan, reserveAnalysis } = require("./planLimits");

async function access(workspace, repository) {

  const owner = await User.findById(workspace.owner).select("accessToken");
  if (!owner?.accessToken) throw new Error("Connect GitHub to continue");
  if (repository.installationId) {
    await github(owner.accessToken, repoPath(repository.fullName));
    return installationToken(repository.installationId, repository.githubId);
  }
  return owner.accessToken;
}

async function read(token, base, filePath, sha) {
  const blob = await github(token, `${base}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(sha)}`);
  if (blob.encoding !== "base64" || blob.size > 150000) return null;
  return Buffer.from(blob.content, "base64").toString("utf8");
}

async function rebuildGraph(workspace) {
  const repositories = await Repository.find({ workspace, indexedSha: { $exists: true }, status: { $ne: "revoked" } }).lean();
  const snapshots = await Promise.all(repositories.map(repository => Document.find({
    workspace, repository: repository._id, sha: repository.indexedSha,
  }).select("ast").lean()));
  const consumers = snapshots.flatMap((files, i) => files.flatMap(file =>
    file.ast.consumers.map(usage => ({ usage: { ...usage, propertyReads: file.ast.propertyReads || [] }, consumer: repositories[i].fullName }))));
  const edges = [];
  for (const [i, files] of snapshots.entries()) {
    const producer = repositories[i].fullName;
    const endpoints = files.flatMap(file => file.ast.endpoints);
    endpoints.push(...djangoEndpoints(files.map(file => file.ast.django)));
    for (const endpoint of endpoints) {
      for (const { consumer, usage } of consumers) {
        if (consumer !== producer && matches(endpoint, usage) && edges.length < 5000) {
          edges.push({ workspace, producer, consumer, endpoint, usage });
        }
      }
    }
  }
  await Edge.deleteMany({ workspace });
  if (edges.length) await Edge.insertMany(edges);
}

async function index(workspace, repository, token) {
  const base = repoPath(repository.fullName);
  await Repository.updateOne({ _id: repository._id }, { status: "indexing", warning: "" });
  const commit = await github(token, `${base}/commits/${encodeURIComponent(repository.branch)}`);
  const tree = await github(token, `${base}/git/trees/${commit.commit.tree.sha}?recursive=1`);
  const eligible = tree.tree.filter(file => file.type === "blob" && file.mode !== "120000" && file.size <= 150000 &&
    sourcePath.test(file.path) && !ignored.test(file.path));
  const limit = Number(process.env.INDEX_FILE_LIMIT || 500);
  const files = [...eligible.filter(file => contractPath.test(file.path)),
    ...eligible.filter(file => !contractPath.test(file.path))].slice(0, limit);
  const previous = new Map(await Document.find({
    repository: repository._id, sha: repository.indexedSha || "",
  }).lean().then(rows => rows.map(row => [row.path, row.ast])));
  let incomplete = false;
  let embeddings = 0;
  let embeddingWarning = "";
  for (const file of files) {
    const old = previous.get(file.path);
    const ast = old?.hash === file.sha && old.propertyReads && (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.path) || old.contractVersion === 4) && (!pythonPath(file.path) || old.djangoVersion === 2) ? old : {
      ...parse(file.path, (await read(token, base, file.path, commit.sha)) ?? ""), hash: file.sha,
    };
    incomplete ||= ast.syntaxIncomplete;
    await Document.updateOne({
      workspace: workspace._id, repository: repository._id, sha: commit.sha, path: file.path,
    }, { $set: { ast } }, { upsert: true });
    if (workspace.shareWithGemini && !embeddingWarning && embeddings < 30 &&
        (ast.endpoints.length || ast.consumers.length)) {
      const contracts = [...ast.endpoints, ...ast.consumers].slice(0, 20)
        .map(({ method, fields }) => ({ method, fields: fields?.filter(value => /^[A-Za-z_$][\w$]{0,59}$/.test(value)) }));
      try {
        await embed(workspace._id, JSON.stringify(contracts));
        embeddings++;
      } catch {
        embeddingWarning = "Semantic indexing unavailable or quota reached.";
      }
    }
  }
  if (!await Repository.exists({ _id: repository._id, workspace: workspace._id, status: { $ne: "revoked" } })) {
    await Document.deleteMany({ repository: repository._id });
    return;
  }
  const warning = [tree.truncated || eligible.length > limit ? "Index is partial. GitHub or the file limit omitted files." : "",
    files.length && !files.some(file => contractPath.test(file.path)) ? "Source files indexed. REST contract detection is unavailable for these file types." : "",
    incomplete ? "Some files contain syntax the parser could not fully resolve." : "", embeddingWarning].filter(Boolean).join(" ");
  await Repository.updateOne({ _id: repository._id }, {
    indexedSha: commit.sha, indexedFiles: files.length, indexedAt: new Date(), status: "ready", warning,
  });
  await rebuildGraph(workspace._id);
  await Document.deleteMany({ repository: repository._id, sha: { $ne: commit.sha } });
}

const pythonPath = path => /\.py$/i.test(path || "") && !ignored.test(path);

async function djangoBaseSnapshot(workspace, repository, token, base, sha) {
  const commit = await github(token, base + "/commits/" + encodeURIComponent(sha));
  const tree = await github(token, base + "/git/trees/" + encodeURIComponent(commit.commit.tree.sha) + "?recursive=1");
  const files = tree.tree.filter(file => file.type === "blob" && file.mode !== "120000" && pythonPath(file.path));
  const cached = new Map((await Document.find({ workspace: workspace._id, repository: repository._id, path: /\.py$/i })
    .select("path ast.hash ast.django ast.djangoVersion").lean()).map(file => [file.path, file.ast]));
  const snapshot = new Map();
  const missing = files.filter(file => {
    const ast = cached.get(file.path);
    if (!ast || ast.hash !== file.sha || ast.djangoVersion !== 2) return true;
    snapshot.set(file.path, ast.django);
    return false;
  });
  if (tree.truncated || missing.length > 120 || missing.some(file => file.size > 150000)) return null;
  for (let i = 0; i < missing.length; i += 5) {
    await Promise.all(missing.slice(i, i + 5).map(async file => {
      const source = await read(token, base, file.path, sha);
      snapshot.set(file.path, source === null ? undefined : parse(file.path, source).django);
    }));
  }
  return [...snapshot.values()].includes(undefined) ? null : snapshot;
}

async function loadProviders(workspace, consumerId) {
  const repositories = await Repository.find({
    workspace, _id: { $ne: consumerId }, status: { $ne: "revoked" },
  }).select("fullName indexedSha indexedFiles status warning").lean();
  return Promise.all(repositories.map(async repository => {
    const files = repository.indexedSha ? await Document.find({
      workspace, repository: repository._id, sha: repository.indexedSha,
    }).select("ast.endpoints ast.django").lean() : [];
    const endpoints = files.flatMap(file => file.ast?.endpoints || []);
    endpoints.push(...djangoEndpoints(files.map(file => file.ast?.django)));
    return {
      name: repository.fullName, endpoints,
      complete: repository.status === "ready" && files.length > 0 && files.length === repository.indexedFiles &&
        endpoints.length > 0 && !/partial|syntax|unavailable for these file types/i.test(repository.warning || ""),
    };
  }));
}

async function analyze(workspace, repository, token, number) {
  const base = repoPath(repository.fullName);
  const pull = await github(token, `${base}/pulls/${number}`);
  const alias = pull.head.repo?.full_name;
  if (!alias) throw new Error("Pull request head repository is unavailable");
  const files = await pages(token, `${base}/pulls/${number}/files`, 3);
  let comparisonBase = pull.base.sha;
  let comparisonWarning = "";
  try {
    const compare = await github(token, `${base}/compare/${pull.base.sha}...${pull.head.sha}?per_page=1`);
    comparisonBase = compare.merge_base_commit.sha;
  } catch {
    comparisonWarning = "GitHub could not resolve the merge base. The comparison uses the target branch tip.";
  }
  const canAnalyze = path => path && contractPath.test(path) && !ignored.test(path);
  const relevant = files.filter(file => canAnalyze(file.filename) || canAnalyze(file.previous_filename));
  const hasIndexOnlyFiles = files.some(({ filename }) => sourcePath.test(filename) && !ignored.test(filename) && !contractPath.test(filename));
  const graph = await Edge.find({ workspace: workspace._id, producer: repository.fullName }).lean();
  const before = { endpoints: [] };
  const after = { endpoints: [] };
  let unsupported = false;
  const pythonEdits = [];
  const newCalls = [];
  for (const file of relevant.slice(0, 60)) {
    const oldPath = file.previous_filename || file.filename;
    const original = file.status === "added" || !canAnalyze(oldPath) ? "" : await read(token, base, oldPath, comparisonBase);
    const modified = file.status === "removed" || !canAnalyze(file.filename) ? "" : await read(token, base, file.filename, pull.head.sha);
    if (original === null || modified === null) {
      unsupported = true;
      continue;
    }
    const oldAst = parse(oldPath, original);
    const newAst = parse(file.filename, modified);
    before.endpoints.push(...oldAst.endpoints);
    after.endpoints.push(...newAst.endpoints);
    newCalls.push(...changedCalls(oldAst.consumers, newAst.consumers));
    if (oldAst.django || newAst.django) pythonEdits.push({ oldPath, path: file.filename, django: newAst.django });
  }
  let djangoPartial = false;
  if (pythonEdits.length) {
    const complete = !unsupported && relevant.length <= 60 && pull.changed_files <= files.length;
    const snapshot = complete && await djangoBaseSnapshot(workspace, repository, token, base, comparisonBase);
    if (!snapshot) djangoPartial = true;
    else {
      before.endpoints.push(...djangoEndpoints([...snapshot.values()]));
      for (const edit of pythonEdits) snapshot.delete(edit.oldPath);
      for (const edit of pythonEdits) if (edit.django) snapshot.set(edit.path, edit.django);
      after.endpoints.push(...djangoEndpoints([...snapshot.values()]));
    }
  }
  const findings = changes(before, after).map(change => {
    const affected = graph.filter(edge => matches(change, edge.usage)).map(({ consumer, usage }) => {
      const { propertyReads = [], ...call } = usage;
      return { consumer, ...call, relatedFields: propertyReads.filter(property => change.fields.includes(property.name)) };
    });
    const supported = change.type === "endpoint removed" || affected.some(usage => usage.relatedFields.length);
    const manual = workspace.links.filter(link => link.producer === repository.fullName).map(link => link.consumer);
    return { ...change, affected, manual, severity: change.type === "endpoint removed" ? "high" : "medium",
      confidence: affected.length && supported ? "likely" : "uncertain" };
  });
  if (newCalls.length) {
    const inferred = await Edge.find({ workspace: workspace._id, consumer: repository.fullName }).distinct("producer");
    const manual = workspace.links.filter(link => link.consumer === repository.fullName).map(link => link.producer);
    const localCalls = newCalls.filter(call => !after.endpoints.some(endpoint => matches(endpoint, call)));
    if (localCalls.length) {
      const providers = await loadProviders(workspace._id, repository._id);
      findings.push(...consumerFindings(localCalls, providers, new Set([...inferred, ...manual])));
    }
  }
  let assistedMatching;
  if (workspace.shareWithGemini && findings.some(finding => finding.direction !== "consumer")) {
    const names = [...new Set([...graph.map(edge => edge.consumer),
      ...workspace.links.filter(link => link.producer === repository.fullName).map(link => link.consumer)])];
    const consumers = names.length ? await Repository.find({
      workspace: workspace._id, fullName: { $in: names }, indexedSha: { $exists: true }, status: { $ne: "revoked" },
    }).select("fullName indexedSha").lean() : [];
    const snapshots = await Promise.all(consumers.map(async consumer => {
      const rows = await Document.find({ workspace: workspace._id, repository: consumer._id, sha: consumer.indexedSha })
        .select("ast.callCandidates").lean();
      return { name: consumer.fullName, candidates: rows.flatMap(row => (row.ast?.callCandidates || [])
        .map(candidate => ({ ...candidate, sha: consumer.indexedSha }))) };
    }));
    assistedMatching = await assist(findings, snapshots, reviewCallCandidates);
  }
  const filter = { workspace: workspace._id, repository: repository._id, pr: number,
    head: pull.head.sha, base: comparisonBase };
  const previous = await Report.findOne(filter).lean();
  const ai = workspace.shareWithGemini && previous && JSON.stringify(previous.findings) === JSON.stringify(findings) &&
    previous.ai?.status === "complete" && previous.ai.version === 3 ? previous.ai : await explain(workspace, findings);
  const unindexed = await Repository.countDocuments({ workspace: workspace._id, status: { $ne: "ready" } });
  const warning = [comparisonWarning,
    relevant.length > 60 || pull.changed_files > files.length ? "Analysis is partial because the pull request exceeds the file limit." : "",
    unsupported ? "Some changed files exceeded snapshot limits." : "",
    djangoPartial ? "Django REST analysis needs an available Python snapshot within the file limits." : "",
    hasIndexOnlyFiles ? "REST contract detection is unavailable for some changed file types." : "",
    unindexed ? "Some workspace repositories are not fully indexed." : "",
  ].filter(Boolean).join(" ");
  if (!await Repository.exists({ _id: repository._id, status: { $ne: "revoked" } })) return;
  await Report.updateOne(filter, {
    title: pull.title, repositoryName: repository.fullName, headRepositoryName: alias, findings, ai, warning, assistedMatching: assistedMatching || "",
    author: pull.user?.login, baseBranch: pull.base.ref, headBranch: pull.head.ref,
    url: "https://github.com/" + repository.fullName + "/pull/" + number, changedFiles: pull.changed_files,
  }, { upsert: true });
  if (workspace.publishChecks && repository.installationId) {
    await github(token, `${base}/check-runs`, {
      method: "POST",
      body: JSON.stringify({ name: "MergeLens AI impact analysis", head_sha: pull.head.sha,
        status: "completed", conclusion: findings.length || warning ? "neutral" : "success",
        output: { title: `${findings.length} potential impact findings`,
          summary: [warning, ...findings.slice(0, 25).map(f => `${f.severity}: ${f.type} in ${f.path}:${f.line}`)].filter(Boolean).join("\n") ||
            "No supported REST contract changes detected." } }),
    });
  }
}

async function enqueue(repository, type, pr, key = require("node:crypto").randomUUID(), session) {
  async function insert(jobSession) {
    await Job.updateOne({ key }, { $setOnInsert: { key, workspace: repository.workspace,
      repository: repository._id, type, pr, status: "queued", available: new Date() } },
    { upsert: true, session: jobSession });
  }

  if (type !== "analysis") return insert(session);
  const workspace = await Workspace.findById(repository.workspace).select("owner");
  if (!workspace) return;
  return withPlan(workspace.owner, async (plan, limits, jobSession) => {
    if (await Job.exists({ key }).session(jobSession)) return;
    if (!await Repository.exists({ _id: repository._id, workspace: workspace._id }).session(jobSession)) return;
    await reserveAnalysis(workspace.owner, plan, limits.analysesPerMonth, jobSession);
    await insert(jobSession);
  });
}

function startWorker(type) {
  async function run() {
    let job;
    let repository;
    try {
      const now = new Date();
      job = await Job.findOneAndUpdate({ type, $or: [
        { status: "queued", available: { $lte: now } },
        { status: "running", lease: { $lte: now } },
      ] }, { $set: { status: "running", lease: new Date(Date.now() + 180000) },
        $inc: { attempts: 1 } }, { sort: { available: 1 }, new: true });
      if (!job) return;
      const heartbeat = setInterval(() => Job.updateOne({ _id: job._id, attempts: job.attempts },
        { lease: new Date(Date.now() + 180000) }).catch(() => {}), 30000);
      try {
        const workspace = await Workspace.findById(job.workspace);
        repository = await Repository.findOne({ _id: job.repository, workspace: job.workspace });
        if (workspace && repository && repository.status !== "revoked") {
          const token = await access(workspace, repository);
          if (type === "index") await index(workspace, repository, token);
          else await analyze(workspace, repository, token, job.pr);
        }
        await Job.updateOne({ _id: job._id, attempts: job.attempts }, { status: "complete", error: "" });
      } finally {
        clearInterval(heartbeat);
      }
    } catch (error) {
      if (!job) return;
      const retry = job.attempts < 3 && ![401, 404, 422].includes(error.status);
      const message = error.status ? error.message : "Job failed. Check integration settings and try again.";
      await Job.updateOne({ _id: job._id, attempts: job.attempts }, {
        status: retry ? "queued" : "failed", error: message,
        available: new Date(Date.now() + Math.max((error.retryAfter || 0) * 1000, 5000 * 2 ** job.attempts + Math.random() * 1000)),
      }).catch(() => {});
      if (type === "index" && repository) await Repository.updateOne({ _id: repository._id, status: { $ne: "revoked" } },
        { status: retry ? "queued" : "failed", warning: message }).catch(() => {});
    } finally {
      setTimeout(run, 2500);
    }
  }
  run();
}
module.exports = { startWorker, enqueue, rebuildGraph };
