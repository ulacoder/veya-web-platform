// Vercel entry point. vercel.json sends every /api/* request here; the same app runs in Docker from server/index.ts.
import { appFromEnvironment } from "../server/config.js";

export default appFromEnvironment();
