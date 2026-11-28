// POST /api/auth/verify {network, accountId, publicKey, signature, nonce} -> {token, accountId, network, memberships}
import { defaultApi, nodeHandler } from "../../lib/workspace.mjs";
export default nodeHandler(defaultApi(), "/api/auth");
