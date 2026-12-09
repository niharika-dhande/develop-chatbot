// Vercel entry: re-export from api/[[...route]].ts in this app (see docs/CONTRACT.md → Deploy).
// Set the function's maxDuration high enough for a streamed answer (e.g. 60 s).
import { handle } from "hono/vercel";
import { app } from "./app";

export const GET = handle(app);
export const POST = handle(app);
export const OPTIONS = handle(app);
