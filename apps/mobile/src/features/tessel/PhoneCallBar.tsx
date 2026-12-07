/**
 * A home call on this phone (PhoneLink's call contract): a ring to answer or decline, then the red live bar. The bar is
 * what opens the mic for the call: only once it is laid out does the phone tell the bridge it is live (COMMS-DESIGN §5.4).
 */
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { answerPhoneCall, endPhoneCall, phoneCallShown, usePhoneCall } from "./phoneRoute";

const LIVE = "#dc2626";

function Button(props: {
  readonly label: string;
  readonly color: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={8}
      style={{
        backgroundColor: props.color,
        borderRadius: 999,
        paddingHorizontal: 16,
        paddingVertical: 8,
      }}
    >
      <Text style={{ color: "#fff", fontWeight: "600" }}>{props.label}</Text>
    </Pressable>
  );
}

export function PhoneCallBar() {
  const call = usePhoneCall();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  if (call === null) return null;
  const from = call.from ?? gt`Someone at home`;
  const live = call.state === "live";
  return (
    <View
      pointerEvents="box-none"
      style={{ position: "absolute", left: 0, right: 0, top: 0 }}
      accessibilityLiveRegion="polite"
    >
      <View
        onLayout={live ? phoneCallShown : undefined}
        style={{
          marginTop: insets.top + 6,
          marginHorizontal: 12,
          borderRadius: 20,
          paddingHorizontal: 16,
          paddingVertical: 10,
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          backgroundColor: live ? LIVE : "#111",
        }}
      >
        <View style={{ flex: 1 }}>
          <Text style={{ color: "#fff", fontWeight: "600" }} numberOfLines={1}>
            {live ? gt`Live: you can be heard` : gt`${{ from }} is calling`}
          </Text>
          {live && call.talking != null ? (
            <Text style={{ color: "#fee2e2" }} numberOfLines={1}>
              {gt`${{ who: call.talking }} is talking`}
            </Text>
          ) : live && call.from !== null ? (
            <Text style={{ color: "#fee2e2" }} numberOfLines={1}>
              {gt`On a call with ${{ from }}`}
            </Text>
          ) : null}
        </View>
        {live ? (
          <Button label={gt`Hang up`} color="#7f1d1d" onPress={endPhoneCall} />
        ) : (
          <>
            <Button label={gt`Decline`} color="#4b5563" onPress={endPhoneCall} />
            <Button label={gt`Answer`} color="#16a34a" onPress={answerPhoneCall} />
          </>
        )}
      </View>
    </View>
  );
}
