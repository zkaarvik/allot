import { queryOptions } from "@tanstack/react-query";
import { api, call } from "./api";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => call(api.me.$get()),
});

const loadSetup = () => call(api.setup.$get());
export type SetupView = Awaited<ReturnType<typeof loadSetup>>;

/** For someone whose email is new to Allot: who they'd join, and the plans waiting for someone. */
export const setupQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: loadSetup,
});

export const devUsersQuery = queryOptions({
  queryKey: ["dev", "users"],
  queryFn: () => call(api.dev.users.$get()),
});
