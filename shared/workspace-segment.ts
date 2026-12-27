const base64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

/** A workspace's id as Paseo writes it in an address (`encodeWorkspaceIdForPathSegment`): as it is when URL-safe, else `b64_` and its base64url. */
export const workspaceSegment = (id: string): string => /^[A-Za-z0-9._~-]+$/.test(id) ? id : `b64_${base64Url(id)}`;
