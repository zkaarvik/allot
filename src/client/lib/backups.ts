/** Backups from the browser (technical design §16): their status, shared by Settings and the banner, and making one now. */
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, call } from "./api";
import { showToast } from "./toast";

const loadBackups = () => call(api.backups.$get());
export type BackupStatus = Extract<Awaited<ReturnType<typeof loadBackups>>, { setUp: true }>;

/** Not kept for offline: a banner about backups is only true at the moment it's asked for. */
export const backupsQuery = queryOptions({
  queryKey: ["backups"],
  queryFn: loadBackups,
  staleTime: 5 * 60_000,
  // Shows the end of one that's under way.
  refetchInterval: ({ state }) => (state.data?.setUp && state.data.running ? 5_000 : false),
});

export function useBackUpNow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => call(api.backups.$post()),
    onSuccess: () => showToast({ message: "Backing up. This takes a few minutes and carries on if you close Allot." }),
    onError: (error) => showToast({ message: error.message, tone: "error" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: backupsQuery.queryKey }),
  });
}

/** "5.2 MB", or "640 KB" below one. */
export const sizeLabel = (bytes: number) =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`;

/** What the banner and Settings say about a problem, or null when there's none. */
export function backupProblem(status: BackupStatus): string | null {
  if (status.problem === "failed") return "The last backup didn't finish.";
  if (status.problem === "overdue")
    return status.last ? "There hasn't been a backup for more than a week." : "Allot hasn't been backed up yet.";
  return null;
}
