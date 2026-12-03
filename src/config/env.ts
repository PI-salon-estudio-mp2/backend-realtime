import dotenv from "dotenv";

dotenv.config();

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Falta la variable de entorno ${name}`);
  }
  return value;
}

/** «a, b,,c» → ["a", "b", "c"] (STUN_URLS y TURN_URLS). */
function lista(valor: string | undefined): string[] {
  return (valor ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export const env = {
  port: Number(process.env.PORT) || 4000,
  nodeEnv: process.env.NODE_ENV ?? "development",
  corsOrigins: (process.env.CORS_ORIGINS ?? "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  // TS-03 · Servidores ICE para WebRTC. Se entregan al navegador con el evento rtc:config; las
  // credenciales del TURN (expressturn.com) solo existen aquí y en Render, nunca en el repositorio.
  ice: {
    stunUrls: lista(process.env.STUN_URLS ?? "stun:stun.l.google.com:19302"),
    turnUrls: lista(process.env.TURN_URLS),
    turnUsername: process.env.TURN_USERNAME ?? "",
    turnCredential: process.env.TURN_CREDENTIAL ?? "",
  },
  // Las mismas credenciales de backend-api (cuenta de servicio de Firebase).
  firebase: {
    projectId: required("FIREBASE_PROJECT_ID"),
    clientEmail: required("FIREBASE_CLIENT_EMAIL"),
    privateKey: required("FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n"),
  },
};