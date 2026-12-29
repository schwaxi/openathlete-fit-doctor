// Zugriff auf die OpenAthlete-API – genauso wie die Web-App:
// Anmeldung mit E-Mail/Passwort (/auth/login), Bearer-Token, /auth/refresh-token.

export function createOA(apiUrl) {
  const API = String(apiUrl || "http://api:3000").replace(/\/+$/, "");

  async function request(method, urlPath, { token, body, raw } = {}) {
    const headers = { Accept: "application/json" };
    let payload;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API + urlPath, { method, headers, body: payload });
    if (raw) {
      if (res.ok) return { status: res.status, ok: true, buffer: Buffer.from(await res.arrayBuffer()) };
      const text = await res.text().catch(() => "");
      return { status: res.status, ok: false, data: text ? { message: text.slice(0, 300) } : null };
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text.slice(0, 300) };
    }
    return { status: res.status, ok: res.ok, data };
  }

  return { API, request };
}

export function apiError(r) {
  const msg = (r.data && (r.data.message || r.data.error)) || `OpenAthlete antwortete mit Status ${r.status}`;
  return Array.isArray(msg) ? msg.join(", ") : String(msg);
}