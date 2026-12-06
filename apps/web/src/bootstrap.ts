import { showBootError, watchBoot } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";
import { isTessayaGuest } from "./tessayaGuestFlag";

handleChunkLoadErrors();

// Safari has no Symbol.dispose, so a lowered `using` finds no disposer there and throws.
for (const name of ["dispose", "asyncDispose"] as const) {
  if (!(name in Symbol)) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = watchBoot(
  () => (isTessayaGuest() ? import("./tessayaGuest") : import("./main")),
  (error) => {
    if (!chunkLoadState.reloadScheduled) showBootError(error);
  },
);
