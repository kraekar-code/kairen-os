import { createVeqiService } from "./app";
import { serve } from "./node";

/** Veqi's service entry point: `npm run veqi:build`, then `node dist-veqi/server.mjs` (PORT, default 8080). */
const port = Number.parseInt(process.env.PORT ?? "", 10) || 8080;
serve(createVeqiService(process.env), { port, publicUrl: process.env.VEQI_PUBLIC_URL?.trim() || undefined });
