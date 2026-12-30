// Small building blocks shared by the screens: grouped settings sections, rows, segmented choices, inputs.

import Ionicons from "@expo/vector-icons/Ionicons";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { color, font, radius } from "./theme";

export type IconName = ComponentProps<typeof Ionicons>["name"];

/** A titled group of rows, like a phone's settings app */
export function Section({ title, footer, children }: { title: string; footer?: string; children: ReactNode }) {
  return (
    <View style={s.section}>
      <Text style={s.sectionTitle}>{title.toUpperCase()}</Text>
      <View style={s.card}>{children}</View>
      {footer ? <Text style={s.footer}>{footer}</Text> : null}
    </View>
  );
}

/** One line in a section: an icon, a title (+ a line under it), and something on the right */
export function Row(props: { icon?: IconName; iconColor?: string; title: string; detail?: string; right?: ReactNode;
                             onPress?: () => void; first?: boolean; children?: ReactNode }) {
  const body = (
    <View style={[s.row, !props.first && s.rowLine]}>
      {props.icon ? (
        <View style={[s.rowIcon, { backgroundColor: (props.iconColor ?? color.accent) + "22" }]}>
          <Ionicons name={props.icon} size={18} color={props.iconColor ?? color.accent} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={font.body}>{props.title}</Text>
        {props.detail ? <Text style={[font.small, { marginTop: 2 }]}>{props.detail}</Text> : null}
        {props.children}
      </View>
      {props.right}
      {props.onPress && !props.right ? <Ionicons name="chevron-forward" size={18} color={color.textFaint} /> : null}
    </View>
  );
  return props.onPress ? <Pressable onPress={props.onPress} android_ripple={{ color: color.line }}>{body}</Pressable> : body;
}

/** A choice of a few options, side by side */
export function Segmented<T extends string>({ value, options, onChange }:
    { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <View style={s.segmented}>
      {options.map((o) => (
        <Pressable key={o.value} onPress={() => onChange(o.value)} style={[s.segment, value === o.value && s.segmentOn]}>
          <Text style={[s.segmentText, value === o.value && s.segmentTextOn]} numberOfLines={1}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Field({ label, value, onChange, placeholder, hint }:
    { label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string }) {
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={font.tiny}>{label.toUpperCase()}</Text>
      <TextInput style={s.input} value={value} onChangeText={onChange} placeholder={placeholder}
                 placeholderTextColor={color.textFaint} autoCorrect={false} />
      {hint ? <Text style={[font.small, { marginTop: 4 }]}>{hint}</Text> : null}
    </View>
  );
}

export function Progress({ value }: { value: number }) {
  return (
    <View style={s.track}><View style={[s.fill, { width: `${Math.max(2, Math.min(100, value * 100))}%` }]} /></View>
  );
}

export function Button({ title, onPress, disabled, tone = "accent", icon }:
    { title: string; onPress: () => void; disabled?: boolean; tone?: "accent" | "quiet"; icon?: IconName }) {
  return (
    <Pressable onPress={onPress} disabled={disabled}
               style={({ pressed }) => [s.button, tone === "quiet" && s.buttonQuiet, (pressed || disabled) && { opacity: 0.6 }]}>
      {icon ? <Ionicons name={icon} size={16} color={tone === "quiet" ? color.accent : "white"} /> : null}
      <Text style={[s.buttonText, tone === "quiet" && { color: color.accent }]}>{title}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  section: { marginTop: 22 },
  sectionTitle: { ...font.tiny, marginBottom: 8, marginLeft: 6 },
  footer: { ...font.small, marginTop: 8, marginHorizontal: 6 },
  card: { backgroundColor: color.surface, borderRadius: radius.card, paddingHorizontal: 14, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13 },
  rowLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  rowIcon: { width: 32, height: 32, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  segmented: { flexDirection: "row", backgroundColor: color.bg, borderRadius: 12, padding: 3, marginTop: 10 },
  segment: { flex: 1, paddingVertical: 8, borderRadius: 10, alignItems: "center" },
  segmentOn: { backgroundColor: color.accentSoft },
  segmentText: { color: color.textDim, fontSize: 13.5, fontWeight: "600" },
  segmentTextOn: { color: color.text },
  input: { backgroundColor: color.bg, color: color.text, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10,
           fontSize: 16, marginTop: 6 },
  track: { height: 6, borderRadius: 3, backgroundColor: color.bg, overflow: "hidden", marginTop: 8 },
  fill: { height: 6, borderRadius: 3, backgroundColor: color.accent },
  button: { flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", backgroundColor: color.accent,
            borderRadius: radius.button, paddingVertical: 11, paddingHorizontal: 16, marginTop: 10 },
  buttonQuiet: { backgroundColor: color.accentSoft },
  buttonText: { color: "white", fontSize: 15, fontWeight: "700" },
});
