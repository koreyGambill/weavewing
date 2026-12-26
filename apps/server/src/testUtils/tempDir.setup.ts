import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

// macOS hands out temp folders under /var, a link to /private/var. Code that resolves a path
// then answers with the /private form, which a fixture's own unresolved path never equals.
process.env.TMPDIR = NodeFS.realpathSync(NodeOS.tmpdir());
