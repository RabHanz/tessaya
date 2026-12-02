/**
 * Settings → Memories, above Recently forgotten: what she remembers, searchable, each named for whose it is. Swipe a row
 * to forget it into the bin; the toast's Undo restores it. The server decides what this caller sees.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type ListedMemory,
  MEMORY_LIST_COPY,
  type NamedPersona,
  memoryRow,
} from "@t3tools/client-runtime/tessaya-memory-list";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { type TextInputInstance, View, useWindowDimensions } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { SearchField } from "../../components/ui/SearchField";
import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { SettingsSection } from "./components/SettingsSection";

const UNREACHABLE = "Couldn't reach this environment. Try again.";

/** What the screen's undo toast needs after a forget. */
export interface ForgottenMemory {
  readonly text: string;
  readonly undo: () => Promise<void>;
}

export function MemoriesSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly onForgotten: (forgotten: ForgottenMemory) => void;
  /** The bin below this list changed. */
  readonly onChanged: () => void;
}) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const { width } = useWindowDimensions();
  const list = useAtomCommand(tessayaWorkSessions.memoryList, { reportFailure: false });
  const search = useAtomCommand(tessayaWorkSessions.memorySearch, { reportFailure: false });
  const forget = useAtomCommand(tessayaWorkSessions.memoryForget, { reportFailure: false });
  const household = useAtomCommand(tessayaWorkSessions.householdCall, { reportFailure: false });
  const listPersonas = useAtomCommand(tessayaWorkSessions.personasList, { reportFailure: false });
  const [items, setItems] = useState<ReadonlyArray<ListedMemory> | null>(null);
  const [personas, setPersonas] = useState<ReadonlyArray<NamedPersona>>([]);
  const [query, setQuery] = useState("");
  const [line, setLine] = useState("");
  const inputRef = useRef<TextInputInstance | null>(null);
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
    setLine(result._tag === "Success" ? "" : UNREACHABLE);
  };
  const onQuery = (text: string) => {
    setQuery(text);
    if (typing.current !== null) clearTimeout(typing.current);
    typing.current = setTimeout(() => void read(text), 250);
  };
  const onForget = async (row: { readonly id: string; readonly text: string }) => {
    // Gone from the list at once; a refusal reads it back.
    setItems((current) => current?.filter((i) => i.id !== row.id) ?? null);
    const result = await forget({ environmentId, input: { id: row.id } });
    if (result._tag !== "Success") setLine(UNREACHABLE);
    if (result._tag !== "Success" || !result.value.forgotten) return void (await read(query));
    props.onChanged();
    props.onForgotten({
      text: row.text,
      undo: async () => {
        const back = await household({
          environmentId,
          input: { op: "peopleManage", action: "restore", id: row.id },
        });
        if (back._tag !== "Success") setLine(UNREACHABLE);
        props.onChanged();
        await read(query);
      },
    });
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

  const section = m(MEMORY_LIST_COPY.section);
  return (
    <SettingsSection title={props.label === null ? section : `${props.label} · ${section}`}>
      <View className="px-4 pt-3">
        <SearchField
          autoFocus={false}
          inputRef={inputRef}
          accessibilityLabel={m(MEMORY_LIST_COPY.search)}
          clearAccessibilityLabel={gt("Clear search")}
          placeholder={m(MEMORY_LIST_COPY.search)}
          value={query}
          onChangeText={onQuery}
        />
      </View>
      <Muted>{m(MEMORY_LIST_COPY.hint)}</Muted>
      {line === "" ? null : <Muted>{line}</Muted>}
      {rows?.map((row) => (
        <ThreadSwipeable
          key={row.id}
          backgroundColor="transparent"
          fullSwipeAction="primary"
          fullSwipeWidth={width - 40}
          onDelete={() => void onForget(row)}
          primaryAction={{
            accessibilityLabel: `${m(MEMORY_LIST_COPY.forget)}: ${row.text}`,
            destructive: true,
            icon: "trash",
            label: m(MEMORY_LIST_COPY.forget),
            onPress: () => void onForget(row),
          }}
          secondaryAction={null}
          threadKey={`memory:${row.id}`}
          threadTitle={row.text}
        >
          {() => (
            // Opaque so the swipe action stays hidden until the row slides over it.
            <View
              className="border-t border-border-subtle bg-grouped-card"
              accessible
              accessibilityLabel={`${row.text}, ${row.whose}`}
              accessibilityActions={[{ name: "forget", label: m(MEMORY_LIST_COPY.forget) }]}
              onAccessibilityAction={({ nativeEvent }) => {
                if (nativeEvent.actionName === "forget") void onForget(row);
              }}
            >
              <ListRowLayout label={row.text} description={row.whose} />
            </View>
          )}
        </ThreadSwipeable>
      ))}
      {rows?.length === 0 ? (
        <Muted>{m(query.trim() === "" ? MEMORY_LIST_COPY.empty : MEMORY_LIST_COPY.noMatch)}</Muted>
      ) : null}
    </SettingsSection>
  );
}

function Muted(props: { readonly children: string }) {
  return (
    <Text textRole="footnote" className="px-4 py-3 text-foreground-muted">
      {props.children}
    </Text>
  );
}
