import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import App from "./App";

jest.mock("react-router-dom", () => {
  const { TextEncoder, TextDecoder } = require("node:util");
  global.TextEncoder ||= TextEncoder;
  global.TextDecoder ||= TextDecoder;
  return jest.requireActual("../node_modules/react-router/dist/development/index.js");
}, { virtual: true });
jest.mock("./components/Login", () => ({ onSignIn }) =>
  <button onClick={() => onSignIn("session")}>Submit sign-in</button>);
jest.mock("./components/Register", () => () => <h1>Registration form</h1>);
jest.mock("./components/Profile", () => () => <h1>Profile</h1>);
jest.mock("./pages/Pricing", () => () => <h1>Plans and billing</h1>);
jest.mock("./mergelens/Workspace", () => () => <h1>Workspace dashboard</h1>);

beforeEach(() => localStorage.clear());

function renderAt(path) {
  function Navigation() {
    const navigate = useNavigate();
    return <>
      <button onClick={() => navigate(-1)}>Back in history</button>
      <button onClick={() => navigate("/login")}>Visit login</button>
    </>;
  }
  render(<MemoryRouter initialEntries={["/", path]}><App /><Navigation /></MemoryRouter>);
}

test("keeps pricing off the public homepage and requires sign-in for its direct URL", () => {
  renderAt("/");
  expect(screen.queryByRole("link", { name: "Pricing" })).not.toBeInTheDocument();
});

