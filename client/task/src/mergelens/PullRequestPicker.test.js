import { fireEvent, render, screen } from "@testing-library/react";
import { request } from "./api";
import PullRequestPicker from "./PullRequestPicker";

jest.mock("./api", () => ({ request: jest.fn() }));

test("loads repository pull requests and selects one by searching its branch", async () => {
  const selected = { number: 42, title: "Update API", author: "dev", status: "Open", source: "feature/api", target: "main" };
  request.mockResolvedValue([selected, { number: 43, title: "Update styles", status: "Draft" }]);
  const onChange = jest.fn();

  const { container } = render(<PullRequestPicker repositoryPath="/workspaces/ws/repositories/repo" value={null} onChange={onChange} />);
  expect(screen.getByRole("status")).toHaveTextContent("Loading pull requests");
  await screen.findByText("Select a pull request");
  expect(request).toHaveBeenCalledWith("/workspaces/ws/repositories/repo/pull-requests");

  container.querySelector("details").open = true;
  fireEvent.change(screen.getByRole("searchbox", { name: "Search pull request" }), { target: { value: "feature/api" } });
  expect(screen.queryByText(/Update styles/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /#42 Update API.*@dev.*Open.*feature\/api.*main/ }));
  expect(onChange).toHaveBeenCalledWith(selected);
});
