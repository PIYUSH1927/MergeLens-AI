import React from "react";
import { render, screen } from "@testing-library/react";
import AnalysisReport from "./AnalysisReport";

test("reports breaking endpoint removals even with no matched call sites", () => {
  render(<AnalysisReport onClose={() => {}} report={{
    repositoryName: "owner/backend",
    base: "abc",
    findings: [{ type: "endpoint removed", method: "post", route: "/api/login", path: "urls.py",
      line: 42, affected: [], manual: ["owner/frontend"], fields: [] }],
    ai: { status: "complete", summary: "Legacy explanation" },
  }} />);
  expect(screen.getByRole("heading", { name: "Breaking API changes detected" })).toBeInTheDocument();
  expect(screen.getByText(/Check their calls before merging/)).toHaveTextContent("owner/frontend");
  expect(screen.getByText(/Consumer usage remains unverified/)).toBeInTheDocument();
  expect(screen.getByText(/Rerun analysis to refresh/)).toBeInTheDocument();
  expect(screen.queryByText("Legacy explanation")).not.toBeInTheDocument();
});
