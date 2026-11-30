import { randomUUID } from "node:crypto";
import {
  InvalidRequestError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { loginWithCredentials } from "../session.js";

/**
 * In-memory OAuth provider: ChatGPT (and others) authorize via Timesheet email/password login page.
 */
export class TimesheetAuthProvider {
  constructor({ publicBaseUrl }) {
    this.publicBaseUrl = publicBaseUrl.replace(/\/$/, "");
    this.clients = new Map();
    this.pending = new Map(); // pendingId -> { client, params }
    this.codes = new Map(); // code -> { client, params, user }
    this.tokens = new Map(); // accessToken -> tokenData + user
    this.refreshTokens = new Map(); // refresh -> accessToken

    // Static public client for ChatGPT "User-Defined OAuth Client" fallback.
    this.clients.set("chatgpt-timesheet", {
      client_id: "chatgpt-timesheet",
      client_name: "ChatGPT",
      redirect_uris: [
        "https://chatgpt.com/connector_platform_oauth_redirect",
        "https://chatgpt.com/connector/oauth/callback",
        "https://chat.openai.com/connector_platform_oauth_redirect",
      ],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    });

    this.clientsStore = {
      getClient: async (clientId) => this.clients.get(clientId),
      registerClient: async (clientMetadata) => {
        const clientId = clientMetadata.client_id || randomUUID();
        const record = {
          ...clientMetadata,
          client_id: clientId,
          client_id_issued_at: Math.floor(Date.now() / 1000),
        };
        this.clients.set(clientId, record);
        return record;
      },
    };
  }

  async authorize(client, params, res) {
    const allowed =
      client.redirect_uris?.includes(params.redirectUri) ||
      // ChatGPT uses per-connection callback IDs when issuer identification is off.
      /^https:\/\/(chatgpt\.com|chat\.openai\.com)\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(
        params.redirectUri || "",
      );
    if (!allowed) {
      throw new InvalidRequestError("Unregistered redirect_uri");
    }
    if (
      params.redirectUri &&
      !client.redirect_uris?.includes(params.redirectUri)
    ) {
      client.redirect_uris = [
        ...(client.redirect_uris || []),
        params.redirectUri,
      ];
      this.clients.set(client.client_id, client);
    }
    const pendingId = randomUUID();
    this.pending.set(pendingId, { client, params });
    const loginUrl = new URL("/login", this.publicBaseUrl);
    loginUrl.searchParams.set("pending", pendingId);
    res.redirect(loginUrl.toString());
  }

  /**
   * Complete authorize after Timesheet login form succeeds.
   */
  async completeLogin(pendingId, { email, password }) {
    const pending = this.pending.get(pendingId);
    if (!pending) {
      throw new Error("Login session expired. Start again from ChatGPT.");
    }

    const user = await loginWithCredentials({ email, password });
    this.pending.delete(pendingId);

    const code = randomUUID();
    this.codes.set(code, {
      client: pending.client,
      params: pending.params,
      user,
    });

    const targetUrl = new URL(pending.params.redirectUri);
    targetUrl.searchParams.set("code", code);
    if (pending.params.state !== undefined) {
      targetUrl.searchParams.set("state", pending.params.state);
    }
    return targetUrl.toString();
  }

  getPending(pendingId) {
    return this.pending.get(pendingId) || null;
  }

  async challengeForAuthorizationCode(client, authorizationCode) {
    const codeData = this.codes.get(authorizationCode);
    if (!codeData) throw new Error("Invalid authorization code");
    return codeData.params.codeChallenge;
  }

  async exchangeAuthorizationCode(client, authorizationCode) {
    const codeData = this.codes.get(authorizationCode);
    if (!codeData) throw new Error("Invalid authorization code");
    if (codeData.client.client_id !== client.client_id) {
      throw new Error("Authorization code was not issued to this client");
    }

    this.codes.delete(authorizationCode);

    const accessToken = randomUUID();
    const refreshToken = randomUUID();
    const expiresAt = Date.now() + 8 * 60 * 60 * 1000; // 8 hours
    const scopes = codeData.params.scopes || ["mcp:tools"];

    const tokenData = {
      token: accessToken,
      clientId: client.client_id,
      scopes,
      expiresAt,
      resource: codeData.params.resource,
      type: "access",
      user: codeData.user,
      refreshToken,
    };
    this.tokens.set(accessToken, tokenData);
    this.refreshTokens.set(refreshToken, accessToken);

    return {
      access_token: accessToken,
      token_type: "bearer",
      expires_in: Math.floor((expiresAt - Date.now()) / 1000),
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  async exchangeRefreshToken(client, refreshToken, scopes) {
    const accessToken = this.refreshTokens.get(refreshToken);
    if (!accessToken) throw new Error("Invalid refresh token");
    const old = this.tokens.get(accessToken);
    if (!old || old.clientId !== client.client_id) {
      throw new Error("Invalid refresh token");
    }

    this.tokens.delete(accessToken);
    this.refreshTokens.delete(refreshToken);

    const newAccess = randomUUID();
    const newRefresh = randomUUID();
    const expiresAt = Date.now() + 8 * 60 * 60 * 1000;
    const nextScopes = scopes?.length ? scopes : old.scopes;

    this.tokens.set(newAccess, {
      ...old,
      token: newAccess,
      scopes: nextScopes,
      expiresAt,
      refreshToken: newRefresh,
    });
    this.refreshTokens.set(newRefresh, newAccess);

    return {
      access_token: newAccess,
      token_type: "bearer",
      expires_in: Math.floor((expiresAt - Date.now()) / 1000),
      refresh_token: newRefresh,
      scope: nextScopes.join(" "),
    };
  }

  async verifyAccessToken(token) {
    const tokenData = this.tokens.get(token);
    if (!tokenData || !tokenData.expiresAt || tokenData.expiresAt < Date.now()) {
      throw new InvalidTokenError("Invalid or expired token");
    }
    return {
      token,
      clientId: tokenData.clientId,
      scopes: tokenData.scopes,
      expiresAt: Math.floor(tokenData.expiresAt / 1000),
      resource: tokenData.resource,
      extra: { user: tokenData.user },
    };
  }

  async revokeToken(_client, request) {
    const token = request.token;
    if (this.refreshTokens.has(token)) {
      const access = this.refreshTokens.get(token);
      this.refreshTokens.delete(token);
      if (access) this.tokens.delete(access);
      return;
    }
    const data = this.tokens.get(token);
    if (data?.refreshToken) this.refreshTokens.delete(data.refreshToken);
    this.tokens.delete(token);
  }

  getUserForToken(token) {
    return this.tokens.get(token)?.user || null;
  }
}
