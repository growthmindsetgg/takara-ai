// POST /api/auth/challenge {network} -> {nonce, message, recipient}. Contract: docs/workspace-api.md
import { defaultApi, nodeHandler } from "../../lib/workspace.mjs";
export default nodeHandler(defaultApi(), "/api/auth");
