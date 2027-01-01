import {
  type FocusEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { NavLink, matchPath, useLocation } from "react-router-dom";

import { CloseIcon, MenuIcon } from "@/components/Icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type PrimaryNavItem = {
  label: string;
  to: string;
};

type PrimaryNavProps = {
  items: readonly PrimaryNavItem[];
  className?: string;
};

const INLINE_NAV_LIST_GAP_CLASS = "gap-x-3 sm:gap-x-5 md:gap-x-6";
const INLINE_NAV_ITEM_BASE_CLASS =
  "inline-flex items-center whitespace-nowrap border-b-2 px-0.5 py-1 text-sm font-medium transition-colors sm:px-1";

function measureAvailableWidth(element: HTMLElement): number {
  const rectWidth = element.getBoundingClientRect().width;
  return rectWidth > 0 ? rectWidth : element.clientWidth;
}

function measureRequiredWidth(element: HTMLElement): number {
  const rectWidth = element.getBoundingClientRect().width;
  return Math.max(rectWidth, element.scrollWidth);
}

function shouldUseCompactNav(
  navElement: HTMLElement,
  measureElement: HTMLElement,
): boolean {
  const requiredWidth = measureRequiredWidth(measureElement);
  if (requiredWidth <= 0) return false;
  const availableWidth = measureAvailableWidth(navElement);
  return Math.ceil(requiredWidth) > Math.floor(availableWidth);
}

function isTargetInsideElements(
  target: EventTarget | null,
  ...elements: Array<HTMLElement | null>
): boolean {
  if (!(target instanceof Node)) return false;
  return elements.some((element) => element?.contains(target) ?? false);
}

