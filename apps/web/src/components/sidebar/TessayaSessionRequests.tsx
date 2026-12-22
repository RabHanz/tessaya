/**
 * Answers Tessaya's own window (its Sessions tab and the voice core) from this window: open a thread, type to a
 * pane, the session catalog, and "show live sessions". Renders nothing; it was part of the Projects block, which
 * the one-list decision (P5) removed.
 */
import { batonDesktopBridge, type EnvironmentId, type ThreadId } from "@t3tools/tessaya-contracts";
import { answerCatalogRequest } from "@t3tools/tessaya-shared/catalogRequests";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { waitForThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";

/** The section can render twice; one answers Tessaya's window. */
let sessionListenerClaimed = false;

export function TessayaSessionRequests(props: {
  readonly environmentIds: readonly EnvironmentId[];
  readonly resolveEnvironmentLabel: (environmentId: EnvironmentId) => string | null;
  readonly onOpenThreadById: (environmentId: EnvironmentId, threadId: string) => void;
  readonly onShowLive: () => void;
}): null {
  const sendToPane = useAtomCommand(tessayaWorkSessions.herdrSend, { reportFailure: false });
  const catalogList = useAtomCommand(tessayaWorkSessions.sessionsList, { reportFailure: false });
  const catalogResume = useAtomCommand(tessayaWorkSessions.sessionsResume, {
    reportFailure: false,
  });
  const catalogReattach = useAtomCommand(tessayaWorkSessions.sessionsReattach, {
    reportFailure: false,
  });
  const catalogCreate = useAtomCommand(tessayaWorkSessions.sessionsCreate, {
    reportFailure: false,
  });
  const catalogAutoResume = useAtomCommand(tessayaWorkSessions.sessionsAutoResume, {
    reportFailure: false,
  });
  const catalogCleanup = useAtomCommand(tessayaWorkSessions.sessionsCleanup, {
    reportFailure: false,
  });
  const catalogFolders = useAtomCommand(tessayaWorkSessions.sessionsFolders, {
    reportFailure: false,
  });
  const catalogWaiting = useAtomCommand(tessayaWorkSessions.sessionsWaiting, {
    reportFailure: false,
  });
  const localEnvironmentId = usePrimaryEnvironmentId();
  const catalogDeps = useRef({
    localEnvironmentId: localEnvironmentId as string | null,
    commands: {
      list: catalogList,
      resume: catalogResume,
      reattach: catalogReattach,
      create: catalogCreate,
      folders: catalogFolders,
      cleanup: catalogCleanup,
      autoResume: catalogAutoResume,
      waiting: catalogWaiting,
    },
    environmentIds: props.environmentIds as ReadonlyArray<string>,
    label: (id: string) => props.resolveEnvironmentLabel(id as EnvironmentId) ?? id,
  });
  const navigate = useNavigate();
  const answerWindow = useRef({
    navigate,
    open: props.onOpenThreadById,
    send: sendToPane,
    showLive: props.onShowLive,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the shell's handler on the latest callbacks
  useEffect(() => {
    answerWindow.current = {
      navigate,
      open: props.onOpenThreadById,
      send: sendToPane,
      showLive: props.onShowLive,
    };
    catalogDeps.current = {
      localEnvironmentId: localEnvironmentId as string | null,
      commands: {
        list: catalogList,
        resume: catalogResume,
        reattach: catalogReattach,
        create: catalogCreate,
        folders: catalogFolders,
        cleanup: catalogCleanup,
        autoResume: catalogAutoResume,
        waiting: catalogWaiting,
      },
      environmentIds: props.environmentIds as ReadonlyArray<string>,
      label: (id: string) => props.resolveEnvironmentLabel(id as EnvironmentId) ?? id,
    };
  });
  // Baton's window asks this sidebar to open a thread or type to a pane: the same handlers a click uses.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the desktop shell outside React
  useEffect(() => {
    const subscribe = batonDesktopBridge()?.onBatonSessionRequest;
    if (subscribe === undefined || sessionListenerClaimed) return;
    sessionListenerClaimed = true;
    const unsubscribe = subscribe(async (request) => {
      const catalog = await answerCatalogRequest(request, catalogDeps.current as never);
      if (catalog !== null) return catalog;
      if (request.kind === "navigate") {
        // Tessaya's search opens one of T3's own pages; only those, never an outside address.
        if (!/^\/(settings|tessaya)\/[a-z-]+$/.test(request.path))
          return { ok: false, detail: "Not a T3 page." };
        void answerWindow.current.navigate({ to: request.path as never });
        return { ok: true, detail: "Opened." };
      }
      if (request.kind !== "open" && request.kind !== "send" && request.kind !== "showLive")
        return { ok: false, detail: "Not understood." };
      if (request.kind === "open") {
        // An imported thread reaches the client a moment after the server made it: open it only once it is there.
        const known = await waitForThreadShell(
          scopeThreadRef(request.environmentId as EnvironmentId, request.threadId as ThreadId),
          20_000,
        );
        if (!known)
          return {
            ok: false,
            detail: "The conversation was imported but T3 does not show it yet. Try Open again.",
          };
        answerWindow.current.open(request.environmentId as EnvironmentId, request.threadId);
        return { ok: true, detail: "Opened." };
      }
      if (request.kind === "showLive") {
        answerWindow.current.showLive();
        return { ok: true, detail: "Showing live sessions." };
      }
      // A pane waiting on a question gets nothing typed: its server queues the message until the question is answered.
      const result = await answerWindow.current.send({
        environmentId: request.environmentId as EnvironmentId,
        input: { pane: request.pane, text: request.text },
      });
      return result._tag === "Success" && result.value.delivered
        ? { ok: true, detail: "Sent." }
        : { ok: false, detail: result._tag === "Success" ? result.value.detail : "Not sent." };
    });
    return () => {
      unsubscribe();
      sessionListenerClaimed = false;
    };
  }, []);
  return null;
}
