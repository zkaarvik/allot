import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { cx } from "./cx";

export interface SwipeAction {
  /** What letting go does: "Approve". Shown behind the row as it moves. */
  label: string;
  tone: "approve" | "plain" | "needs";
  onSwipe: () => void;
}

/** How far a row has to move before letting go does something. */
export const SWIPE_DISTANCE = 88;
/** Movement before a touch counts as a swipe rather than a tap or a scroll. */
const SLOP = 10;

const tones = {
  approve: { idle: "bg-sage text-ink", armed: "bg-sage-deep text-ink" },
  plain: { idle: "bg-nav text-slate", armed: "bg-ink text-on-ink" },
  needs: { idle: "bg-needs text-needs-text", armed: "bg-brick text-on-brick" },
};

interface SwipeRowProps {
  right: SwipeAction;
  left: SwipeAction;
  disabled?: boolean;
  /** The row's own background, the same as its panel's: it covers the action until the row moves. */
  surface?: string;
  className?: string;
  children: ReactNode;
}

/**
 * A row that can be swiped by touch (product plan §3.1): right for one action, left for another. It's
 * a shortcut only, so everything it does needs a button too. Up and down still scrolls the page.
 */
export function SwipeRow({
  right,
  left,
  disabled = false,
  surface = "bg-approve",
  className,
  children,
}: SwipeRowProps) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiping = useRef(false);

  const reset = () => {
    start.current = null;
    setDx(0);
  };

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    swiping.current = false;
    if (disabled || e.pointerType === "mouse" || !e.isPrimary) return;
    start.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const from = start.current;
    if (!from || from.id !== e.pointerId) return;
    const x = e.clientX - from.x;
    const y = e.clientY - from.y;
    if (!swiping.current) {
      if (Math.abs(y) > SLOP && Math.abs(y) >= Math.abs(x)) return reset();
      if (Math.abs(x) <= SLOP) return;
      swiping.current = true;
      // The row keeps the touch, so a button the swipe started on isn't pressed too.
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setDx(x);
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (start.current?.id !== e.pointerId) return;
    const moved = swiping.current ? e.clientX - start.current.x : 0;
    reset();
    if (moved >= SWIPE_DISTANCE) right.onSwipe();
    else if (moved <= -SWIPE_DISTANCE) left.onSwipe();
  }

  const action = dx > 0 ? right : left;
  return (
    <div
      className={cx("relative touch-pan-y overflow-hidden", className)}
      // Captured on the way down, because React Aria's buttons keep the touches that start on them.
      onPointerDownCapture={onPointerDown}
      onPointerMoveCapture={onPointerMove}
      onPointerUpCapture={onPointerUp}
      onPointerCancel={reset}
      onClickCapture={(e) => {
        // Letting go at the end of a swipe isn't a tap.
        if (!swiping.current) return;
        swiping.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {dx !== 0 && (
        <div
          aria-hidden="true"
          className={cx(
            "absolute inset-0 flex items-center px-5 font-bold",
            dx < 0 && "justify-end",
            Math.abs(dx) >= SWIPE_DISTANCE ? tones[action.tone].armed : tones[action.tone].idle,
          )}
        >
          {action.label}
        </div>
      )}
      <div
        className={cx("relative flow-root px-[18px]", surface, dx === 0 && "transition-transform")}
        style={dx !== 0 ? { transform: `translateX(${dx}px)` } : undefined}
      >
        {children}
      </div>
    </div>
  );
}
