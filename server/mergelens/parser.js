const Parser = require("tree-sitter");
const javascript = require("tree-sitter-javascript");
const grammars = require("tree-sitter-typescript");
const ts = require("typescript");

const { parseAdditional, sourcePath } = require("./languages");
const jsPath = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const contractPath = /\.(?:[cm]?[jt]s|[jt]sx|py|java|kt|groovy|cs|dart|rb|php)$/i;
const ignored = /(?:^|\/)(?:node_modules|dist|build|coverage|vendor|venv|__pycache__|target|\.[^/]+)(?:\/|$)|(?:\.min|\.generated)\./i;
const methods = new Set(["get", "post", "put", "patch", "delete"]);

const baseName = /(?:api|base|backend|server|endpoint).*(?:url|uri|base|host|origin)|^(?:base|apiUrl)$/i;

function routeReader(file) {
  const scopes = new Map();
  const scopeOf = node => {
    while (node && !ts.isSourceFile(node) && !ts.isBlock(node) &&
      !ts.isFunctionLike(node) && !ts.isModuleBlock(node)) node = node.parent;
    return node;
  };
  function collect(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const scope = scopeOf(node.parent);
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      scopes.get(scope).set(node.name.text, node.parent.flags & ts.NodeFlags.Const ? node.initializer : null);
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name)) {
      const scope = scopeOf(node.parent);
      if (!scopes.has(scope)) scopes.set(scope, new Map());
      scopes.get(scope).set(node.name.text, null);
    }
    ts.forEachChild(node, collect);
  }
  collect(file);

  function read(node, depth = 0, acceptBase = false) {
    if (!node || depth > 12) return;
    if (ts.isStringLiteralLike(node)) return { text: node.text };
    if (ts.isIdentifier(node)) {
      for (let scope = scopeOf(node); scope; scope = scopeOf(scope.parent)) {
        const bindings = scopes.get(scope);
        if (bindings?.has(node.text)) return read(bindings.get(node.text), depth + 1, acceptBase);
      }
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      let unresolvedBase = false;
      for (const { expression, literal } of node.templateSpans) {
        const value = read(expression, depth + 1, !text && literal.text.startsWith("/"));
        if (value) {
          text += value.text;
          unresolvedBase ||= Boolean(value.unresolvedBase);
        } else if (text.endsWith("/") && (!literal.text || /^[/?#]/.test(literal.text))) {
          text += "{value}";
        } else return;
        text += literal.text;
      }
      return { text, unresolvedBase };
    }
    if (acceptBase && baseName.test(node.getText(file))) return { text: "", unresolvedBase: true };
  }
  return read;
}

function parse(path, source) {
  if (!jsPath.test(path)) return parseAdditional(path, source);
  const parser = new Parser();
  parser.setLanguage(/\.tsx$/i.test(path) ? grammars.tsx : /\.[cm]?ts$/i.test(path) ? grammars.typescript : javascript);
  // The native parser defaults to a 32 KB input buffer. Size it for the accepted snapshot.
  const bufferSize = Math.max(32 * 1024, source.length + 1);
  const syntaxIncomplete = parser.parse(source, null, { bufferSize }).rootNode.hasError;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const readRoute = routeReader(file);
  const endpoints = [];
  const consumers = [];
  const callCandidates = [];
  const localHelpers = new Map();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier) || !statement.moduleSpecifier.text.startsWith(".")) continue;
    const bindings = statement.importClause?.namedBindings;
    for (const binding of bindings && ts.isNamedImports(bindings) ? bindings.elements : []) {
      localHelpers.set(binding.name.text, (binding.propertyName || binding.name).text);
    }
    if (statement.importClause?.name) localHelpers.set(statement.importClause.name.text, statement.importClause.name.text);
  }
  const symbols = [];
  const imports = [];
  const exports = [];
  const propertyReads = new Map();
  function visit(node) {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ||
         ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
         ts.isMethodDeclaration(node) || ts.isVariableDeclaration(node)) && node.name) {
      symbols.push({ name: node.name.getText(file), line, kind: ts.SyntaxKind[node.kind] });
    }
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
      (ts.isImportDeclaration(node) ? imports : exports).push({ module: node.moduleSpecifier.text, line });
    }
    if (ts.isPropertyAccessExpression(node) && propertyReads.size < 300) {
      if (!propertyReads.has(node.name.text)) propertyReads.set(node.name.text, line);
    }
    if (ts.isCallExpression(node)) {
      const { expression: callee, arguments: args } = node;
      const first = args[0];
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const target = readRoute(first);
      const helper = ts.isIdentifier(callee) && localHelpers.get(callee.text);
      if (helper && helper !== "fetch" && target?.text.startsWith("/") && callCandidates.length < 100) {
        const options = args[1];
        const option = options && ts.isObjectLiteralExpression(options) && options.properties.find(property =>
          ts.isPropertyAssignment(property) && property.name.getText(file) === "method");
        const explicit = option && ts.isStringLiteralLike(option.initializer) ? option.initializer.text.toLowerCase() : null;
        if (!option || explicit) callCandidates.push({ helper, route: target.text.split(/[?#]/, 1)[0], method: explicit,
          unresolvedBase: Boolean(target.unresolvedBase), path, line });
      }
      if (target !== undefined) {
        const route = target.text.replace(/^https?:\/\/[^/]+/i, "").split("?")[0];
        const handler = args[args.length - 1];
        if (ts.isStringLiteralLike(first) && methods.has(method) && ["app", "router", "server"].includes(callee.expression.getText(file)) &&
            (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) {
          const fields = new Set();
          function collect(child) {
            if (ts.isCallExpression(child) && ts.isPropertyAccessExpression(child.expression) &&
                child.expression.name.text === "json" && child.arguments[0] &&
                ts.isObjectLiteralExpression(child.arguments[0])) {
              for (const property of child.arguments[0].properties) {
                if (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) {
                  fields.add(property.name.text);
                }
              }
            }
            ts.forEachChild(child, collect);
          }
          collect(handler);
          endpoints.push({ route, method, fields: [...fields], path, line });
        } else if (route.startsWith("/") && (methods.has(method) || callee.getText(file) === "fetch")) {
          const options = args[1];
          const fetchMethod = options && ts.isObjectLiteralExpression(options) &&
            options.properties.find(property => ts.isPropertyAssignment(property) &&
              property.name.getText(file) === "method" && ts.isStringLiteralLike(property.initializer));
          consumers.push({ route, method: method || (fetchMethod ? fetchMethod.initializer.text.toLowerCase() : "get"), path, line, ...(target.unresolvedBase ? { unresolvedBase: true } : {}) });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { endpoints, consumers, callCandidates, symbols: symbols.slice(0, 1000), imports, exports,
    propertyReads: [...propertyReads].map(([name, line]) => ({ name, line })), syntaxIncomplete, contractVersion: 4 };
}

const normalize = route => route.replace(/\/+$/, "").replace(/\/:[^/]+/g, "/:");
const matches = (endpoint, consumer) => {
  if (endpoint.method !== consumer.method) return false;
  const producer = normalize(endpoint.route).split("/").map(part =>
    /^(?:\{[^{}]+\}|<[^<>]+>)$/.test(part) ? ":" : part);
  const target = normalize(consumer.route).split("/");
  const samePath = parts => producer.length === parts.length && producer.every((part, index) =>
    part === ":" || part === parts[index]);
  return samePath(target) || Boolean(consumer.unresolvedBase && producer[1] === "api" &&
    target[1] !== "api" && samePath(["", "api", ...target.slice(1)]));
};

function changes(before, after) {
  return before.endpoints.flatMap(endpoint => {
    const next = after.endpoints.find(candidate => matches(endpoint, candidate));
    if (!next) return [{ ...endpoint, type: "endpoint removed", fields: [] }];
    if (!next.fields.length) return [];
    const fields = endpoint.fields.filter(field => !next.fields.includes(field));
    return fields.length ? [{ ...endpoint, fields, type: "response fields removed" }] : [];
  });
}

module.exports = { parse, changes, matches, sourcePath, contractPath, ignored };