test("opens sign-in when a signed-out visitor navigates directly to pricing", () => {
  renderAt("/pricing");
  expect(screen.getByRole("button", { name: "Submit sign-in" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Plans and billing" })).not.toBeInTheDocument();
});

test("signed-in users can open pricing and are redirected away from login", () => {
  localStorage.setItem("token", "session");
  renderAt("/pricing");
  expect(screen.getByRole("heading", { name: "Plans and billing" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Visit login" }));
  expect(screen.getByRole("heading", { name: "Workspace dashboard" })).toBeInTheDocument();
});

test("sign-in replaces login in browser history", () => {
  renderAt("/login");
  fireEvent.click(screen.getByRole("button", { name: "Submit sign-in" }));
  expect(screen.getByRole("heading", { name: "Workspace dashboard" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Back in history" }));
  expect(screen.getByRole("heading", { name: "Workspace dashboard" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Submit sign-in" })).not.toBeInTheDocument();
});

test("establishes the GitHub session before guarding the login route", () => {
  renderAt("/home?token=github-session");
  expect(localStorage.getItem("token")).toBe("github-session");
  fireEvent.click(screen.getByRole("button", { name: "Visit login" }));
  expect(screen.getByRole("heading", { name: "Workspace dashboard" })).toBeInTheDocument();
});

test("offers Pro checkout to Free accounts with ten legacy imports", async () => {
  const Pricing = jest.requireActual("./pages/Pricing").default;
  const previousFetch = global.fetch;
  global.fetch = jest.fn(async url => ({
    ok: true,
    status: 200,
    json: async () => url.endsWith("/plans") ? {
      Free: { workspaces: 2, repositoriesPerWorkspace: 3, analysesPerMonth: 10 },
      Pro: { workspaces: 10, repositoriesPerWorkspace: 15, analysesPerMonth: 100 },
      Enterprise: { workspaces: null, repositoriesPerWorkspace: null, analysesPerMonth: null },
    } : url.endsWith("/billing/prices") ? { prices: { Pro: 499, Enterprise: 1499 } } : { currentPlan: "Free Plan", Imports: 10 },
  }));
  try {
    render(<Pricing token={`header.${btoa(JSON.stringify({ id: "account-id" }))}.signature`} />);
    await screen.findByText("10 PR analyses per calendar month");
    expect(screen.getByText("Unlimited PR analyses")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upgrade to Pro" })).toBeEnabled();
  } finally {
    global.fetch = previousFetch;
  }
});

test("Enterprise includes Pro even during temporary checkout pricing", async () => {
  const Pricing = jest.requireActual("./pages/Pricing").default;
  const previousFetch = global.fetch;
  global.fetch = jest.fn(async url => ({
    ok: true, status: 200,
    json: async () => {
      if (url.endsWith("/billing/prices")) return { testing: true, prices: { Pro: 1, Enterprise: 1 } };
      if (url.endsWith("/plans")) return { Free: {}, Pro: {}, Enterprise: {} };
      return { currentPlan: "Enterprise Plan" };
    },
  }));
  try {
    render(<Pricing token={`header.${btoa(JSON.stringify({ id: "test-account" }))}.signature`} />);
    await screen.findByText("Temporary checkout pricing is active.");
    expect(screen.getAllByText(/^₹1$/)).toHaveLength(2);
    expect(screen.getByText("Included with Enterprise")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test Pro checkout" })).not.toBeInTheDocument();
  } finally {
    global.fetch = previousFetch;
  }
});

test("only the selected plan displays checkout progress", async () => {
  const Pricing = jest.requireActual("./pages/Pricing").default;
  const previousFetch = global.fetch;
  const previousRazorpay = window.Razorpay;
  window.Razorpay = jest.fn();
  global.fetch = jest.fn(async url => {
    if (url.endsWith("/get-razorpay-key")) return new Promise(() => {});
    return {
      ok: true, status: 200,
      json: async () => {
        if (url.endsWith("/billing/prices")) return { prices: { Pro: 499, Enterprise: 1499 } };
        if (url.endsWith("/plans")) return { Free: {}, Pro: {}, Enterprise: {} };
        return { currentPlan: "Free Plan" };
      },
    };
  });
  try {
    render(<Pricing token={`header.${btoa(JSON.stringify({ id: "test-account" }))}.signature`} />);
    const pro = screen.getByRole("button", { name: "Upgrade to Pro" });
    await waitFor(() => expect(pro).toBeEnabled());
    fireEvent.click(pro);
    expect(screen.getByRole("button", { name: "Checkout in progress" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Upgrade to Enterprise" })).toBeDisabled();
  } finally {
    global.fetch = previousFetch;
    window.Razorpay = previousRazorpay;
  }
});

jest.mock("./mergelens/DependencyGraph", () => () => null);

test("remembers the last workspace after signing in again and keeps accounts separate", async () => {
  const Workspace = jest.requireActual("./mergelens/Workspace").default;
  const previousFetch = global.fetch;
  const workspaces = [{ _id: "first", name: "First workspace" }, { _id: "second", name: "Second workspace" }];
  global.fetch = jest.fn(async url => ({
    ok: true, status: 200,
    json: async () => {
      if (url.endsWith("/workspaces")) return workspaces;
      if (url.endsWith("/me")) return {};
      return { workspace: workspaces.find(item => url.endsWith(item._id)) };
    },
  }));
  function open(account, signature) {
    localStorage.setItem("token", `header.${btoa(JSON.stringify({ id: account }))}.${signature}`);
    return render(<MemoryRouter><Workspace onSignOut={() => {}} /></MemoryRouter>);
  }
  try {
    const firstSession = open("account-one", "session-one");
    await screen.findByRole("option", { name: "Second workspace" });
    const picker = screen.getByRole("combobox", { name: "Workspace" });
    fireEvent.change(picker, { target: { value: "second" } });
    expect(picker).toHaveValue("second");
    firstSession.unmount();

    localStorage.removeItem("token");
    const nextSession = open("account-one", "session-two");
    await screen.findByRole("option", { name: "Second workspace" });
    expect(screen.getByRole("combobox", { name: "Workspace" })).toHaveValue("second");
    nextSession.unmount();

    open("account-two", "different-session");
    await screen.findByRole("option", { name: "First workspace" });
    expect(screen.getByRole("combobox", { name: "Workspace" })).toHaveValue("first");
  } finally {
    global.fetch = previousFetch;
  }
});

jest.mock("axios", () => ({ post: jest.fn() }));

test("the login eye button shows and hides the password without submitting", () => {
  const Login = jest.requireActual("./components/Login").default;
  const axios = require("axios");
  render(<MemoryRouter><Login onSignIn={() => {}} /></MemoryRouter>);
  const password = screen.getByLabelText("Password");
  fireEvent.change(password, { target: { value: "sample-password" } });
  expect(password).toHaveAttribute("type", "password");
  fireEvent.click(screen.getByRole("button", { name: "Show password" }));
  expect(password).toHaveAttribute("type", "text");
  expect(password).toHaveValue("sample-password");
  fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
  expect(password).toHaveAttribute("type", "password");
  expect(axios.post).not.toHaveBeenCalled();
});
