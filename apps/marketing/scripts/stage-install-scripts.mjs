import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const marketingDir = NodePath.dirname(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)));
const repoRoot = NodePath.dirname(NodePath.dirname(marketingDir));
const publicDir = NodePath.join(marketingDir, "public");
const sourceScript = NodePath.join(repoRoot, "scripts", "install-macos.sh");
const destScript = NodePath.join(publicDir, "install-macos.sh");

NodeFS.mkdirSync(publicDir, { recursive: true });
if (NodeFS.existsSync(sourceScript)) {
  NodeFS.copyFileSync(sourceScript, destScript);
}
