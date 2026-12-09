const express = require("express");
const User = require("../models/User");
const { authenticate } = require("./authRoutes");
const { planFor } = require("../mergelens/planLimits");

const router = express.Router();
const publicFields = "firstName lastName email phone currentPlan Imports planExpiry githubId username avatar";

router.use("/:id", authenticate, (req, res, next) => {
  if (req.user.id !== req.params.id) return res.status(403).json({ error: "Profile access denied" });
  next();
});
router.get("/:id", async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id).select(publicFields);
    if (!user) return res.sendStatus(404);
    const profile = user.toObject();
    if (planFor(profile) === "Free") profile.currentPlan = "Free Plan (\u20b90/month)";
    res.json(profile);
  } catch (error) {
    next(error);
  }
});
router.put("/:id", async (req, res, next) => {
  const update = {};
  for (const field of ["firstName", "lastName", "phone"]) {
    const value = req.body[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > 100) return res.status(400).json({ error: "Invalid profile fields" });
    update[field] = value.trim();
  }
  try {
    await User.findByIdAndUpdate(req.user.id, update);
    res.json({ message: "Profile Updated" });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
