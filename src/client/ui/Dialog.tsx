import type { ReactNode } from "react";
import { type RestoreFocus, Surface, SurfaceTitle } from "./Surface";

interface AppDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The heading, which also names the dialog for screen readers. Left out when the content has its own. */
  title?: string;
  size?: "small" | "medium" | "large";
  /** For a dialog that can remove what opened it (Surface). */
  restoreFocus?: RestoreFocus;
  children: ReactNode;
}

const widths = { small: "max-w-[440px]", medium: "max-w-[600px]", large: "max-w-[820px]" };

/** A modal dialog with a heading. On a phone it's a sheet from the bottom of the screen. */
export function AppDialog({ isOpen, onClose, title, size = "small", restoreFocus, children }: AppDialogProps) {
  return (
    <Surface open={{ is: isOpen, onClose }} width={widths[size]} {...(restoreFocus && { restoreFocus })}>
      {title && <SurfaceTitle className="mb-2 sm:mb-4">{title}</SurfaceTitle>}
      {children}
    </Surface>
  );
}
