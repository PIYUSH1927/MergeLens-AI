
const express = require("express");
const passport = require("passport");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const axios = require("axios");
const { Resend } = require("resend");
const nodemailer = require("nodemailer");
const { sendGmailVerification } = require("../config/gmailApi");
const { frontendOrigin } = require("../config/frontend");

const router = express.Router();

require("dotenv").config();

require("../config/passport");

const blacklistedTokens = new Set();

let otpStore = {};

const generateOtp = () => Math.floor(1000 + Math.random() * 9000).toString();

router.post("/sendotp", async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: "Enter a valid email address." });
  }

  const otp = generateOtp();
  const senderEmail = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  try {
    const subject = "Your MergeLens AI verification code";
    const text = `Your MergeLens AI verification code is ${otp}.`;
    const gmailUser = process.env.EMAIL_USER?.trim();
    const gmailPassword = process.env.EMAIL_PASS?.replace(/\s/g, "");
    const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
    const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
    const refreshToken = process.env.GMAIL_OAUTH_REFRESH_TOKEN;
    const localGmail = process.env.RENDER !== "true" && (gmailUser || gmailPassword);
    const brevoKey = process.env.BREVO_API_KEY;
    const defaultProvider = localGmail ? "gmail" : "resend";
    const configuredProvider = brevoKey ? "brevo" : refreshToken ? "gmail-api" : defaultProvider;
    const provider = process.env.OTP_EMAIL_PROVIDER || configuredProvider;

    if (provider === "brevo") {
      const sender = process.env.BREVO_SENDER_EMAIL || gmailUser;
      if (!brevoKey || !sender) {
        console.error("Brevo verification email is missing sender configuration");
        return res.status(503).json({ message: "Verification email is currently unavailable." });
      }
      const response = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": brevoKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: { name: "MergeLens AI", email: sender },
          to: [{ email }],
          subject,
          textContent: text,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.messageId) {
        console.error("Brevo verification email rejected", response.status);
        return res.status(502).json({ message: "The email provider could not send the verification code. Try again later." });
      }
      otpStore[email] = otp;
      return res.json({ message: "OTP sent successfully" });
    }

    if (provider === "gmail-api") {
      if (!gmailUser || !clientId || !clientSecret || !refreshToken) {
        console.error("Gmail API verification email is missing OAuth configuration");
        return res.status(503).json({ message: "Verification email is currently unavailable." });
      }
      await sendGmailVerification({ from: gmailUser, to: email, subject, text, clientId, clientSecret, refreshToken });
      otpStore[email] = otp;
      return res.json({ message: "OTP sent successfully" });
    }

    if (provider === "gmail") {
      if (!gmailUser || !gmailPassword) {
        console.error("Gmail verification email is missing sender configuration");
        return res.status(503).json({ message: "Verification email is currently unavailable." });
      }
      const transport = nodemailer.createTransport({
        host: "smtp.gmail.com", port: 465, secure: true,
        auth: { user: gmailUser, pass: gmailPassword },
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      });
      const result = await transport.sendMail({
        from: { name: "MergeLens AI", address: gmailUser }, to: email, subject, text,
      });
      if (!result.accepted?.length) {
        return res.status(502).json({ message: "Gmail did not accept the verification email." });
      }
      otpStore[email] = otp;
      return res.json({ message: "OTP sent successfully" });
    }

    if (provider !== "resend" || !process.env.RESEND_API_KEY) {
      return res.status(503).json({ message: "Verification email is currently unavailable." });
    }

    const resend = new Resend(process.env.RESEND_API_KEY);
    const { data, error } = await resend.emails.send({
      from: `MergeLens AI <${senderEmail}>`, to: email, subject, text,
    });
    if (error || !data?.id) {
      console.error("Verification email rejected", error?.name || "missing_message_id", error?.statusCode);
      const senderRejected = error?.statusCode === 403 &&
        (senderEmail.endsWith("@resend.dev") || /not verified|verify a domain/i.test(error.message || ""));
      return res.status(502).json({
        message: senderRejected
          ? "Verification email is unavailable for this address. A verified sending domain is required."
          : "The email provider could not send the verification code. Try again later.",
      });
    }
    otpStore[email] = otp;
    res.status(200).json({ message: "OTP sent successfully" });
  } catch (error) {
    console.error("Verification email failed", error.code || error.name);
    res.status(502).json({ message: "Could not send the verification code. Try again later." });
  }
});


