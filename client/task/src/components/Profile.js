import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import { CreditCard, LifeBuoy, UserRound } from "lucide-react";
import { authBase } from "../mergelens/api";
import "./Profile.css";

export default function Profile() {
  const [profile, setProfile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const support = useRef(null);
  const token = localStorage.getItem("token");
  let userId;
  try {
    userId = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).id;
  } catch {
    userId = null;
  }
  const endpoint = authBase + "/api/user/" + encodeURIComponent(userId);

  useEffect(() => {
    if (!userId) return undefined;
    const controller = new AbortController();
    axios.get(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    }).then(({ data }) => {
      setProfile({
        firstName: data.firstName || "", lastName: data.lastName || "",
        email: data.email || "", phone: data.phone || "",
        currentPlan: data.currentPlan || "Free Plan",
      });
    }).catch(() => {
      if (!controller.signal.aborted) setError("Your profile could not be loaded. Refresh the page to try again.");
    });
    return () => controller.abort();
  }, [endpoint, token, userId]);

  function edit(event) {
    const { name, value } = event.target;
    setProfile(previous => ({ ...previous, [name]: value }));
    setNotice("");
    setError("");
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const { firstName, lastName, phone } = profile;
      await axios.put(endpoint, { firstName, lastName, phone }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setNotice("Profile saved.");
    } catch {
      setError("Your changes could not be saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const enterprise = /^Enterprise\b/i.test(profile?.currentPlan || "");
  return (
    <main className="mergelens-profile">
      <header className="mergelens-profile-heading">
        <h1>Profile</h1>
        <p>Manage your personal details and view your current plan.</p>
      </header>
      {error && <p className="mergelens-profile-error" role="alert">{error}</p>}
      {!userId && <p role="alert">Your account details could not be read from this session.</p>}
      {userId && !profile && !error && <p role="status">Loading profile…</p>}
      {profile && <div className="mergelens-profile-grid">
        <section className="mergelens-profile-card">
          <h2><UserRound size={18} /> Personal information</h2>
          <form className="mergelens-profile-form" onSubmit={save}>
            <div className="mergelens-profile-fields">
              <label>First name<input name="firstName" value={profile.firstName} onChange={edit} autoComplete="given-name" maxLength={100} required /></label>
              <label>Last name<input name="lastName" value={profile.lastName} onChange={edit} autoComplete="family-name" maxLength={100} required /></label>
              <label>Email address<input type="email" name="email" value={profile.email} autoComplete="email" disabled /></label>
              <label>Phone number<input type="tel" name="phone" value={profile.phone} onChange={edit} autoComplete="tel" inputMode="numeric" pattern="[0-9]{10}" title="Enter a 10-digit phone number" required /></label>
            </div>
            <div className="mergelens-profile-actions">
              <button className="primary" disabled={saving}>{saving ? "Saving…" : "Save changes"}</button>
              {notice && <span role="status">{notice}</span>}
            </div>
          </form>
        </section>
        <section className="mergelens-profile-card mergelens-profile-plan">
          <h2><CreditCard size={18} /> Current plan</h2>
          <p>{profile.currentPlan}</p>
          <Link to="/pricing">View plans and billing</Link>
          <div className="mergelens-profile-support">
            <h3><LifeBuoy size={16} /> Support</h3>
            {enterprise
              ? <button type="button" onClick={() => support.current.showModal()}>Contact support</button>
              : <><p>Direct support is included with Enterprise.</p><Link to="/pricing">View Enterprise plan</Link></>}
          </div>
        </section>
        {enterprise && <dialog ref={support} className="mergelens-profile-card mergelens-support" aria-labelledby="support-title">
          <h2 id="support-title">Contact support</h2>
          <form action="https://formspree.io/f/xpwqvkvn" method="POST" className="mergelens-profile-form">
            <input type="hidden" name="email" value={profile.email} />
            <label>Message<textarea name="message" rows={5} required /></label>
            <div className="mergelens-profile-actions">
              <button type="button" onClick={() => support.current.close()}>Cancel</button>
              <button className="primary" type="submit">Send message</button>
            </div>
          </form>
        </dialog>}
      </div>}
    </main>
  );
}
