import type { DeviceView } from "@t3tools/tessaya-contracts";

/** The other server a Tessel is on now, which alone hears her saved networks; null when she is here or none is known. */
export const wifiHeldOn = (d: Pick<DeviceView, "hubs">, here: string): string | null => {
  const on = d.hubs?.find((h) => h.current);
  return on !== undefined && on.id !== here ? on.label : null;
};
