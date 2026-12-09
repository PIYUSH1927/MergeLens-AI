const { matches } = require("./parser");

function changedCalls(before, after) {
  const key = ({ method, route }) => method + " " + route.replace(/\/+$/, "");
  const existing = new Set(before.map(key));
  return after.filter(call => !existing.has(key(call)));
}

function consumerFindings(calls, providers, linkedNames) {
  const linked = providers.filter(provider => linkedNames.has(provider.name));
  const candidates = linked.length ? linked : providers;
  return calls.flatMap(call => {
    if (candidates.some(provider => provider.endpoints.some(endpoint => matches(endpoint, call)))) return [];
    const providerChecks = candidates.map(({ name, complete, endpoints }) => ({
      name, complete,
      methods: [...new Set(endpoints.filter(endpoint => matches({ ...endpoint, method: call.method }, call))
        .map(endpoint => endpoint.method))].sort(),
    }));
    const verification = !providerChecks.length ? "no providers connected" :
      providerChecks.some(provider => !provider.complete) ? "provider coverage incomplete" : "no indexed match";
    const methodMismatch = verification === "no indexed match" && providerChecks.some(provider => provider.methods.length);
    return [{
      ...call, direction: "consumer", type: methodMismatch ? "API method not found" : "API call could not be verified",
      verification, providerChecks, fields: [], affected: [], severity: "medium", confidence: "uncertain",
    }];
  });
}

module.exports = { changedCalls, consumerFindings };
