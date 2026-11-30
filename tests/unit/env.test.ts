import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Startup checks that depend on more than one variable. `#/env` parses
 * `process.env` when it is first imported, so each case imports it afresh.
 */

const base = {
  DATABASE_URL: "postgres://jolt:jolt@127.0.0.1:5432/jolt",
  BETTER_AUTH_SECRET: "b".repeat(48),
  NODE_ENV: "production",
  PUSH_RELAY_URL: "https://relay.example/",
  PUSH_RELAY_ENABLED: "",
  PUSH_RELAY_PRIVATE_KEY: "",
  PUSH_RELAY_IDENTITY_SECRET: "",
  APNS_KEY_ID: "",
  APNS_TEAM_ID: "",
  APNS_KEY_P8: "",
};

async function loadEnv(overrides: Record<string, string>) {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...base, ...overrides })) vi.stubEnv(name, value);
  return import("#/env");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("relay identity in production", () => {
  it("refuses to start without a way to keep the identity out of the database in plaintext", async () => {
    await expect(loadEnv({})).rejects.toThrow(/PUSH_RELAY_IDENTITY_SECRET/);
  });

  it("starts with PUSH_RELAY_IDENTITY_SECRET", async () => {
    const { pushRouting } = await loadEnv({ PUSH_RELAY_IDENTITY_SECRET: "i".repeat(48) });
    expect(pushRouting.transport).toBe("relay");
  });

  it("starts with PUSH_RELAY_PRIVATE_KEY, which is never stored", async () => {
    const seed = Buffer.alloc(32, 1).toString("base64");
    await expect(loadEnv({ PUSH_RELAY_PRIVATE_KEY: seed })).resolves.toBeDefined();
  });

  it("asks nothing of a server that never contacts the relay", async () => {
    await expect(loadEnv({ PUSH_RELAY_ENABLED: "false" })).resolves.toBeDefined();
  });

  it("asks nothing outside production", async () => {
    await expect(loadEnv({ NODE_ENV: "development" })).resolves.toBeDefined();
  });
});

describe("PUSH_RELAY_URL transport", () => {
  it("refuses plain HTTP in production", async () => {
    await expect(
      loadEnv({
        PUSH_RELAY_URL: "http://relay.example/",
        PUSH_RELAY_IDENTITY_SECRET: "i".repeat(48),
      }),
    ).rejects.toThrow(/HTTPS/);
  });

  it("allows plain HTTP outside production", async () => {
    const { pushRouting } = await loadEnv({
      NODE_ENV: "development",
      PUSH_RELAY_URL: "http://127.0.0.1:8787/",
    });
    expect(pushRouting.relayUrl).toBe("http://127.0.0.1:8787/");
  });

  it("allows HTTPS in production", async () => {
    const { pushRouting } = await loadEnv({
      PUSH_RELAY_URL: "https://relay.example/",
      PUSH_RELAY_IDENTITY_SECRET: "i".repeat(48),
    });
    expect(pushRouting.relayUrl).toBe("https://relay.example/");
  });
});

describe("the public Jolt relay as the default", () => {
  const secret = { PUSH_RELAY_IDENTITY_SECRET: "i".repeat(48) };

  it("is used in production when PUSH_RELAY_URL is unset and the identity can be sealed", async () => {
    const { pushRouting, DEFAULT_PUSH_RELAY_URL, relayNeedsIdentitySecret } = await loadEnv({
      PUSH_RELAY_URL: "",
      ...secret,
    });
    expect(DEFAULT_PUSH_RELAY_URL).toBe("https://relay.joltremote.eu/");
    expect(pushRouting.relayUrl).toBe(DEFAULT_PUSH_RELAY_URL);
    expect(pushRouting.transport).toBe("relay");
    expect(relayNeedsIdentitySecret).toBe(false);
  });

  it("is used with PUSH_RELAY_PRIVATE_KEY as well", async () => {
    const seed = Buffer.alloc(32, 1).toString("base64");
    const { pushRouting } = await loadEnv({ PUSH_RELAY_URL: "", PUSH_RELAY_PRIVATE_KEY: seed });
    expect(pushRouting.transport).toBe("relay");
  });

  it("keeps an upgraded server without the secret starting, and says what is missing", async () => {
    const { pushRouting, relayNeedsIdentitySecret } = await loadEnv({ PUSH_RELAY_URL: "" });
    expect(pushRouting.transport).toBe("none");
    expect(pushRouting.relayUrl).toBeUndefined();
    expect(relayNeedsIdentitySecret).toBe(true);
  });

  it("names the missing secret when PUSH_RELAY_ENABLED=true asks for the relay", async () => {
    await expect(loadEnv({ PUSH_RELAY_URL: "", PUSH_RELAY_ENABLED: "true" })).rejects.toThrow(
      /PUSH_RELAY_IDENTITY_SECRET/,
    );
  });

  it("is never contacted with PUSH_RELAY_ENABLED=false", async () => {
    const { pushRouting, relayNeedsIdentitySecret } = await loadEnv({
      PUSH_RELAY_URL: "",
      PUSH_RELAY_ENABLED: "false",
      ...secret,
    });
    expect(pushRouting.relayUrl).toBeUndefined();
    expect(relayNeedsIdentitySecret).toBe(false);
  });

  it("is never contacted unasked outside production", async () => {
    for (const NODE_ENV of ["development", "test"]) {
      const { pushRouting, relayNeedsIdentitySecret } = await loadEnv({
        NODE_ENV,
        PUSH_RELAY_URL: "",
        ...secret,
      });
      expect(pushRouting.relayUrl).toBeUndefined();
      expect(relayNeedsIdentitySecret).toBe(false);
    }
  });

  it("does not replace a relay URL that is set", async () => {
    const { pushRouting } = await loadEnv(secret);
    expect(pushRouting.relayUrl).toBe("https://relay.example/");
  });

  it("leaves APNs in charge of new registrations when credentials are set", async () => {
    const { pushRouting } = await loadEnv({
      PUSH_RELAY_URL: "",
      ...secret,
      APNS_KEY_ID: "KEY1234567",
      APNS_TEAM_ID: "TEAM123456",
      APNS_KEY_P8: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
    });
    expect(pushRouting.transport).toBe("apns");
  });
});
