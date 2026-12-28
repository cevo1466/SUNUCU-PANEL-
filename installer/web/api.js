/** Kurulum servisiyle konuşur. Oturumun iki parçasından biri çerezde, biri bu sekmededir. */
const TOKEN = "sp-installer-token";

export class ApiError extends Error {
  constructor(status, data) {
    super(data.error ?? "network");
    this.status = status;
    this.code = data.error ?? "network";
    this.data = data;
  }
}

export const hasSession = () => Boolean(sessionStorage.getItem(TOKEN));
export const forget = () => sessionStorage.removeItem(TOKEN);

export async function call(operation, data = {}, signal) {
  let response;
  try {
    response = await fetch(`/api/${operation}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Installer-Token": sessionStorage.getItem(TOKEN) ?? "" },
      body: JSON.stringify(data),
      credentials: "same-origin",
      signal,
    });
  } catch (cause) {
    throw new ApiError(0, { error: cause.name === "AbortError" ? "aborted" : "network" });
  }
  const body = await response.json().catch(() => ({ error: "network" }));
  if (body.error) {
    if (response.status === 401) forget();
    throw new ApiError(response.status, body);
  }
  return body;
}

export async function login(code) {
  const { csrf } = await call("login", { code });
  sessionStorage.setItem(TOKEN, csrf);
}
