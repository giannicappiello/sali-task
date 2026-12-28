import process from "node:process";

export async function postMyPharma(path, body, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(`https://api.mypharma.it${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error("Connessione a MyPharma non riuscita.");
  }
  if (!response.ok) throw new Error(`MyPharma ha risposto con HTTP ${response.status}.`);
  try {
    return await response.json();
  } catch {
    throw new Error("Risposta MyPharma non valida.");
  }
}

export async function loginMyPharma(env = process.env, fetchImpl = globalThis.fetch) {
  const user = env.MYPHARMA_USERNAME?.trim();
  const password = env.MYPHARMA_PASSWORD;
  if (!user || !password) throw new Error("Credenziali MyPharma non configurate.");
  const login = await postMyPharma("/user/logIn", { user, password }, fetchImpl);
  if (typeof login?.token !== "string" || !login.token.trim()) {
    throw new Error("Autenticazione MyPharma non riuscita.");
  }
  return login.token;
}
