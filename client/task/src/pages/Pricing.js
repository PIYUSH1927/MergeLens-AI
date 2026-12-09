import React, { useEffect, useState } from "react";
import { Check, CreditCard } from "lucide-react";
import { authBase, request } from "../mergelens/api";
import "./Pricing.css";

const plans = [
  { name: "Free", amount: 0, description: "Get started with cross-repository impact analysis." },
  { name: "Pro", amount: 499, description: "More room for active repositories and regular pull request reviews." },
  { name: "Enterprise", amount: 1499, description: "Unlimited workspace capacity and direct account support." },
];
const limitLabels = {
  workspaces: ["workspaces", "Unlimited workspaces"],
  repositoriesPerWorkspace: ["repositories per workspace", "Unlimited repositories per workspace"],
  analysesPerMonth: ["PR analyses per calendar month", "Unlimited PR analyses"],
};
const tools = ["Repository workspaces", "REST dependency graph", "Pull request impact reports"];
const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

async function billingRequest(path, token, body) {
  const response = await fetch(authBase + path, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || "The billing service could not complete this request.");
  return data;
}

export default function Pricing({ token }) {
  const [account, setAccount] = useState(null);
  const [planLimits, setPlanLimits] = useState(null);
  const [checkoutConfig, setCheckoutConfig] = useState(null);
  const [limitsError, setLimitsError] = useState(false);
  const [checkoutPlan, setCheckoutPlan] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  let userId;
  try {
    userId = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).id;
  } catch {
    userId = null;
  }

  useEffect(() => {
    let active = true;
    if (!userId) return undefined;
    billingRequest("/billing/prices", token).then(data => {
      if (active && Number.isInteger(data?.prices?.Pro) && Number.isInteger(data?.prices?.Enterprise)) setCheckoutConfig(data);
      else if (active) setLimitsError(true);
    }).catch(() => { if (active) setLimitsError(true); });
    request("/plans")
      .then(data => {
        if (active && data?.Free && data.Pro && data.Enterprise) setPlanLimits(data);
        else if (active) setLimitsError(true);
      })
      .catch(() => { if (active) setLimitsError(true); });
    billingRequest(`/api/user/${encodeURIComponent(userId)}`, token)
      .then(data => { if (active) setAccount(data); })
      .catch(() => { if (active) setError("Your current plan could not be loaded."); });
    return () => { active = false; };
  }, [token, userId]);

  async function checkout(plan) {
    setError("");
    setNotice("");
    setCheckoutPlan(plan.name);
    try {
      if (!window.Razorpay) throw new Error("Checkout could not load. Refresh the page and try again.");
      const { key } = await billingRequest("/get-razorpay-key", token);
      if (!key) throw new Error("Checkout is currently unavailable.");
      const { orderId, amount, currency } = await billingRequest("/create-order", token, { plan: plan.name });
      if (!orderId || !Number.isInteger(amount) || currency !== "INR") throw new Error("The billing service could not create an order.");
      if (amount !== checkoutConfig.prices[plan.name] * 100) {
        throw new Error("The plan price changed. Refresh Pricing before paying.");
      }
      const payment = new window.Razorpay({
        key,
        amount,
        currency,
        name: "MergeLens AI",
        description: `${plan.name} Plan`,
        order_id: orderId,
        theme: { color: "#234438" },
        modal: { ondismiss: () => setCheckoutPlan(null) },
        handler: async ({ razorpay_payment_id, razorpay_order_id, razorpay_signature }) => {
          try {
            const result = await billingRequest("/verify-payment", token, {
              razorpay_payment_id, razorpay_order_id, razorpay_signature,
              userId, plan: `${plan.name} Plan`,
            });
            if (!result.success) throw new Error("Payment verification failed.");
            setAccount(previous => ({ ...previous, currentPlan: result.currentPlan || `${plan.name} Plan` }));
            setNotice(result.currentPlan?.startsWith("Enterprise") && plan.name === "Pro"
              ? "Your Enterprise plan is still active." : `${plan.name} plan activated.`);
          } catch (err) {
            setError(err.message);
          } finally {
            setCheckoutPlan(null);
          }
        },
      });
      payment.open();
    } catch (err) {
      setError(err.message);
      setCheckoutPlan(null);
    }
  }

  const current = account && (account.currentPlan || "Free Plan");
  return (
    <main className="mergelens-pricing">
      <header className="mergelens-pricing-heading">
        <h1>Plans and billing</h1>
        <p>View your current plan and manage your MergeLens AI subscription.</p>
      </header>
      {current && <p className="mergelens-current-plan"><CreditCard size={17} /> Current plan <strong>{current}</strong></p>}
      {!userId && <p role="alert" className="mergelens-pricing-error">Your account details could not be read from this session.</p>}
      {checkoutConfig?.testing && <p role="status" className="mergelens-pricing-notice">Temporary checkout pricing is active.</p>}
      {limitsError && <p role="alert" className="mergelens-pricing-error">Plan prices or limits could not be loaded. Refresh the page before paying.</p>}
      {error && <p role="alert" className="mergelens-pricing-error">{error}</p>}
      {notice && <p role="status" className="mergelens-pricing-notice">{notice}</p>}
      <div className="mergelens-plans">
        {plans.map(plan => {
          const active = current?.startsWith(plan.name);
          const included = plan.name === "Pro" && current?.startsWith("Enterprise");
          const amount = checkoutConfig?.prices[plan.name] ?? plan.amount;
          const limits = planLimits?.[plan.name];
          return (
            <section key={plan.name} className={active ? "mergelens-plan mergelens-plan-active" : "mergelens-plan"}>
              <h2>{plan.name}</h2>
              <p className="mergelens-plan-price">{currency.format(amount)} {plan.amount > 0 && <small>one-time payment</small>}</p>
              <p>{plan.description}</p>
              {limits && <ul className="mergelens-plan-limits">
                {Object.entries(limitLabels).map(([key, [label, unlimited]]) => (
                  <li key={key}><Check size={16} aria-hidden="true" />
                    {limits[key] == null ? unlimited : limits[key] + " " + label}
                  </li>
                ))}
                {plan.name === "Enterprise" && <li><Check size={16} aria-hidden="true" />Direct account support</li>}
              </ul>}
              {userId && !limits && !limitsError && <p role="status">Loading plan limits...</p>}
              <div className="mergelens-plan-action">
                {!plan.amount || active || included
                  ? <span>{active ? "Current plan" : included ? "Included with Enterprise" : "Free tier"}</span>
                  : <button type="button" disabled={Boolean(checkoutPlan) || !account || !planLimits || !checkoutConfig} aria-busy={checkoutPlan === plan.name} onClick={() => checkout(plan)}>
                    {checkoutPlan === plan.name ? "Checkout in progress" : checkoutConfig?.testing ? "Test " + plan.name + " checkout" : `Upgrade to ${plan.name}`}
                  </button>}
              </div>
            </section>
          );
        })}
      </div>
      <section className="mergelens-pricing-tools">
        <h2>Included in every plan</h2>
        <p>PR analysis limits reset on the first day of each month (UTC).</p>
        <ul>{tools.map(tool => <li key={tool}><Check size={16} aria-hidden="true" />{tool}</li>)}</ul>
      </section>
    </main>
  );
}