router.post("/verifyotp", async (req, res) => {
  const { email, otp } = req.body;

  if (otpStore[email] && otpStore[email] === otp) {
    delete otpStore[email];
    res.status(200).json({ message: "OTP verified successfully" });
  } else {
    res.status(400).json({ message: "Invalid or expired OTP" });
  }
});


router.post("/resetpassword", async (req, res) => {
  const { email, otp, newPassword } = req.body;

  if (!email || !otp || !newPassword) {
    return res.status(400).json({ message: "All fields are required" });
  }

  if (!otpStore[email] || otpStore[email] !== otp) {
    return res.status(400).json({ message: "Invalid or expired OTP" });
  }

  try {
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    if (otpStore[email] && otpStore[email] === otp) {

      const hashedPassword = await bcrypt.hash(newPassword, 10);
      user.password = hashedPassword;
      await user.save();

      delete otpStore[email];

      res.status(200).json({ message: "Password reset successful" });
    }
  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
});



router.post("/register", async (req, res) => {
  try {
    const { firstName, lastName, email, password, phone, currentPlan, Imports } = req.body;

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: "User already exists" });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = new User({
      firstName,
      lastName,
      email,
      password: hashedPassword,
      phone,
      currentPlan,
      Imports
    });

    await newUser.save();
    res.status(201).json({ message: "User registered successfully" });

  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
});

router.post("/login", async (req, res) => {
  const { email, password } = req.body;

  try {
    const user = await User.findOne({ email });
    if (!user) return res.status(400).json({ error: "User not found. Please check your email and try again." });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ error: "Incorrect password. Please try again." });

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "1h" });

    res.json({ token, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/logout", (req, res) => {
  try {
    const token = req.header("Authorization")?.split(" ")[1];

    if (!token) return res.status(400).json({ error: "No token provided" });

    blacklistedTokens.add(token);

    res.json({ message: "Logged out successfully" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/checkuser", async (req, res) => {
  const { email } = req.body;

  try {
    const user = await User.findOne({ email });
    if (user) {
      return res.status(200).json({ exists: true });
    }
    res.status(200).json({ exists: false });
  } catch (error) {
    res.status(500).json({ message: "Server error", error });
  }
});

const authenticate = async (req, res, next) => {
  try {
    const token = req.header("Authorization")?.split(" ")[1];
    if (!token) return res.status(401).json({ error: "Unauthorized - No token" });

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);
    if (!user) return res.status(404).json({ error: "User not found" });

    req.user = user; // Attach user to request
    next();
  } catch (error) {
    res.status(500).json({ error: "Authentication failed" });
  }
};

// ✅ Route to Fetch User Repositories from GitHub
router.get("/repos", authenticate, async (req, res) => {
  try {
    if (!req.user.accessToken) {
      return res.status(400).json({ error: "GitHub not connected" });
    }

    let allRepos = [];
    let page = 1;
    let per_page = 100;

    while (true) {
      const response = await axios.get(`https://api.github.com/user/repos?page=${page}&per_page=${per_page}`, {
        headers: { Authorization: `Bearer ${req.user.accessToken}` },
      });

      if (response.data.length === 0) break; // Stop if no more repos
      allRepos = [...allRepos, ...response.data];
      page++;
    }

    res.json(allRepos);
  } catch (error) {
    console.error("GitHub API Error:", error.response?.data || error.message);
    res.status(500).json({ error: "Failed to fetch repositories" });
  }
});

router.get("/github", passport.authenticate("github", { scope: ["user:email", "repo"] }));

router.get("/github/callback",
  passport.authenticate("github", { failureRedirect: frontendOrigin() + "/login" }),
  (req, res) => {
    if (!req.user) {
      return res.redirect(frontendOrigin() + "/login?error=UserNotAuthenticated");
    }

    const token = jwt.sign({ id: req.user.id }, process.env.JWT_SECRET, { expiresIn: "7d" });

    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.redirect(`${frontendOrigin()}/home?token=${encodeURIComponent(token)}`);
  }
);


const checkBlacklist = (req, res, next) => {
  const token = req.header("Authorization")?.split(" ")[1];

  if (blacklistedTokens.has(token)) {
    return res.status(401).json({ error: "Token is invalid (logged out)" });
  }

  next();
};

module.exports = { router, authenticate };
