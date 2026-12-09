const mongoose = require("mongoose");
const User = require("../models/User");
const { Usage } = require("./models");

const limits = {
  Free: { workspaces: 2, repositoriesPerWorkspace: 3, analysesPerMonth: 10 },
  Pro: { workspaces: 10, repositoriesPerWorkspace: 15, analysesPerMonth: 100 },
  Enterprise: { workspaces: null, repositoriesPerWorkspace: null, analysesPerMonth: null },
};

function planFor(user, now = new Date()) {
  if (!user.planExpiry || !(new Date(user.planExpiry) > now)) return "Free";
  if (/^Enterprise Plan\b/i.test(user.currentPlan || "")) return "Enterprise";
  if (/^Pro Plan\b/i.test(user.currentPlan || "")) return "Pro";
  return "Free";
}

function enforceLimit(plan, count, limit, resource) {
  if (limit == null || count < limit) return;
  const error = new Error(`Your ${plan} plan allows ${limit} ${resource}. See Pricing for higher limits.`);
  error.status = 429;
  error.code = "PLAN_LIMIT";
  throw error;
}

async function withPlan(owner, action) {
  return mongoose.connection.transaction(async session => {
    // Serialize quota changes for the account, including concurrent webhook deliveries.
    const user = await User.findByIdAndUpdate(owner, { $inc: { planQuotaRevision: 1 } }, { session });
    if (!user) {
      const error = new Error("Workspace owner could not be found");
      error.status = 404;
      throw error;
    }
    const plan = planFor(user);
    return action(plan, limits[plan], session);
  });
}

async function reserveAnalysis(owner, plan, limit, session, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const key = `pr-analysis:${owner}:${month}`;
  const usage = await Usage.findOne({ key }).session(session);
  enforceLimit(plan, usage?.count || 0, limit, "PR analyses per calendar month (UTC)");
  await Usage.updateOne({ key }, { $inc: { count: 1 } }, { upsert: true, session });
}

module.exports = { limits, planFor, enforceLimit, withPlan, reserveAnalysis };
