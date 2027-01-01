import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  MemoryRouter,
  Route,
  Routes,
  type NavigateFunction,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PrimaryNav, type PrimaryNavItem } from "./PrimaryNav";

const DEFAULT_ITEMS: PrimaryNavItem[] = [
  { label: "Portfolio", to: "/portfolio" },
  { label: "Spending", to: "/spending" },
  { label: "Activity", to: "/activity" },
  { label: "Assets", to: "/assets" },
  { label: "Accounts", to: "/accounts" },
];

type ControlledResizeObserverRecord = {
  callback: ResizeObserverCallback;
  targets: Set<Element>;
};

let resizeObservers: ControlledResizeObserverRecord[] = [];
let availableWidth = 600;
let requiredWidth = 340;

class ControlledResizeObserver {
  private record: ControlledResizeObserverRecord;

  constructor(callback: ResizeObserverCallback) {
    this.record = { callback, targets: new Set() };
    resizeObservers.push(this.record);
  }

  observe(target: Element) {
    this.record.targets.add(target);
  }

  unobserve(target: Element) {
    this.record.targets.delete(target);
  }

  disconnect() {
    this.record.targets.clear();
  }
}

function triggerResize() {
  act(() => {
    for (const observer of resizeObservers) {
      if (observer.targets.size === 0) continue;
      const entries = Array.from(observer.targets).map(
        (target) => ({ target }) as ResizeObserverEntry,
      );
      observer.callback(entries, {} as ResizeObserver);
    }
  });
}

function mockElementWidths() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      let width = 0;
      if (this.tagName === "NAV") {
        width = availableWidth;
      } else if (this.dataset.testid === "primary-nav-measure") {
        width = requiredWidth;
      }
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        bottom: 40,
        right: width,
        width,
        height: 40,
        toJSON: () => ({}),
      };
    },
  );
}

