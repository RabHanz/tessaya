// @effect-diagnostics nodeBuiltinImport:off
/**
 * Her overlay windows follow him onto every virtual desktop: setVisibleOnAllWorkspaces on macOS and Linux, the
 * tool-window style on Windows. Her character can instead stay on one desktop ("here", or desktop N on Windows): pinned,
 * it drops the tool-window style and WS_EX_NOACTIVATE keeps it off the taskbar and Alt-Tab. The pill and pointer follow.
 */
import * as NodeChildProcess from "node:child_process";
import type { JsExternal } from "ffi-rs";

const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80n;

export interface ExStyleApi {
  readonly get: (hwnd: bigint) => bigint;
  readonly set: (hwnd: bigint, style: bigint) => void;
}

/** Windows' virtual desktops, each named by its id (the GUID's 16 bytes as hex). */
export interface VirtualDesktops {
  /** Every desktop, in his order (Task View's, left to right). */
  readonly ids: () => Promise<ReadonlyArray<string>>;
  /** The desktop a window of ours is on; null when the shell can't say. */
  readonly of: (hwnd: bigint) => string | null;
  /** Moves a window of ours (only ours: the documented API refuses another process's) to that desktop. */
  readonly move: (hwnd: bigint, id: string) => boolean;
}

interface Pinnable {
  readonly getNativeWindowHandle: () => Buffer;
  readonly isDestroyed: () => boolean;
  readonly isVisible: () => boolean;
  readonly hide: () => void;
  readonly showInactive: () => void;
  readonly setVisibleOnAllWorkspaces: (
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean },
  ) => void;
}

interface Character extends Pinnable {
  readonly on: (event: "show", listener: () => void) => unknown;
}

type DesktopCalls = Omit<VirtualDesktops, "ids">;
let api: Promise<ExStyleApi & { readonly desktops: () => DesktopCalls }> | undefined;
const windowsApi = () =>
  (api ??= import("ffi-rs").then(({ DataType: T, load, open, restorePointer }) => {
    for (const library of ["user32", "kernel32", "ole32"])
      open({ library: `tessaya-${library}`, path: `${library}.dll` });
    const call = (
      library: string,
      funcName: string,
      retType: (typeof T)[keyof typeof T],
      paramsType: Array<(typeof T)[keyof typeof T]>,
      paramsValue: Array<unknown>,
    ): unknown =>
      load({ library: `tessaya-${library}`, funcName, retType, paramsType, paramsValue });
    const B = T.BigInt;
    // COM only once he first pins her, so the every-desktop path at start-up stays as it was
    let desktops: DesktopCalls | undefined;
    // ffi-rs calls named exports only: memory is ours from LocalAlloc, and a COM method is called through
    // CallWindowProcW, which on x64 just calls the pointer with the next four arguments.
    const com = (): DesktopCalls => {
      const alloc = (n: number) =>
        BigInt(call("kernel32", "LocalAlloc", B, [T.U32, T.U64], [0x40, n]) as bigint);
      const write = (to: bigint, bytes: Buffer) =>
        call("kernel32", "RtlMoveMemory", T.Void, [B, T.U8Array, T.U64], [to, bytes, bytes.length]);
      const scratch = alloc(8);
      const read64 = (from: bigint): bigint => {
        call("kernel32", "RtlMoveMemory", T.Void, [B, B, T.U64], [scratch, from, 8]);
        const at = call("kernel32", "LocalLock", T.External, [B], [scratch]) as JsExternal;
        const [value] = restorePointer({
          retType: [T.BigInt],
          paramsValue: [at],
        }) as Array<unknown>;
        return BigInt(value as bigint);
      };
      const read16 = (from: bigint) => {
        const bytes = Buffer.alloc(16);
        bytes.writeBigUInt64LE(BigInt.asUintN(64, read64(from)), 0);
        bytes.writeBigUInt64LE(BigInt.asUintN(64, read64(from + 8n)), 8);
        return bytes.toString("hex");
      };
      call("ole32", "CoInitializeEx", T.I32, [B, T.U32], [0n, 2]);
      const clsid = alloc(16);
      const iid = alloc(16);
      const out = alloc(16);
      write(clsid, guidBytes("AA509086-5CA9-4C25-8F95-589D3C07B48A"));
      write(iid, guidBytes("A5CD92FF-29BE-454C-8D04-D82879FB3F1B"));
      const made = call(
        "ole32",
        "CoCreateInstance",
        T.I32,
        [B, B, T.U32, B, B],
        [clsid, 0n, 0x17, iid, out],
      );
      const manager = made === 0 ? read64(out) : 0n;
      // IVirtualDesktopManager: IUnknown's three, IsWindowOnCurrentVirtualDesktop, GetWindowDesktopId, MoveWindowToDesktop
      const method = (index: number, hwnd: bigint): boolean =>
        manager !== 0n &&
        BigInt.asUintN(
          32,
          BigInt(
            call(
              "user32",
              "CallWindowProcW",
              B,
              [B, B, T.U32, B, B],
              [read64(read64(manager) + BigInt(8 * index)), manager, Number(hwnd), out, 0n],
            ) as bigint,
          ),
        ) === 0n;
      return {
        of: (hwnd) => (method(4, hwnd) ? read16(out) : null),
        move: (hwnd, id) => (write(out, Buffer.from(id, "hex")), method(5, hwnd)),
      };
    };
    return {
      get: (hwnd: bigint) =>
        BigInt(call("user32", "GetWindowLongPtrW", B, [B, T.I32], [hwnd, GWL_EXSTYLE]) as bigint),
      set: (hwnd: bigint, style: bigint) =>
        void call("user32", "SetWindowLongPtrW", B, [B, T.I32, B], [hwnd, GWL_EXSTYLE, style]),
      desktops: () => (desktops ??= com()),
    };
  }));
