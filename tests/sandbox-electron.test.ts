import electron from "electron";
import { sandboxTests } from "./_sandbox.ts";

// outside Electron, the package gives the path of its program: what the app runs recipes with
sandboxTests(electron as unknown as string);
