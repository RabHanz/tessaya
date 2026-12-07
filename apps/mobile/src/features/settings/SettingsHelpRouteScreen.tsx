/**
 * Settings → Help, the phone's side of web's Help (D-036): her features in the docs' own words, searchable, and the
 * lessons with a tick on each step he has really used (LearnProgress.proven, from his servers' action logs).
 */
import {
  DOC_AREAS,
  DOC_FEATURES,
  DOC_LESSONS,
  lessonDone,
  searchDocs,
  type DocFeature,
} from "@t3tools/tessaya-shared/docs";
import { readLearnProgress } from "@t3tools/tessaya-shared/learn";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { tessayaWorkSessions } from "../../state/tessayaWorkSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

export function SettingsHelpRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const learnCall = useAtomCommand(tessayaWorkSessions.learnCall, { reportFailure: false });
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [proven, setProven] = useState<ReadonlySet<string>>(new Set());
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`What do you want to do?`,
    accessibilityLabel: gt`Search Help`,
    clearAccessibilityLabel: gt`Clear Help search`,
  };
  const searchInset = useSearchToolbarInset(search);
  const environments = selectedTargets.map((t) => t.environmentId).join(",");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads what he has used from each of his servers once
  useEffect(() => {
    let live = true;
    void Promise.all(
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the list is remade each render; its ids key the read
      selectedTargets.map((t) =>
        learnCall({ environmentId: t.environmentId, input: { kind: "read", op: "get" } }),
      ),
    ).then((results) => {
      if (!live) return;
      const all = new Set<string>();
      for (const r of results)
        if (r._tag === "Success" && r.value.ok)
          for (const f of readLearnProgress(r.value.value).proven) all.add(f);
      setProven(all);
    });
    return () => {
      live = false;
    };
  }, [environments, learnCall]);

  const hits = query.trim() === "" ? null : searchDocs(DOC_FEATURES, query).slice(0, 12);
  const rows = (features: ReadonlyArray<DocFeature>) =>
    features.map((f, i) => (
      <FeatureRow
        key={f.id}
        feature={f}
        first={i === 0}
        open={open === f.id}
        onPress={() => setOpen(open === f.id ? null : f.id)}
      />
    ));

  return (
    <SettingsScreen title={gt`Help`} search={search}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: searchInset + Math.max(insets.bottom, 18) + 18 }}
      >
        {hits !== null ? (
          <SettingsSection title={gt`Results`}>
            {hits.length === 0 ? (
              <Text textRole="footnote" className="px-4 py-3 text-foreground-muted">
                <T>Nothing in Help matches. Ask Tessaya and she will say if she can help.</T>
              </Text>
            ) : (
              rows(hits)
            )}
          </SettingsSection>
        ) : (
          <>
            <SettingsSection title={gt`Lessons`}>
              {DOC_LESSONS.map((lesson, i) => {
                const done = lessonDone(lesson, [...proven]);
                return (
                  <View
                    key={lesson.id}
                    className={`gap-1.5 px-4 py-3${i > 0 ? " border-t border-border-subtle" : ""}`}
                  >
                    <Text textRole="body" className="font-t3-medium text-foreground">
                      {gt`${{ title: lesson.title }} · ${{ minutes: lesson.minutes }} min`}
                    </Text>
                    <Text textRole="footnote" className="text-foreground-muted">
                      {lesson.blurb}
                    </Text>
                    {lesson.steps.map((step, n) => (
                      <View
                        key={step.title}
                        className="flex-row gap-2"
                        accessible
                        accessibilityLabel={
                          done[n]
                            ? gt`${{ step: step.title }}, done`
                            : gt`${{ step: step.title }}, not yet`
                        }
                      >
                        <Text
                          textRole="footnote"
                          className={`w-4 ${done[n] ? "text-primary-text" : "text-foreground-muted"}`}
                        >
                          {done[n] ? "✓" : `${n + 1}.`}
                        </Text>
                        <Text textRole="footnote" className="flex-1 text-foreground-muted">
                          <Text textRole="footnote" className="text-foreground">
                            {`${step.title}. `}
                          </Text>
                          {`${step.text} `}
                          {gt`Say “${{ say: step.say }}”`}
                        </Text>
                      </View>
                    ))}
                  </View>
                );
              })}
            </SettingsSection>
            {DOC_AREAS.map((area) => (
              <SettingsSection key={area.id} title={area.label}>
                {rows(DOC_FEATURES.filter((f) => f.area === area.id))}
              </SettingsSection>
            ))}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function FeatureRow(props: {
  readonly feature: DocFeature;
  readonly first: boolean;
  readonly open: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const f = props.feature;
  const status =
    f.status === "beta" ? gt`Beta` : f.status === "coming" ? gt`Coming, not here yet` : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      onPress={props.onPress}
      className={`gap-1 px-4 py-3${props.first ? "" : " border-t border-border-subtle"}`}
    >
      <Text textRole="body" className="text-foreground">
        {f.title}
      </Text>
      <Text textRole="footnote" className="text-foreground-muted">
        {status === null ? f.task : `${f.task} · ${status}`}
      </Text>
      {props.open ? (
        <View className="gap-1.5 pt-1.5">
          <Text textRole="footnote" className="text-foreground">
            {f.lead}
          </Text>
          {f.say.length === 0 ? null : (
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Try saying: ${{ phrases: f.say.map((s) => `“${s}”`).join(", ") }}`}
            </Text>
          )}
          {f.steps.map((step, n) => (
            <Text key={step} textRole="footnote" className="text-foreground-muted">
              {`${n + 1}. ${step}`}
            </Text>
          ))}
          {f.good === null ? null : (
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Good to know: ${{ good: f.good }}`}
            </Text>
          )}
        </View>
      ) : null}
    </Pressable>
  );
}
