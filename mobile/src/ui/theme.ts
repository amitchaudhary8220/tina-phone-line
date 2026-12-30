// Tina's look: a deep night-blue base, one accent per state of a call (listening, thinking, speaking), soft cards.

export const color = {
  bg: "#0A0F1E",
  surface: "#121A2E",
  surfaceHigh: "#1A2440",
  line: "#243052",
  text: "#F1F5FF",
  textDim: "#93A0BF",
  textFaint: "#5E6B8A",
  accent: "#7C8CFF",          // Tina, links, selected
  accentSoft: "#2B3366",
  listening: "#34D399",       // the caller's turn
  thinking: "#FBBF24",
  speaking: "#60A5FA",
  danger: "#F87171",
  dangerStrong: "#EF4444",
  go: "#22C55E",
  ok: "#34D399",
};

export const radius = { card: 18, pill: 999, button: 14 };

export const font = {
  title: { fontSize: 28, fontWeight: "700" as const, color: color.text, letterSpacing: -0.5 },
  heading: { fontSize: 17, fontWeight: "700" as const, color: color.text },
  body: { fontSize: 15, color: color.text, lineHeight: 21 },
  small: { fontSize: 13, color: color.textDim, lineHeight: 18 },
  tiny: { fontSize: 11.5, color: color.textFaint, letterSpacing: 0.4 },
};
