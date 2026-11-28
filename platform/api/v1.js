// Workspace API router: every /api/v1/* route (vercel.json rewrites them here). Contract: docs/workspace-api.md
import { defaultApi, nodeHandler } from "../lib/workspace.mjs";
export default nodeHandler(defaultApi(), "/api/v1");
