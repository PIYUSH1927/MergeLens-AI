import React, { useState, useEffect } from "react";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import { FaTimes } from "react-icons/fa";
import { Eye, EyeOff, Github, Radar } from "lucide-react";
import "./Auth.css";

const Login = ({ onSignIn }) => {
  const [formData, setFormData] = useState({ email: "", password: "" });
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [resetData, setResetData] = useState({ email: "", newPassword: "", otp: "" });
  const [otpSent, setOtpSent] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const navigate = useNavigate();

  const handleChange = (e) => setFormData({ ...formData, [e.target.name]: e.target.value });
  const handleResetChange = (e) => setResetData({ ...resetData, [e.target.name]: e.target.value });



  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      const res = await axios.post("https://sooru-ai.onrender.com/api/auth/login", formData, {
        headers: {
          "Content-Type": "application/json",
        },
        withCredentials: true,
      });
      if (!res.data.token) throw new Error("Sign-in did not return a session");
      onSignIn(res.data.token);
    } catch (err) {
      alert("Login failed! Incorrect username or password");
    } finally {
      setLoading(false);
    }
  };

  window.onload = function () {
    const message = localStorage.getItem("registrationMessage");
    if (message) {
      showToast(message); // Function to show the message
      localStorage.removeItem("registrationMessage"); // Remove after displaying
    }
  };

  function showToast(message) {
    const toast = document.createElement("div");
    toast.innerText = message;
    toast.style.position = "fixed";
    toast.style.top = "20px";
    toast.style.left = "50%";
    toast.style.transform = "translateX(-50%)";
    toast.style.background = "black";
    toast.style.color = "white";
    toast.style.padding = "10px 20px";
    toast.style.borderRadius = "5px";
    toast.style.zIndex = "1000";

    document.body.appendChild(toast);

    setTimeout(() => {
      toast.remove();
    }, 3000);
  }

  const handleGitHubLogin = () => {
    window.location.href = "https://sooru-ai.onrender.com/api/auth/github";
  };

  const sendOtp = async () => {
    if (!resetData.email.trim()) {
      alert("Please enter your email before requesting OTP.");
      return;
    }
    setLoading(true);
    try {

      const userCheckRes = await axios.post("https://sooru-ai.onrender.com/api/auth/checkuser", { email: resetData.email.trim() });

      if (userCheckRes.data.exists) {

        await axios.post("https://sooru-ai.onrender.com/api/auth/sendotp", { email: resetData.email.trim() });
        setOtpSent(true);
        alert(`OTP sent to ${resetData.email}`);
        setCountdown(60);
      } else {
        alert("User does not exist. Please enter a registered email.");
      }
    } catch (error) {
      alert(error.response?.data?.message || "Could not send the verification code. Try again.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let timer;
    if (countdown > 0) {
      timer = setInterval(() => {
        setCountdown((prev) => prev - 1);
      }, 1000);
    } else {
      clearInterval(timer);
    }
    return () => clearInterval(timer);
  }, [countdown]);



  const handleResetSubmit = async () => {
    setLoading(true);
    try {
      const res = await axios.post("https://sooru-ai.onrender.com/api/auth/resetpassword", {
        email: resetData.email.trim(),
        otp: resetData.otp,
        newPassword: resetData.newPassword,
      });


      if (res.status === 200) {
        alert("Password reset successful!");
        setShowForgotPassword(false);
        setOtpSent(false);
        setResetData({ email: "", newPassword: "", otp: "" });
      }
    } catch (error) {
      alert(error.response?.data?.message || "Invalid OTP or failed to reset password. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mergelens-auth">
      {loading && (
        <div className="loading-overlay">
          <div className="loading-spinner"></div>
        </div>
      )}
      <div className="form-container">
        <div className="form-logo">
          <a href="/" className="form-logo-title"><span><Radar size={20} /></span> MergeLens AI</a>
        </div>
        <h2>Welcome back</h2>
        <p className="form-subtitle">Sign in to your impact analysis workspace.</p>
        <form onSubmit={handleSubmit}>
          <input type="email" name="email" placeholder="Email address" aria-label="Email address" value={formData.email} onChange={handleChange} required />
          <div className="mergelens-password-field">
            <input id="login-password" type={passwordVisible ? "text" : "password"} name="password"
              placeholder="Password" aria-label="Password" autoComplete="current-password"
              value={formData.password} onChange={handleChange} required />
            <button type="button" className="mergelens-password-toggle" aria-controls="login-password"
              aria-label={passwordVisible ? "Hide password" : "Show password"}
              onClick={() => setPasswordVisible(visible => !visible)}>
              {passwordVisible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          <button type="submit" disabled={loading}>{loading ? "Signing in..." : "Sign In"}</button>
        </form>

        <button type="button" className="forgot-password" onClick={() => setShowForgotPassword(true)}>Forgot password?</button>

        <div className="auth-divider"><span>or continue with</span></div>

        <button className="github-btn" onClick={handleGitHubLogin}>
          <Github size={17} aria-hidden="true" />
          Login with GitHub
        </button>

        <p className="register-link">
          Don't have an account?{" "}
          <button type="button" className="register-text" onClick={() => navigate("/register")}>Sign up free</button>
        </p>
      </div>

      {showForgotPassword && (
        <div className="otp-popup">
          <div className="otp-box" role="dialog" aria-modal="true" aria-labelledby="auth-otp-title">
            {loading && (
              <div className="otp-loading">
                <div className="loading-spinner" />
              </div>
            )}
            <button type="button" className="close-popup" onClick={() => setShowForgotPassword(false)} aria-label="Close"><FaTimes /></button>
            <h3 id="auth-otp-title">Reset Password</h3>
            <input type="email" name="email" placeholder="Your email address" aria-label="Your email address" value={resetData.email} onChange={handleResetChange} />
            <button onClick={sendOtp} disabled={loading || countdown > 0}>
              {countdown > 0 ? `Resend OTP in ${countdown}s` : "Send OTP"}
            </button>
            {otpSent && (
              <>
                <p className="otp-message">OTP sent to {resetData.email}</p>
                <p>(Check spam folder if not received)</p>
                <input type="text" name="otp" placeholder="Enter OTP" aria-label="Enter OTP" value={resetData.otp} onChange={handleResetChange} maxLength={4} />
                <input type="password" name="newPassword" placeholder="New Password" aria-label="New Password" value={resetData.newPassword} onChange={handleResetChange} />
                <button onClick={handleResetSubmit} disabled={loading}>Reset Password</button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default Login;