function LocationProbe({
  onNavigateReady,
}: {
  onNavigateReady?: (navigate: NavigateFunction) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  onNavigateReady?.(navigate);
  return <div data-testid="location-pathname">{location.pathname}</div>;
}

function renderNav(
  initialEntries: string[] = ["/portfolio"],
  items: readonly PrimaryNavItem[] = DEFAULT_ITEMS,
  initialIndex?: number,
) {
  let latestNavigate: NavigateFunction | null = null;
  const view = render(
    <MemoryRouter initialEntries={initialEntries} initialIndex={initialIndex}>
      <PrimaryNav items={items} />
      <Routes>
        <Route
          path="*"
          element={
            <LocationProbe
              onNavigateReady={(navigate) => {
                latestNavigate = navigate;
              }}
            />
          }
        />
      </Routes>
      <button type="button">Outside control</button>
    </MemoryRouter>,
  );

  return {
    ...view,
    navigate: (to: string | number) => {
      if (!latestNavigate) {
        throw new Error("Router navigate function is not initialized");
      }
      act(() => {
        if (typeof to === "number") {
          latestNavigate!(to);
        } else {
          latestNavigate!(to);
        }
      });
    },
  };
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

describe("PrimaryNav", () => {
  beforeEach(() => {
    resizeObservers = [];
    availableWidth = 600;
    requiredWidth = 340;
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);
    mockElementWidths();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows all entries inline without a menu button when they fit on one row", () => {
    availableWidth = 340;
    requiredWidth = 340;

    renderNav(["/accounts"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.className).not.toContain("overflow-x-auto");
    expect(within(nav).queryByRole("button")).toBeNull();

    for (const item of DEFAULT_ITEMS) {
      const link = within(nav).getByRole("link", { name: item.label });
      expect(link.className).not.toContain("truncate");
      expect(link.className).not.toContain("hidden");
    }

    expect(
      within(nav)
        .getByRole("link", { name: "Accounts" })
        .getAttribute("aria-current"),
    ).toBe("page");

    const focusable = getFocusableElements(nav);
    expect(focusable).toHaveLength(DEFAULT_ITEMS.length);
  });

  it("switches to a menu button with the current page name when entries do not fit", () => {
    availableWidth = 339;
    requiredWidth = 340;

    renderNav(["/spending"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.className).toContain("size-11");

    expect(within(nav).getByText("Spending")).toBeTruthy();

    // Non-visible entries must not be rendered as links or reachable via Tab
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);
    expect(getFocusableElements(nav)).toEqual([button]);
  });

  it("shows Accounts as the current page label on nested account pages", () => {
    availableWidth = 180;
    requiredWidth = 340;

    const first = renderNav(["/accounts/42"]);
    let nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByText("Accounts")).toBeTruthy();
    first.unmount();

    renderNav(["/accounts/new"]);
    nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByText("Accounts")).toBeTruthy();
  });

  it("shows the menu button alone on non-main pages like todos and settings", () => {
    availableWidth = 180;
    requiredWidth = 340;

    const todosView = renderNav(["/todos"]);
    let nav = screen.getByRole("navigation", { name: "Primary" });
    expect(
      within(nav).getByRole("button", { name: "Navigation menu" }),
    ).toBeTruthy();
    for (const item of DEFAULT_ITEMS) {
      expect(within(nav).queryByText(item.label)).toBeNull();
    }
    todosView.unmount();

    renderNav(["/settings"]);
    nav = screen.getByRole("navigation", { name: "Primary" });
    expect(
      within(nav).getByRole("button", { name: "Navigation menu" }),
    ).toBeTruthy();
    for (const item of DEFAULT_ITEMS) {
      expect(within(nav).queryByText(item.label)).toBeNull();
    }
  });

  it("does not expose hidden measurement probe elements to screen readers or Tab order", () => {
    availableWidth = 160;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const measureEl = screen.getByTestId("primary-nav-measure");
    const hiddenWrapper = measureEl.parentElement;
    expect(hiddenWrapper?.getAttribute("aria-hidden")).toBe("true");
    expect(hiddenWrapper?.className).toContain("overflow-hidden");
    expect(getFocusableElements(measureEl)).toHaveLength(0);
    expect(within(measureEl).queryAllByRole("link")).toHaveLength(0);
    expect(getFocusableElements(nav)).toHaveLength(1);
  });

  it("opens the menu with all entries, marks the current one, navigates on selection, and closes", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/accounts/7"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const menuId = button.getAttribute("aria-controls");
    expect(menuId).toBeTruthy();
    expect(document.getElementById(menuId!)).toBeNull();

    fireEvent.click(button);

    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = document.getElementById(menuId!);
    expect(menu).toBeTruthy();
    expect(menu!.className).toContain("absolute");
    expect(menu!.className).toContain("z-50");
    expect(menu!.className).toContain("bg-background");

    for (const item of DEFAULT_ITEMS) {
      const link = within(menu!).getByRole("link", { name: item.label });
      expect(link.className).toContain("min-h-11");
    }

    const accountsLink = within(menu!).getByRole("link", { name: "Accounts" });
    expect(accountsLink.getAttribute("aria-current")).toBe("page");
    expect(accountsLink.className).toContain("bg-muted");

    const portfolioLink = within(menu!).getByRole("link", {
      name: "Portfolio",
    });
    expect(portfolioLink.getAttribute("aria-current")).toBeNull();

    fireEvent.click(portfolioLink);

    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/portfolio",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId!)).toBeNull();
    expect(within(nav).getByText("Portfolio")).toBeTruthy();
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);
  });

  it("closes the menu when clicking the already-active entry", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/spending"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    fireEvent.click(button);

    const menuId = button.getAttribute("aria-controls")!;
    const menu = document.getElementById(menuId)!;
    fireEvent.click(within(menu).getByRole("link", { name: "Spending" }));

    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();
  });

  it("closes the menu for good on browser back/forward and any other page change", () => {
    availableWidth = 180;
    requiredWidth = 340;

    const { navigate } = renderNav(["/portfolio", "/accounts"], DEFAULT_ITEMS, 1);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const menuId = button.getAttribute("aria-controls")!;

    // Open on /accounts, go back to /portfolio, then forward to /accounts
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(menuId)).toBeTruthy();

    navigate(-1);
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/portfolio",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();

    navigate(1);
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/accounts",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();

    // Open on /accounts, navigate to another page, then go back
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");

    navigate("/todos");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();

    navigate(-1);
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/accounts",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();

    // Open on /accounts, change query/hash, then go back
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");

    navigate("/accounts?view=details");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();

    navigate(-1);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();
  });

  it("closes the menu on Escape and returns focus to the menu button", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    fireEvent.click(button);

    const menuId = button.getAttribute("aria-controls")!;
    const menu = document.getElementById(menuId)!;
    const assetsLink = within(menu).getByRole("link", { name: "Assets" });
    assetsLink.focus();
    expect(document.activeElement).toBe(assetsLink);

    fireEvent.keyDown(assetsLink, { key: "Escape" });

    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("closes the menu when tapping or clicking outside it", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const outsideButton = screen.getByRole("button", {
      name: "Outside control",
    });

    // Pointer interaction (touch / mouse)
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(outsideButton);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Mouse fallback
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseDown(outsideButton);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Clicking the button again toggles closed
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes the menu when tapping the current page label or empty nav space beside the button", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const compactRow = button.parentElement!;
    const currentPageLabel = within(compactRow).getByText("Portfolio");

    // Tapping the current page label closes the menu
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(currentPageLabel);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Mouse fallback on the current page label also closes the menu
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseDown(currentPageLabel);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Tapping the empty space in the compact row beside the button closes the menu
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(compactRow);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Tapping the empty space in the nav container closes the menu
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(nav);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    // Tapping inside the menu or on the button itself does not close on pointerDown
    fireEvent.click(button);
    const menuId = button.getAttribute("aria-controls")!;
    const menu = document.getElementById(menuId)!;
    fireEvent.pointerDown(menu);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.pointerDown(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes the menu when keyboard focus moves outside the navigation", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const outsideButton = screen.getByRole("button", {
      name: "Outside control",
    });

    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");

    const menuId = button.getAttribute("aria-controls")!;
    const menu = document.getElementById(menuId)!;
    const lastLink = within(menu).getByRole("link", { name: "Accounts" });
    lastLink.focus();

    fireEvent.blur(lastLink, { relatedTarget: outsideButton });

    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(menuId)).toBeNull();
  });

  it("responds to window resize and orientationchange events", () => {
    availableWidth = 500;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("button")).toBeNull();

    availableWidth = 200;
    fireEvent(window, new Event("orientationchange"));

    expect(
      within(nav).getByRole("button", { name: "Navigation menu" }),
    ).toBeTruthy();

    availableWidth = 500;
    fireEvent(window, new Event("resize"));

    expect(within(nav).queryByRole("button")).toBeNull();
  });

  it("follows resize and orientation changes and closes the menu when entries fit again", () => {
    availableWidth = 500;
    requiredWidth = 340;

    renderNav(["/activity"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("button")).toBeNull();
    expect(within(nav).getAllByRole("link")).toHaveLength(5);

    // Shrink viewport -> switches to menu button
    availableWidth = 220;
    triggerResize();

    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    expect(within(nav).getByText("Activity")).toBeTruthy();
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);

    // Open menu
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(within(nav).getAllByRole("link")).toHaveLength(5);

    // Widen viewport so entries fit again -> menu closes and inline entries return
    availableWidth = 420;
    triggerResize();

    expect(within(nav).queryByRole("button")).toBeNull();
    expect(within(nav).getAllByRole("link")).toHaveLength(5);

    // Shrink again -> menu must remain closed
    availableWidth = 220;
    triggerResize();

    const buttonAgain = within(nav).getByRole("button", {
      name: "Navigation menu",
    });
    expect(buttonAgain.getAttribute("aria-expanded")).toBe("false");
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);
  });

  it("adapts automatically when navigation entries are added or renamed", () => {
    availableWidth = 380;
    requiredWidth = 340;

    const { rerender } = renderNav(["/portfolio"], DEFAULT_ITEMS);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("button")).toBeNull();

    // Adding a sixth entry increases required width beyond available space
    const expandedItems: PrimaryNavItem[] = [
      ...DEFAULT_ITEMS,
      { label: "Reports", to: "/reports" },
    ];
    requiredWidth = 420;

    rerender(
      <MemoryRouter initialEntries={["/portfolio"]}>
        <PrimaryNav items={expandedItems} />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
        <button type="button">Outside control</button>
      </MemoryRouter>,
    );

    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    fireEvent.click(button);
    expect(within(nav).getByRole("link", { name: "Reports" })).toBeTruthy();
  });

  it("moves focus to the menu button after choosing an entry (including the already-open page) when focus was in the menu", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/accounts/7"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const outsideButton = screen.getByRole("button", {
      name: "Outside control",
    });

    // Choosing a different page moves focus to the menu button
    fireEvent.click(button);
    const menuId = button.getAttribute("aria-controls")!;
    const portfolioLink = within(document.getElementById(menuId)!).getByRole(
      "link",
      { name: "Portfolio" },
    );
    portfolioLink.focus();
    expect(document.activeElement).toBe(portfolioLink);

    fireEvent.click(portfolioLink);
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/portfolio",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);

    // Choosing the already-open page also moves focus to the menu button
    fireEvent.click(button);
    const currentPortfolioLink = within(
      document.getElementById(menuId)!,
    ).getByRole("link", { name: "Portfolio" });
    currentPortfolioLink.focus();
    expect(document.activeElement).toBe(currentPortfolioLink);

    fireEvent.click(currentPortfolioLink);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);

    // Do not move focus if it was somewhere else
    fireEvent.click(button);
    outsideButton.focus();
    expect(document.activeElement).toBe(outsideButton);

    const spendingLink = within(document.getElementById(menuId)!).getByRole(
      "link",
      { name: "Spending" },
    );
    fireEvent.click(spendingLink);
    expect(screen.getByTestId("location-pathname").textContent).toBe(
      "/spending",
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(outsideButton);
  });

  it("moves focus to the current page entry (or first entry if none) when entries fit again and focus was in the compact nav", () => {
    availableWidth = 180;
    requiredWidth = 340;

    // 1. Focus inside open menu on a nested main route (/accounts/7) -> focuses inline Accounts link
    const first = renderNav(["/accounts/7"]);
    let nav = screen.getByRole("navigation", { name: "Primary" });
    let button = within(nav).getByRole("button", { name: "Navigation menu" });

    fireEvent.click(button);
    const assetsLink = within(
      document.getElementById(button.getAttribute("aria-controls")!)!,
    ).getByRole("link", { name: "Assets" });
    assetsLink.focus();
    expect(document.activeElement).toBe(assetsLink);

    availableWidth = 500;
    triggerResize();

    expect(within(nav).queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(
      within(nav).getByRole("link", { name: "Accounts" }),
    );

    // Resizing further while already inline does not steal focus from another inline link
    const inlineSpending = within(nav).getByRole("link", { name: "Spending" });
    inlineSpending.focus();
    availableWidth = 650;
    triggerResize();
    expect(document.activeElement).toBe(inlineSpending);

    first.unmount();

    // 2. Focus on the menu button (open and closed) -> focuses current page inline link
    availableWidth = 180;
    const second = renderNav(["/spending"]);
    nav = screen.getByRole("navigation", { name: "Primary" });
    button = within(nav).getByRole("button", { name: "Navigation menu" });

    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(button);

    availableWidth = 500;
    triggerResize();
    expect(document.activeElement).toBe(
      within(nav).getByRole("link", { name: "Spending" }),
    );

    // Shrink back, focus closed menu button, widen again -> focuses current page inline link
    availableWidth = 180;
    triggerResize();
    button = within(nav).getByRole("button", { name: "Navigation menu" });
    button.focus();
    expect(button.getAttribute("aria-expanded")).toBe("false");

    availableWidth = 500;
    triggerResize();
    expect(document.activeElement).toBe(
      within(nav).getByRole("link", { name: "Spending" }),
    );

    second.unmount();

    // 3. On a non-main page (/todos) with no active entry -> focuses the first inline entry
    availableWidth = 180;
    const third = renderNav(["/todos"]);
    nav = screen.getByRole("navigation", { name: "Primary" });
    button = within(nav).getByRole("button", { name: "Navigation menu" });

    fireEvent.click(button);
    const activityLink = within(
      document.getElementById(button.getAttribute("aria-controls")!)!,
    ).getByRole("link", { name: "Activity" });
    activityLink.focus();

    availableWidth = 500;
    triggerResize();
    expect(document.activeElement).toBe(
      within(nav).getByRole("link", { name: "Portfolio" }),
    );

    third.unmount();
  });

  it("does not move focus when entries fit again if focus was somewhere else", () => {
    availableWidth = 180;
    requiredWidth = 340;

    renderNav(["/portfolio"]);

    const nav = screen.getByRole("navigation", { name: "Primary" });
    const button = within(nav).getByRole("button", { name: "Navigation menu" });
    const outsideButton = screen.getByRole("button", {
      name: "Outside control",
    });

    // Open menu while focus is on an outside element, then widen so entries fit
    fireEvent.click(button);
    outsideButton.focus();
    expect(document.activeElement).toBe(outsideButton);

    availableWidth = 500;
    triggerResize();

    expect(within(nav).queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(outsideButton);

    // Shrink back, leave focus on document.body, open menu, widen again -> focus stays on body
    outsideButton.blur();
    availableWidth = 180;
    triggerResize();
    fireEvent.click(
      within(nav).getByRole("button", { name: "Navigation menu" }),
    );
    expect(document.activeElement).toBe(document.body);

    availableWidth = 500;
    triggerResize();
    expect(document.activeElement).toBe(document.body);
  });
});
