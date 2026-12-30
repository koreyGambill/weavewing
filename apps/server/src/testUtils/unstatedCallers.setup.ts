import { unstatedCallers } from "../profiles/unstatedCallers.ts";

// A test's own calls count as the user's, so only work it leaves running must say whom it is for.
unstatedCallers.alwaysFail = true;
