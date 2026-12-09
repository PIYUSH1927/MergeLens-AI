const { matches } = require("./parser");

async function assist(findings, repositories, review) {
  const pairs = [];
  const evidence = [];
  for (const { name, candidates } of repositories) {
    for (const candidate of candidates) {
      for (const finding of findings) {
        if (pairs.length >= 40) break;
        if (finding.direction === "consumer" || finding.affected.some(call => call.consumer === name) ||
            (candidate.method && candidate.method !== finding.method) ||
            !matches(finding, { ...candidate, method: finding.method })) continue;
        evidence.push({ id: pairs.length, expectedMethod: finding.method, explicitMethod: candidate.method,
          helper: /^[A-Za-z_$][\w$]{0,79}$/.test(candidate.helper) ? candidate.helper : "[redacted]" });
        pairs.push({ finding, name, candidate });
      }
    }
  }
  if (!pairs.length) return "no candidates";
  let accepted;
  try { accepted = await review(evidence); } catch { return "unavailable"; }
  for (const id of new Set(accepted)) {
    if (!Number.isInteger(id) || id < 0 || id >= pairs.length) continue;
    const { finding, name, candidate } = pairs[id];
    (finding.suggestedCalls ||= []).push({
      consumer: name, path: candidate.path, line: candidate.line, sha: candidate.sha,
    });
  }
  return "reviewed";
}

module.exports = { assist };