export function PrimaryNav({ items, className }: PrimaryNavProps) {
  const location = useLocation();
  const menuId = useId();
  const navRef = useRef<HTMLElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const inlineListRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pendingInlineFocusRef = useRef(false);

  const [isCompact, setIsCompact] = useState<boolean | null>(null);
  const [isMenuOpenState, setIsMenuOpenState] = useState(false);
  const [lastLocation, setLastLocation] = useState(location);

  if (
    lastLocation.key !== location.key ||
    lastLocation.pathname !== location.pathname ||
    lastLocation.search !== location.search ||
    lastLocation.hash !== location.hash
  ) {
    setLastLocation(location);
    if (isMenuOpenState) {
      setIsMenuOpenState(false);
    }
  } else if (isCompact === false && isMenuOpenState) {
    setIsMenuOpenState(false);
  }

  const isMenuOpen = isCompact === true && isMenuOpenState;

  const activeItem =
    items.find(
      (item) =>
        matchPath({ path: item.to, end: false }, location.pathname) !== null,
    ) ?? null;

  useLayoutEffect(() => {
    const navElement = navRef.current;
    const measureElement = measureRef.current;
    if (!navElement || !measureElement) return;

    let cancelled = false;

    const updatePendingInlineFocus = (nextCompact: boolean) => {
      if (nextCompact) {
        pendingInlineFocusRef.current = false;
      } else if (
        isTargetInsideElements(
          document.activeElement,
          menuButtonRef.current,
          menuRef.current,
        )
      ) {
        pendingInlineFocusRef.current = true;
      }
    };

    const updateLayout = () => {
      if (cancelled) return;
      const nextCompact = shouldUseCompactNav(navElement, measureElement);
      updatePendingInlineFocus(nextCompact);
      setIsCompact(nextCompact);
    };

    const initialCompact = shouldUseCompactNav(navElement, measureElement);
    updatePendingInlineFocus(initialCompact);
    setIsCompact(initialCompact);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateLayout)
        : null;
    resizeObserver?.observe(navElement);
    resizeObserver?.observe(measureElement);

    window.addEventListener("resize", updateLayout);
    window.addEventListener("orientationchange", updateLayout);
    void document.fonts?.ready.then(updateLayout);

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateLayout);
      window.removeEventListener("orientationchange", updateLayout);
    };
  }, [items]);

  useLayoutEffect(() => {
    if (isCompact !== false || !pendingInlineFocusRef.current) return;
    pendingInlineFocusRef.current = false;
    const inlineList = inlineListRef.current;
    if (!inlineList) return;
    const targetLink =
      inlineList.querySelector<HTMLAnchorElement>('a[aria-current="page"]') ??
      inlineList.querySelector<HTMLAnchorElement>("a");
    targetLink?.focus();
  }, [isCompact]);

  useEffect(() => {
    if (!isMenuOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setIsMenuOpenState(false);
      menuButtonRef.current?.focus();
    }

    function handleOutsidePointer(event: Event) {
      const target = event.target;
      if (
        target instanceof Node &&
        !isTargetInsideElements(target, menuButtonRef.current, menuRef.current)
      ) {
        setIsMenuOpenState(false);
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handleOutsidePointer);
    document.addEventListener("mousedown", handleOutsidePointer);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handleOutsidePointer);
      document.removeEventListener("mousedown", handleOutsidePointer);
    };
  }, [isMenuOpen]);

  function handleToggleMenu() {
    setIsMenuOpenState((open) => !open);
  }

  function handleMenuItemClick() {
    const shouldRestoreFocus = isTargetInsideElements(
      document.activeElement,
      menuRef.current,
    );
    setIsMenuOpenState(false);
    if (shouldRestoreFocus) {
      menuButtonRef.current?.focus();
    }
  }

  function handleNavBlur(event: FocusEvent<HTMLElement>) {
    if (!isMenuOpen) return;
    const nextFocus = event.relatedTarget;
    if (
      nextFocus instanceof Node &&
      !isTargetInsideElements(nextFocus, menuButtonRef.current, menuRef.current)
    ) {
      setIsMenuOpenState(false);
    }
  }

  return (
    <nav
      aria-label="Primary"
      className={cn("relative min-w-0 flex-1", className)}
      onBlur={handleNavBlur}
      ref={navRef}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-0 overflow-hidden"
      >
        <div
          className={cn(
            "flex w-max items-center whitespace-nowrap",
            INLINE_NAV_LIST_GAP_CLASS,
          )}
          data-testid="primary-nav-measure"
          ref={measureRef}
        >
          {items.map((item) => (
            <span
              className={cn(
                INLINE_NAV_ITEM_BASE_CLASS,
                "border-transparent before:content-[attr(data-label)]",
              )}
              data-label={item.label}
              key={item.to}
            />
          ))}
        </div>
      </div>

      {isCompact === false ? (
        <div
          className={cn(
            "flex flex-nowrap items-center",
            INLINE_NAV_LIST_GAP_CLASS,
          )}
          ref={inlineListRef}
        >
          {items.map((item) => (
            <NavLink
              className={({ isActive }) =>
                cn(
                  INLINE_NAV_ITEM_BASE_CLASS,
                  isActive
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )
              }
              key={item.to}
              to={item.to}
            >
              <span>{item.label}</span>
            </NavLink>
          ))}
        </div>
      ) : null}

      {isCompact === true ? (
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <Button
            aria-controls={menuId}
            aria-expanded={isMenuOpen}
            aria-label="Navigation menu"
            className="size-11 shrink-0 rounded-full"
            onClick={handleToggleMenu}
            ref={menuButtonRef}
            size="icon"
            type="button"
            variant="ghost"
          >
            {isMenuOpen ? (
              <CloseIcon className="size-5" />
            ) : (
              <MenuIcon className="size-5" />
            )}
          </Button>
          {activeItem ? (
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {activeItem.label}
            </span>
          ) : null}
        </div>
      ) : null}

      {isMenuOpen ? (
        <div
          className="absolute left-0 top-full z-50 mt-2 w-56 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-1.5 text-foreground shadow-lg"
          id={menuId}
          ref={menuRef}
        >
          <ul className="flex flex-col gap-0.5">
            {items.map((item) => (
              <li key={item.to}>
                <NavLink
                  className={({ isActive }) =>
                    cn(
                      "flex min-h-11 w-full items-center justify-between rounded-lg px-3 py-2.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isActive
                        ? "bg-muted font-semibold text-foreground"
                        : "font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )
                  }
                  onClick={handleMenuItemClick}
                  to={item.to}
                >
                  {({ isActive }) => (
                    <>
                      <span>{item.label}</span>
                      {isActive ? (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-foreground"
                        />
                      ) : null}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </nav>
  );
}
