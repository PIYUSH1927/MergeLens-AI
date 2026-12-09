require("dotenv").config();
const mongoose = require("mongoose");
const { startWorker } = require("./worker");

mongoose.connect(process.env.MONGO_URI).then(() => {
  startWorker("index");
  startWorker("analysis");
}).catch(error => {
  console.error("MergeLens AI worker could not connect", error.name);
  process.exitCode = 1;
});
