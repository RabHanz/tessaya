/**
 * Tessaya › Memories, beside Recently forgotten: what she remembers, searchable, each named for whose it is. Forget sends
 * one into the bin (Undo brings it back); the server decides what this caller sees.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type ListedMemory,
  MEMORY_LIST_COPY,
  type NamedPersona,
  memoryRow,
} from "@t3tools/client-runtime/tessaya-memory-list";
import { useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function MemoriesSection({
  environmentId,
  onChanged,
}: {
  readonly environmentId: EnvironmentId;
  /** The bin beside this list changed. */
  readonly onChanged: () => void;
}) {
  const m = useMessages();
  const list = useAtomCommand(tessayaWorkSessions.memoryList, { reportFailure: false });
  const search = useAtomCommand(tessayaWorkSessions.memorySearch, { reportFailure: false });
  const forget = useAtomCommand(tessayaWorkSessions.memoryForget, { reportFailure: false });
  const household = useAtomCommand(tessayaWorkSessions.householdCall, { reportFailure: false });
  const listPersonas = useAtomCommand(tessayaWorkSessions.personasList, { reportFailure: false });
  const [items, setItems] = useState<ReadonlyArray<ListedMemory> | null>(null);
  const [personas, setPersonas] = useState<ReadonlyArray<NamedPersona>>([]);
  const [query, setQuery] = useState("");
  const [line, setLine] = useState<string | null>(null);
  const typing = useRef<ReturnType<typeof setTimeout> | null>(null);

  // His own view (admin): the server honours it only for the signed-in owner, never a guest or an agent token.
  const read = async (text: string) => {
    const result =
      text.trim() === ""
        ? await list({ environmentId, input: { limit: 200, admin: true } })
        : await search({ environmentId, input: { text, limit: 50, admin: true } });
    // A failed read leaves no list behind: the one shown answered something else.
    setItems(
      result._tag !== "Success"
        ? null
        : "items" in result.value
          ? result.value.items
          : result.value.hits.map((h) => h.item),
    );
    setLine(result._tag === "Success" ? null : formatEnvironmentQueryError(result.cause));
  };
  const onQuery = (text: string) => {
    setQuery(text);
    if (typing.current !== null) clearTimeout(typing.current);
    typing.current = setTimeout(() => void read(text), 250);
  };
  const undo = async (id: string, toastId: ReturnType<typeof toastManager.add>) => {
    toastManager.close(toastId);
    const result = await household({
      environmentId,
      input: { op: "peopleManage", action: "restore", id },
    });
    if (result._tag !== "Success") setLine(formatEnvironmentQueryError(result.cause));
    onChanged();
    await read(query);
  };
  const onForget = async (row: { readonly id: string; readonly text: string }) => {
    const result = await forget({ environmentId, input: { id: row.id } });
    if (result._tag !== "Success") return setLine(formatEnvironmentQueryError(result.cause));
    if (!result.value.forgotten) return void (await read(query));
    onChanged();
    const toastId = toastManager.add({
      type: "success",
      title: m(MEMORY_LIST_COPY.forgotten),
      description: row.text,
      actionProps: {
        children: m(MEMORY_LIST_COPY.undo),
        onClick: () => void undo(row.id, toastId),
      },
    });
    await read(query);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the environment's memories once per environment
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- one read per environment
    void read("");
    void listPersonas({ environmentId, input: {} }).then((r) => {
      if (r._tag === "Success") setPersonas(r.value.personas);
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- one read per environment; the commands are stable
  }, [environmentId]);
  const rows = items?.map((item) => memoryRow(item, personas, m)) ?? null;

  return (
    <SettingsSection title={m(MEMORY_LIST_COPY.section)}>
      <SettingsRow title={m(MEMORY_LIST_COPY.search)} description={m(MEMORY_LIST_COPY.hint)}>
        <Input
          type="search"
          size="sm"
          value={query}
          placeholder={m(MEMORY_LIST_COPY.search)}
          aria-label={m(MEMORY_LIST_COPY.search)}
          onChange={(event) => onQuery(event.currentTarget.value)}
        />
      </SettingsRow>
      {line === null ? null : <SettingsRow title={line} />}
      {rows?.map((row) => (
        <SettingsRow
          key={row.id}
          title={row.text}
          description={row.whose}
          control={
            <Button
              size="xs"
              variant="destructive-outline"
              aria-label={`${m(MEMORY_LIST_COPY.forget)}: ${row.text}`}
              onClick={() => void onForget(row)}
            >
              {m(MEMORY_LIST_COPY.forget)}
            </Button>
          }
        />
      ))}
      {rows?.length === 0 ? (
        <SettingsRow
          title={m(query.trim() === "" ? MEMORY_LIST_COPY.empty : MEMORY_LIST_COPY.noMatch)}
        />
      ) : null}
    </SettingsSection>
  );
}
