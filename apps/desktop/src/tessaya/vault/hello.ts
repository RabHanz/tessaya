/* oxlint-disable t3code/no-global-process-runtime -- Baton file predating the rule (D82) */
// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics globalTimers:off
/**
 * Windows Hello as a consent gate (D151, VAULT.md section 3): UserConsentVerifier through PowerShell, which Electron can't
 * reach. PowerShell takes seconds to start, so `warmHello` starts a helper that waits on stdin. Given a window handle the
 * prompt is owned by it (IUserConsentVerifierInterop) and opens in front; closing stdin cancels a prompt that is up.
 */
import * as NodeChildProcess from "node:child_process";

const SCRIPT = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
$as = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$check = $as.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()))
$check.Wait()
$ask = $as.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerificationResult])
$in = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$line = $in.ReadLine()
if ($null -eq $line) { exit }
if ([string]$check.Result -ne 'Available') { Write-Output $check.Result; exit }
$window, $message = $line.Split([char]9, 2)
$op = $null
if ([long]$window -ne 0) {
  try {
    Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
public interface IUserConsentVerifierInterop {
  [return: MarshalAs(UnmanagedType.IInspectable)]
  object RequestVerificationForWindowAsync(IntPtr appWindow, [MarshalAs(UnmanagedType.HString)] string message, [In] ref Guid riid);
}
public static class HelloForWindow {
  public static object Ask(object factory, long window, string message, Guid riid) {
    return ((IUserConsentVerifierInterop)factory).RequestVerificationForWindowAsync(new IntPtr(window), message, ref riid);
  }
}
'@
    $factory = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeMarshal]::GetActivationFactory([Windows.Security.Credentials.UI.UserConsentVerifier])
    $riid = $ask.GetParameters()[0].ParameterType.GUID
    $op = [HelloForWindow]::Ask($factory, [long]$window, $message, $riid)
  } catch { $op = $null }
}
if ($null -eq $op) { $op = [Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($message) }
$t = $ask.Invoke($null, @($op))
$cancel = $in.ReadLineAsync()
$null = [System.Threading.Tasks.Task]::WaitAny([System.Threading.Tasks.Task[]]@($t, $cancel))
if (-not $t.IsCompleted) { $op.Cancel(); exit }
Write-Output $t.Result
`;
const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

export type HelloResult = "verified" | "declined" | "unavailable";

export const parseHello = (output: string): HelloResult => {
  const word = output.trim().split(/\s+/).pop() ?? "";
  if (word === "Verified") return "verified";
  return /^(DeviceNotPresent|NotConfiguredForUser|DisabledByPolicy|DeviceBusy)$/.test(word)
    ? "unavailable"
    : "declined";
};

interface Helper {
  /** Sends the prompt's message (and the window it belongs to, a native handle); the helper answers once and exits. */
  readonly ask: (message: string, owner?: string) => void;
  /** Takes a prompt that is up down again. */
  readonly cancel: () => void;
  readonly output: Promise<string>;
  readonly stop: () => void;
}

const spawnHelper = (): Helper => {
  const child = NodeChildProcess.spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", ENCODED],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  // a helper already gone (killed, or answered) must not take the app down with a broken pipe
  child.stdin.on("error", () => undefined);
  const output = new Promise<string>((resolve) => {
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("close", () => resolve(out));
    child.on("error", () => resolve(""));
  });
  return {
    ask: (message, owner = "0") =>
      void child.stdin.write(`${owner}\t${message.replace(/[\r\n\t]+/g, " ")}\n`),
    cancel: () => {
      child.stdin.end();
      // shortcut: a helper that ignores the cancel is killed, which may leave the prompt up until Windows drops it
      setTimeout(() => child.kill(), 3_000).unref();
    },
    output,
    stop: () => void child.kill(),
  };
};

/** One waiting helper at most; it is used by the next ask, and nothing starts another until `warm` is called again. */
export const createHello = (platform: string, spawn: () => Helper = spawnHelper) => {
  let waiting: Helper | null = null;
  let asking: Helper | null = null;
  return {
    warm: () => {
      if (platform === "win32" && waiting === null) waiting = spawn();
    },
    cool: () => {
      waiting?.stop();
      waiting = null;
    },
    /** The verifier's raw answer (`parseHello` reads it); `owner`, the native handle of the window it is for. */
    ask: async (message: string, owner?: string): Promise<string> => {
      const helper = waiting ?? spawn();
      waiting = null;
      asking = helper;
      helper.ask(message, owner);
      const timer = setTimeout(helper.stop, 60_000);
      try {
        return await helper.output;
      } finally {
        clearTimeout(timer);
        if (asking === helper) asking = null;
      }
    },
    /** Takes down the prompt that is up, if any: he got in another way. */
    cancel: () => {
      asking?.cancel();
      asking = null;
    },
  };
};

const shared = createHello(process.platform);
/** Starts a helper now, so the next Windows Hello prompt appears without PowerShell's start-up. */
export const warmHello = shared.warm;
/** Stops a waiting helper nobody will use. */
export const coolHello = shared.cool;
export const askHello = shared.ask;
export const cancelHello = shared.cancel;

export const windowsHello = (
  message: string,
  platform: string = process.platform,
  run: (message: string) => Promise<string> = (m) => shared.ask(m),
): Promise<HelloResult> =>
  platform === "win32" ? run(message).then(parseHello) : Promise.resolve("unavailable");