const exStyleApi = (): Promise<ExStyleApi> => windowsApi();
const virtualDesktops = (): Promise<VirtualDesktops> =>
  windowsApi().then((w) => ({
    ids: registryDesktops,
    of: (hwnd) => w.desktops().of(hwnd),
    move: (hwnd, id) => w.desktops().move(hwnd, id),
  }));

const guidBytes = (text: string): Buffer => {
  const hex = text.replace(/[{}-]/g, "");
  const bytes = Buffer.alloc(16);
  bytes.writeUInt32LE(parseInt(hex.slice(0, 8), 16), 0);
  bytes.writeUInt16LE(parseInt(hex.slice(8, 12), 16), 4);
  bytes.writeUInt16LE(parseInt(hex.slice(12, 16), 16), 6);
  Buffer.from(hex.slice(16), "hex").copy(bytes, 8);
  return bytes;
};

/**
 * shortcut: the desktop list is Explorer's own registry value, which is undocumented (the documented API cannot list
 * desktops; the internal one changes per build). Read on Windows 10 and 11 to 25H2; if it ever moves, "desktop N" finds
 * nothing and she stays where she is, while "here" and "follow" keep working.
 */
export const parseDesktopIds = (regOutput: string): ReadonlyArray<string> => {
  const hex = /VirtualDesktopIDs\s+REG_BINARY\s+([0-9A-Fa-f]*)/.exec(regOutput)?.[1] ?? "";
  return Array.from({ length: Math.floor(hex.length / 32) }, (_, i) =>
    hex.slice(i * 32, i * 32 + 32).toLowerCase(),
  );
};
const registryDesktops = (): Promise<ReadonlyArray<string>> =>
  new Promise((resolve) =>
    NodeChildProcess.execFile(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops",
        "/v",
        "VirtualDesktopIDs",
      ],
      { timeout: 4_000, windowsHide: true },
      (error, stdout) => resolve(error === null ? parseDesktopIds(stdout) : []),
    ),
  );

const handleOf = (buffer: Buffer): bigint =>
  buffer.length === 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE());

/** Sets or clears the tool-window style; the shell reads it when a window shows, so one already up is shown again. */
const setToolWindow = (styles: ExStyleApi, win: Pinnable, hwnd: bigint, on: boolean) => {
  const style = styles.get(hwnd);
  if (((style & WS_EX_TOOLWINDOW) !== 0n) === on) return;
  const shown = win.isVisible();
  if (shown) win.hide();
  styles.set(hwnd, on ? style | WS_EX_TOOLWINDOW : style & ~WS_EX_TOOLWINDOW);
  if (shown) win.showInactive();
};

