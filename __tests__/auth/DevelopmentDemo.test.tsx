/** @jest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { DevelopmentDemo, DemoButton } from "@/components/auth/DevelopmentDemo";
import { AuthGuard } from "@/components/auth/AuthGuard";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockToken: string | null;
let mockLoading: boolean;
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("@/lib/supabase/useSession", () => ({ useAccessToken: () => mockToken }));
jest.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ isAuthenticated: false, user: null, isLoading: mockLoading }),
}));

function preview() {
  return (
    <DevelopmentDemo>
      <DemoButton />
      <AuthGuard>Protected page</AuthGuard>
    </DevelopmentDemo>
  );
}

beforeEach(() => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "development" });
  mockToken = null;
  mockLoading = false;
  jest.clearAllMocks();
  sessionStorage.clear();
});

afterEach(() => jest.restoreAllMocks());

it("opens guarded pages without credentials, survives reload and exits", () => {
  const first = render(preview());
  expect(mockRouter.push).toHaveBeenCalledWith("/auth");
  fireEvent.click(screen.getByText("Try demo"));
  expect(mockRouter.replace).toHaveBeenCalledWith("/dashboard");
  expect(screen.getByText("Protected page")).toBeTruthy();
  first.unmount();
  mockRouter.push.mockClear();
  mockLoading = true;
  const second = render(preview());
  mockLoading = false;
  second.rerender(preview());
  expect(screen.getByText("Protected page")).toBeTruthy();
  expect(mockRouter.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Exit demo"));
  expect(screen.queryByText("Protected page")).toBeNull();
  expect(sessionStorage.getItem("StellarStar:developmentDemo")).toBeNull();
  expect(mockRouter.replace).toHaveBeenCalledWith("/auth");
});

it("ignores saved demo state in production", () => {
  jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });
  sessionStorage.setItem("StellarStar:developmentDemo", "1");
  render(preview());
  expect(screen.queryByText("Try demo")).toBeNull();
  expect(screen.queryByText("Protected page")).toBeNull();
  expect(mockRouter.push).toHaveBeenCalledWith("/auth");
});

it("retires the demo when a wallet session appears", () => {
  const view = render(preview());
  fireEvent.click(screen.getByText("Try demo"));
  mockToken = "session";
  view.rerender(preview());
  expect(screen.queryByText("Exit demo")).toBeNull();
  expect(sessionStorage.getItem("StellarStar:developmentDemo")).toBeNull();
});
