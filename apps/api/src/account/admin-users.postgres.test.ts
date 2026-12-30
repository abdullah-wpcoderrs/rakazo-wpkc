import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TransactionalEmail, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { FakeSandboxProvider } from "@rakazo/adapters";
import type { AdminUserPage } from "@rakazo/contracts";
import { DAY_MS } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, liftEndedSuspension } from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppHandles } from "../app.js";
import { createApp } from "../app.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const describePostgres = databaseUrl ? describe : describe.skip;
const webOrigin = "http://127.0.0.1:5173";
const adminEmail = "admin@example.test";
const password = "correct-horse-battery-staple";
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

describePostgres("server admins managing accounts (PostgreSQL)", () => {
  let handles: AppHandles;
  let system: PrismaClient;
  let dataDir: string;
  let adminCookie: string;
  let sent: TransactionalEmail[] = [];
  const email: TransactionalEmailProvider = {
    describe: () => ({
      id: "offline-email",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { transactional: true },
    }),
    send: async (message) => {
      sent.push(message);
    },
  };

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "rakazo-admin-users-"));
    handles = await createApp({
      databaseUrl: databaseUrl!,
      dataDir,
      contentEncryption: true,
      sandboxProvider: "docker",
      sandbox: new FakeSandboxProvider(),
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      signupAllowlist: "",
      webOrigin,
      authUrl: webOrigin,
      authSecret: "admin-users-test-secret-with-32-characters",
      adminEmails: [adminEmail],
      email,
    });
    system = asSystem(handles.prisma);
    adminCookie = (await person(adminEmail)).cookie;
  });
  afterAll(async () => {
    await handles?.stop();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    vi.stubEnv("EMAIL_COPY_DIR", join(import.meta.dirname, "../../../../infra/railway/email-copy"));
    sent = [];
  });

  function auth(path: string, body: object) {
    return handles.app.request(`/api/auth${path}`, {
      method: "POST",
      headers: { origin: webOrigin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  const signIn = (address: string) => auth("/sign-in/email", { email: address, password });
  async function person(address: string) {
    await auth("/sign-up/email", { email: address, password, name: address.split("@")[0] });
    const user = await system.user.update({
      where: { email: address },
      data: { emailVerified: true },
    });
    const response = await signIn(address);
    expect(response.status).toBe(200);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    return { id: user.id, cookie };
  }
  function call(procedure: string, input: object, cookie = adminCookie) {
    return handles.app.request(`/rpc/adminUsers/${procedure}`, {
      method: "POST",
      headers: { origin: webOrigin, "content-type": "application/json", cookie },
      body: JSON.stringify({ json: input }),
    });
  }
  const accountOf = (id: string) => system.user.findUniqueOrThrow({ where: { id } });
  const subjects = (address: string) =>
    sent
      .filter((message) => message.to === address && /account is/.test(message.subject))
      .map((message) => message.subject);

  it("lists and changes accounts for server admins only, and never the admin's own", async () => {
    const { id, cookie } = await person("lee@example.test");
    const admin = await system.user.findUniqueOrThrow({ where: { email: adminEmail } });
    for (const [procedure, input] of [
      ["list", {}],
      ["suspend", { userId: admin.id, until: inDays(1) }],
      ["deactivate", { userId: admin.id }],
      ["reactivate", { userId: admin.id }],
    ] as const)
      expect((await call(procedure, input, cookie)).status).toBe(403);

    const found = (await (await call("list", { search: "LEE@example" })).json()) as {
      json: AdminUserPage;
    };
    expect(found.json.users).toMatchObject([{ id, status: "active", self: false }]);

    for (const [procedure, input] of [
      ["suspend", { userId: admin.id, until: inDays(1) }],
      ["deactivate", { userId: admin.id }],
    ] as const) {
      const refused = await call(procedure, input);
      expect(refused.status).toBe(403);
      expect(JSON.stringify(await refused.json())).toContain("your own account");
    }
    expect((await accountOf(admin.id)).deactivatedAt).toBeNull();
  });

  it("suspends someone until the end, then lets them sign in even before the job runs", async () => {
    const address = "mona@example.test";
    const { id } = await person(address);
    const until = inDays(7);
    expect((await call("suspend", { userId: id, until })).status).toBe(200);
    expect(await system.session.count({ where: { userId: id } })).toBe(0);
    expect((await signIn(address)).status).toBe(403);
    // An end that has not come lifts nothing.
    expect(await liftEndedSuspension(handles.prisma, id)).toBe(false);
    await expect.poll(() => subjects(address)).toEqual(["Your AgentNex account is suspended"]);
    expect(sent.at(-1)?.headers).toBeUndefined();

    await system.user.update({
      where: { id },
      data: { suspendedUntil: new Date(Date.now() - 1000) },
    });
    expect((await signIn(address)).status).toBe(200);
    expect(await accountOf(id)).toMatchObject({ deactivatedAt: null, suspendedUntil: null });
    // The job and the sweep find nothing left to do, so the person hears once.
    expect(await liftEndedSuspension(handles.prisma, id)).toBe(false);
    await expect
      .poll(() => subjects(address))
      .toEqual(["Your AgentNex account is suspended", "Your AgentNex account is active again"]);

    const admin = await system.user.findUniqueOrThrow({ where: { email: adminEmail } });
    const events = await system.auditEvent.findMany({
      where: { targetId: id, action: { startsWith: "auth.account." } },
      orderBy: { createdAt: "asc" },
    });
    expect(events).toMatchObject([
      { action: "auth.account.suspended", actorType: "user", actorId: admin.id },
      { action: "auth.account.reactivated", actorType: "system", actorLabel: "suspension_end" },
    ]);
  });

  it("keeps a suspended account off for good once it is deactivated", async () => {
    const address = "nils@example.test";
    const { id } = await person(address);
    await call("suspend", { userId: id, until: inDays(1) });
    expect((await call("deactivate", { userId: id })).status).toBe(200);
    expect((await accountOf(id)).suspendedUntil).toBeNull();
    expect(await liftEndedSuspension(handles.prisma, id)).toBe(false);
    // A suspension would turn the account back on by itself.
    expect((await call("suspend", { userId: id, until: inDays(1) })).status).toBe(409);

    expect((await call("reactivate", { userId: id })).status).toBe(200);
    expect((await signIn(address)).status).toBe(200);
  });

  it("lifts a suspension once when its job and a sign-in ask together", async () => {
    const { id } = await person("omar@example.test");
    await system.user.update({
      where: { id },
      data: { deactivatedAt: new Date(), suspendedUntil: new Date(Date.now() - 1000) },
    });
    const lifted = vi.fn(async () => undefined);
    const results = await Promise.all(
      [1, 2, 3].map(() => liftEndedSuspension(handles.prisma, id, lifted)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(lifted).toHaveBeenCalledExactlyOnceWith(id);
  });
});
