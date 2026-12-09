const { parseDjango } = require("./django");

const sourcePath = /\.(?:[cm]?[jt]s|[jt]sx|py|java|kt|kts|dart|swift|cs|go|rs|rb|php|scala|ex|exs|clj|cljs|groovy|cpp|cc|cxx|c|h|hpp|m|mm|fs|fsx|vb|lua|r|jl|zig|vue|svelte)$/i;
const webMethods = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gi;

function literal(value) {
  return value.match(/^["']([^"'\r\n]*)["']/)?.[1];
}

function normalizeRoute(value) {
  return value.replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/, 1)[0];
}

function joinRoute(prefix, route) {
  return "/" + [prefix, route].map(value => value.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");
}

function pythonFields(body) {
  const fields = new Set();
  for (const match of body.matchAll(/\breturn\s+(?:jsonify\s*\(\s*)?\{([^{}]*)\}/g)) {
    for (const field of match[1].matchAll(/(?:^|,)\s*["']([A-Za-z_]\w*)["']\s*:\s*[^,]+/g)) fields.add(field[1]);
  }
  for (const match of body.matchAll(/\breturn\s+jsonify\s*\(([^(){}]*)\)/g)) {
    for (const field of match[1].matchAll(/(?:^|,)\s*([A-Za-z_]\w*)\s*=/g)) fields.add(field[1]);
  }
  return [...fields];
}

function parsePython(lines, endpoint) {
  const prefixes = new Map();
  for (const line of lines) {
    const declaration = line.match(/^\s*(\w+)\s*=\s*(?:\w+\.)?(APIRouter|Blueprint)\s*\((.*)/);
    const prefix = declaration?.[3].match(/\b(?:prefix|url_prefix)\s*=\s*(["'][^"']*["'])/);
    if (prefix) prefixes.set(declaration[1], literal(prefix[1]));
  }
  lines.forEach((line, index) => {
    const annotation = line.match(/^(\s*)@(\w+)\.(get|post|put|patch|delete|head|options|route|api_route)\s*\((.*)/);
    if (!annotation) return;
    const [, indent, receiver, verb, firstLine] = annotation;
    let end = index;
    while (!lines[end].includes(")") && end + 1 < lines.length && end < index + 20) end++;
    const args = [firstLine, ...lines.slice(index + 1, end + 1)].join("\n");
    const route = literal(args.trimStart().replace(/^(?:path|rule)\s*=\s*/, ""));
    if (!route?.startsWith("/")) return;
    const methodList = args.match(/\bmethods\s*=\s*[\[({]([^\])}]+)/)?.[1];
    if (!methodList && (verb === "api_route" || /\bmethods\s*=/.test(args))) return;
    const verbs = methodList ? methodList.match(webMethods) || [] : [verb === "route" ? "get" : verb];
    let next = end + 1;
    while (lines[next]?.startsWith(indent + "@")) next++;
    const definition = lines[next]?.match(/^(\s*)(?:async\s+)?def\s+\w+/);
    const body = [];
    if (definition) {
      for (let i = next + 1; i < lines.length; i++) {
        if (lines[i].trim() && lines[i].search(/\S/) <= definition[1].length) break;
        body.push(lines[i]);
      }
    }
    const fields = pythonFields(body.join("\n"));
    for (const method of verbs) endpoint(joinRoute(prefixes.get(receiver) || "", route), method, index, fields);
  });
}

function parseControllers(lines, endpoint) {
  let prefix = "";
  let pendingPrefix = "";
  lines.forEach((line, index) => {
    const spring = line.match(/^\s*@(Get|Post|Put|Patch|Delete|Request)Mapping\b\s*(?:\((.*)\))?/);
    const dotnet = line.match(/^\s*\[(HttpGet|HttpPost|HttpPut|HttpPatch|HttpDelete|Route)\b\s*(?:\((.*)\))?/);
    if (spring || dotnet) {
      const [, kind, raw = ""] = spring || dotnet;
      const namedRoute = raw.match(/\b(?:value|path|template)\s*=\s*(["'][^"']*["'])/);
      const requestMethods = [...raw.matchAll(/\bRequestMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)];
      const args = raw.trim();
      const route = literal(namedRoute?.[1] || args) ?? (!args || /^method\s*=/.test(args) ? "" : null);
      if (route === null || route.includes("[controller]") || route.includes("[action]")) return;
      if (kind === "Request" && requestMethods.length) {
        for (const method of requestMethods) endpoint(joinRoute(prefix, route), method[1], index);
        return;
      }
      if (kind === "Request" || kind === "Route") {
        pendingPrefix = route;
        return;
      }
      endpoint(joinRoute(prefix, route), kind.replace(/^Http/, ""), index);
    }
    if (/\b(?:class|interface|record)\s+[A-Za-z_$]/.test(line) && !/^\s*(?:\/\/|\*)/.test(line)) {
      prefix = pendingPrefix;
      pendingPrefix = "";
    }
  });
}

function parseConsumers(lines, extension, consumer) {
  const clientNames = { py: "requests|httpx|aiohttp", dart: "http|dio", rb: "Faraday", php: "Http" }[extension]?.split("|") || [];
  if (extension === "dart") {
    for (const line of lines) {
      const alias = line.match(/^\s*import\s+["']package:http\/http\.dart["']\s+as\s+(\w+)\b/)?.[1];
      const instance = line.match(/^\s*(?:final|var|Dio)\s+(\w+)\s*=\s*Dio\s*\(/)?.[1];
      if (alias) clientNames.push(alias);
      if (instance) clientNames.push(instance);
    }
  }
  const separator = extension === "php" ? "::" : "\\.";
  const calls = clientNames.length && new RegExp("\\b(?:" + clientNames.join("|") + ")" + separator + "(get|post|put|patch|delete|head|options)\\s*\\(\\s*(?:Uri\\.parse\\(\\s*)?", "gi");
  let retrofit = false;
  lines.forEach((line, index) => {
    if (/^\s*(?:\/\/|#|\*|\/\*)/.test(line)) return;
    if (/^\s*import\s+retrofit2\.http\./.test(line)) retrofit = true;
    const annotation = retrofit && line.match(/^\s*@(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*\((.*)/);
    if (annotation) {
      const route = literal(annotation[2].trimStart());
      if (route) consumer(normalizeRoute(route.startsWith("/") ? route : "/" + route), annotation[1], index);
    }
    if (!calls) return;
    for (const call of line.matchAll(calls)) {
      const route = literal(line.slice(call.index + call[0].length));
      if (route && normalizeRoute(route).startsWith("/")) consumer(normalizeRoute(route), call[1], index);
    }
  });
}

function parseAdditional(path, source) {
  const extension = path.split(".").pop().toLowerCase();
  const lines = source.split(/\r?\n/);
  const endpoints = [];
  const consumers = [];
  const endpoint = (route, method, index, fields = []) => endpoints.push({ route, method: method.toLowerCase(), path, line: index + 1, fields });
  const consumer = (route, method, index) => consumers.push({ route, method: method.toLowerCase(), path, line: index + 1 });
  if (extension === "py") parsePython(lines, endpoint);
  if (["java", "kt", "groovy", "cs"].includes(extension)) parseControllers(lines, endpoint);
  if (["py", "java", "kt", "dart", "rb", "php"].includes(extension)) parseConsumers(lines, extension, consumer);
  return { endpoints, consumers, symbols: [], imports: [], exports: [], propertyReads: [], syntaxIncomplete: false,
    ...(extension === "py" ? { django: parseDjango(path, source), djangoVersion: 2 } : {}) };
}

module.exports = { parseAdditional, sourcePath };
