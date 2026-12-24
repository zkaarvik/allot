import type { ReactElement, ReactNode } from "react";
import { Header, Menu, MenuItem, type MenuItemProps, MenuSection, MenuTrigger, Separator } from "react-aria-components";
import { cx } from "./cx";
import { Popover } from "./Popover";

const popoverClass =
  "min-w-[240px] max-w-[min(360px,calc(100vw-24px))] rounded-control bg-chalk p-1 text-ink shadow-pop outline-none data-entering:animate-[pop_160ms_var(--ease-settle)]";

/** A menu of actions opened by `trigger`, which must be a React Aria button. */
export function ActionMenu({
  trigger,
  label,
  children,
}: {
  trigger: ReactElement;
  label: string;
  children: ReactNode;
}) {
  return (
    <MenuTrigger>
      {trigger}
      <Popover placement="bottom start" offset={4} className={popoverClass}>
        <Menu aria-label={label} className="max-h-[70vh] overflow-y-auto outline-none">
          {children}
        </Menu>
      </Popover>
    </MenuTrigger>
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
