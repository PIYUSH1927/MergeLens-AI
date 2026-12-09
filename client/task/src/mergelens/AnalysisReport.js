import React from "react";
import { AlertTriangle, FileCode, Sparkles } from "lucide-react";

const categories = [
  { label: "Removed endpoints", tone: "danger", matches: finding => finding.type === "endpoint removed" },
  { label: "Removed response fields", tone: "warning", matches: finding => finding.type === "response fields removed" },
  { label: "Unverified API calls", tone: "info", matches: finding => finding.direction === "consumer" },
  { label: "Other findings", tone: "info", matches: finding => finding.direction !== "consumer" &&
    !["endpoint removed", "response fields removed"].includes(finding.type) },
];

function sourceLink(repository, commit, path, line) {
  return "https://github.com/" + repository + "/blob/" + commit + "/" + path.split("/").map(encodeURIComponent).join("/") + "#L" + line;
}

function Finding({ finding, report }) {
  const consumer = finding.direction === "consumer";
  const matched = finding.affected || [];
  const linked = (finding.manual || []).filter(repo => !matched.some(item => item.consumer === repo));
  const removed = finding.type === "endpoint removed";
  const source = sourceLink(consumer ? report.headRepositoryName || report.repositoryName : report.repositoryName,
    consumer ? report.head : report.base, finding.path, finding.line);
  return <details className="mergelens-finding">
    <summary>
      <span className="mergelens-method">{finding.method.toUpperCase()}</span>
      <code>{finding.route}</code>
      <small>{matched.length ? matched.length + " matched call sites" :
        consumer ? "Call unverified" : finding.suggestedCalls?.length ? "AI-suggested call sites" : linked.length ? "Linked consumers to verify" : "Consumer usage unverified"}</small>
    </summary>
    <div className="mergelens-finding-body">
      <p>{removed ? "Calls that still use this endpoint will fail if it is removed." :
        consumer ? "The new call could not be verified against the provider indexes." :
          "Consumers reading these fields may receive missing values."}</p>
      <p><a href={source} target="_blank" rel="noreferrer">{finding.path}:{finding.line}</a></p>
      {finding.fields?.length > 0 && <p><strong>Fields removed</strong> {finding.fields.join(", ")}</p>}
      {consumer && <>
        <p>{finding.verification === "no providers connected" ? "Connect and index a provider repository to verify this call." :
          finding.verification === "provider coverage incomplete" ? "Provider index coverage is incomplete." :
            "The checked indexes have no matching route and method."}</p>
        {finding.providerChecks?.map(provider => <p key={provider.name}><strong>{provider.name}</strong>
          {provider.methods.length > 0 && " ? Indexed methods: " + provider.methods.map(method => method.toUpperCase()).join(", ")}
          {!provider.complete && " ? Limited index coverage"}
        </p>)}
      </>}
      {matched.length > 0 && <><h5>Matched call sites</h5>
        {matched.map((item, index) => <p key={index}>{item.consumer} ? {item.path}:{item.line}
          {item.unresolvedBase && " ? API base inferred"}
          {item.relatedFields?.length > 0 && " ? Field reads: " + item.relatedFields.map(field => field.name + " (line " + field.line + ")").join(", ")}
        </p>)}
      </>}
      {!!finding.suggestedCalls?.length && <><h5>AI-suggested call sites</h5>
        <p>The path matches indexed code. The helper behavior is inferred.</p>
        {finding.suggestedCalls.map((call, index) => <p key={index}>{call.consumer}{" "}
          <a href={sourceLink(call.consumer, call.sha, call.path, call.line)} target="_blank" rel="noreferrer">
            {call.path}:{call.line}</a>
        </p>)}
      </>}
      {!!linked.length && <><h5>Linked consumers to verify</h5><p>{linked.join(", ")}</p></>}
    </div>
  </details>;
}

export default function AnalysisReport({ report, onClose }) {
  const groups = categories.map(category => ({ ...category, findings: report.findings.filter(category.matches) }))
    .filter(group => group.findings.length);
  const removed = report.findings.filter(finding => finding.type === "endpoint removed");
  const matched = new Set(report.findings.flatMap(finding => (finding.affected || []).map(item => item.consumer)));
  const linked = [...new Set(report.findings.flatMap(finding => finding.manual || []))];
  const ai = report.ai;
  return <section id="mergelens-report-detail" className="mergelens-analysis" aria-label="Report findings">
    <header className={"mergelens-analysis-summary " + (removed.length ? "danger" : groups.length ? "warning" : "neutral")}>
      <h3><AlertTriangle size={19} aria-hidden="true" /> {removed.length ? "Breaking API changes detected" :
        groups.length ? "Potential impact needs review" : "No supported changes detected"}</h3>
      {removed.length > 0 && <p>{removed.length} removed {removed.length === 1 ? "endpoint" : "endpoints"}. Any client still using a removed endpoint will fail.</p>}
      {!!groups.length && <div className="mergelens-analysis-counts">
        {groups.map(group => <span className={group.tone} key={group.label}>{group.label} <strong>{group.findings.length}</strong></span>)}
      </div>}
      {!!groups.length && <p>{matched.size ? "Indexed call sites matched in " + matched.size + (matched.size === 1 ? " repository." : " repositories.") :
        "No indexed call sites matched. Consumer usage remains unverified."}</p>}
      {report.findings.some(finding => finding.suggestedCalls?.length) && <p>AI suggested possible call sites. Expand findings to see source links.</p>}
      {report.assistedMatching === "unavailable" && <p>AI-assisted matching was unavailable. Indexed matches are still shown.</p>}
      {!!linked.length && <p><strong>Manually linked consumers:</strong> {linked.join(", ")}. Check their calls before merging.</p>}
      {report.warning && <p className="mergelens-analysis-warning">{report.warning}</p>}
    </header>
    <section className="mergelens-analysis-ai">
      <h4><Sparkles size={17} aria-hidden="true" /> AI explanation</h4>
      {ai?.status === "complete" && ai.version >= 3 ? <>
        <p className="mergelens-ai-summary">{ai.summary}</p>
        {!!ai.suggestions?.length && <><h5>Suggested fixes</h5><ul>{ai.suggestions.map((suggestion, index) => <li key={index}>{suggestion}</li>)}</ul></>}
      </> : <p>{ai?.status === "complete" ? "Rerun analysis to refresh the AI explanation with the full report counts." :
        ai?.status === "skipped" ? "Skipped because there were no supported findings." :
          ai?.status === "disabled" ? "AI explanations are disabled for this workspace." : ai?.reason === "quota" ? "The daily AI limit was reached." :
            ai?.reason === "configuration" ? "The AI service needs server configuration." :
              ai?.reason === "provider" ? "The AI service rejected the request." : "AI explanation unavailable."}</p>}
    </section>
    {groups.map(group => <section className={"mergelens-finding-group " + group.tone} key={group.label}>
      <h4><FileCode size={17} aria-hidden="true" /> {group.label} <span>{group.findings.length}</span></h4>
      {group.findings.map((finding, index) => <Finding key={index} finding={finding} report={report} />)}
    </section>)}
    <button type="button" onClick={onClose}>Close report</button>
  </section>;
}
