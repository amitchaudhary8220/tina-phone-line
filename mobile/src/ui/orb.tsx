// Tina's orb, the same as the app icon: an indigo-violet circle with sound-wave bars. At rest it glows quietly;
// in a call a ring breathes in the colour of what she's doing, and the bars move while she speaks.

import { useEffect, useState } from "react";
import { Animated, Easing, Image, View } from "react-native";

import { color } from "./theme";

export type Activity = "idle" | "listening" | "thinking" | "speaking";

export const ACCENT: Record<Activity, string> = {
  idle: color.accent, listening: color.listening, thinking: color.thinking, speaking: color.speaking,
};

const BARS = [0.34, 0.62, 0.9, 0.62, 0.34];

export function Orb({ activity = "idle", size = 132 }: { activity?: Activity; size?: number }) {
  const [pulse] = useState(() => new Animated.Value(0));
  const [wave] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (activity === "idle") { pulse.setValue(0); return; }
    const fast = activity === "speaking";
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: fast ? 600 : 1100, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: fast ? 600 : 1100, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [activity, pulse]);
  useEffect(() => {
    if (activity !== "speaking") { wave.setValue(0); return; }
    const loop = Animated.loop(Animated.timing(wave, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [activity, wave]);

  const c = ACCENT[activity];
  const barW = size * 0.055, gap = size * 0.04, maxH = size * 0.36;
  return (
    <View style={{ width: size * 1.45, height: size * 1.45, alignItems: "center", justifyContent: "center" }}>
      <Animated.View style={{
        position: "absolute", width: size * 1.4, height: size * 1.4, borderRadius: size, backgroundColor: c,
        opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [activity === "idle" ? 0.1 : 0.08, 0.24] }),
        transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
      }} />
      <View style={{ position: "absolute", width: size * 1.14, height: size * 1.14, borderRadius: size, borderWidth: 2,
                     borderColor: c + "55" }} />
      <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        {/* the same artwork as the app icon (assets/orb.png: scripts/make-orb.py), the bars drawn on top */}
        <Image source={require("../../assets/orb.png")} style={{ position: "absolute", width: size, height: size }} />
        <View style={{ flexDirection: "row", alignItems: "center", gap }}>
          {BARS.map((h, i) => (
            <Animated.View key={i} style={{
              width: barW, height: maxH * h, borderRadius: barW / 2, backgroundColor: "white",
              transform: [{ scaleY: activity === "speaking"
                ? wave.interpolate({ inputRange: [0, 0.5, 1], outputRange: i % 2 ? [1, 0.55, 1] : [0.6, 1, 0.6] })
                : 1 }],
            }} />
          ))}
        </View>
      </View>
    </View>
  );
}
