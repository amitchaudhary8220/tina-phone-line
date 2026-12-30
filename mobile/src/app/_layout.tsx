// The app's screens: the call screen (index) and Settings, with the shared state (src/state/tina.tsx) around them.

import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { TinaProvider } from "../state/tina";
import { color } from "../ui/theme";

export default function Layout() {
  return (
    <TinaProvider>
      <StatusBar style="light" />
      <Stack screenOptions={{
        headerStyle: { backgroundColor: color.bg }, headerTintColor: color.text, headerShadowVisible: false,
        headerTitleStyle: { fontWeight: "700" }, contentStyle: { backgroundColor: color.bg }, animation: "slide_from_right",
      }}>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="settings" options={{ title: "Settings" }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, gestureEnabled: false }} />
      </Stack>
    </TinaProvider>
  );
}
