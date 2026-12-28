import {
  createContext,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Header,
  Menu,
  MenuItem,
  type MenuItemProps,
  type MenuProps,
  MenuSection,
  MenuTrigger,
  Separator,
} from "react-aria-components";
import { cx } from "./cx";
import { Popover } from "./Popover";

const popoverClass =
  "min-w-[240px] max-w-[min(360px,calc(100vw-24px))] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]";

/** Where on the screen a menu was asked for. */
export interface MenuPoint {
  x: number;
  y: number;
}

/**
 * An `onContextMenu` that opens a menu in place of the browser's. The browser's stays for a field and for a link in
 * the element, where it has Paste and opening a new tab, and for a long press on a touch screen.
 */
export const onRightClick = (open: (at: MenuPoint) => void) => (e: MouseEvent<HTMLElement>) => {
  const { target, currentTarget, nativeEvent } = e;
  // React also passes on what happens in a dialog the element opened, which isn't in it on the page.
  if (!(target instanceof Element) || !currentTarget.contains(target)) return;
  if (nativeEvent instanceof PointerEvent && nativeEvent.pointerType === "touch") return;
  const own = target.closest("a, input:not([type=checkbox]), textarea");
  if (own && own !== currentTarget && currentTarget.contains(own)) return;
  e.preventDefault();
  open({ x: e.clientX, y: e.clientY });
};

const AreaMenu = createContext<{ at: MenuPoint | null; onClose: () => void } | null>(null);

/** What a menu is about, such as a row: a right click anywhere in it opens the one ActionMenu inside, at the pointer. */
export function MenuArea({
  as: Tag = "div",
  isDisabled = false,
  children,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "onContextMenu"> & { as?: "div" | "li"; isDisabled?: boolean }) {
  const [at, setAt] = useState<MenuPoint | null>(null);
  const menu = useMemo(() => ({ at, onClose: () => setAt(null) }), [at]);
  return (
    <Tag {...props} onContextMenu={isDisabled ? undefined : onRightClick(setAt)}>
      <AreaMenu value={menu}>{children}</AreaMenu>
    </Tag>
  );
}

/** The menu itself, in its popover. */
function Items({
  menu,
  ...props
}: Pick<MenuProps<object>, "aria-label" | "autoFocus" | "onClose" | "children"> & {
  menu: RefObject<HTMLDivElement | null>;
}) {
  useEffect(() => {
    // A press outside would take the focus, and React Aria would put it back on the first item, which then lights up
    // until the press ends and the menu closes.
    const hold = (e: globalThis.MouseEvent) => {
      if (menu.current && e.target instanceof Node && !menu.current.contains(e.target)) e.preventDefault();
    };
    document.addEventListener("mousedown", hold, true);
    return () => document.removeEventListener("mousedown", hold, true);
  }, [menu]);
  return <Menu {...props} ref={menu} className="max-h-[70vh] overflow-y-auto outline-none" />;
}

interface PointMenuProps {
  at: MenuPoint;
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** A menu of actions at a point, for a right click. */
export function PointMenu(props: PointMenuProps) {
  // Another right click moves it, which React Aria only does for a new one.
  return <MenuAt key={`${props.at.x},${props.at.y}`} {...props} />;
}

function MenuAt({ at, label, onClose, children }: PointMenuProps) {
  // Placed by the point, but React Aria needs an element too.
  const page = useRef(document.body);
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    // Nothing else on the page answers while a menu is open, so a right click elsewhere closes it, then is passed on.
    const again = (e: globalThis.MouseEvent) => {
      e.preventDefault();
      if (e.target instanceof Node && menu.current?.contains(e.target)) return;
      const { clientX, clientY } = e;
      close.current();
      requestAnimationFrame(() =>
        document
          .elementFromPoint(clientX, clientY)
          ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY })),
      );
    };
    document.addEventListener("contextmenu", again, true);
    return () => document.removeEventListener("contextmenu", again, true);
  }, []);
  return (
    <Popover
      isOpen
      onOpenChange={(open) => !open && onClose()}
      triggerRef={page}
      getTargetRect={() => new DOMRect(at.x, at.y, 0, 0)}
      placement="bottom start"
      offset={2}
      className={popoverClass}
    >
      <Items menu={menu} aria-label={label} autoFocus onClose={onClose}>
        {children}
      </Items>
    </Popover>
  );
}

/** A menu of actions opened by `trigger`, which must be a React Aria button, or by a right click in the MenuArea around it. */
export function ActionMenu({
  trigger,
  label,
  children,
}: {
  trigger: ReactElement;
  label: string;
  children: ReactNode;
}) {
  const area = useContext(AreaMenu);
  const menu = useRef<HTMLDivElement>(null);
  return (
    <>
      <MenuTrigger>
        {trigger}
        <Popover placement="bottom start" offset={4} className={popoverClass}>
          <Items menu={menu} aria-label={label}>
            {children}
          </Items>
        </Popover>
      </MenuTrigger>
      {area?.at && (
        <PointMenu at={area.at} label={label} onClose={area.onClose}>
          {children}
        </PointMenu>
      )}
    </>
  );
}

export function ActionItem({
  className,
  tone,
  ...props
}: Omit<MenuItemProps, "className"> & { className?: string; tone?: "danger" }) {
  return (
    <MenuItem
      {...props}
      className={cx(
        "flex min-h-11 sm:min-h-8 cursor-default items-center justify-between gap-4 rounded-tab px-2.5 outline-none",
        "data-focused:bg-nav data-disabled:text-slate data-disabled:opacity-60",
        tone === "danger" && "text-negative",
        className,
      )}
    />
  );
}

export function ActionSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <MenuSection>
      {title && <Header className="px-2.5 pt-2 pb-1 text-small font-semibold text-slate">{title}</Header>}
      {children}
    </MenuSection>
  );
}

export function ActionSeparator() {
  return <Separator className="mx-2 my-1 h-px bg-rule" />;
}
