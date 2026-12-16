import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api-client";
import { HomeFeedSettings } from "./home-feed-settings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({
  api: { get: vi.fn(), patch: vi.fn() },
}));

afterEach(() => {
  vi.clearAllMocks();
});

function renderSettings() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <HomeFeedSettings />
    </QueryClientProvider>,
  );
}

describe("HomeFeedSettings", () => {
  it("names the hidden kinds as the menu does, with the count", async () => {
    vi.mocked(api.get).mockResolvedValue({
      hiddenKinds: ["webpage"],
      hiddenCount: 3,
    });

    renderSettings();

    expect(await screen.findByText("Web page")).toBeInTheDocument();
    expect(screen.queryByText("webpage")).not.toBeInTheDocument();
    expect(screen.getByText(/3 items hidden from home/)).toBeInTheDocument();
  });

  it("says nothing is hidden when no kinds are", async () => {
    vi.mocked(api.get).mockResolvedValue({ hiddenKinds: [], hiddenCount: 0 });

    renderSettings();

    expect(await screen.findByText(/Nothing is hidden/)).toBeInTheDocument();
  });

  it("offers a retry instead of loading forever when the load fails", async () => {
    vi.mocked(api.get)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ hiddenKinds: [], hiddenCount: 0 });

    renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByText(/Nothing is hidden/)).toBeInTheDocument();
  });

  it("removes a kind at once, and puts it back when the save fails", async () => {
    vi.mocked(api.get).mockResolvedValue({
      hiddenKinds: ["document"],
      hiddenCount: 12,
    });
    let failSave: (error: Error) => void = () => {};
    vi.mocked(api.patch).mockReturnValue(
      new Promise((_, reject) => {
        failSave = reject;
      }),
    );

    renderSettings();
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove Type filter" }),
    );

    expect(await screen.findByText(/Nothing is hidden/)).toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledWith("/api/v1/user/home-feed", {
      hiddenKinds: [],
    });

    failSave(new Error("offline"));
    await waitFor(() =>
      expect(screen.getByText("Document")).toBeInTheDocument(),
    );
  });
});
