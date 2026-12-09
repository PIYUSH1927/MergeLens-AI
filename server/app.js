require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const session = require("express-session");
const passport = require("./config/passport");
const { router: auth } = require("./routes/authRoutes");
const { router: mergeLens, webhook } = require("./mergelens/routes");
const { frontendOrigin } = require("./config/frontend");
const profile = require("./routes/userRoutes");
const { billing } = require("./routes/billing");
const { startWorker } = require("./mergelens/worker");

const app = express();
app.disable("x-powered-by");
app.post("/api/webhooks/github", express.raw({ type: "application/json", limit: "2mb" }), webhook);
app.use(express.json({ limit: "32kb" }));
app.use(cors({
  origin: [
    "http://localhost:3000",
    "https://www.docufyai.in",
    "https://mergelensai-piyush-padias-projects-f61fb797.vercel.app",
    frontendOrigin(),
  ],
  credentials: true,
}));
app.use(session({
  secret: process.env.SESSION_SECRET || "random_secret_key",
  resave: false,
  saveUninitialized: true,
  cookie: { secure: false },
}));
app.use(passport.initialize());
app.use(passport.session());
app.get("/api/ping", (req, res) => res.json({ status: "ok" }));
app.use("/api/auth", auth);
app.use("/api/github", auth);
app.use(["/api/mergelens", "/api/ripple"], mergeLens);
app.use("/api/user", profile);
app.use(billing);
app.use((error, req, res, next) => {
  if (error.name === "ZodError") return res.status(400).json({ error: error.issues[0].message });
  if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: error.message });
  console.error("Request failed", error.name);
  res.status(500).json({ error: "Request failed" });
});

async function start() {
  await mongoose.connect(process.env.MONGO_URI);
  if (process.env.RUN_WORKER !== "false") {
    startWorker("index");
    startWorker("analysis");
  }
  const port = Number(process.env.PORT || 5000);
  app.listen(port, () => console.log(`MergeLens AI API listening on port ${port}`));
}
if (require.main === module) start().catch(error => {
  console.error("MergeLens AI could not start", error.name);
  process.exitCode = 1;
});
module.exports = app;
