const express = require("express");
const { createHmac, randomUUID, timingSafeEqual } = require("node:crypto");
const mongoose = require("mongoose");
const Razorpay = require("razorpay");
const User = require("../models/User");
const { authenticate } = require("./authRoutes");

const router = express.Router();
const enterprisePlan = /^Enterprise Plan\b/i;
const standardPrices = { Pro: 499, Enterprise: 1499 };

// Set to false after the live checkout test to restore standard prices.
const temporaryCheckoutPricing = false;

function checkoutPrices() {
  return {
    testing: temporaryCheckoutPricing,
    prices: temporaryCheckoutPricing ? { Pro: 1, Enterprise: 1 } : standardPrices,
  };
}

function legacyPlan(amount) {
  return Object.keys(standardPrices).find(plan => standardPrices[plan] === amount);
}
const Order = mongoose.model("Order", new mongoose.Schema({
  orderId: { type: String, index: true },
  userId: mongoose.Schema.Types.ObjectId,
  amount: Number,
  plan: String,
  currency: String,
  status: { type: String, default: "pending" },
  paymentId: String,
  date: { type: Date, default: Date.now },
}));
const Payment = mongoose.model("Payment", new mongoose.Schema({
  paymentId: String, orderId: String, signature: String, amount: Number,
  date: { type: Date, default: Date.now },
}));

function gateway(req, res, next) {
  const { RAZORPAY_KEY_ID: key, RAZORPAY_SECRET: secret } = process.env;
  if (!key || !secret) return res.status(503).json({ message: "Checkout is unavailable" });
  req.razorpay = new Razorpay({ key_id: key, key_secret: secret });
  next();
}
const handle = action => (req, res, next) => Promise.resolve(action(req, res)).catch(next);

router.get("/billing/prices", authenticate, (req, res) => res.json(checkoutPrices()));
router.get("/get-razorpay-key", gateway, (req, res) => res.json({ key: process.env.RAZORPAY_KEY_ID }));
router.post("/create-order", authenticate, gateway, handle(async (req, res) => {
  const requestedPlan = req.body.plan;
  if (temporaryCheckoutPricing && requestedPlan == null) {
    return res.status(409).json({ message: "Refresh Pricing before placing a temporary checkout order." });
  }
  const plan = requestedPlan ?? legacyPlan(req.body.amount);
  if (typeof plan !== "string" || !Object.hasOwn(standardPrices, plan)) {
    return res.status(400).json({ message: "Select an available plan" });
  }
  if (plan === "Pro" && enterprisePlan.test(req.user.currentPlan || "")) {
    return res.status(409).json({ message: "Pro is already included with Enterprise." });
  }
  const { prices } = checkoutPrices();
  // Older clients still expect an order at their displayed standard amount.
  const amount = requestedPlan == null ? standardPrices[plan] : prices[plan];
  const order = await req.razorpay.orders.create({
    amount: amount * 100, currency: "INR", receipt: randomUUID(),
  });
  await Order.create({ orderId: order.id, plan, amount, currency: "INR", userId: req.user._id });
  res.json({ orderId: order.id, amount: amount * 100, currency: "INR" });
}));

router.post("/verify-payment", authenticate, gateway, handle(async (req, res) => {
  const { razorpay_payment_id: paymentId, razorpay_order_id: orderId, razorpay_signature: signature } = req.body;
  if (typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
      typeof orderId !== "string" || !/^order_[A-Za-z0-9]+$/.test(orderId) ||
      typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) {
    return res.status(400).json({ message: "Invalid payment details" });
  }
  const expected = createHmac("sha256", process.env.RAZORPAY_SECRET).update(orderId + "|" + paymentId).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    return res.status(400).json({ message: "Invalid payment signature" });
  }
  const order = await Order.findOne({ orderId, userId: req.user._id });
  if (!order) return res.sendStatus(404);
  const plan = order.plan || legacyPlan(order.amount);
  if (typeof plan !== "string" || !Object.hasOwn(standardPrices, plan)) return res.sendStatus(404);
  const purchasedPlan = plan + " Plan";
  const payment = await req.razorpay.payments.fetch(paymentId);
  if (payment.status !== "captured" || payment.order_id !== orderId ||
      payment.amount !== order.amount * 100 || payment.currency !== order.currency) {
    return res.status(409).json({ message: "Razorpay has not confirmed this payment" });
  }
  const currentPlan = await mongoose.connection.transaction(async session => {
    const changed = await Order.updateOne({ _id: order._id, status: "pending" },
      { status: "paid", paymentId }, { session });
    if (!changed.modifiedCount) return req.user.currentPlan || purchasedPlan;
    const userFilter = { _id: req.user._id };
    if (plan === "Pro") userFilter.currentPlan = { $not: enterprisePlan };
    const activated = await User.updateOne(userFilter, { currentPlan: purchasedPlan, planExpiry: null }, { session });
    await Payment.create([{ paymentId, orderId, signature, amount: order.amount }], { session });
    return plan === "Pro" && activated.matchedCount === 0 ? "Enterprise Plan" : purchasedPlan;
  });
  res.json({ success: true, paymentId, currentPlan });
}));

module.exports = { billing: router, checkoutPrices };
