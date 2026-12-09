import React, { useEffect, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ArrowDown, GitBranch, GitPullRequest, Github, Radar } from "lucide-react";
import { githubLogin } from "./mergelens/api";
import Login from "./components/Login";
import Register from "./components/Register";
import Workspace from "./mergelens/Workspace";
import Profile from "./components/Profile";
import Pricing from "./pages/Pricing";

function Landing() {
  return <main className="mergelens-public"><div className="mergelens-public-layout"><section>
    <div className="mergelens-brand"><span><Radar size={21} /></span> MergeLens AI</div>
    <h1>Know what breaks before you merge.</h1>
    <p><strong>AI-Powered Cross-Repository Impact Analysis Platform</strong></p>
    <p>Trace API dependencies across repositories and review the impact of pull requests before they ship.</p>
    <a className="primary" href={githubLogin}><Github size={17} /> Sign in with GitHub</a>
    <Link to="/login">Sign in with email</Link>
    <Link to="/register">Create account</Link>
  </section><section className="mergelens-example" aria-label="Example of cross-repository impact">
    <h2><GitPullRequest size={18} /> Example pull request</h2>
    <div><GitBranch size={17} /><span><strong>Accounts API</strong><small>GET /users/:id renames userId to customerId</small></span></div>
    <ArrowDown size={18} className="mergelens-example-arrow" />
    <div><GitBranch size={17} /><span><strong>Web dashboard</strong><small>Profile view still reads userId</small></span></div>
    <p>MergeLens AI traces the effect of a change to the repositories that depend on it.</p>
  </section></div></main>;
}

function AccountPage({ children }) {
  return <div className="mergelens-account-page">
    <nav aria-label="Account navigation">
      <Link to="/home">MergeLens AI</Link>
      <Link to="/pricing">Pricing</Link>
      <Link to="/profile">Profile</Link>
    </nav>
    {children}
  </div>;
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState(() => localStorage.getItem("token"));
  const incoming = location.pathname === "/home" && new URLSearchParams(location.search).get("token");

  useEffect(() => {
    function syncSession() {
      setSession(localStorage.getItem("token"));
    }
    window.addEventListener("storage", syncSession);
    window.addEventListener("pageshow", syncSession);
    return () => {
      window.removeEventListener("storage", syncSession);
      window.removeEventListener("pageshow", syncSession);
    };
  }, []);

  useEffect(() => {
    if (incoming) {
      localStorage.setItem("token", incoming);
      setSession(incoming);
      navigate("/home", { replace: true });
    }
  }, [incoming, navigate]);
  if (incoming) return <main className="mergelens-public">Signing in…</main>;
  const signedIn = Boolean(session);
  function signIn(token) {
    localStorage.setItem("token", token);
    setSession(token);
    navigate("/home", { replace: true });
  }

  function signOut() {
    localStorage.removeItem("token");
    setSession(null);
    navigate("/login", { replace: true });
  }

  return <Routes>
    <Route path="/" element={signedIn ? <Navigate to="/home" replace /> : <Landing />} />
    <Route path="/login" element={signedIn ? <Navigate to="/home" replace /> : <Login onSignIn={signIn} />} />
    <Route path="/register" element={signedIn ? <Navigate to="/home" replace /> : <Register />} />
    <Route path="/home" element={signedIn ? <Workspace key={session} onSignOut={signOut} /> : <Navigate to="/login" replace />} />
    <Route path="/profile" element={signedIn ? <AccountPage><Profile /></AccountPage> : <Navigate to="/login" replace />} />
    <Route path="/pricing" element={signedIn ? <AccountPage><Pricing token={session} /></AccountPage> : <Navigate to="/login" replace />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}
