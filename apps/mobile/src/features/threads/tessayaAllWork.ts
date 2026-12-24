/**
 * Web's "Expand all work" button for the phone: one choice for every thread, kept on the device. While it is on, each
 * "Worked for" group opens as it appears, older turns included; closing one by hand keeps that one closed.
 */
import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";
import { useGT } from "gt-react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";

const KEY = "tessaya.keepWorkExpanded";
const listeners = new Set<() => void>();
let keep = false;
let touched = false;
const set = (next: boolean) => {
  keep = next;
  for (const listener of listeners) listener();
};
void SecureStore.getItemAsync(KEY)
  .then((stored) => {
    if (!touched && stored === "true") set(true);
  })
  .catch(() => {});

const toggle = () => {
  touched = true;
  set(!keep);
  // A failed save only loses the choice at the next start.
  void SecureStore.setItemAsync(KEY, String(keep)).catch(() => {});
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useKeepWorkExpanded = (): boolean => useSyncExternalStore(subscribe, () => keep);

export function useAllWorkAction(): AppBarAction {
  const gt = useGT();
  const expanded = useKeepWorkExpanded();
  return {
    accessibilityLabel: expanded ? gt`Collapse all work` : gt`Expand all work`,
    icon: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
    selected: expanded,
    separateBackground: false,
    onPress: toggle,
  };
}
