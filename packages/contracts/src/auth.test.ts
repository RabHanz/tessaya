import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AuthTessayaCloudApproveScope,
  AuthOrchestrationOperateScope,
  AuthEnvironmentScopes,
  AuthEnvironmentScope,
  authScopeRequiredResponse,
  AuthGrantScopes,
  AuthStandardClientScopes,
  authScopeResponse,
  AuthSessionState,
  sessionGrantsScope,
} from "./auth.ts";
import { EnvironmentAuthInvalidError } from "./environmentHttp.ts";

const StoredScopes = Schema.fromJsonString(AuthEnvironmentScopes);
const decodeStoredScopes = Schema.decodeUnknownSync(StoredScopes);
const encodeStoredScopes = Schema.encodeSync(StoredScopes);
const decodeGrantScopes = Schema.decodeUnknownSync(AuthGrantScopes);

describe("authorization grants", () => {
  it("decodes legacy review credentials without offering them in new grants", () => {
    const decodeAuthEnvironmentScopes = Schema.decodeSync(AuthEnvironmentScopes);

    expect(decodeAuthEnvironmentScopes(["review:write"])).toEqual(["review:write"]);
    const decodeAuthGrantScopes = Schema.decodeUnknownSync(AuthGrantScopes);

    expect(() => decodeAuthGrantScopes(["review:write"])).toThrow();
    expect(AuthStandardClientScopes).not.toContain("review:write");
  });

  it("never grants the desktop-only hands-host scope to another device", () => {
    const decodeAuthGrantScopes = Schema.decodeUnknownSync(AuthGrantScopes);

    expect(() => decodeAuthGrantScopes(["baton:hands-host"])).toThrow();
    expect(() => decodeAuthGrantScopes(["tessaya:hands-host"])).toThrow();
    expect(decodeAuthGrantScopes(["baton:hands"])).toEqual(["baton:hands"]);
  });

  it("reads a session the next build wrote under the Tessaya scope names, and still writes the old ones", () => {
    const written = JSON.stringify([
      "orchestration:read",
      "tessaya:hands",
      "tessaya:hands-host",
      "tessaya:cloud-approve",
    ]);
    const scopes = decodeStoredScopes(written);

    expect(scopes).toEqual([
      "orchestration:read",
      "baton:hands",
      "baton:hands-host",
      "baton:cloud-approve",
    ]);
    expect(encodeStoredScopes(scopes)).toBe(
      JSON.stringify([
        "orchestration:read",
        "baton:hands",
        "baton:hands-host",
        "baton:cloud-approve",
      ]),
    );
    expect(decodeGrantScopes(["tessaya:memory-sync"])).toEqual(["baton:memory-sync"]);
    expect(() => decodeGrantScopes(["tessaya:memory-sync", "orchestration:read"])).toThrow();
    expect(decodeGrantScopes(["tessaya:announce"])).toEqual(["tessaya:announce"]);
    expect(() => decodeGrantScopes(["tessaya:announce", "orchestration:read"])).toThrow();
  });

  // Keep the pre-granular vocabulary frozen to expose compatibility regressions.
  const oldScopes = Schema.Array(
    Schema.Literals([
      "orchestration:read",
      "orchestration:operate",
      "terminal:operate",
      "review:write",
      "access:read",
      "access:write",
      "relay:read",
      "relay:write",
    ]),
  );

  const decodeOldScopes = Schema.decodeUnknownSync(oldScopes);

  it.each(AuthEnvironmentScope.to.literals)(
    "keeps %s permission errors decodable by old clients",
    (scope) => {
      const response = authScopeRequiredResponse(scope);
      expect(decodeOldScopes([response.requiredScope])).toEqual([response.requiredScope]);
      expect(response.requiredPermission).toBe(scope);
    },
  );

  it("never gives the cloud approval scope to a standard client, or to a session that only holds operate", () => {
    expect(AuthStandardClientScopes).not.toContain(AuthTessayaCloudApproveScope);
    expect(
      sessionGrantsScope(
        { authenticated: true, scopes: [AuthOrchestrationOperateScope] },
        AuthTessayaCloudApproveScope,
      ),
    ).toBe(false);
    expect(
      sessionGrantsScope(
        { authenticated: true, permissions: [...AuthStandardClientScopes] },
        AuthTessayaCloudApproveScope,
      ),
    ).toBe(false);
    expect(
      sessionGrantsScope(
        { authenticated: true, permissions: [AuthTessayaCloudApproveScope] },
        AuthTessayaCloudApproveScope,
      ),
    ).toBe(true);
    expect(authScopeRequiredResponse(AuthTessayaCloudApproveScope)).toEqual({
      requiredScope: AuthOrchestrationOperateScope,
      requiredPermission: AuthTessayaCloudApproveScope,
    });
  });

  it("keeps old clients able to decode grants with new permissions", () => {
    const response = authScopeResponse(AuthStandardClientScopes);
    expect(decodeOldScopes(response.scopes)).toEqual(response.scopes);
    expect(response.permissions).toEqual(AuthStandardClientScopes);
    expect(response.scopes).not.toContain("filesystem:read");
  });

  it("ignores unknown response permissions without falling back to broader scopes", () => {
    const decodeAuthSessionState = Schema.decodeUnknownSync(AuthSessionState);

    const session = decodeAuthSessionState({
      authenticated: true,
      auth: {
        policy: "loopback-browser",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: ["orchestration:operate"],
      permissions: ["future:permission"],
    });
    expect(session.permissions).toEqual([]);
    expect(sessionGrantsScope(session, "orchestration:operate")).toBe(false);
    expect(sessionGrantsScope(session, "settings:write")).toBe(false);
  });

  it.each([
    {
      label: "exact permissions over the legacy presentation",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        permissions: ["filesystem:read"],
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "a permission absent from the legacy presentation",
      session: { authenticated: true, scopes: [], permissions: ["filesystem:read"] },
      scope: "filesystem:read",
      expected: true,
    },

    {
      label: "the parent on a server that predates the split",
      session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "only the exact scope on a server that knows the split",
      session: {
        authenticated: true,
        scopes: ["orchestration:operate"],
        auth: { serverUpdateScope: "environment:maintain" },
      },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "the exact scope regardless of server version",
      session: { authenticated: true, scopes: ["settings:write"], auth: {} },
      scope: "settings:write",
      expected: true,
    },
    {
      label: "nothing for an unauthenticated session",
      session: { authenticated: false, scopes: ["orchestration:operate"], auth: {} },
      scope: "settings:write",
      expected: false,
    },
    {
      label: "no parent for scopes that were never split",
      session: { authenticated: true, scopes: ["orchestration:operate"], auth: {} },
      scope: "access:write",
      expected: false,
    },
  ] as const)("sessionGrantsScope accepts $label", ({ session, scope, expected }) => {
    expect(sessionGrantsScope(session, scope)).toBe(expected);
  });

  it("keeps auth invalid credential failure reasons forward- and backward-compatible", () => {
    const codec = Schema.toCodecJson(EnvironmentAuthInvalidError);
    const expired = new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-1",
    });
    const encoded = Schema.encodeSync(codec)(expired);
    expect(encoded).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });
    expect(Schema.decodeSync(codec)(encoded).credentialFailureReason).toBe("session_expired");
    expect(
      Schema.decodeSync(codec)({
        _tag: "EnvironmentAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId: "trace-old",
      }).credentialFailureReason,
    ).toBeUndefined();
    expect(
      Schema.decodeSync(codec)({
        _tag: "EnvironmentAuthInvalidError",
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "future_reason",
        traceId: "trace-future",
      }).credentialFailureReason,
    ).toBeUndefined();
  });
});
