import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, call } from "./lib/api";
import { errorMessage } from "./lib/errorMessage";
import { usePageTitle } from "./lib/pageTitle";
import { devUsersQuery } from "./lib/queries";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { Problem } from "./ui/Problem";

/** Local development only: there's no Cloudflare Access locally, so choose which user to be. */
export function DevPicker() {
  usePageTitle("Choose a user");
  const queryClient = useQueryClient();
  const users = useQuery(devUsersQuery);
  const seed = useMutation({
    mutationFn: () => call(api.dev.seed.$post()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: devUsersQuery.queryKey }),
  });
  const signIn = useMutation({
    mutationFn: (userId: string) => call(api.dev["sign-in"].$post({ json: { userId } })),
    // Not the last user's data, which may be saved on this device: their own plan opens by default.
    onSuccess: () => queryClient.resetQueries(),
  });

  const [email, setEmail] = useState("");
  const arrive = useMutation({
    mutationFn: () => call(api.dev.arrive.$post({ json: { email: email.trim() } })),
    onSuccess: () => queryClient.resetQueries(),
  });

  return (
    <section className="mx-auto max-w-md px-6 py-16">
      <h1 className="text-2xl font-semibold">Choose a user</h1>
      <p className="mt-2 opacity-80">
        Local development has no Cloudflare Access, so Allot needs to know which user you are.
      </p>
      {users.isPending && <p className="mt-6">Loading users…</p>}
      {users.isError && <p className="mt-6 text-negative">{users.error.message}</p>}
      {users.data?.users.length === 0 && (
        <div className="mt-6">
          <p>The local database has no users.</p>
          <Button variant="primary" className="mt-3" isDisabled={seed.isPending} onPress={() => seed.mutate()}>
            Add test users
          </Button>
          {seed.isError && <p className="mt-2 text-negative">{seed.error.message}</p>}
        </div>
      )}
      <ul className="mt-6 space-y-2">
        {users.data?.users.map((user) => (
          <li key={user.id}>
            <button
              type="button"
              className="w-full rounded border border-current/20 px-4 py-3 text-left hover:bg-current/5"
              disabled={signIn.isPending}
              onClick={() => signIn.mutate(user.id)}
            >
              Continue as {user.name} <span className="opacity-60">({user.email})</span>
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-8 flex flex-col gap-3 border-t border-current/20 pt-6"
        onSubmit={(event) => {
          event.preventDefault();
          arrive.mutate();
        }}
      >
        <Field
          label="Or arrive with another email"
          value={email}
          onChange={setEmail}
          placeholder="jamie@allot.test"
          description="An email that's new to Allot gets the setup screen."
        />
        <Problem message={arrive.isError ? errorMessage(arrive.error) : null} />
        <Button type="submit" className="self-start" isDisabled={!email.trim() || arrive.isPending}>
          Arrive
        </Button>
      </form>
    </section>
  );
}
