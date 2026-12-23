import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call } from "./api";
import { checkConnection, connectedFetch, connection, setConnection } from "./connection";

const fetchMock = vi.fn<typeof fetch>();
/** What fetch returns for a redirect it was told not to follow; Response can't be built that way. */
const redirectToSignIn = { type: "opaqueredirect", status: 0 } as Response;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setConnection("online");
});
afterEach(() => vi.unstubAllGlobals());

const write = () => call(connectedFetch("/api/plans", { method: "POST" }) as never);

describe("connection", () => {
  it("goes offline when a request gets no answer, and back once one does", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(call(connectedFetch("/api/me") as never)).rejects.toMatchObject({ code: "network" });
    expect(connection()).toBe("offline");

    fetchMock.mockResolvedValueOnce(new Response("{}"));
    await checkConnection();
    expect(connection()).toBe("online");
  });

  it("takes a redirect as an expired sign-in, not as being offline", async () => {
    fetchMock.mockResolvedValue(redirectToSignIn);
    await expect(call(connectedFetch("/api/me") as never)).rejects.toMatchObject({ code: "signed_out" });
    expect(connection()).toBe("signed_out");
    await expect(write()).rejects.toMatchObject({ code: "signed_out" });
  });

  it("counts an error from the server as an answer", async () => {
    setConnection("offline");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await checkConnection();
    expect(connection()).toBe("online");
  });

  it("doesn't go offline when a request is cancelled", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("Aborted", "AbortError"));
    await expect(connectedFetch("/api/me", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(connection()).toBe("online");
  });
});
