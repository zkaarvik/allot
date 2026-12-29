import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isWide } from "./accounts/rows";
import { forgetLeftoverImports } from "./import/leftovers";
import { ApiError } from "./lib/api";
import { watchForUpdates } from "./lib/appUpdate";
import { restoreWidths } from "./lib/columnWidths";
import { watchConnection } from "./lib/connection";
import { useDataRemoved, watchDataRemoved } from "./lib/deviceData";
import { loadHome, loadPlace } from "./lib/firstOpen";
import { watchOldFigures } from "./lib/oldFigures";
import { forgetPlans, restoreSavedData, SAVED_FOR_MS } from "./lib/savedData";
import { restoreSidebar } from "./lib/sidebar";
import { watchRoom } from "./lib/useBeside";
import { watchSaving } from "./lib/saving";
import { NoPage } from "./NoPage";
import { routeTree } from "./routeTree.gen";
import { DataRemoved } from "./ui/DataRemoved";
import { StatusBar } from "./ui/StatusBar";
import "./styles.css";

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      // Someone without a household here shouldn't keep a household's data on their device.
      if (error instanceof ApiError && (error.code === "unknown_user" || error.code.startsWith("dev_user_")))
        forgetPlans(queryClient);
    },
  }),
  mutationCache: new MutationCache(watchSaving),
  defaultOptions: {
    queries: {
      // Don't retry requests the server refused on purpose (sign-in, permissions, not found).
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
      gcTime: SAVED_FOR_MS,
      // Going back to a screen or a tab within a minute shows what's there. Changes made here still
      // refresh what they change at once.
      staleTime: 60 * 1000,
    },
    // Offline, a change fails at once with a message. The default would queue it and send it later.
    mutations: { networkMode: "always" },
  },
});

const router = createRouter({ routeTree, context: { queryClient }, defaultNotFoundComponent: NoPage });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("The page has no #root element.");

watchConnection();
watchOldFigures(queryClient);
watchForUpdates();
watchDataRemoved();
restoreWidths();
restoreSidebar();
watchRoom();
// Before the first render, so a route that needs the household finds it without a connection.
await restoreSavedData(queryClient);
if (router.history.location.pathname === "/") {
  const wide = isWide();
  const { routesById } = router;
  const screens = wide
    ? [routesById["/plans/$planId/$month"]]
    : [
        routesById["/plans/$planId/accounts"],
        routesById["/plans/$planId/accounts/"],
        routesById["/plans/$planId/accounts/$accountId"],
      ];
  loadHome(queryClient, wide, () =>
    Promise.all([routesById["/plans/$planId"], ...screens].map(async (route) => router.loadRouteChunk(route))),
  );
} else {
  const { pathname, search } = router.state.location;
  loadPlace(queryClient, isWide(), pathname, search);
}

function App() {
  // Taking the screens away stops them reading the budget again, and an import that's running here.
  if (useDataRemoved()) return <DataRemoved />;
  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar />
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void forgetLeftoverImports();