/**
 * Resolves once the window is on every desktop; never throws. macOS and Linux take the workspaces setting (a no-op on
 * Windows); only Windows has user32, so elsewhere the style step finds no library and changes nothing.
 */
export const onEveryDesktop = async (
  win: Pinnable,
  load: () => Promise<ExStyleApi> = exStyleApi,
): Promise<void> => {
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const styles = await load().catch(() => null);
  if (styles === null || win.isDestroyed()) return;
  setToolWindow(styles, win, handleOf(win.getNativeWindowHandle()), true);
};

/** Where her character stands: with him on every desktop, pinned to the one she is on, or on desktop N (from 1). */
export type CharacterPlace = "follow" | "here" | `${number}`;
export const parseCharacterPlace = (value: unknown): CharacterPlace =>
  value === "here" || (typeof value === "string" && /^[1-9]\d?$/.test(value))
    ? (value as CharacterPlace)
    : "follow";

export interface PlaceSeam {
  readonly load: () => Promise<ExStyleApi>;
  readonly desktops: () => Promise<VirtualDesktops>;
}
const NATIVE: PlaceSeam = { load: exStyleApi, desktops: virtualDesktops };

let place: CharacterPlace = "follow";
let listed: ReadonlyArray<string> = [];
const characters = new Set<Character>();

/** The place now, and how many desktops Windows last listed (0 elsewhere): the Settings row and her menu read these. */
export const characterPlace = (): CharacterPlace => place;
export const knownDesktops = (): number => listed.length;

/** Lists the desktops again (a spawn of reg.exe), kept for each show of her windows; [] where there is no list. */
export const refreshDesktops = async (seam: PlaceSeam = NATIVE): Promise<number> => {
  const desktops = await seam.desktops().catch(() => null);
  listed = (await desktops?.ids().catch(() => [])) ?? [];
  return listed.length;
};

const pinned = async (win: Character, to: CharacterPlace, seam: PlaceSeam): Promise<void> => {
  if (win.isDestroyed()) return void characters.delete(win);
  if (to === "follow" || to === "here") await onEveryDesktop(win, seam.load);
  if (to === "follow") return;
  // after following, unpinning lands her on the desktop he is on
  win.setVisibleOnAllWorkspaces(false);
  const styles = await seam.load().catch(() => null);
  if (styles === null || win.isDestroyed()) return;
  const hwnd = handleOf(win.getNativeWindowHandle());
  setToolWindow(styles, win, hwnd, false);
  const id = listed[Number(to) - 1];
  if (to === "here" || id === undefined) return;
  const desktops = await seam.desktops().catch(() => null);
  // a hidden window is on no desktop yet; the show listener sends it once it is up
  if (desktops !== null && win.isVisible() && desktops.of(hwnd) !== id) desktops.move(hwnd, id);
};

/** One of her character's windows: placed where she is now, and again each time it shows. */
export const placeCharacter = async (win: Character, seam: PlaceSeam = NATIVE): Promise<void> => {
  if (!characters.has(win)) {
    characters.add(win);
    win.on("show", () => {
      if (place !== "follow" && place !== "here") void pinned(win, place, seam);
    });
  }
  await pinned(win, place, seam);
};

/**
 * Moves every window of her character and returns the place to save: "here" comes back as its desktop's number when
 * Windows can name it, so a restart puts her back on that desktop; elsewhere "here" is the space she opens on.
 */
export const setCharacterPlace = async (
  next: CharacterPlace,
  seam: PlaceSeam = NATIVE,
): Promise<CharacterPlace> => {
  place = next;
  if (next !== "follow") await refreshDesktops(seam);
  await Promise.all([...characters].map((win) => pinned(win, next, seam)));
  if (next !== "here") return next;
  const desktops = await seam.desktops().catch(() => null);
  const win = [...characters].find((w) => !w.isDestroyed() && w.isVisible());
  const on =
    win === undefined || desktops === null
      ? null
      : desktops.of(handleOf(win.getNativeWindowHandle()));
  const index = on === null ? -1 : listed.indexOf(on);
  if (index >= 0) place = `${index + 1}`;
  return place;
};

/** Test-only reset of the module state. */
export const resetCharacterPlace = () => {
  place = "follow";
  listed = [];
  characters.clear();
};
