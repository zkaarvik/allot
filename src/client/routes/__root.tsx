import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Outlet, useRouter } from "@tanstack/react-router";
import { RouterProvider } from "react-aria-components";
import { Toaster } from "../ui/Toaster";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout,
});

function RootLayout() {
  const router = useRouter();
  return (
    // Links in React Aria's components, such as the plan menu's, open without loading the page again.
    // One to the address that's already open adds nothing to the history, so Back still goes back.
    <RouterProvider
      navigate={(href) =>
        href === router.history.location.href ? router.history.replace(href) : router.history.push(href)
      }
    >
      <div className="min-h-dvh">
        <Outlet />
        <Toaster />
      </div>
    </RouterProvider>
  );
}
