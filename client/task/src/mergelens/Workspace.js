import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, GitBranch, GitPullRequest, Github, Layers, LoaderCircle, LogOut, Network, Plus, Radar, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { authBase, githubLogin, listGitHubBranches, listGitHubRepositories, request } from "./api";
import "./workspace.css";
import DependencyGraph from "./DependencyGraph";
import ScrollPicker from "./ScrollPicker";
import PullRequestPicker from "./PullRequestPicker";

const count = n => String(n).padStart(2, "0");

export default function Workspace({ onSignOut }) {
  const signOutDialog = useRef(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [selected, setSelected] = useState("");
  const [data, setData] = useState(null);
  const [me, setMe] = useState({});
  const [catalog, setCatalog] = useState([]);
  const [loadingRepositories, setLoadingRepositories] = useState(false);
  const [repositoryName, setRepositoryName] = useState("");
  const [branch, setBranch] = useState("");
  const [branchResult, setBranchResult] = useState(null);
  const [branchRetry, setBranchRetry] = useState(0);
  const [panel, setPanel] = useState("Overview");
  const [mode, setMode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [activeReport, setActiveReport] = useState("");
  const [analysisRepository, setAnalysisRepository] = useState("");
  const [analysisPull, setAnalysisPull] = useState(null);
  const path = `/workspaces/${selected}`;
  let preferenceKey;
  try {
    const payload = localStorage.getItem("token").split(".")[1];
    const { id } = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof id === "string" && id) preferenceKey = "mergelens:last-workspace:" + id;
  } catch {
    // A missing or invalid token has no account preference.
  }

  const refresh = useCallback(async () => {
    const [list, profile] = await Promise.all([request("/workspaces"), request("/me")]);
    setWorkspaces(list);
    setMe(profile);
    const remembered = preferenceKey && localStorage.getItem(preferenceKey);
    setSelected(current => {
      if (list.some(item => item._id === current)) return current;
      return list.find(item => item._id === remembered)?._id || list[0]?._id || "";
    });
  }, [preferenceKey]);

  useEffect(() => { refresh().catch(err => setError(err.message)); }, [refresh]);
  useEffect(() => {
    if (preferenceKey && workspaces.some(workspace => workspace._id === selected)) {
      localStorage.setItem(preferenceKey, selected);
    }
  }, [preferenceKey, selected, workspaces]);
  useEffect(() => {
    let active = true;
    setData(null);
    if (!selected) return undefined;
    async function load() {
      try {
        const state = await request(path);
        if (active) setData(state);
      } catch (err) {
        if (active) setError(err.message);
      }
    }
    load();
    const timer = setInterval(load, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [selected, path]);

  useEffect(() => {
    if (mode !== "connect" || !repositoryName) return undefined;
    let active = true;
    const defaultBranch = catalog.find(repo => repo.name === repositoryName)?.branch;
    listGitHubBranches(repositoryName)
      .then(branches => {
        if (!active) return;
        setBranchResult({ branches });
        setBranch(branches.includes(defaultBranch) ? defaultBranch : branches[0] || "");
      })
      .catch(() => {
        if (!active) return;
        setBranch(defaultBranch || "");
        setBranchResult({ error: "Could not load branches from GitHub." });
      });
    return () => { active = false; };
  }, [catalog, mode, repositoryName, branchRetry]);

  async function action(callback, reload = true) {
    setBusy(true);
    setError("");
    try {
      await callback();
      await refresh();
      if (selected && reload) setData(await request(path));
      setMode("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const repos = data?.repositories || [];
  const edges = data?.edges || [];
  const reports = data?.reports || [];
  const jobs = data?.jobs || [];
  const analyzing = jobs.some(job => job.type === "analysis" && ["queued", "running"].includes(job.status));
  const links = data?.workspace.links || [];
  const findings = reports.reduce((total, report) => total + report.findings.length, 0);
  const detail = reports.find(report => report._id === activeReport);
  const workspace = workspaces.find(item => item._id === selected);
  const openingRepositoryPicker = loadingRepositories && ["Overview", "Repositories"].includes(panel);

  function submit(event) {
    event.preventDefault();
    if (mode === "connect" && (!repositoryName || !branch)) return;
    if (mode === "analyze" && (!analysisRepository || !analysisPull)) return;
    const form = Object.fromEntries(new FormData(event.currentTarget));
    action(async () => {
      if (mode === "create") {
        const created = await request("/workspaces", "POST", { name: form.name });
        setSelected(created._id);
      }
      if (mode === "connect") await request(path + "/repositories", "POST", {
        name: repositoryName, branch,
      });
      if (mode === "analyze") {
        await request(`${path}/repositories/${analysisRepository}/analyze`, "POST", { pr: analysisPull.number });
        setPanel("Pull requests");
      }
      if (mode === "link") await request(path, "PUT", {
        links: [...links, { producer: form.producer, consumer: form.consumer }],
      });
      if (mode === "settings") await request(path, "PUT", {
        name: form.name, shareWithGemini: Boolean(form.ai),
      });
    });
  }

  function openAnalysis() {
    setError("");
    setAnalysisRepository("");
    setAnalysisPull(null);
    setMode("analyze");
  }

  async function connect() {
    if (!me.githubConnected) { window.location.href = githubLogin; return; }
    setError("");
    setLoadingRepositories(true);
    try {
      setCatalog(await listGitHubRepositories());
      setRepositoryName("");
      setBranch("");
      setBranchResult(null);
      setMode("connect");
    } catch (err) { setError(err.message); } finally { setLoadingRepositories(false); }
  }

  return (
    <div className="mergelens-shell">
      <aside className="mergelens-sidebar">
        <div className="mergelens-brand"><span><Radar size={21} /></span> MergeLens AI</div>
        <div className="mergelens-workspace-switch">
          <label htmlFor="workspace-choice">Workspace</label>
          <div><select id="workspace-choice" value={selected} onChange={e => setSelected(e.target.value)}>
            {!workspaces.length && <option value="">No workspaces</option>}
            {workspaces.map(item => <option value={item._id} key={item._id}>{item.name}</option>)}
          </select><button aria-label="New workspace" onClick={() => setMode("create")}><Plus size={17} /></button></div>
        </div>
        <nav aria-label="Workspace">
          {[["Overview", Layers], ["Repositories", GitBranch], ["Dependencies", Network], ["Pull requests", GitPullRequest]].map(([label, Icon]) =>
            <button key={label} className={panel === label ? "current" : ""} onClick={() => { setPanel(label); setActiveReport(""); }}>
              <Icon size={17} /> {label}
            </button>)}
        </nav>
        <div className="mergelens-account">
          <span>{me.username || "Account"}</span>
          <button aria-label="Sign out" onClick={() => signOutDialog.current.showModal()}><LogOut size={17} /></button>
        </div>
      </aside>
      <main className="mergelens-main">
        <header className="mergelens-top"><span>{workspace?.name || "MergeLens AI"} <span>/</span> {panel}</span>
          <div className="mergelens-top-actions">
            <Link to="/pricing">Pricing</Link>
            <Link to="/profile">Profile</Link>
            {workspace && <button disabled={data?.workspace?._id !== selected} onClick={() => setMode("settings")}>Workspace settings</button>}
          </div>
        </header>
        <div className="mergelens-content">
          <div className="mergelens-heading"><div><h1>{panel}</h1><p>{{
            Overview: "See how changes propagate across your repositories.",
            Repositories: "Connect and index the code that belongs to this workspace.",
            Dependencies: "Trace REST endpoints to their cross-repository consumers.",
            "Pull requests": "Review potential breaking changes before merge.",
          }[panel]}</p></div>
            {workspace && <button className="primary" disabled={openingRepositoryPicker} aria-busy={openingRepositoryPicker} onClick={panel === "Pull requests" ? openAnalysis :
              panel === "Dependencies" ? () => setMode("link") : connect}>
              {openingRepositoryPicker ? <LoaderCircle size={17} className="mergelens-spinner" aria-hidden="true" /> : <Plus size={17} />}
              {openingRepositoryPicker ? "Loading repositories\u2026" : panel === "Pull requests" ? "Analyze PR" :
                panel === "Dependencies" ? "Add relationship" : "Connect repository"}
            </button>}
          </div>
          {error && <p className="mergelens-error" role="alert">{error}</p>}
          {!workspace ? <section className="mergelens-empty"><Layers size={30} /><h2>Create your first workspace</h2>
            <p>Group related repositories so MergeLens AI can detect shared API contracts.</p>
            <button className="primary" onClick={() => setMode("create")}>Create workspace</button>
          </section> : <>
            {panel === "Overview" && <div className="mergelens-metrics">
              {[[GitBranch, "Repositories", repos.length], [Network, "Detected dependencies", edges.length],
                [GitPullRequest, "Analyzed pull requests", reports.length], [Radar, "Impact findings", findings]].map(([Icon, label, value]) =>
                <section key={label}><Icon size={18} /><strong>{count(value)}</strong><span>{label}</span></section>)}
            </div>}
            {["Overview", "Repositories"].includes(panel) && <section className="mergelens-card">
              <h2>Connected repositories</h2>
              {repos.length ? <ul>{repos.map(repo => <li key={repo._id}>
                <GitBranch size={18} /><div><strong>{repo.fullName}</strong><small>{[repo.branch, repo.language, repo.visibility, (repo.indexedFiles || 0) + " indexed files"].filter(Boolean).join(" · ")}</small>
                  {repo.indexedSha && <small>Indexed at {repo.indexedSha.slice(0, 8)}{repo.indexedAt && " · " + new Date(repo.indexedAt).toLocaleString()}</small>}
                  {repo.warning && <small>{repo.warning}</small>}</div>
                <span className="mergelens-status">{repo.status}</span>
                <button aria-label={`Reindex ${repo.fullName}`} disabled={busy || repo.status === "revoked"}
                  onClick={() => action(() => request(`${path}/repositories/${repo._id}/index`, "POST"))}><RefreshCw size={16} /></button>
                {panel === "Repositories" && <button disabled={busy} onClick={() => {
                  if (window.confirm(`Remove ${repo.fullName} from this workspace?`)) action(() => request(`${path}/repositories/${repo._id}`, "DELETE"));
                }}>Remove</button>}
              </li>)}</ul> : <p>Connect a repository to begin indexing.</p>}
              {panel === "Repositories" && me.appUrl && <a href={me.appUrl} target="_blank" rel="noreferrer"><Github size={16} /> Install GitHub App</a>}
            </section>}
            {panel === "Dependencies" && <section className="mergelens-card">
              <h2>Dependency graph</h2>
              {repos.length > 0 && <DependencyGraph key={selected} repositories={repos} relationships={[...edges, ...links]} />}
              {!edges.length && !links.length && <p>Detected relationships will appear once connected repositories are indexed.</p>}
              <ul>{[...edges, ...links].map((link, index) => <li className="mergelens-edge" key={link._id || index}>
                <strong>{link.producer}</strong><ArrowRight size={17} /><strong>{link.consumer}</strong>
                <small>{link.endpoint ? `${link.endpoint.method.toUpperCase()} ${link.endpoint.route}` : "Manual relationship"}</small>
                {!link.endpoint && <button disabled={busy} onClick={() => action(() => request(path, "PUT", {
                  links: links.filter(item => item !== link),
                }))}>Remove</button>}
              </li>)}</ul>
            </section>}
            {["Overview", "Pull requests"].includes(panel) && <section className="mergelens-card">
              <h2>Analysis reports</h2>
            {analyzing && <p className="mergelens-pr-loading" role="status"><LoaderCircle size={17} className="mergelens-spinner" aria-hidden="true" /> Analyzing pull requests...</p>}
              {!reports.length && <p>Analyze a pull request to see evidence and affected consumers.</p>}
              <ul>{reports.map(report => <li key={report._id}><GitPullRequest size={18} /><div>
                <strong>{report.title}</strong><small>{report.repositoryName} #{report.pr}</small></div>
                <span className="mergelens-status">{report.findings.length} findings</span>
                <button onClick={() => setActiveReport(report._id)}>View report</button></li>)}</ul>
              {detail && <div className="mergelens-report"><h3>{detail.title}</h3>
                <p>{[detail.author, detail.headBranch && detail.headBranch + " → " + detail.baseBranch,
                  detail.head.slice(0, 8), new Date(detail.updatedAt).toLocaleString()].filter(Boolean).join(" · ")}</p>
                {detail.url && <a href={detail.url} target="_blank" rel="noreferrer">Open pull request on GitHub</a>}
                {detail.warning && <p>{detail.warning}</p>}
                {!detail.findings.length && <p>No supported changes were detected in the files analyzed.</p>}
                {detail.findings.map((finding, index) => <article key={index}>
                  <h4>{finding.method.toUpperCase()} {finding.route} · {finding.type}</h4>
                  <p>{finding.severity} severity · {finding.confidence} confidence</p>
                  <a href={`https://github.com/${finding.direction === "consumer" ? detail.headRepositoryName || detail.repositoryName : detail.repositoryName}/blob/${finding.direction === "consumer" ? detail.head : detail.base}/${finding.path.split("/").map(encodeURIComponent).join("/")}#L${finding.line}`} target="_blank" rel="noreferrer">{finding.path}:{finding.line}</a>
                  {finding.direction === "consumer" && <>
                    <p>{finding.verification === "no providers connected" ? "Connect and index a provider repository to verify this call." :
                      finding.verification === "provider coverage incomplete" ? "Provider index coverage is incomplete. This call could not be verified." :
                        "No matching route and method found in the checked provider indexes."}</p>
                    {finding.providerChecks?.map(provider => <p key={provider.name}>
                      {provider.name}
                      {provider.methods.length > 0 && " ? Indexed methods for this route: " + provider.methods.map(method => method.toUpperCase()).join(", ")}
                      {!provider.complete && " ? Limited index coverage"}
                    </p>)}
                  </>}
                  {finding.fields.length > 0 && <p>Fields removed: {finding.fields.join(", ")}</p>}
                  {finding.manual?.length > 0 && <p>Manually linked repositories: {finding.manual.join(", ")}</p>}
                  {finding.affected.map((item, i) => <p key={i}>{item.consumer} · {item.path}:{item.line}{item.relatedFields?.length > 0 && " · Matching field reads: " + item.relatedFields.map(field => field.name + " (line " + field.line + ")").join(", ")}</p>)}
                </article>)}
                <p>AI analysis: {detail.ai?.status || "unavailable"}</p>
                {detail.ai?.summary && <p>{detail.ai.summary}</p>}
                {detail.ai?.suggestions?.map((suggestion, index) => <p key={index}>{suggestion}</p>)}
                <button onClick={() => setActiveReport("")}>Close report</button>
              </div>}
            </section>}
            {jobs.length > 0 && <section className="mergelens-card"><h2>Recent jobs</h2><ul>
              {jobs.slice(0, 8).map(job => <li key={job._id}><span>{job.type === "index" ? "Repository indexing" : `PR #${job.pr} analysis`}</span>
                {job.error && <small>{job.error}</small>}<span className="mergelens-status">{job.status}</span></li>)}
            </ul></section>}
          </>}
        </div>
      </main>
      <dialog ref={signOutDialog} className="mergelens-dialog mergelens-sign-out-dialog"
        aria-labelledby="sign-out-title" aria-describedby="sign-out-description">
        <h2 id="sign-out-title">Sign out of MergeLens AI?</h2>
        <p id="sign-out-description">You?ll need to sign in again to access your workspaces.</p>
        <form method="dialog" className="mergelens-dialog-actions">
          <button value="cancel" autoFocus>Cancel</button>
          <button type="button" className="primary" onClick={() => {
            const token = localStorage.getItem("token");
            signOutDialog.current.close();
            onSignOut();
            fetch(authBase + "/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
          }}>Sign out</button>
        </form>
      </dialog>
      {mode && <div className="mergelens-overlay"><form className="mergelens-dialog" role="dialog" aria-modal="true"
        aria-labelledby="mergelens-dialog-title" onSubmit={submit}>
        <h2 id="mergelens-dialog-title">{{ create: "Create workspace", connect: "Connect repository", analyze: "Analyze pull request",
          settings: "Workspace settings", link: "Add relationship" }[mode]}</h2>
        {error && <p className="mergelens-error" role="alert">{error}</p>}
        {["create", "settings"].includes(mode) && <label>Name<input name="name" defaultValue={mode === "settings" ? workspace?.name : ""} required maxLength={80} autoFocus /></label>}
        {mode === "connect" && <>
          <ScrollPicker label="Repository" options={catalog.map(repo => repo.name)}
            value={repositoryName} placeholder="Select a repository" onChange={name => {
              if (name === repositoryName) return;
              setBranch("");
              setBranchResult(null);
              setRepositoryName(name);
            }} />
          {repositoryName && (!branchResult
            ? <p role="status">Loading branches?</p>
            : branchResult.error
              ? <div><p role="alert">{branchResult.error}</p>{branch && <p>You can connect using the default branch: {branch}.</p>}<button type="button" onClick={() => {
                setBranch("");
                setBranchResult(null);
                setBranchRetry(previous => previous + 1);
              }}>Retry branches</button></div>
              : branchResult.branches.length
                ? <ScrollPicker key={repositoryName} label="Branch" options={branchResult.branches}
                  value={branch} placeholder="Select a branch" onChange={setBranch} />
                : <p role="status">This repository has no branches. Push an initial commit first.</p>)}
        </>}
        {mode === "link" && ["producer", "consumer"].map(role => <label key={role}>{role}
          <select name={role} required><option value="">Select a repository</option>
            {repos.map(repo => <option key={repo._id} value={repo.fullName}>{repo.fullName}</option>)}</select></label>)}
        {mode === "analyze" && <>
          <label>Repository<select name="repository" value={analysisRepository} required disabled={busy} onChange={event => {
            setAnalysisRepository(event.target.value);
            setAnalysisPull(null);
            setError("");
          }}><option value="">Select a repository</option>
            {repos.filter(repo => repo.status !== "revoked").map(repo => <option key={repo._id} value={repo._id}>{repo.fullName}</option>)}</select></label>
          {analysisRepository && <PullRequestPicker key={analysisRepository}
            repositoryPath={path + "/repositories/" + analysisRepository}
            value={analysisPull} onChange={setAnalysisPull} />}
        </>}
        {mode === "settings" && <>
          <label className="mergelens-checkbox"><input type="checkbox" name="ai" defaultChecked={data?.workspace.shareWithGemini} aria-describedby="ai-analysis-description" /> Enable AI explanations</label>
          <small id="ai-analysis-description" className="mergelens-setting-description">Sends API change details to an external AI service to explain findings and suggest fixes.</small>
          <button type="button" className="danger" disabled={busy} onClick={() => {
            if (window.confirm(`Delete workspace ${workspace?.name} and its analysis data?`)) {

              action(async () => { await request(path, "DELETE"); setSelected(""); }, false);
            }
          }}>Delete workspace</button>
        </>}
        <div className="mergelens-dialog-actions"><button type="button" onClick={() => { setMode(""); setError(""); }}>Cancel</button>
          <button className="primary" disabled={busy || (mode === "connect" && !branch) || (mode === "analyze" && !analysisPull)}>
            {busy && ["connect", "analyze"].includes(mode) && <LoaderCircle size={17} className="mergelens-spinner" aria-hidden="true" />}
            {busy ? (mode === "connect" ? "Connecting\u2026" : mode === "analyze" ? "Starting analysis\u2026" : "Working\u2026") : mode === "analyze" ? "Analyze PR" : "Save"}
          </button></div>
      </form></div>}
    </div>
  );
}
