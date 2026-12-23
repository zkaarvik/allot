import { Popover as AriaPopover, type PopoverProps } from "react-aria-components";
import { cx } from "./cx";

/**
 * What opens beside a field or a button, on React Aria, which makes it only as tall as the room there: little, above a
 * phone's keyboard. A list in it shrinks to that and scrolls; anything else scrolls as a whole.
 */
export function Popover({ className, ...props }: Omit<PopoverProps, "className"> & { className: string }) {
  return <AriaPopover {...props} className={cx("flex flex-col overflow-y-auto", className)} />;
}
