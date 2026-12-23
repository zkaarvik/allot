import { useEffect } from "react";

const APP = "Allot";

/** Names the browser tab after the open screen: "Activity · Allot". Just "Allot" while the name is loading. */
export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · ${APP}` : APP;
    return () => {
      document.title = APP;
    };
  }, [title]);
}
