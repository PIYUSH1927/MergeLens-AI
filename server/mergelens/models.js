const mongoose = require("mongoose");
const { Schema } = mongoose;
function model(name, fields, indexes = []) {
  const schema = new Schema(fields, { timestamps: true });
  for (const [keys, options] of indexes) schema.index(keys, options);
  // Keep existing collections so a branding change can use the same records.
  const collection = mongoose.pluralize()(name.replace(/^MergeLens/, "Ripple"));
  return mongoose.model(name, schema, collection);
}
const Workspace = model("MergeLensWorkspace", {
  owner: { type: Schema.Types.ObjectId, required: true, index: true },
  name: { type: String, required: true },
  links: [Schema.Types.Mixed],
  publishChecks: Boolean,
  shareWithGemini: { type: Boolean, default: true },
});
const Repository = model("MergeLensRepository", {
  workspace: { type: Schema.Types.ObjectId, required: true },
  githubId: Number, fullName: String, branch: String, installationId: Number,
  status: String, indexedSha: String, indexedFiles: Number, indexedAt: Date,
  language: String, visibility: String, defaultBranch: String, url: String,
  warning: String,
}, [[{ workspace: 1, githubId: 1 }, { unique: true }]]);
const Job = model("MergeLensJob", {
  workspace: Schema.Types.ObjectId, repository: Schema.Types.ObjectId,
  key: { type: String, unique: true }, type: String, status: String, pr: Number,
  attempts: { type: Number, default: 0 },
  available: Date, lease: Date, error: String,
}, [[{ status: 1, available: 1 }, {}]]);
const Report = model("MergeLensReport", {
  workspace: Schema.Types.ObjectId, repository: Schema.Types.ObjectId,
  repositoryName: String, headRepositoryName: String, pr: Number, title: String, head: String, base: String,
  author: String, baseBranch: String, headBranch: String, url: String, changedFiles: Number,
  findings: [Schema.Types.Mixed], ai: Schema.Types.Mixed, warning: String, assistedMatching: String,
}, [[{ workspace: 1, createdAt: -1 }, {}], [{ workspace: 1, repository: 1, pr: 1, head: 1, base: 1 }, { unique: true }]]);
const Document = model("MergeLensDocument", {
  workspace: Schema.Types.ObjectId, repository: Schema.Types.ObjectId,
  sha: String, path: String, ast: Schema.Types.Mixed,
}, [[{ workspace: 1, repository: 1, sha: 1 }, {}],
  [{ repository: 1, sha: 1, path: 1 }, { unique: true }]]);
const Edge = model("MergeLensEdge", {
  workspace: { type: Schema.Types.ObjectId, index: true },
  producer: String, consumer: String, endpoint: Schema.Types.Mixed, usage: Schema.Types.Mixed,
});
const Cache = model("MergeLensEmbedding", {
  workspace: Schema.Types.ObjectId, hash: String, model: String, vector: [Number], text: String,
}, [[{ workspace: 1, hash: 1, model: 1 }, { unique: true }]]);
const Usage = model("MergeLensUsage", { key: { type: String, unique: true }, count: Number });
module.exports = { Workspace, Repository, Job, Report, Document, Edge, Cache, Usage };

