const { posix } = require("node:path");

const identifier = /^[A-Za-z_]\w*$/;
const http = /^(get|post|put|patch|delete|head|options)$/;
const standardActions = {
  list: ["get", ""], create: ["post", ""], retrieve: ["get", "/{id}"],
  update: ["put", "/{id}"], partial_update: ["patch", "/{id}"], destroy: ["delete", "/{id}"],
};
const join = (...parts) => "/" + parts.map(part => part.replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/");

function parseDjango(path, source) {
  const imports = Object.create(null);
  const views = Object.create(null);
  const serializers = Object.create(null);
  const urls = [];
  const registrations = [];
  const lines = source.split(/\r?\n/);
  const topLevel = /^(?:class|def|async def|@|from |import )/;

  for (const match of source.matchAll(/^from[ \t]+([\w.]+)[ \t]+import[ \t]*(?:\(([^)]*)\)|([^\r\n#]+))/gm)) {
    const names = (match[2] ?? match[3]).replace(/#[^\r\n]*/g, "");
    for (const item of names.split(",")) {
      const binding = item.trim().match(/^(\w+)(?:\s+as\s+(\w+))?$/);
      if (binding) imports[binding[2] || binding[1]] = [match[1], binding[1]];
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const declaration = lines[i].match(/^class\s+(\w+)\s*\(([^)]*)\)/);
    const functionView = lines[i].match(/^@api_view\(\s*\[([^\]]*)\]/);
    if (functionView) {
      const name = lines[i + 1]?.match(/^(?:async\s+)?def\s+(\w+)/)?.[1];
      if (name) views[name] = { methods: [...functionView[1].matchAll(/["'](\w+)["']/g)].map(m => m[1].toLowerCase()).filter(m => http.test(m)) };
    }
    if (!declaration) continue;
    let end = i + 1;
    while (end < lines.length && !topLevel.test(lines[end])) end++;
    const [, name, bases] = declaration;
    const body = lines.slice(i + 1, end).join("\n");
    if (/\b(?:ModelSerializer|Serializer)\b/.test(bases)) {
      const fields = body.match(/\bfields\s*=\s*[\[(]([^\])]*?)[\])]/)?.[1];
      const declared = [...body.matchAll(/^[ \t]+(\w+)\s*=\s*(?:serializers\.)?\w*Field\s*\((.*)$/gm)];
      const writeOnly = new Set(declared.filter(m => /\bwrite_only\s*=\s*True\b/.test(m[2])).map(m => m[1]));
      const names = fields ? [...fields.matchAll(/["'](\w+)["']/g)].map(m => m[1]) :
        /\bModelSerializer\b/.test(bases) ? [] : declared.map(m => m[1]);
      serializers[name] = names.filter(field => !writeOnly.has(field));
    } else if (/\b(?:APIView|\w*ViewSet|(?:List|Retrieve|Create|Update|Destroy)\w*APIView)\b/.test(bases)) {
      const handlers = [...body.matchAll(/^[ \t]+(?:async\s+)?def\s+(\w+)\s*\(/gm)].map(m => m[1]);
      const actions = Object.keys(standardActions).filter(action => handlers.includes(action));
      if (/\bReadOnlyModelViewSet\b/.test(bases)) actions.push("list", "retrieve");
      if (/\bModelViewSet\b/.test(bases)) actions.push(...Object.keys(standardActions));
      const methods = handlers.filter(m => http.test(m));
      if (/\b(?:List|Retrieve)\w*APIView\b/.test(bases)) methods.push("get");
      if (/\b(?:Create|ListCreate)APIView\b/.test(bases)) methods.push("post");
      if (/\b(?:Update|RetrieveUpdate|RetrieveUpdateDestroy)APIView\b/.test(bases)) methods.push("put", "patch");
      if (/\b(?:Destroy|RetrieveDestroy|RetrieveUpdateDestroy)APIView\b/.test(bases)) methods.push("delete");
      views[name] = {
        methods: [...new Set(methods)], actions: [...new Set(actions)],
        serializer: body.match(/^[ \t]+serializer_class\s*=\s*([\w.]+)/m)?.[1],
      };
    }
  }

  const routers = new Set([...source.matchAll(/^\s*(\w+)\s*=\s*(?:routers\.)?(?:DefaultRouter|SimpleRouter)\s*\(/gm)].map(m => m[1]));
  for (const match of source.matchAll(/^\s*(\w+)\.register\s*\(\s*(?:prefix\s*=\s*)?["']([^"'\r\n]*)["']\s*,\s*(?:viewset\s*=\s*)?([\w.]+)/gm)) {
    if (routers.has(match[1])) registrations.push({ router: match[1], route: match[2], view: match[3] });
  }
  if (/\burlpatterns\b/.test(source)) {
    const pattern = /\bpath\s*\(\s*["']([^"'\r\n]*)["']\s*,\s*(?:include\s*\(\s*(?:["']([\w.]+)["']|([\w.]+))|([\w.]+))/g;
    for (const match of source.matchAll(pattern)) {
      const [, route, module, included, target] = match;
      const ref = module || included || target;
      const line = source.slice(0, match.index).split("\n").length;
      if (module || included || target?.endsWith(".urls")) {
        urls.push({ route, include: ref, module: Boolean(module), line });
      } else if (ref) {
        urls.push({ route, view: ref.replace(/\.as_view$/, ""), line });
      }
    }
  }
  if (![views, serializers, urls, registrations].some(value => Object.keys(value).length)) return null;
  return { path, imports, views, serializers, urls, registrations };
}

function djangoEndpoints(metadata) {
  const files = metadata.filter(Boolean);
  const byPath = new Map(files.map(file => [file.path, file]));
  const deps = new Set();
  const resolved = [];
  function moduleFile(file, name) {
    if (!/^[.\w]+$/.test(name)) return;
    const relative = name.match(/^\.+/)?.[0];
    const modulePath = name.slice(relative?.length || 0).replace(/\./g, "/");
    const base = relative ? posix.join(posix.dirname(file.path), ...Array(relative.length - 1).fill(".."), modulePath) : modulePath;
    const candidates = [base + ".py", posix.join(base, "__init__.py")];
    const exact = candidates.map(candidate => byPath.get(candidate)).find(Boolean);
    if (exact || relative) return exact;
    const matches = files.filter(item => candidates.some(candidate => item.path.endsWith("/" + candidate)));
    return matches.length === 1 ? matches[0] : undefined;
  }
  function imports(file, reference) {
    const [root, ...tail] = reference.split(".");
    const imported = Object.hasOwn(file.imports, root) && file.imports[root];
    if (!imported) return { file, name: reference };
    const [module, name] = imported;
    if (!tail.length) return { file: moduleFile(file, module), name };
    const qualified = module.endsWith(".") ? module + name : module + "." + name;
    return { file: moduleFile(file, qualified), name: tail.join(".") };
  }
  function add(file, reference, route, line, fromRouter) {
    const target = imports(file, reference);
    if (!target.file || !identifier.test(target.name) || !Object.hasOwn(target.file.views, target.name)) return;
    const view = target.file.views[target.name];
    const serializer = view.serializer && imports(target.file, view.serializer);
    const fields = serializer?.file && Object.hasOwn(serializer.file.serializers, serializer.name)
      ? serializer.file.serializers[serializer.name] : [];
    const actions = fromRouter ? (view.actions || []).map(action => standardActions[action]) :
      view.methods.map(method => [method, ""]);
    for (const [method, suffix] of actions) {
      resolved.push({ route: join(route, suffix), method, fields, path: file.path, line });
    }
  }
  function includedFile(file, item) {
    if (item.module) return moduleFile(file, item.include);
    const target = imports(file, item.include);
    if (target.file !== file) return target.file;
    return moduleFile(file, item.include);
  }
  for (const file of files) {
    for (const item of file.urls.filter(item => item.include)) {
      const child = includedFile(file, item);
      if (child) deps.add(child.path);
    }
  }
  function walk(file, prefix, visited) {
    if (visited.has(file.path) || visited.size >= 16 || resolved.length >= 5000) return;
    const next = new Set([...visited, file.path]);
    for (const item of file.urls) {
      const route = join(prefix, item.route);
      if (item.view) add(file, item.view, route, item.line, false);
      else {
        const router = item.include.match(/^(\w+)\.urls$/)?.[1];
        const registrations = !item.module && router ? file.registrations.filter(entry => entry.router === router) : [];
        for (const entry of registrations) add(file, entry.view, join(route, entry.route), item.line, true);
        if (!registrations.length) {
          const child = includedFile(file, item);
          if (child) walk(child, route, next);
        }
      }
    }
  }
  for (const file of files) {
    if (!deps.has(file.path)) walk(file, "", new Set());
  }
  return resolved;
}

module.exports = { parseDjango, djangoEndpoints };
