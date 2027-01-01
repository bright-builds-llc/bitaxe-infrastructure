import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const revision = "4e83500b3183c152a36261df066cd82e71659b14";
const root = fileURLToPath(new URL("../../../", import.meta.url));
/** Load the exact collector revision without depending on the sibling worktree. */
export async function loadPin(dest) {
    for (const name of ["history.mjs", "ordinary.mjs"]) {
        writeFileSync(
            join(dest, name),
            execFileSync("git", [
                "-C",
                join(root, "../hydrapool-p1-port"),
                "show",
                revision + ":scripts/stats/" + name,
            ]),
            { mode: 0o600, flag: "wx" },
        );
    }
    const ordinary = await import(pathToFileURL(join(dest, "ordinary.mjs")));
    const { openOrdinaryHistory } = await import(pathToFileURL(join(dest, "history.mjs")));
    return { ordinary, openOrdinaryHistory };
}
