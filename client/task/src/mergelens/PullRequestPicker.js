import React, { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { request } from "./api";
import ScrollPicker from "./ScrollPicker";

function describePull(pull) {
  return ["#" + pull.number + " " + pull.title, pull.author && "@" + pull.author, pull.status,
    pull.source && pull.target && pull.source + " \u2192 " + pull.target].filter(Boolean).join(" \u00b7 ");
}

export default function PullRequestPicker({ repositoryPath, value, onChange }) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    request(repositoryPath + "/pull-requests")
      .then(pulls => { if (active) setResult({ pulls }); })
      .catch(error => { if (active) setResult({ error: error.message }); });
    return () => { active = false; };
  }, [repositoryPath, retry]);

  if (!result) return <p role="status" className="mergelens-pr-loading">
    <LoaderCircle size={17} className="mergelens-spinner" aria-hidden="true" /> Loading pull requests...
  </p>;
  if (result.error) return <div>
    <p role="alert" className="mergelens-error">Could not load pull requests. {result.error}</p>
    <button type="button" onClick={() => { setResult(null); setRetry(n => n + 1); }}>Retry pull requests</button>
  </div>;
  if (!result.pulls.length) return <p role="status">This repository has no pull requests.</p>;
  return <ScrollPicker label="Pull request" options={result.pulls} value={value} onChange={onChange}
    placeholder="Select a pull request" getLabel={describePull} />;
}
