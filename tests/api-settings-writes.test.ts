import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath }));

const country = await import("@/app/api/v1/settings/country/route");
const services = await import("@/app/api/v1/settings/services/route");
const { prisma } = await import("@/lib/prisma");
const { addSession, fixture, read } = await import("./api-helpers");
const { resetDatabase, seedUser } = await import("./helpers");

// The rules themselves are tested with the service.

const T = { me: "a".repeat(64), other: "b".repeat(64) };
const as = (token: string) => ({ authorization: `Bearer ${token}` });

const put = (
  route: typeof country,
  body: unknown,
  headers: Record<string, string> = as(T.me),
) =>
  route
    .PUT(
      new Request("https://example.test/api/v1/settings/x", {
        method: "PUT",
        headers,
        body: JSON.stringify(body),
      }),
      undefined,
    )
    .then(read);

const rows = () => prisma.settings.findMany({ orderBy: { userId: "asc" } });

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  revalidatePath.mockClear();
  await resetDatabase();
  await seedUser("me");
  await seedUser("other");
  await addSession("me", T.me);
  await addSession("other", T.other);
  await prisma.settings.create({
    data: { userId: "other", country: "US", providerIds: "15" },
  });
});

afterEach(() => vi.restoreAllMocks());

describe("PUT /api/v1/settings/country and /services", () => {
  it("save one thing each, for the caller, and answer with every setting", async () => {
    expect(await put(country, { country: "fr" })).toMatchObject({
      status: 200,
      body: { notifyEnabled: false, country: "FR", providerIds: [] },
    });
    await prisma.settings.update({
      where: { userId: "me" },
      data: { notifyEnabled: true },
    });

    // The profile's own shape, so the app can put it straight in.
    const answer = await put(services, { providerIds: [8, 337] });
    expect(answer.body).toEqual((await fixture("me")).settings);
    expect(await rows()).toMatchObject([
      { userId: "me", country: "FR", providerIds: "8,337" },
      { userId: "other", country: "US", providerIds: "15" },
    ]);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
  });

  it("clear with nothing", async () => {
    await put(country, { country: "FR" });
    await put(services, { providerIds: [8] });

    expect((await put(country, { country: "" })).body.country).toBeNull();
    expect((await put(services, { providerIds: [] })).body.providerIds).toEqual([]);
  });

  it("refuse what isn't a country or a list of services", async () => {
    for (const answer of [
      await put(country, {}),
      await put(country, { country: "France" }),
      await put(country, { country: { not: "US" } }),
      await put(services, {}),
      await put(services, { providerIds: ["8"] }),
      await put(services, { providerIds: Array.from({ length: 31 }, (_, i) => i + 1) }),
    ]) {
      expect(answer).toMatchObject({ status: 400, code: "invalid" });
    }
    expect(await rows()).toHaveLength(1);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("need a session, which the cookie isn't", async () => {
    const without: Record<string, string>[] = [{}, { cookie: `tvt_session=${T.me}` }];
    for (const headers of without) {
      for (const answer of [
        await put(country, { country: "FR" }, headers),
        await put(services, { providerIds: [8] }, headers),
      ]) {
        expect(answer).toMatchObject({ status: 401, code: "signed_out" });
      }
    }
    expect(await rows()).toHaveLength(1);
  });
});
